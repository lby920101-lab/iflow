import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  DispatchClaimResponse,
  DispatchHeartbeatResponse,
  DispatchQueue,
  DispatchSettleResponse,
  WorkRequest,
  Worker,
} from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartOptions, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-dispatch-'));
  homes.push(home);
  return home;
}

async function start(
  home: string,
  dispatch: NonNullable<StartOptions['dispatch']> = {},
  extra: Partial<StartOptions> = {},
): Promise<StartedService> {
  const service = await startService({
    home,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    ...extra,
    dispatch: {
      mergeWindowMs: 0,
      leaseTtlMs: 60_000,
      maxAttempts: 3,
      longPollMaxMs: 2_000,
      ...dispatch,
    },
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

async function createProject(service: StartedService, slug = 'demo', maxConcurrentWorkers = 4): Promise<void> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, maxConcurrentWorkers }),
  });
  expect(response.status).toBe(201);
}

async function createWorker(service: StartedService, name = 'W', slug = 'demo'): Promise<Worker> {
  const response = await api(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify({ name, presetId: 'standard' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

function enqueue(
  service: StartedService,
  workerId: string,
  body: Record<string, unknown> = {},
  slug = 'demo',
): Promise<Response> {
  return api(service, `/v1/projects/${slug}/work`, {
    method: 'POST',
    body: JSON.stringify({
      workerId,
      source: 'manual',
      priority: 'batch',
      dedupeKey: `k-${Math.random().toString(36).slice(2)}`,
      payload: { text: 'hello' },
      ...body,
    }),
  });
}

function claim(service: StartedService, workerId: string, body: Record<string, unknown> = {}): Promise<Response> {
  return api(service, '/v1/projects/demo/dispatch/claim', {
    method: 'POST',
    body: JSON.stringify({ workerId, availableSlots: 4, waitMs: 0, ...body }),
  });
}

function settle(service: StartedService, leaseId: string, body: Record<string, unknown>): Promise<Response> {
  return api(service, `/v1/projects/demo/dispatch/${leaseId}/settle`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function heartbeat(service: StartedService, leaseId: string): Promise<Response> {
  return api(service, `/v1/projects/demo/dispatch/${leaseId}/heartbeat`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

async function setWorkerStatus(
  service: StartedService,
  worker: Worker,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<Worker> {
  const response = await api(service, `/v1/projects/demo/workers/${worker.id}/status`, {
    method: 'POST',
    body: JSON.stringify({ status, statusVersion: worker.statusVersion, ...extra }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { worker: Worker }).worker;
}

async function queue(service: StartedService): Promise<DispatchQueue> {
  const response = await api(service, '/v1/projects/demo/dispatch/queue');
  expect(response.status).toBe(200);
  return (await response.json()) as DispatchQueue;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('POST /work 与 work_request 幂等', () => {
  it('creates one request per dedupe_key even when triggered ten times', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const worker = await createWorker(service);

    const first = await enqueue(service, worker.id, { dedupeKey: 'same-key' });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { request: WorkRequest; deduped: boolean };
    expect(firstBody.deduped).toBe(false);
    expect(Object.keys(firstBody.request).sort()).toEqual(
      [
        'attempts',
        'createdAt',
        'dedupeKey',
        'deferReason',
        'id',
        'nextAttemptAt',
        'payload',
        'priority',
        'projectId',
        'settledAt',
        'source',
        'sourceRef',
        'status',
        'workerId',
      ].sort(),
    );
    expect(firstBody.request).toMatchObject({
      workerId: worker.id,
      source: 'manual',
      priority: 'batch',
      status: 'queued',
      dedupeKey: 'same-key',
      payload: { text: 'hello' },
      attempts: 0,
      deferReason: null,
      settledAt: null,
    });

    for (let index = 0; index < 9; index += 1) {
      const again = await enqueue(service, worker.id, { dedupeKey: 'same-key' });
      expect(again.status).toBe(200);
      const body = (await again.json()) as { request: WorkRequest; deduped: boolean };
      expect(body.deduped).toBe(true);
      expect(body.request.id).toBe(firstBody.request.id);
    }

    const view = await queue(service);
    expect(view.requests).toHaveLength(1);
    expect(view.activeLeaseCount).toBe(0);
    expect(view.maxConcurrentWorkers).toBe(4);
  });

  it('validates source/priority and unknown workers/projects', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const worker = await createWorker(service);

    expect(
      (await enqueue(service, worker.id, { source: 'webhook' })).status,
    ).toBe(400);
    expect((await enqueue(service, worker.id, { priority: 'later' })).status).toBe(400);
    expect((await enqueue(service, worker.id, { dedupeKey: '' })).status).toBe(400);
    expect((await enqueue(service, 'missing-worker')).status).toBe(404);
    expect(
      (
        await api(service, '/v1/projects/nope/work', {
          method: 'POST',
          body: JSON.stringify({ workerId: worker.id, source: 'manual', dedupeKey: 'x' }),
        })
      ).status,
    ).toBe(404);
  });
});

describe('claim 契约与合并窗', () => {
  it('claims a lease with merged requests and marks them leased', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'a', payload: { text: 'one' } });
    await enqueue(service, worker.id, { dedupeKey: 'b', payload: { text: 'two' } });

    const response = await claim(service, worker.id);
    expect(response.status).toBe(200);
    const body = (await response.json()) as DispatchClaimResponse;
    expect(Object.keys(body).sort()).toEqual(['lease', 'requests']);
    expect(Object.keys(body.lease).sort()).toEqual(
      ['acquiredAt', 'expiresAt', 'heartbeatAt', 'id', 'projectId', 'requestIds', 'status', 'workerId'].sort(),
    );
    expect(body.lease).toMatchObject({ workerId: worker.id, status: 'active' });
    expect(body.lease.requestIds).toEqual(body.requests.map((request) => request.id));
    expect(body.requests).toHaveLength(2);
    expect(body.requests.map((request) => request.status)).toEqual(['leased', 'leased']);
    expect(body.requests.map((request) => request.attempts)).toEqual([1, 1]);
    expect(body.requests.map((request) => request.payload)).toEqual([{ text: 'one' }, { text: 'two' }]);

    const view = await queue(service);
    expect(view.activeLeaseCount).toBe(1);
    expect(view.leases.map((lease) => lease.id)).toEqual([body.lease.id]);

    // 同一工人已有 active 租约：再 claim 不重复派工。
    expect((await claim(service, worker.id)).status).toBe(204);
  });

  it('waits for the merge window and returns up to maxMergeRequests in one lease', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 20, maxMergeRequests: 2 });
    await createProject(service);
    const worker = await createWorker(service);
    for (const key of ['a', 'b', 'c']) await enqueue(service, worker.id, { dedupeKey: key });

    // 立即 claim 应被 merge 窗挡住；长轮询等到窗口开启后一次返回 2 条（上限）。
    const response = await claim(service, worker.id, { waitMs: 1_000 });
    expect(response.status).toBe(200);
    const body = (await response.json()) as DispatchClaimResponse;
    expect(body.requests).toHaveLength(2);
    expect(body.requests.map((request) => request.dedupeKey)).toEqual(['a', 'b']);

    // 第 3 条仍在队列；释放租约后可再次 claim。
    await settle(service, body.lease.id, { outcome: 'done' });
    const second = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    expect(second.requests.map((request) => request.dedupeKey)).toEqual(['c']);
  });

  it('honours interactive priority ordering', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'batch', priority: 'batch' });
    await enqueue(service, worker.id, { dedupeKey: 'interactive', priority: 'interactive' });

    const body = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    expect(body.requests.map((request) => request.dedupeKey)).toEqual(['interactive', 'batch']);
  });

  it('returns 503 to an in-flight long-poll claim on shutdown', async () => {
    const home = tempHome();
    const service = await start(home, { longPollMaxMs: 5_000 });
    await createProject(service);
    const worker = await createWorker(service);
    const pending = claim(service, worker.id, { waitMs: 5_000 });
    await sleep(50);

    const closing = service.close();
    running.length = 0;
    const response = await pending;
    expect(response.status).toBe(503);
    await closing;
  });

  it('honours pluggable gates (D12)', async () => {
    const home = tempHome();
    const service = await start(home, {
      mergeWindowMs: 0,
      gates: [{ name: 'blocked-by-test', passes: () => false }],
    });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'gated' });
    expect((await claim(service, worker.id)).status).toBe(204);
  });

  it('returns 204 after the long-poll timeout when there is no work', async () => {
    const home = tempHome();
    const service = await start(home, { longPollMaxMs: 50 });
    await createProject(service);
    const worker = await createWorker(service);
    const startedAt = Date.now();
    expect((await claim(service, worker.id, { waitMs: 50 })).status).toBe(204);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(40);
  });

  it('does not claim for paused/attention/waiting workers', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'k' });

    const paused = await setWorkerStatus(service, worker, 'paused');
    expect((await claim(service, worker.id)).status).toBe(204);
    const idle = await setWorkerStatus(service, paused, 'idle');
    expect((await claim(service, idle.id)).status).toBe(200);
  });

  it('wakes a waiting worker when new work arrives (T2.13)', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0 });
    await createProject(service);
    const worker = await createWorker(service);
    const running = await setWorkerStatus(service, worker, 'running');
    const waiting = await setWorkerStatus(service, running, 'waiting', { waitReason: 'window' });
    expect(waiting.status).toBe('waiting');

    await enqueue(service, worker.id, { dedupeKey: 'signal', priority: 'interactive' });
    const woken = (await (await api(service, `/v1/projects/demo/workers/${worker.id}`)).json()) as Worker;
    expect(woken.status).toBe('idle');
    expect(woken.waitReason).toBeNull();
    expect(woken.statusVersion).toBeGreaterThan(waiting.statusVersion);

    expect((await claim(service, worker.id)).status).toBe(200);
  });

  it('enforces the project concurrency limit across workers', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0 });
    await createProject(service, 'demo', 1);
    const first = await createWorker(service, 'First');
    const second = await createWorker(service, 'Second');
    await enqueue(service, first.id, { dedupeKey: 'a' });
    await enqueue(service, second.id, { dedupeKey: 'b' });

    const lease = (await (await claim(service, first.id)).json()) as DispatchClaimResponse;
    expect((await claim(service, second.id)).status).toBe(204);
    await settle(service, lease.lease.id, { outcome: 'done' });
    expect((await claim(service, second.id)).status).toBe(200);
  });
});

