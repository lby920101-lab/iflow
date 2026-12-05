import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';
import type {
  PriceWindow,
  Schedule,
  UsageRecord,
  Worker,
  WorkRequest,
  WorkWindow,
} from '@iflow/shared';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

interface Harness {
  service: StartedService;
  home: string;
  dshHome: string;
  nowMs: number;
}

async function server(harness: { home: string; dshHome: string; nowMs: number }): Promise<StartedService> {
  const service = await startService({
    home: harness.home,
    dshHome: harness.dshHome,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    now: () => harness.nowMs,
    tick: { intervalMs: 20 },
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, longPollMaxMs: 1_000 },
    commands: { longPollMaxMs: 100 },
  });
  running.push(service);
  return service;
}

async function harnessAt(nowMs: number): Promise<Harness> {
  const harness: Harness = { service: undefined as unknown as StartedService, home: tempDir('iflow-timing-'), dshHome: tempDir('iflow-timing-dsh-'), nowMs };
  harness.service = await server(harness);
  return harness;
}

/** 关服务但保留 home（模拟停服务跨过触发点）。 */
async function stop(harness: Harness): Promise<void> {
  await harness.service.close();
  const index = running.indexOf(harness.service);
  if (index >= 0) running.splice(index, 1);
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
  return (await worker.json()) as Worker;
}

