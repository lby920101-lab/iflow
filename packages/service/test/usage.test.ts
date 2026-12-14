import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageIngestResponse, UsageRecord, UsageReconcileReport, UsageSummary, Worker, WorkerOverview } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

async function start(): Promise<{ service: StartedService; dshHome: string }> {
  const home = tempDir('iflow-usage-');
  const dshHome = tempDir('iflow-usage-dsh-');
  const service = await startService({
    home,
    dshHome,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, longPollMaxMs: 2_000 },
  });
  running.push(service);
  return { service, dshHome };
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

async function setup(service: StartedService): Promise<Worker> {
  const project = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug: 'demo', name: 'demo', timezone: 'Asia/Shanghai' }),
  });
  expect(project.status).toBe(201);
  const worker = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify({ name: 'W' }),
  });
  expect(worker.status).toBe(201);
  // 账本用例只验证计价列/取整：关掉默认谷时窗口，避免周末/时段影响金额。
  const windows = await api(service, '/v1/projects/demo/price-windows');
  const items = ((await windows.json()) as { items: Array<{ id: string }> }).items;
  for (const item of items) {
    await api(service, `/v1/projects/demo/price-windows/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false }),
    });
  }
  return (await worker.json()) as Worker;
}

function sample(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionId: 'sess-1',
    seq: 13,
    turn: 1,
    step: 1,
    model: 'deepseek-account/deepseek-flash',
    at: Date.parse('2026-12-05T03:00:00.000Z'),
    usage: { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0, totalTokens: 3_000_000 },
    ...overrides,
  };
}

async function ingest(
  service: StartedService,
  workerId: string,
  records: Array<Record<string, unknown>>,
): Promise<{ status: number; body: UsageIngestResponse }> {
  const response = await api(service, `/v1/projects/demo/workers/${workerId}/usage`, {
    method: 'POST',
    body: JSON.stringify({ records }),
  });
  return { status: response.status, body: (await response.json()) as UsageIngestResponse };
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('usage ledger (T4.1/T4.2)', () => {
  it('prices input/cache-read/output columns and is idempotent on sessionId+seq', async () => {
    const { service } = await start();
    const worker = await setup(service);

    const first = await ingest(service, worker.id, [sample()]);
    expect(first.status).toBe(201);
    expect(first.body.inserted).toBe(1);
    expect(first.body.duplicates).toBe(0);
    // 1M input@200 + 1M cacheRead@4 + 1M output@800 = 100_400 分? 不对：200+4+800 = 1004 分。
    expect(first.body.costCents).toBe(1_004);
    expect(first.body.workerCostCents).toBe(1_004);
    expect(first.body.missingPriceModels).toEqual([]);

    const replay = await ingest(service, worker.id, [sample()]);
    expect(replay.body.inserted).toBe(0);
    expect(replay.body.duplicates).toBe(1);
    expect(replay.body.workerCostCents).toBe(1_004);

    const list = await api(service, `/v1/projects/demo/workers/${worker.id}/usage`);
    expect(list.status).toBe(200);
    const records = ((await list.json()) as { items: UsageRecord[] }).items;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: 'usage',
      sessionId: 'sess-1',
      eventSeq: 13,
      model: 'deepseek-flash',
      inputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 1_000_000,
      multiplierBp: 10_000,
      costMicros: 1_004_000_000,
      costCents: 1_004,
      priceEffectiveFrom: '2026-01-01T00:00:00.000Z',
      note: null,
    });

    const prices = await api(service, '/v1/projects/demo/prices');
    const priceItems = ((await prices.json()) as { items: Array<{ model: string }> }).items;
    expect(priceItems.map((price) => price.model)).toContain('deepseek-flash');
  });

  it('keeps sub-cent usage as micros so aggregate rounding is not lost', async () => {
    const { service } = await start();
    const worker = await setup(service);
    // 211 input@200 + 640 cacheRead@4 + 2 output@800 = 46_360 微-分 = 0.04636 分/条。
    let inserted = 0;
    let costMicros = 0;
    for (let batch = 0; batch < 5; batch += 1) {
      const result = await ingest(
        service,
        worker.id,
        Array.from({ length: 200 }, (_value, index) =>
          sample({
            seq: 100 + batch * 200 + index,
            usage: { inputTokens: 211, outputTokens: 2, cacheReadTokens: 640 },
          }),
        ),
      );
      inserted += result.body.inserted;
      costMicros += result.body.costMicros;
    }
    expect(inserted).toBe(1_000);
    expect(costMicros).toBe(46_360_000);
    expect(Math.round(costMicros / 1_000_000)).toBe(46);
  });

  it('records unknown models at zero cost with a note instead of dropping the sample', async () => {
    const { service } = await start();
    const worker = await setup(service);
    const result = await ingest(service, worker.id, [
      sample({ seq: 14, model: 'no-such-model' }),
    ]);
    expect(result.body.inserted).toBe(1);
    expect(result.body.missingPriceModels).toEqual(['no-such-model']);
    expect(result.body.costCents).toBe(0);
    const list = await api(service, `/v1/projects/demo/workers/${worker.id}/usage`);
    const records = ((await list.json()) as { items: UsageRecord[] }).items;
    expect(records[0]?.note).toBe('price_missing:no-such-model');
  });

  it('applies adjustments with audit and reflects them in summaries', async () => {
    const { service } = await start();
    const worker = await setup(service);
    await ingest(service, worker.id, [sample()]);

    const adjust = await api(service, '/v1/projects/demo/usage/adjust', {
      method: 'POST',
      body: JSON.stringify({ workerId: worker.id, deltaCents: -4, reason: '对账抽样误差' }),
    });
    expect(adjust.status).toBe(201);
    const record = (await adjust.json()) as UsageRecord;
    expect(record.kind).toBe('adjustment');
    expect(record.costCents).toBe(-4);

    const summaryResponse = await api(
      service,
      // 调整记录按当前时间落库；用足够宽的右边界避免测试随日历漂移（原固定 12-10 会过期）。
      `/v1/projects/demo/usage/summary?workerId=${worker.id}&from=2026-12-01T00:00:00.000Z&to=2099-12-31T23:59:59.999Z`,
    );
    expect(summaryResponse.status).toBe(200);
    const summary = (await summaryResponse.json()) as UsageSummary;
    expect(summary.costCents).toBe(1_000);
    expect(summary.records).toBe(2);
    expect(summary.byModel.map((bucket) => bucket.key)).toContain('deepseek-flash');
    expect(summary.byWorker[0]?.key).toBe(worker.id);
  });

  it('buckets byDay in the project timezone (23:59 vs 00:00 boundary)', async () => {
    const { service } = await start();
    const worker = await setup(service);
    // 2026-12-05T15:30Z = 12-05 23:30 +08；2026-12-05T16:30Z = 12-06 00:30 +08。
    await ingest(service, worker.id, [
      sample({ seq: 30, at: Date.parse('2026-12-05T15:30:00.000Z'), usage: { inputTokens: 1_000_000, outputTokens: 0 } }),
      sample({ seq: 31, at: Date.parse('2026-12-05T16:30:00.000Z'), usage: { inputTokens: 1_000_000, outputTokens: 0 } }),
    ]);
    const response = await api(
      service,
      '/v1/projects/demo/usage/summary?from=2026-12-05T00:00:00.000Z&to=2026-12-07T00:00:00.000Z',
    );
    const summary = (await response.json()) as UsageSummary;
    expect(summary.byDay.map((bucket) => bucket.key)).toEqual(['2026-12-05', '2026-12-06']);
    expect(summary.byDay.map((bucket) => bucket.costCents)).toEqual([200, 200]);
  });

  it('reconciles the ledger against session-log usage by sessionId+seq', async () => {
    const { service, dshHome } = await start();
    const worker = await setup(service);
    const sessionId = 'sess-reconcile';
    const logDir = path.join(dshHome, 'sessions', '--tmp--', sessionId);
    fs.mkdirSync(logDir, { recursive: true });
    const at = Date.parse('2026-12-05T03:00:00.000Z');
    const events = [
      {
        type: 'assistant/message',
        seq: 20,
        time: at,
        data: {
          turn: 1,
          step: 1,
          usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0 },
          message: { source: { model: 'deepseek-flash' } },
        },
      },
      {
        type: 'assistant/message',
        seq: 21,
        time: at + 1_000,
        data: {
          turn: 1,
          step: 2,
          usage: { inputTokens: 7, outputTokens: 1 },
          message: { source: { model: 'deepseek-flash' } },
        },
      },
      {
        type: 'assistant/message',
        seq: 22,
        time: at + 2_000,
        data: {
          turn: 1,
          step: 3,
          usage: { inputTokens: 5, outputTokens: 1 },
          message: { source: { model: 'deepseek-flash' } },
        },
      },
    ];
    fs.writeFileSync(path.join(logDir, 'session.v1.jsonl'), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
    const session = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ sessionId, cwd: logDir, logRef: logDir }),
    });
    expect(session.status).toBe(201);

    const usage = (seq: number, inputTokens: number) => ({
      sessionId,
      seq,
      turn: 1,
      at,
      model: 'deepseek-flash',
      usage: { inputTokens, outputTokens: seq === 20 ? 2 : 1, cacheReadTokens: seq === 20 ? 3 : 0 },
    });
    // 20 正确；21 漏记；22 输入 token 记错（5 → 4）。
    await ingest(service, worker.id, [usage(20, 10), usage(22, 4)]);

    const response = await api(service, '/v1/projects/demo/usage/reconcile', {
      method: 'POST',
      // 会话由 API 在「现在」创建，区间必须覆盖到当前时刻；样例时间仍是固定的 2026-12-05。
      body: JSON.stringify({ from: '2026-12-05T00:00:00.000Z', to: new Date(Date.now() + 86_400_000).toISOString() }),
    });
    expect(response.status).toBe(200);
    const report = (await response.json()) as UsageReconcileReport;
    expect(report.ok).toBe(false);
    expect(report.sessions).toBe(1);
    expect(report.logSamples).toBe(3);
    expect(report.missingInLedger).toEqual([{ sessionId, seq: 21 }]);
    expect(report.missingInLog).toEqual([]);
    expect(report.tokenMismatches).toEqual([
      { sessionId, seq: 22, field: 'inputTokens', ledger: 4, log: 5 },
    ]);
  });

  it('projects per-turn cost, context peak, steps and cold misses', async () => {
    const { service } = await start();
    const worker = await setup(service);
    const now = Date.now();
    const usage = (seq: number, turn: number, step: number, input: number, output: number, read: number) =>
      sample({
        seq,
        turn,
        step,
        at: now + seq,
        sessionId: 'cost-session',
        model: 'deepseek-flash',
        usage: { inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: 0, totalTokens: input + output + read },
      });
    const ingested = await ingest(service, worker.id, [
      usage(1, 1, 1, 50_000, 5_000, 100_000),
      usage(2, 1, 2, 10_000, 5_000, 150_000),
      usage(3, 2, 1, 100_000, 1_000, 0),
    ]);
    expect(ingested.status).toBe(201);

    const response = await api(service, `/v1/projects/demo/workers/${worker.id}/overview`);
    expect(response.status).toBe(200);
    const overview = (await response.json()) as WorkerOverview;
    expect(overview.costTurns).toHaveLength(2);
    const first = overview.costTurns.find((turn) => turn.turn === 1);
    const second = overview.costTurns.find((turn) => turn.turn === 2);
    expect(first).toMatchObject({ contextTokens: 160_000, steps: 2, coldMiss: 0, reason: 'normal' });
    expect(first?.costCents).toBeGreaterThan(0);
    expect(second).toMatchObject({ contextTokens: 100_000, steps: 1, coldMiss: 1, reason: 'cold_miss' });
  });
});