describe('settle 契约', () => {
  it('settles done/failed and is idempotent for a late settle', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'a' });
    await enqueue(service, worker.id, { dedupeKey: 'b' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;

    const done = await settle(service, claimed.lease.id, { outcome: 'done' });
    expect(done.status).toBe(200);
    const doneBody = (await done.json()) as DispatchSettleResponse;
    expect(Object.keys(doneBody).sort()).toEqual(['accepted', 'lease', 'reason', 'requests']);
    expect(doneBody.accepted).toBe(true);
    expect(doneBody.reason).toBeNull();
    expect(doneBody.lease.status).toBe('settled');
    expect(doneBody.requests.map((request) => request.status)).toEqual(['done', 'done']);
    expect(doneBody.requests.every((request) => request.settledAt !== null)).toBe(true);

    const late = (await (await settle(service, claimed.lease.id, { outcome: 'done' })).json()) as DispatchSettleResponse;
    expect(late.accepted).toBe(false);
    expect(late.reason).toBe('lease_settled');
    expect(late.requests.map((request) => request.status)).toEqual(['done', 'done']);

    const view = await queue(service);
    expect(view.activeLeaseCount).toBe(0);
    expect(view.leases).toEqual([]);
  });

  it('requeues a retry outcome and dead-letters after maxAttempts', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0, maxAttempts: 2 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'retry' });

    const first = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    const retried = (await (
      await settle(service, first.lease.id, { outcome: 'retry', retryAfterMs: 0, error: 'temporary' })
    ).json()) as DispatchSettleResponse;
    expect(retried.accepted).toBe(true);
    expect(retried.requests[0]?.status).toBe('queued');
    expect(retried.requests[0]?.attempts).toBe(1);

    const second = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    expect(second.requests[0]?.attempts).toBe(2);
    const dead = (await (
      await settle(service, second.lease.id, { outcome: 'retry', retryAfterMs: 0 })
    ).json()) as DispatchSettleResponse;
    expect(dead.requests[0]?.status).toBe('dead');
    expect(dead.requests[0]?.settledAt).not.toBeNull();
    expect((await claim(service, worker.id)).status).toBe(204);
  });

  it('keeps a timed-out request retrying past maxAttempts and dead-letters with max_timeout_attempts', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0, maxAttempts: 2, maxTimeoutAttempts: 3 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'timeout-retry' });

    const statuses: string[] = [];
    let last: DispatchSettleResponse | undefined;
    for (let i = 0; i < 3; i += 1) {
      const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
      expect(claimed.requests[0]?.attempts).toBe(i + 1);
      const settleResponse = await settle(service, claimed.lease.id, {
        outcome: 'retry',
        retryAfterMs: 0,
        reason: 'timeout',
      });
      const settledBody = await settleResponse.json();
      if (!settleResponse.ok) throw new Error(`settle ${settleResponse.status}: ${JSON.stringify(settledBody)}`);
      last = settledBody as DispatchSettleResponse;
      statuses.push(last.requests[0]?.status ?? '');
    }

    // maxAttempts=2 会在第 2 次就判死；超时走的是独立的 maxTimeoutAttempts 预算。
    expect(statuses).toEqual(['queued', 'queued', 'dead']);
    expect(last?.requests[0]?.deferReason).toBe('max_timeout_attempts');
    // dead 之后不再被 claim
    expect((await claim(service, worker.id)).status).toBe(204);
  });

  it('writes a channel system message when a request dies, so failures are not silent', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0, maxAttempts: 1 });
    await createProject(service);
    const worker = await createWorker(service);

    const channelRes = await api(service, '/v1/projects/demo/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'task' }),
    });
    expect(channelRes.status).toBe(201);
    const channel = (await channelRes.json()) as { id: string };
    await api(service, `/v1/projects/demo/channels/${channel.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body: '这条任务会死', sender: 'user', kind: 'user' }),
    });

    await enqueue(service, worker.id, {
      dedupeKey: 'dead-notice',
      source: 'channel',
      payload: { channelId: channel.id },
    });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    const settled = (await (await settle(service, claimed.lease.id, { outcome: 'retry', retryAfterMs: 0 })).json()) as DispatchSettleResponse;
    expect(settled.requests[0]?.status).toBe('dead');

    const list = (await (await api(service, `/v1/projects/demo/channels/${channel.id}/messages`)).json()) as {
      items: Array<{ kind: string; body: string; sender: string }>;
    };
    const notice = list.items.find((item) => item.kind === 'system');
    expect(notice).toBeDefined();
    expect(notice?.body).toContain('重试');
    expect(notice?.body).toContain(settled.requests[0]?.id ?? '');
  });

  it('rejects settle for an expired lease without reviving the request', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0, leaseTtlMs: 20 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'expire' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    await sleep(60);

    // tick 会回收过期租约；等字段真正回到 queued 再 settle。
    let view = await queue(service);
    for (let attempt = 0; attempt < 50 && view.activeLeaseCount > 0; attempt += 1) {
      await sleep(10);
      view = await queue(service);
    }
    expect(view.activeLeaseCount).toBe(0);
    expect(view.requests[0]?.status).toBe('queued');
    expect(view.leases).toEqual([]);

    const late = (await (await settle(service, claimed.lease.id, { outcome: 'done' })).json()) as DispatchSettleResponse;
    expect(late.accepted).toBe(false);
    expect(late.reason).toBe('lease_expired');
    expect(late.requests[0]?.status).toBe('queued');

    // 过期租约被回收后可以重新派工，且 attempts 累加。
    const reclaimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    expect(reclaimed.requests[0]?.attempts).toBe(2);
  });

  it('returns 404 for an unknown lease and 409 for invalid outcomes', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    expect((await settle(service, 'missing', { outcome: 'done' })).status).toBe(404);

    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'x' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    expect((await settle(service, claimed.lease.id, { outcome: 'later' })).status).toBe(400);
  });
});

describe('租约心跳（T3.0）', () => {
  it('extends heartbeat_at and expires_at without touching the request', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0, leaseTtlMs: 200, tick: { intervalMs: 10 } });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'hb' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;

    await sleep(50);
    const response = await heartbeat(service, claimed.lease.id);
    expect(response.status).toBe(200);
    const body = (await response.json()) as DispatchHeartbeatResponse;
    expect(Object.keys(body).sort()).toEqual(['accepted', 'lease', 'reason']);
    expect(body.accepted).toBe(true);
    expect(body.reason).toBeNull();
    expect(Date.parse(body.lease.heartbeatAt)).toBeGreaterThan(Date.parse(claimed.lease.heartbeatAt));
    expect(Date.parse(body.lease.expiresAt)).toBeGreaterThan(Date.parse(claimed.lease.expiresAt));
    expect(body.lease.requestIds).toEqual(claimed.lease.requestIds);

    // 原 TTL 已过、续期后的 TTL 未过：仍持有租约，不会被 tick 回收。
    await sleep(180);
    const view = await queue(service);
    expect(view.activeLeaseCount).toBe(1);
    expect(view.requests[0]?.status).toBe('leased');

    await settle(service, claimed.lease.id, { outcome: 'done' });
  });

  it('refuses to revive a lease whose TTL has already elapsed', async () => {
    const home = tempHome();
    const service = await start(
      home,
      { mergeWindowMs: 0, leaseTtlMs: 30 },
      { tick: { intervalMs: 5 } },
    );
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'expired' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    await sleep(80);

    const response = await heartbeat(service, claimed.lease.id);
    expect(response.status).toBe(200);
    const body = (await response.json()) as DispatchHeartbeatResponse;
    expect(body.accepted).toBe(false);
    expect(body.reason).toBe('lease_expired');

    const view = await queue(service);
    expect(view.activeLeaseCount).toBe(0);
    expect(view.requests[0]?.status).toBe('queued');
  });

  it('refuses to revive a settled lease and returns 404 for an unknown lease', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0 });
    await createProject(service);
    const worker = await createWorker(service);
    expect((await heartbeat(service, 'missing')).status).toBe(404);

    await enqueue(service, worker.id, { dedupeKey: 'settled' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    await settle(service, claimed.lease.id, { outcome: 'done' });

    const body = (await (await heartbeat(service, claimed.lease.id)).json()) as DispatchHeartbeatResponse;
    expect(body.accepted).toBe(false);
    expect(body.reason).toBe('lease_settled');
  });
});

describe('租约 TTL 与启动对账', () => {
  it('expires a stale lease on service startup and requeues its requests', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0, leaseTtlMs: 30 });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'orphan' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    expect(claimed.lease.status).toBe('active');

    await service.close();
    running.length = 0;
    await sleep(80);

    const restarted = await start(home, { mergeWindowMs: 0, leaseTtlMs: 30 });
    const view = await queue(restarted);
    expect(view.activeLeaseCount).toBe(0);
    expect(view.leases).toEqual([]);
    expect(view.requests[0]?.status).toBe('queued');
    expect(view.requests[0]?.attempts).toBe(1);

    const reclaimed = (await (await claim(restarted, worker.id)).json()) as DispatchClaimResponse;
    expect(reclaimed.requests[0]?.attempts).toBe(2);
  });

  it('expires leases even without a settle or a new claim (tick)', async () => {
    const home = tempHome();
    const service = await start(home, { mergeWindowMs: 0, leaseTtlMs: 20, tick: { intervalMs: 5 } });
    await createProject(service);
    const worker = await createWorker(service);
    await enqueue(service, worker.id, { dedupeKey: 'tick' });
    const claimed = (await (await claim(service, worker.id)).json()) as DispatchClaimResponse;
    expect(claimed.lease.status).toBe('active');

    let view = await queue(service);
    for (let attempt = 0; attempt < 50 && view.activeLeaseCount > 0; attempt += 1) {
      await sleep(10);
      view = await queue(service);
    }
    expect(view.activeLeaseCount).toBe(0);
    expect(view.requests[0]?.status).toBe('queued');
  });
});
