import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AdminAuditEntry,
  AdminWorkerView,
  DispatchCommand,
  Worker,
  WorkerBudget,
  WorkRequest,
} from '@iflow/shared';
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
  const service = await startService({
    home: tempDir('iflow-admin-'),
    dshHome: tempDir('iflow-admin-dsh-'),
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

async function setup(service: StartedService): Promise<{ worker: Worker; accountId: string | null }> {
  expect(
    (
      await api(service, '/v1/projects', {
        method: 'POST',
        body: JSON.stringify({ slug: 'demo', name: 'demo', timezone: 'Asia/Shanghai' }),
      })
    ).status,
  ).toBe(201);
  const account = await api(service, '/v1/projects/demo/accounts', {
    method: 'POST',
    body: JSON.stringify({ name: 'alice', password: '' }),
  });
  expect(account.status).toBe(201);
  const accountId = ((await account.json()) as { id: string }).id;
  const worker = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify({ name: 'W', accountId }),
  });
  expect(worker.status).toBe(201);
  // 管理页用例只验证聚合口径：关掉默认谷时窗口，金额固定为 200 分/百万输入。
  const windows = await api(service, '/v1/projects/demo/price-windows');
  const windowItems = ((await windows.json()) as { items: Array<{ id: string }> }).items;
  for (const item of windowItems) {
    await api(service, `/v1/projects/demo/price-windows/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false }),
    });
  }
  return { worker: (await worker.json()) as Worker, accountId };
}

async function setStatus(service: StartedService, worker: Worker, status: string): Promise<Worker> {
  const response = await api(service, `/v1/projects/demo/workers/${worker.id}/status`, {
    method: 'POST',
    body: JSON.stringify({ status, statusVersion: worker.statusVersion }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { worker: Worker }).worker;
}

async function workerOf(service: StartedService, workerId: string): Promise<Worker> {
  return (await (await api(service, `/v1/projects/demo/workers/${workerId}`)).json()) as Worker;
}

async function enqueue(service: StartedService, workerId: string, key: string): Promise<WorkRequest> {
  const response = await api(service, '/v1/projects/demo/work', {
    method: 'POST',
    body: JSON.stringify({ workerId, source: 'manual', dedupeKey: key, payload: { text: 'hi' } }),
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

async function commands(service: StartedService, workerId: string): Promise<DispatchCommand[]> {
  const response = await api(service, `/v1/projects/demo/commands?workerId=${workerId}&waitMs=0`);
  if (response.status === 204) return [];
  return ((await response.json()) as { items: DispatchCommand[] }).items;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('admin worker management (T4.5)', () => {
  it('lists status/spend/remaining/account and queue summary', async () => {
    const service = await start();
    const { worker, accountId } = await setup(service);
    await api(service, `/v1/projects/demo/workers/${worker.id}/budget`, {
      method: 'PATCH',
      body: JSON.stringify({ totalCents: 1_000 }),
    });
    await api(service, `/v1/projects/demo/workers/${worker.id}/usage`, {
      method: 'POST',
      body: JSON.stringify({
        records: [
          {
            sessionId: 'sess-admin',
            seq: 1,
            model: 'deepseek-flash',
            at: Date.now(),
            usage: { inputTokens: 1_000_000, outputTokens: 0 },
          },
        ],
      }),
    });
    await enqueue(service, worker.id, 'queued-1');

    const response = await api(service, '/v1/projects/demo/admin/workers');
    expect(response.status).toBe(200);
    const items = ((await response.json()) as { items: AdminWorkerView[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      workerId: worker.id,
      status: 'idle',
      accountId,
      accountName: 'alice',
      todayCostCents: 200,
      totalCostCents: 200,
      budgetTotalCents: 1_000,
      remainingCents: 800,
      queuedRequests: 1,
      deferredRequests: 0,
    });
  });

  it('interrupts a running worker through the command channel and restart restores idle', async () => {
    const service = await start();
    const { worker } = await setup(service);
    const runningWorker = await setStatus(service, worker, 'running');

    const interrupt = await api(service, `/v1/projects/demo/admin/workers/${worker.id}/interrupt`, {
      method: 'POST',
      body: JSON.stringify({ reason: '人工中止' }),
    });
    expect(interrupt.status).toBe(200);
    const afterInterrupt = (await workerOf(service, worker.id)) as Worker;
    expect(afterInterrupt.status).toBe('paused');
    expect(runningWorker.status).toBe('running');

    const pending = await commands(service, worker.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ kind: 'interrupt', reason: '人工中止' });

    const restart = await api(service, `/v1/projects/demo/admin/workers/${worker.id}/restart`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(restart.status).toBe(200);
    expect(((await workerOf(service, worker.id)) as Worker).status).toBe('idle');

    const audit = (await (
      await api(service, '/v1/projects/demo/admin/audit')
    ).json()) as { items: AdminAuditEntry[] };
    expect(audit.items.map((item) => item.type)).toEqual(
      expect.arrayContaining(['admin/worker_interrupted', 'admin/worker_restarted']),
    );
  });

  it('interrupting a queued (idle) worker stops dispatch; restart lets it run again', async () => {
    const service = await start();
    const { worker } = await setup(service);
    await enqueue(service, worker.id, 'queued-2');

    const interrupt = await api(service, `/v1/projects/demo/admin/workers/${worker.id}/interrupt`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(interrupt.status).toBe(200);
    expect(((await workerOf(service, worker.id)) as Worker).status).toBe('paused');
    expect((await claim(service, worker.id)).status).toBe(204);

    const queue = (await (
      await api(service, '/v1/projects/demo/dispatch/queue')
    ).json()) as { requests: WorkRequest[] };
    expect(queue.requests[0]?.deferReason).toContain('worker_status:paused');

    await api(service, `/v1/projects/demo/admin/workers/${worker.id}/restart`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect((await claim(service, worker.id)).status).toBe(200);
  });

  it('budget hard stop cannot self-start; restart alone stays blocked until budget is raised', async () => {
    const service = await start();
    const { worker } = await setup(service);
    await api(service, `/v1/projects/demo/workers/${worker.id}/budget`, {
      method: 'PATCH',
      body: JSON.stringify({ totalCents: 100 }),
    });
    await api(service, `/v1/projects/demo/workers/${worker.id}/usage`, {
      method: 'POST',
      body: JSON.stringify({
        records: [
          {
            sessionId: 'sess-admin',
            seq: 2,
            model: 'deepseek-flash',
            at: Date.now(),
            usage: { inputTokens: 1_000_000, outputTokens: 0 },
          },
        ],
      }),
    });
    expect(((await workerOf(service, worker.id)) as Worker).status).toBe('attention');
    await enqueue(service, worker.id, 'queued-budget');

    await api(service, `/v1/projects/demo/admin/workers/${worker.id}/restart`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(((await workerOf(service, worker.id)) as Worker).status).toBe('idle');
    expect((await claim(service, worker.id)).status).toBe(204);
    const queue = (await (
      await api(service, '/v1/projects/demo/dispatch/queue')
    ).json()) as { requests: WorkRequest[] };
    expect(queue.requests[0]?.deferReason).toContain('budget_exhausted');

    // 调额后恢复；账本金额不因重启变化（无重复计费）。
    const before = (await (
      await api(service, `/v1/projects/demo/workers/${worker.id}/budget`)
    ).json()) as WorkerBudget;
    expect(before.spentCents).toBe(200);
    await api(service, `/v1/projects/demo/workers/${worker.id}/budget`, {
      method: 'PATCH',
      body: JSON.stringify({ totalCents: 5_000 }),
    });
    expect((await claim(service, worker.id)).status).toBe(200);
    const after = (await (
      await api(service, `/v1/projects/demo/workers/${worker.id}/budget`)
    ).json()) as WorkerBudget;
    expect(after.spentCents).toBe(200);
  });

  it('dispatch-now releases nothing when no deferred requests exist but reports 0', async () => {
    const service = await start();
    const { worker } = await setup(service);
    await enqueue(service, worker.id, 'queued-3');
    const response = await api(service, `/v1/projects/demo/admin/workers/${worker.id}/dispatch-now`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, released: 0 });
  });
});
