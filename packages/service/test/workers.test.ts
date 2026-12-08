import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Worker, WorkerSession, WorkerStatusResponse } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-workers-'));
  homes.push(home);
  return home;
}

async function start(home: string): Promise<StartedService> {
  const service = await startService({ home, token: 'test-token', printReady: false, logger: silentLogger });
  running.push(service);
  return service;
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

async function createProject(service: StartedService, slug = 'demo'): Promise<void> {
  const response = await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug, name: slug }) });
  expect(response.status).toBe(201);
}

async function createWorker(
  service: StartedService,
  slug = 'demo',
  body: Record<string, unknown> = { name: 'Worker A' },
): Promise<Worker> {
  const response = await api(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function events(service: StartedService, slug: string): Promise<Array<Record<string, unknown>>> {
  const response = await api(service, `/v1/projects/${slug}/events?since=0&once=1`);
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('worker domain', () => {
  it('creates a worker with a unique workspace and idle v1 status', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);

    const worker = await createWorker(service, 'demo', {
      name: 'Writer',
      kind: 'hr',
      presetId: 'standard',
      model: 'deepseek-flash',
      persona: '写文档',
      listenPolicy: { level: 'mention' },
    });
    expect(worker.name).toBe('Writer');
    expect(worker.kind).toBe('hr');
    expect(worker.presetId).toBe('standard');
    expect(worker.model).toBe('deepseek-flash');
    expect(worker.listenPolicy).toEqual({ level: 'mention' });
    expect(worker.sessionPolicy).toEqual({ perTask: false });
    expect(worker.status).toBe('idle');
    expect(worker.statusVersion).toBe(1);
    expect(worker.waitReason).toBeNull();
    expect(worker.attentionReason).toBeNull();
    expect(worker.lastActivityAt).toBeNull();
    expect(fs.existsSync(worker.workspacePath)).toBe(true);
    expect(worker.workspacePath.endsWith(worker.id)).toBe(true);

    const fetched = (await (await api(service, `/v1/projects/demo/workers/${worker.id}`)).json()) as Worker;
    expect(fetched).toEqual(worker);

    const list = (await (await api(service, '/v1/projects/demo/workers')).json()) as { items: Worker[] };
    expect(list.items.map((item) => item.id)).toEqual([worker.id]);

    const recorded = await events(service, 'demo');
    expect(recorded.map((event) => event.type)).toEqual(['project/created', 'worker/created']);

    const patched = await api(service, `/v1/projects/demo/workers/${worker.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ sessionPolicy: { perTask: true } }),
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as Worker).sessionPolicy).toEqual({ perTask: true });

    const invalid = await api(service, `/v1/projects/demo/workers/${worker.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ sessionPolicy: { perTask: 'yes' } }),
    });
    expect(invalid.status).toBe(400);
  });

  it('records session/task_switch without changing the worker', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const worker = await createWorker(service);
    const response = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/task-switch`, {
      method: 'POST',
      body: JSON.stringify({ from: 'chat:ch1', to: 'card:c1', taskKey: 'card:c1' }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()) as { ok: boolean }).toEqual({ ok: true });
    const recorded = await events(service, 'demo');
    expect(recorded.find((event) => event.type === 'session/task_switch')?.payload).toMatchObject({
      workerId: worker.id,
      from: 'chat:ch1',
      to: 'card:c1',
      taskKey: 'card:c1',
    });
    const failed = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/task-switch-failed`, {
      method: 'POST',
      body: JSON.stringify({ from: 'chat:ch1', to: 'card:c1', taskKey: 'card:c1', reason: 'sessions/end failed' }),
    });
    expect(failed.status, await failed.clone().text()).toBe(200);
    const allEvents = await events(service, 'demo');
    expect(allEvents.find((event) => event.type === 'session/task_switch_failed')?.payload).toMatchObject({
      workerId: worker.id,
      reason: 'sessions/end failed',
    });
  });

  it('rejects invalid workers and unknown fields', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);

    const missingName = await api(service, '/v1/projects/demo/workers', { method: 'POST', body: JSON.stringify({}) });
    expect(missingName.status).toBe(400);

    const badKind = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'A', kind: 'robot' }),
    });
    expect(badKind.status).toBe(400);

    const unknown = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'A', surprise: true }),
    });
    expect(unknown.status).toBe(400);

    const missingProject = await api(service, '/v1/projects/nope/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'A' }),
    });
    expect(missingProject.status).toBe(404);
  });

  it('updates identity/tools and emits worker/updated', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const worker = await createWorker(service);

    const updatedResponse = await api(service, `/v1/projects/demo/workers/${worker.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Renamed', model: 'deepseek-chat', tools: { bash: false } }),
    });
    expect(updatedResponse.status).toBe(200);
    const updated = (await updatedResponse.json()) as Worker;
    expect(updated.name).toBe('Renamed');
    expect(updated.model).toBe('deepseek-chat');
    expect(updated.tools).toEqual({ bash: false });
    expect(updated.statusVersion).toBe(1);

    const recorded = await events(service, 'demo');
    const updateEvent = recorded.find((event) => event.type === 'worker/updated');
    expect((updateEvent?.payload as { fields: string[] }).fields).toEqual(['name', 'model', 'tools']);
  });

  it('runs the 5-state machine through the HTTP status CAS endpoint', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const worker = await createWorker(service);

    const report = async (body: Record<string, unknown>): Promise<Response> =>
      api(service, `/v1/projects/demo/workers/${worker.id}/status`, { method: 'POST', body: JSON.stringify(body) });

    const running = (await (await report({ status: 'running', statusVersion: 1 })).json()) as WorkerStatusResponse;
    expect(running.changed).toBe(true);
    expect(running.worker.status).toBe('running');
    expect(running.worker.statusVersion).toBe(2);
    expect(running.worker.lastActivityAt).toMatch(/^\d{4}-/u);

    // 同状态幂等刷新：版本不变、changed=false。
    const idempotent = (await (await report({ status: 'running', statusVersion: 2 })).json()) as WorkerStatusResponse;
    expect(idempotent.changed).toBe(false);
    expect(idempotent.worker.statusVersion).toBe(2);

    const waiting = (
      await (
        await report({
          status: 'waiting',
          statusVersion: 2,
          waitReason: 'window',
          waitUntil: '2026-12-06T00:00:00.000Z',
        })
      ).json()
    ) as WorkerStatusResponse;
    expect(waiting.worker.status).toBe('waiting');
    expect(waiting.worker.waitReason).toBe('window');
    expect(waiting.worker.statusVersion).toBe(3);

    const attention = (
      await (await report({ status: 'attention', statusVersion: 3, attentionReason: 'timeout' })).json()
    ) as WorkerStatusResponse;
    expect(attention.worker.status).toBe('attention');
    expect(attention.worker.attentionReason).toBe('timeout');
    expect(attention.worker.waitReason).toBeNull();
    expect(attention.worker.statusVersion).toBe(4);

    // 乱序上报：settle 晚于新状态 → 409，状态不回退。
    const idle = (await (await report({ status: 'idle', statusVersion: 4 })).json()) as WorkerStatusResponse;
    expect(idle.worker.status).toBe('idle');
    expect(idle.worker.statusVersion).toBe(5);
    const late = await report({ status: 'attention', statusVersion: 4, attentionReason: 'timeout' });
    expect(late.status).toBe(409);
    const lateBody = (await late.json()) as { error: { code: string; details: { reason: string; currentStatus: string } } };
    expect(lateBody.error.code).toBe('conflict');
    expect(lateBody.error.details.reason).toBe('stale_status_version');
    expect(lateBody.error.details.currentStatus).toBe('idle');
    const afterLate = (await (await api(service, `/v1/projects/demo/workers/${worker.id}`)).json()) as Worker;
    expect(afterLate.status).toBe('idle');
    expect(afterLate.statusVersion).toBe(5);

    const eventTypes = (await events(service, 'demo')).map((event) => event.type);
    expect(eventTypes.filter((type) => type === 'worker/status')).toHaveLength(4);
  });

  it('rejects illegal transitions and missing reasons without touching the row', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const worker = await createWorker(service);

    const report = (body: Record<string, unknown>): Promise<Response> =>
      api(service, `/v1/projects/demo/workers/${worker.id}/status`, { method: 'POST', body: JSON.stringify(body) });

    const illegal = await report({ status: 'waiting', statusVersion: 1, waitReason: 'window' });
    expect(illegal.status).toBe(409);
    expect(((await illegal.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe(
      'invalid_transition',
    );

    const missing = await report({ status: 'running', statusVersion: 1, waitReason: 'window' });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe(
      'unexpected_reason',
    );

    const unchanged = (await (await api(service, `/v1/projects/demo/workers/${worker.id}`)).json()) as Worker;
    expect(unchanged.status).toBe('idle');
    expect(unchanged.statusVersion).toBe(1);
  });

  it('records sessions idempotently and isolates them per worker', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const first = await createWorker(service, 'demo', { name: 'First' });
    const second = await createWorker(service, 'demo', { name: 'Second' });

    const startSession = (workerId: string, sessionId: string): Promise<Response> =>
      api(service, `/v1/projects/demo/workers/${workerId}/sessions`, {
        method: 'POST',
        body: JSON.stringify({ sessionId, cwd: path.join(home, 'work') }),
      });

    const created = await startSession(first.id, 'sess-1');
    expect(created.status).toBe(201);
    const session = (await created.json()) as WorkerSession;
    expect(session.workerId).toBe(first.id);
    expect(session.endedAt).toBeNull();
    expect(path.isAbsolute(session.cwd)).toBe(true);

    const again = await startSession(first.id, 'sess-1');
    expect(again.status).toBe(201);
    expect(((await again.json()) as WorkerSession).startedAt).toBe(session.startedAt);

    const conflict = await startSession(second.id, 'sess-1');
    expect(conflict.status).toBe(409);

    const endedResponse = await api(service, `/v1/projects/demo/workers/${first.id}/sessions/sess-1/end`, {
      method: 'POST',
      body: JSON.stringify({ exitReason: 'turn_end' }),
    });
    expect(endedResponse.status).toBe(200);
    const ended = (await endedResponse.json()) as WorkerSession;
    expect(ended.endedAt).toMatch(/^\d{4}-/u);
    expect(ended.exitReason).toBe('turn_end');

    const list = (await (
      await api(service, `/v1/projects/demo/workers/${first.id}/sessions`)
    ).json()) as { items: WorkerSession[] };
    expect(list.items.map((item) => item.sessionId)).toEqual(['sess-1']);
    expect((await api(service, `/v1/projects/demo/workers/${second.id}/sessions`)).status).toBe(200);

    const eventTypes = (await events(service, 'demo')).map((event) => event.type);
    expect(eventTypes).toContain('worker_session/started');
    expect(eventTypes).toContain('worker_session/ended');
  });

  it('keeps workers isolated between projects', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service, 'alpha');
    await createProject(service, 'beta');
    const alphaWorker = await createWorker(service, 'alpha', { name: 'Alpha Worker' });

    expect((await api(service, `/v1/projects/beta/workers/${alphaWorker.id}`)).status).toBe(404);
    const betaList = (await (await api(service, '/v1/projects/beta/workers')).json()) as { items: Worker[] };
    expect(betaList.items).toEqual([]);

    const betaEvents = await events(service, 'beta');
    expect(betaEvents.map((event) => event.type)).toEqual(['project/created']);
  });

  it('refuses worker writes on archived projects but keeps reads', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const worker = await createWorker(service);
    await api(service, '/v1/projects/demo', { method: 'DELETE' });

    const create = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'Nope' }),
    });
    expect(create.status).toBe(409);
    expect(((await create.json()) as { error: { code: string } }).error.code).toBe('project_archived');

    expect((await api(service, `/v1/projects/demo/workers/${worker.id}`)).status).toBe(200);
  });
});