async function enqueue(
  service: StartedService,
  workerId: string,
  key: string,
  priority: 'batch' | 'interactive' = 'batch',
): Promise<WorkRequest> {
  const response = await api(service, '/v1/projects/demo/work', {
    method: 'POST',
    body: JSON.stringify({ workerId, source: 'manual', priority, dedupeKey: key, payload: { text: key } }),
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

async function queue(
  service: StartedService,
): Promise<{ requests: WorkRequest[] }> {
  return (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as {
    requests: WorkRequest[];
  };
}

async function events(service: StartedService): Promise<Array<{ type: string; payload: unknown }>> {
  const text = await (await api(service, '/v1/projects/demo/events?since=0&once=1')).text();
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { type: string; payload: unknown });
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('work_window (T4.10)', () => {
  it('defers batch requests outside the window and releases them once at window open', async () => {
    // 2026-12-07 是周一；固定在 10:00+08（高峰区间内，窗口外）。
    const harness = await harnessAt(Date.parse('2026-12-07T10:00:00+08:00'));
    const worker = await setup(harness.service);
    const window = await api(harness.service, '/v1/projects/demo/windows', {
      method: 'POST',
      body: JSON.stringify({ weekdays: [1, 2, 3, 4, 5, 6, 7], startMin: 660, endMin: 720, enforce: 'batch' }),
    });
    expect(window.status).toBe(201);
    expect(((await window.json()) as WorkWindow).timezone).toBe('Asia/Shanghai');

    await enqueue(harness.service, worker.id, 'outside-window');
    expect((await claim(harness.service, worker.id)).status).toBe(204);
    const deferred = await queue(harness.service);
    expect(deferred.requests[0]?.status).toBe('deferred');
    expect(deferred.requests[0]?.deferReason).toContain('"code":"work_window"');
    expect(deferred.requests[0]?.deferReason).toContain('2026-12-07T03:00:00.000Z'); // 11:00 +08
    expect((await events(harness.service)).filter((event) => event.type === 'work/deferred')).toHaveLength(1);

    // 窗口开启：tick 放行一次；多次 tick 不重复唤醒。
    harness.nowMs = Date.parse('2026-12-07T11:00:30+08:00');
    await sleep(120);
    const released = await queue(harness.service);
    expect(released.requests[0]?.status).toBe('queued');
    await sleep(120);
    const releasedEvents = (await events(harness.service)).filter(
      (event) => event.type === 'work/deferred_released',
    );
    expect(releasedEvents).toHaveLength(1);
    expect((await claim(harness.service, worker.id)).status).toBe(200);
  });

  it('enforce=batch lets interactive through while deferring batch requests', async () => {
    const harness = await harnessAt(Date.parse('2026-12-07T10:00:00+08:00'));
    const worker = await setup(harness.service);
    await api(harness.service, '/v1/projects/demo/windows', {
      method: 'POST',
      body: JSON.stringify({ weekdays: [1, 2, 3, 4, 5, 6, 7], startMin: 660, endMin: 720, enforce: 'batch' }),
    });
    await enqueue(harness.service, worker.id, 'batch-1', 'batch');
    await enqueue(harness.service, worker.id, 'interactive-1', 'interactive');

    const claimed = await claim(harness.service, worker.id);
    expect(claimed.status).toBe(200);
    const body = (await claimed.json()) as { lease: { requestIds: string[] }; requests: WorkRequest[] };
    expect(body.requests.map((request) => request.priority)).toEqual(['interactive']);

    const view = await queue(harness.service);
    const batch = view.requests.find((request) => request.priority === 'batch');
    expect(batch?.status).toBe('deferred');
    expect(batch?.deferReason).toContain('work_window');
  });

  it('enforce=all blocks interactive requests too', async () => {
    const harness = await harnessAt(Date.parse('2026-12-07T10:00:00+08:00'));
    const worker = await setup(harness.service);
    await api(harness.service, '/v1/projects/demo/windows', {
      method: 'POST',
      body: JSON.stringify({ weekdays: [1, 2, 3, 4, 5, 6, 7], startMin: 660, endMin: 720, enforce: 'all' }),
    });
    await enqueue(harness.service, worker.id, 'interactive-2', 'interactive');
    expect((await claim(harness.service, worker.id)).status).toBe(204);
    const view = await queue(harness.service);
    expect(view.requests[0]?.status).toBe('deferred');
  });

  it('dispatch-now releases a deferred request immediately (T4.12)', async () => {
    const harness = await harnessAt(Date.parse('2026-12-07T10:00:00+08:00'));
    const worker = await setup(harness.service);
    await api(harness.service, '/v1/projects/demo/windows', {
      method: 'POST',
      body: JSON.stringify({ weekdays: [1, 2, 3, 4, 5, 6, 7], startMin: 660, endMin: 720, enforce: 'batch' }),
    });
    await enqueue(harness.service, worker.id, 'manual-release');
    expect((await claim(harness.service, worker.id)).status).toBe(204);

    const released = await api(harness.service, `/v1/projects/demo/admin/workers/${worker.id}/dispatch-now`, {
      method: 'POST',
      body: JSON.stringify({ actor: 'owner' }),
    });
    expect(released.status).toBe(200);
    expect(await released.json()).toEqual({ ok: true, released: 1 });
    expect((await claim(harness.service, worker.id)).status).toBe(200);
    const releaseEvents = (await events(harness.service)).filter(
      (event) => event.type === 'admin/dispatch_released',
    );
    expect(releaseEvents).toHaveLength(1);
  });
});

describe('schedule catchup across downtime (T4.9)', () => {
  it('applies skip / once / all and catches up once for a once schedule', async () => {
    const t0 = Date.parse('2026-12-07T09:00:00+08:00');
    const harness = await harnessAt(t0);
    const worker = await setup(harness.service);
    const create = async (body: Record<string, unknown>): Promise<Schedule> => {
      const response = await api(harness.service, '/v1/projects/demo/schedules', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(201);
      return (await response.json()) as Schedule;
    };
    await create({ workerId: worker.id, kind: 'cron', expr: '* * * * *', catchup: 'skip' });
    await create({ workerId: worker.id, kind: 'cron', expr: '* * * * *', catchup: 'once', payload: { text: 'once' } });
    await create({ workerId: worker.id, kind: 'cron', expr: '* * * * *', catchup: 'all', payload: { text: 'all-missed' } });
    const onceSchedule = await create({
      workerId: worker.id,
      kind: 'once',
      expr: '2026-12-07T09:02:00',
      catchup: 'once',
      payload: { text: 'once-kind' },
    });
    expect(onceSchedule.nextRunAt).toBe('2026-12-07T01:02:00.000Z');

    await stop(harness);
    // 停机 200s：* * * * * 错过 +60/+120/+180 三次；once 策略只补 1 条，
    // all 按次补 3 条；once 类型触发点 +120 已过，补 1 条后自动 disabled。
    harness.nowMs = Date.parse('2026-12-07T09:03:20+08:00');
    harness.service = await server(harness);

    const list = (await (await api(harness.service, '/v1/projects/demo/schedules')).json()) as {
      items: Schedule[];
    };
    const requests = (await queue(harness.service)).requests;
    const scheduleRequests = requests.filter((request) => request.source === 'schedule');
    expect(scheduleRequests).toHaveLength(1 + 3 + 1);
    const texts = scheduleRequests.map((request) => JSON.stringify(request.payload));
    expect(texts.filter((text) => text.includes('once-kind'))).toHaveLength(1);
    expect(texts.filter((text) => text.includes('all-missed'))).toHaveLength(3);
    // skip 的那条不会补。
    expect(list.items.find((item) => item.catchup === 'skip')?.lastRunAt).toBeNull();
    // once 触发后自动 disabled。
    expect(list.items.find((item) => item.kind === 'once')?.enabled).toBe(false);
    // skip 的 next_run_at 已推进到未来。
    const skipSchedule = list.items.find((item) => item.catchup === 'skip');
    expect(skipSchedule?.nextRunAt).not.toBeNull();
    expect(Date.parse(skipSchedule?.nextRunAt ?? '')).toBeGreaterThan(harness.nowMs);

    const catchupEvents = (await events(harness.service)).filter((event) => event.type === 'schedule/catchup');
    expect(catchupEvents).toHaveLength(4);
  });
});

describe('price_window (T4.11)', () => {
  it('seeds the official off-peak windows and applies the multiplier per usage instant', async () => {
    const harness = await harnessAt(Date.parse('2026-12-07T10:00:00+08:00'));
    const worker = await setup(harness.service);
    const defaults = (await (await api(harness.service, '/v1/projects/demo/price-windows')).json()) as {
      items: PriceWindow[];
    };
    expect(defaults.items).toHaveLength(4);
    expect(defaults.items.every((item) => item.multiplierBp === 5_000)).toBe(true);

    const peakAt = Date.parse('2026-12-07T10:00:00+08:00'); // 周一 10:00 高峰
    const valleyAt = Date.parse('2026-12-07T03:00:00+08:00'); // 周一 03:00 谷时
    const usage = (seq: number, at: number) => ({
      sessionId: 'sess-price',
      seq,
      model: 'deepseek-flash',
      at,
      usage: { inputTokens: 1_000_000, outputTokens: 0 },
    });
    await api(harness.service, `/v1/projects/demo/workers/${worker.id}/usage`, {
      method: 'POST',
      body: JSON.stringify({ records: [usage(1, peakAt), usage(2, valleyAt)] }),
    });

    const records = (await (
      await api(harness.service, `/v1/projects/demo/workers/${worker.id}/usage`)
    ).json()) as { items: UsageRecord[] };
    const peak = records.items.find((record) => record.eventSeq === 1);
    const valley = records.items.find((record) => record.eventSeq === 2);
    expect(peak).toMatchObject({ costCents: 200, multiplierBp: 10_000, priceWindowId: null });
    expect(valley).toMatchObject({ costCents: 100, multiplierBp: 5_000, priceWindowId: 'pw-weekday-early' });
    expect(peak?.costCents).toBe((valley?.costCents ?? 0) * 2);

    const summary = (await (
      await api(
        harness.service,
        '/v1/projects/demo/usage/summary?from=2026-12-06T00:00:00.000Z&to=2026-12-08T00:00:00.000Z',
      )
    ).json()) as { costCents: number };
    expect(summary.costCents).toBe(300);
  });

  it('picks the largest multiplier when several windows match', async () => {
    const harness = await harnessAt(Date.parse('2026-12-07T10:00:00+08:00'));
    const worker = await setup(harness.service);
    const peakAt = Date.parse('2026-12-07T10:00:00+08:00');
    for (const multiplierBp of [7_000, 9_000]) {
      const response = await api(harness.service, '/v1/projects/demo/price-windows', {
        method: 'POST',
        body: JSON.stringify({
          model: 'deepseek-flash',
          weekdays: [1, 2, 3, 4, 5, 6, 7],
          startMin: 0,
          endMin: 1_440,
          multiplierBp,
        }),
      });
      expect(response.status).toBe(201);
    }
    await api(harness.service, `/v1/projects/demo/workers/${worker.id}/usage`, {
      method: 'POST',
      body: JSON.stringify({
        records: [
          {
            sessionId: 'sess-price-2',
            seq: 1,
            model: 'deepseek-flash',
            at: peakAt,
            usage: { inputTokens: 1_000_000, outputTokens: 0 },
          },
        ],
      }),
    });
    const records = (await (
      await api(harness.service, `/v1/projects/demo/workers/${worker.id}/usage`)
    ).json()) as { items: UsageRecord[] };
    expect(records.items[0]).toMatchObject({ costCents: 180, multiplierBp: 9_000 });
  });
});
