import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DispatchCommand, Worker, WorkerBudget, WorkRequest } from '@iflow/shared';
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

async function start(): Promise<StartedService> {
  const home = tempDir('iflow-budget-');
  const service = await startService({
    home,
    dshHome: tempDir('iflow-budget-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, longPollMaxMs: 1_000 },
    tick: { intervalMs: 60_000 },
  });
  running.push(service);
  return service;
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

async function setup(service: StartedService): Promise<Worker> {
  expect(
    (
      await api(service, '/v1/projects', {
        method: 'POST',
        body: JSON.stringify({ slug: 'demo', name: 'demo', timezone: 'Asia/Shanghai' }),
      })
    ).status,
  ).toBe(201);
  const worker = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify({ name: 'W' }),
  });
  expect(worker.status).toBe(201);
  // 预算用例只验证阈值：关掉默认谷时窗口，金额固定为 200 分/百万输入。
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

async function setBudget(
  service: StartedService,
  workerId: string,
  patch: Record<string, unknown>,
): Promise<WorkerBudget> {
  const response = await api(service, `/v1/projects/demo/workers/${workerId}/budget`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as WorkerBudget;
}

async function ingest(
  service: StartedService,
  workerId: string,
  records: Array<Record<string, unknown>>,
): Promise<void> {
  const response = await api(service, `/v1/projects/demo/workers/${workerId}/usage`, {
    method: 'POST',
    body: JSON.stringify({ records }),
  });
  expect(response.status).toBe(201);
}

/** 1M input @ deepseek-flash = 200 分（高峰价）。 */
function sample(seq: number, at = Date.now(), inputTokens = 1_000_000): Record<string, unknown> {
  return {
    sessionId: 'sess-budget',
    seq,
    turn: 1,
    step: seq,
    model: 'deepseek-flash',
    at,
    usage: { inputTokens, outputTokens: 0 },
  };
}

async function workerOf(service: StartedService, workerId: string): Promise<Worker> {
  const response = await api(service, `/v1/projects/demo/workers/${workerId}`);
  return (await response.json()) as Worker;
}

async function events(service: StartedService): Promise<Array<{ type: string; payload: unknown }>> {
  const response = await api(service, '/v1/projects/demo/events?since=0&once=1');
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { type: string; payload: unknown })
    .filter((line) => typeof line.type === 'string');
}

async function pendingCommands(service: StartedService, workerId: string): Promise<DispatchCommand[]> {
  const response = await api(service, `/v1/projects/demo/commands?workerId=${workerId}&waitMs=0`);
  if (response.status === 204) return [];
  return ((await response.json()) as { items: DispatchCommand[] }).items;
}

async function enqueue(service: StartedService, workerId: string, key: string): Promise<WorkRequest> {
  const response = await api(service, '/v1/projects/demo/work', {
    method: 'POST',
    body: JSON.stringify({ workerId, source: 'manual', priority: 'batch', dedupeKey: key, payload: { text: 'hi' } }),
  });
  expect([200, 201]).toContain(response.status);
  return ((await response.json()) as { request: WorkRequest }).request;
}

async function claim(service: StartedService, workerId: string): Promise<Response> {
  return api(service, '/v1/projects/demo/dispatch/claim', {
    method: 'POST',
    body: JSON.stringify({ workerId, availableSlots: 4, waitMs: 0 }),
  });
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('budget thresholds (T4.3/T4.4)', () => {
  it('soft threshold emits exactly one budget/warn event per budget epoch', async () => {
    const service = await start();
    const worker = await setup(service);
    await setBudget(service, worker.id, { totalCents: 1_000, warnRatioBp: 8_000 });

    // 850 / 1000 = 85% ≥ 80%
    await ingest(service, worker.id, [sample(1, Date.now(), 4_250_000)]);
    const first = (await events(service)).filter((event) => event.type === 'budget/warn');
    expect(first).toHaveLength(1);
    expect((await workerOf(service, worker.id)).status).toBe('idle');

    await ingest(service, worker.id, [sample(2)]);
    const second = (await events(service)).filter((event) => event.type === 'budget/warn');
    expect(second).toHaveLength(1);

    const view = (await (
      await api(service, `/v1/projects/demo/workers/${worker.id}/budget`)
    ).json()) as WorkerBudget;
    expect(view.spentCents).toBe(1_050);
    expect(view.period).toBe('total');
  });

  it('hard threshold aborts via the command channel and sets attention(budget_exhausted)', async () => {
    const service = await start();
    const worker = await setup(service);
    await setBudget(service, worker.id, { totalCents: 500 });
    await ingest(service, worker.id, [sample(1, Date.now(), 3_000_000)]); // 600 分 > 500

    const after = await workerOf(service, worker.id);
    expect(after.status).toBe('attention');
    expect(after.attentionReason).toBe('budget_exhausted');

    const commands = await pendingCommands(service, worker.id);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ kind: 'interrupt', reason: 'budget_exhausted' });

    const hard = (await events(service)).filter((event) => event.type === 'budget/hard_limit');
    expect(hard).toHaveLength(1);

    // 再入账不应重复中止/重复发指令。
    await ingest(service, worker.id, [sample(2)]);
    const repeat = await pendingCommands(service, worker.id);
    expect(repeat.filter((command) => command.kind === 'interrupt')).toHaveLength(0);
  });

  it('blocks dispatch with defer_reason and cannot self-start; 调额+回到 idle 后恢复', async () => {
    const service = await start();
    const worker = await setup(service);
    await setBudget(service, worker.id, { totalCents: 500 });
    await ingest(service, worker.id, [sample(1, Date.now(), 3_000_000)]);
    expect((await workerOf(service, worker.id)).status).toBe('attention');

    await enqueue(service, worker.id, 'after-budget-stop');
    expect((await claim(service, worker.id)).status).toBe(204);

    const queue = (await (
      await api(service, '/v1/projects/demo/dispatch/queue')
    ).json()) as { requests: WorkRequest[] };
    expect(queue.requests).toHaveLength(1);
    expect(queue.requests[0]?.status).toBe('queued');
    expect(queue.requests[0]?.deferReason).toContain('worker_status:attention');

    // 调额到 5000 分，再由人工把工人放回 idle（后台「重启」在 T4.5 接入同一状态机）。
    await setBudget(service, worker.id, { totalCents: 5_000 });
    const current = await workerOf(service, worker.id);
    const resumed = await api(service, `/v1/projects/demo/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'idle', statusVersion: current.statusVersion }),
    });
    expect(resumed.status).toBe(200);

    const claimed = await claim(service, worker.id);
    expect(claimed.status).toBe(200);
  });

  it('per-task threshold uses the latest lease as the task boundary', async () => {
    const service = await start();
    const worker = await setup(service);
    await setBudget(service, worker.id, { totalCents: 10_000, perTaskCents: 300 });

    await enqueue(service, worker.id, 'task-1');
    const claimed = await claim(service, worker.id);
    expect(claimed.status).toBe(200);

    // 租约建立后花掉 400 分 → 单任务阈值 300 触发。
    await ingest(service, worker.id, [sample(1, Date.now(), 2_000_000)]);
    const after = await workerOf(service, worker.id);
    expect(after.status).toBe('attention');
    expect(after.attentionReason).toBe('budget_exhausted');
  });

  it('period=day ignores usage from yesterday', async () => {
    const service = await start();
    const worker = await setup(service);
    await setBudget(service, worker.id, { totalCents: 500, period: 'day' });
    const now = Date.now();
    await ingest(service, worker.id, [sample(1, now - 86_400_000, 3_000_000)]);
    expect((await workerOf(service, worker.id)).status).toBe('idle');

    const view = (await (
      await api(service, `/v1/projects/demo/workers/${worker.id}/budget`)
    ).json()) as WorkerBudget;
    expect(view.period).toBe('day');
    expect(view.spentCents).toBe(600);
    expect(view.periodSpentCents).toBe(0);
    expect(view.periodStartedAt).not.toBeNull();

    await ingest(service, worker.id, [sample(2, now, 3_000_000)]);
    expect((await workerOf(service, worker.id)).status).toBe('attention');
  });

  it('keeps pause as a manual state and does not auto-change it', async () => {
    const service = await start();
    const worker = await setup(service);
    await setBudget(service, worker.id, { totalCents: 100 });
    const paused = await api(service, `/v1/projects/demo/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'paused', statusVersion: worker.statusVersion }),
    });
    expect(paused.status).toBe(200);

    await ingest(service, worker.id, [sample(1)]);
    expect((await workerOf(service, worker.id)).status).toBe('paused');
  });
});
