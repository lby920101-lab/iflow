import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Handoff, Worker, WorkerSession, WorkerTemplate } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-collab-'));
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

async function createWorker(service: StartedService, slug = 'demo', body: Record<string, unknown> = {}): Promise<Worker> {
  const response = await api(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify({ name: `W-${Math.random().toString(36).slice(2, 7)}`, ...body }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('worker templates (T2.8)', () => {
  it('CRUDs a template and creates a worker from it with listen policy', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);

    const createdResponse = await api(service, '/v1/projects/demo/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Researcher',
        persona: '查资料',
        presetId: 'standard',
        model: 'deepseek-flash',
        listenPolicy: { level: 'mention', keywords: ['研究'] },
        tools: { bash: false },
        defaultBudget: { totalCents: 500 },
      }),
    });
    expect(createdResponse.status).toBe(201);
    const template = (await createdResponse.json()) as WorkerTemplate;
    expect(template).toMatchObject({
      name: 'Researcher',
      presetId: 'standard',
      model: 'deepseek-flash',
      listenPolicy: { level: 'mention', keywords: ['研究'] },
      tools: { bash: false },
    });

    const listed = (await (await api(service, '/v1/projects/demo/templates')).json()) as { items: WorkerTemplate[] };
    expect(listed.items.map((item) => item.id)).toEqual([template.id]);

    const patched = (await (
      await api(service, `/v1/projects/demo/templates/${template.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Researcher 2', listenPolicy: { level: 'full' } }),
      })
    ).json()) as WorkerTemplate;
    expect(patched.name).toBe('Researcher 2');
    expect(patched.listenPolicy).toEqual({ level: 'full' });

    const workerResponse = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'From template', templateId: template.id }),
    });
    expect(workerResponse.status).toBe(201);
    const worker = (await workerResponse.json()) as Worker;
    expect(worker.presetId).toBe('standard');
    expect(worker.model).toBe('deepseek-flash');
    expect(worker.persona).toBe('查资料');
    expect(worker.listenPolicy).toEqual({ level: 'full' });
    expect(worker.tools).toEqual({ bash: false });

    // 显式字段覆盖模板。
    const override = await createWorker(service, 'demo', {
      name: 'Override',
      templateId: template.id,
      persona: '覆盖',
      model: 'deepseek-chat',
    });
    expect(override.persona).toBe('覆盖');
    expect(override.model).toBe('deepseek-chat');
    expect(override.presetId).toBe('standard');

    const deleted = await api(service, `/v1/projects/demo/templates/${template.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await api(service, `/v1/projects/demo/templates/${template.id}`)).status).toBe(404);
  });

  it('defaults the template listen policy to the conservative mention level', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const response = await api(service, '/v1/projects/demo/templates', {
      method: 'POST',
      body: JSON.stringify({ name: 'Default policy' }),
    });
    expect(response.status).toBe(201);
    expect(((await response.json()) as WorkerTemplate).listenPolicy).toEqual({ level: 'mention' });
  });

  it('carries kind and applies defaultBudget when hiring from a template', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const created = await api(service, '/v1/projects/demo/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'HR 模板',
        kind: 'hr',
        presetId: 'standard',
        model: 'deepseek-flash',
        defaultBudget: { totalCents: 500, perTaskCents: 100, period: 'week' },
      }),
    });
    expect(created.status).toBe(201);
    const template = (await created.json()) as WorkerTemplate;
    expect(template.kind).toBe('hr');

    const hired = await createWorker(service, 'demo', { name: 'HR', templateId: template.id });
    expect(hired.kind).toBe('hr');

    const budget = (await (
      await api(service, `/v1/projects/demo/workers/${hired.id}/budget`)
    ).json()) as { totalCents: number; perTaskCents: number; period: string };
    expect(budget).toMatchObject({ totalCents: 500, perTaskCents: 100, period: 'week' });
  });

  it('rejects unknown templates and invalid template fields', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    expect(
      (
        await api(service, '/v1/projects/demo/workers', {
          method: 'POST',
          body: JSON.stringify({ name: 'X', templateId: 'nope' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await api(service, '/v1/projects/demo/templates', {
          method: 'POST',
          body: JSON.stringify({ name: 'X', surprise: true }),
        })
      ).status,
    ).toBe(400);
  });
});

describe('handoff records (T2.7)', () => {
  async function setup(): Promise<{ service: StartedService; from: Worker; to: Worker }> {
    const service = await start(tempHome());
    await createProject(service);
    const from = await createWorker(service, 'demo', { name: 'From' });
    const to = await createWorker(service, 'demo', { name: 'To' });
    return { service, from, to };
  }

  function payload(from: Worker, to: Worker, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      fromWorkerId: from.id,
      toWorkerId: to.id,
      task: '把调研结论交给实现',
      contextRefs: ['event:42'],
      decisions: ['用方案 A'],
      openQuestions: ['是否需要迁移？'],
      artifacts: ['doc/design.md'],
      nextActions: ['实现 T1'],
      budgetSpentCents: 12,
      ...overrides,
    };
  }

  it('creates a fixed-field handoff and lists it by worker/time', async () => {
    const { service, from, to } = await setup();
    const response = await api(service, '/v1/projects/demo/handoffs', {
      method: 'POST',
      body: JSON.stringify(payload(from, to)),
    });
    expect(response.status).toBe(201);
    const handoff = (await response.json()) as Handoff;
    expect(handoff).toMatchObject({
      fromWorkerId: from.id,
      toWorkerId: to.id,
      task: '把调研结论交给实现',
      contextRefs: ['event:42'],
      decisions: ['用方案 A'],
      openQuestions: ['是否需要迁移？'],
      artifacts: ['doc/design.md'],
      nextActions: ['实现 T1'],
      budgetSpentCents: 12,
    });
    expect(handoff.createdAt).toMatch(/^\d{4}-/u);

    const all = (await (await api(service, '/v1/projects/demo/handoffs')).json()) as { items: Handoff[] };
    expect(all.items.map((item) => item.id)).toEqual([handoff.id]);
    const byWorker = (await (
      await api(service, `/v1/projects/demo/handoffs?workerId=${to.id}`)
    ).json()) as { items: Handoff[] };
    expect(byWorker.items).toHaveLength(1);
    const byFrom = (await (
      await api(service, `/v1/projects/demo/handoffs?fromWorkerId=${from.id}`)
    ).json()) as { items: Handoff[] };
    expect(byFrom.items).toHaveLength(1);
    const byTime = (await (
      await api(service, `/v1/projects/demo/handoffs?since=${encodeURIComponent('2000-01-01T00:00:00.000Z')}`)
    ).json()) as { items: Handoff[] };
    expect(byTime.items).toHaveLength(1);
    const future = (await (
      await api(service, `/v1/projects/demo/handoffs?since=${encodeURIComponent('2999-01-01T00:00:00.000Z')}`)
    ).json()) as { items: Handoff[] };
    expect(future.items).toHaveLength(0);

    expect((await api(service, `/v1/projects/demo/handoffs/${handoff.id}`)).status).toBe(200);
  });

  it('rejects missing fixed fields and unknown workers', async () => {
    const { service, from, to } = await setup();
    const missing = payload(from, to);
    delete missing.decisions;
    const response = await api(service, '/v1/projects/demo/handoffs', {
      method: 'POST',
      body: JSON.stringify(missing),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { details: Array<{ path: string }> } };
    expect(body.error.details.map((issue) => issue.path)).toContain('decisions');

    const unknownWorker = await api(service, '/v1/projects/demo/handoffs', {
      method: 'POST',
      body: JSON.stringify(payload(from, { ...to, id: 'missing' })),
    });
    expect(unknownWorker.status).toBe(404);
  });

  it('keeps handoffs isolated between projects', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service, 'alpha');
    await createProject(service, 'beta');
    const alphaFrom = await createWorker(service, 'alpha', { name: 'A1' });
    const alphaTo = await createWorker(service, 'alpha', { name: 'A2' });
    const betaFrom = await createWorker(service, 'beta', { name: 'B1' });
    const created = (await (
      await api(service, '/v1/projects/alpha/handoffs', {
        method: 'POST',
        body: JSON.stringify(payload(alphaFrom, alphaTo)),
      })
    ).json()) as Handoff;
    expect((await api(service, `/v1/projects/beta/handoffs/${created.id}`)).status).toBe(404);
    const betaList = (await (await api(service, '/v1/projects/beta/handoffs')).json()) as { items: Handoff[] };
    expect(betaList.items).toEqual([]);

    const crossProject = await api(service, '/v1/projects/beta/handoffs', {
      method: 'POST',
      body: JSON.stringify(payload(betaFrom, alphaTo)),
    });
    expect(crossProject.status).toBe(404);
  });
});

describe('session log reference (T2.5 index)', () => {
  it('stores the DSH log ref on the worker_session row', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const worker = await createWorker(service, 'demo');
    const response = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions`, {
      method: 'POST',
      body: JSON.stringify({
        sessionId: 'sess-log',
        cwd: path.join(home, 'work'),
        logRef: 'C:/Users/x/.dsh/sessions/--work--/sess-log',
      }),
    });
    expect(response.status).toBe(201);
    const session = (await response.json()) as WorkerSession;
    expect(session.lastLogRef).toBe('C:/Users/x/.dsh/sessions/--work--/sess-log');
    const list = (await (
      await api(service, `/v1/projects/demo/workers/${worker.id}/sessions`)
    ).json()) as { items: WorkerSession[] };
    expect(list.items[0]?.lastLogRef).toBe('C:/Users/x/.dsh/sessions/--work--/sess-log');
  });
});
