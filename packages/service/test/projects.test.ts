import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';
import { openProjectStore } from '../src/store/project.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-projects-'));
  homes.push(home);
  return home;
}

async function start(home: string, token = 'test-token'): Promise<StartedService> {
  const service = await startService({ home, token, printReady: false, logger: silentLogger });
  running.push(service);
  return service;
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('project control plane', () => {
  it('creates a project with its own database and directory', async () => {
    const home = tempHome();
    const service = await start(home);
    const response = await api(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'demo', name: 'Demo' }),
    });
    expect(response.status).toBe(201);
    const project = (await response.json()) as Record<string, unknown>;
    expect(project.slug).toBe('demo');
    expect(project.maxConcurrentWorkers).toBe(4);
    expect(project.timezone).toBe('Asia/Shanghai');
    expect(project.archivedAt).toBeNull();
    expect(response.headers.get('location')).toBe('/v1/projects/demo');

    const rootPath = String(project.rootPath);
    expect(fs.existsSync(rootPath)).toBe(true);
    expect(fs.existsSync(path.join(rootPath, '.iflow', 'data', 'iflow.db'))).toBe(true);

    const viaList = (await (await api(service, '/v1/projects')).json()) as { items: Array<{ slug: string }> };
    expect(viaList.items.map((item) => item.slug)).toEqual(['demo']);
  });

  it('rejects duplicate slugs, invalid slugs and unknown fields', async () => {
    const home = tempHome();
    const service = await start(home);
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });

    const duplicate = await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Other' }) });
    expect(duplicate.status).toBe(409);
    const duplicateBody = (await duplicate.json()) as { error: { code: string } };
    expect(duplicateBody.error.code).toBe('conflict');

    const invalid = await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'Bad Slug', name: 'x' }) });
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { error: { code: string; details: Array<{ path: string }> } };
    expect(invalidBody.error.code).toBe('validation_failed');
    expect(invalidBody.error.details.map((item) => item.path)).toContain('slug');

    const unknownField = await api(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'ok', name: 'x', surprise: true }),
    });
    expect(unknownField.status).toBe(400);

    const toSlug = await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'x', name: 'too short' }) });
    expect(toSlug.status).toBe(400);
  });

  it('updates, archives and restores visibility semantics', async () => {
    const home = tempHome();
    const service = await start(home);
    await api(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'demo', name: 'Demo', maxConcurrentWorkers: 6 }),
    });

    const patched = await api(service, '/v1/projects/demo', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Renamed', maxConcurrentWorkers: 8, timezone: 'Europe/Berlin' }),
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as { name: string; maxConcurrentWorkers: number; timezone: string };
    expect(patchedBody.name).toBe('Renamed');
    expect(patchedBody.maxConcurrentWorkers).toBe(8);
    expect(patchedBody.timezone).toBe('Europe/Berlin');

    const invalidZone = await api(service, '/v1/projects/demo', {
      method: 'PATCH',
      body: JSON.stringify({ timezone: 'Mars/Olympus' }),
    });
    expect(invalidZone.status).toBe(400);

    const archived = await api(service, '/v1/projects/demo', { method: 'DELETE' });
    expect(archived.status).toBe(200);
    const archivedBody = (await archived.json()) as { archivedAt: string | null };
    expect(archivedBody.archivedAt).toMatch(/^\d{4}-/u);

    const visible = (await (await api(service, '/v1/projects')).json()) as { items: unknown[] };
    expect(visible.items).toHaveLength(0);
    const all = (await (await api(service, '/v1/projects?includeArchived=1')).json()) as { items: unknown[] };
    expect(all.items).toHaveLength(1);

    const restored = await api(service, '/v1/projects/demo', {
      method: 'PATCH',
      body: JSON.stringify({ archived: false }),
    });
    expect(((await restored.json()) as { archivedAt: string | null }).archivedAt).toBeNull();
  });

  it('maps unknown projects, wrong methods and unknown endpoints', async () => {
    const home = tempHome();
    const service = await start(home);
    const missing = await api(service, '/v1/projects/nope');
    expect(missing.status).toBe(404);
    const wrongMethod = await api(service, '/v1/projects/anything', { method: 'PUT' });
    expect(wrongMethod.status).toBe(405);
    const unknown = await api(service, '/v1/nope');
    expect(unknown.status).toBe(404);
    const unauthenticated = await fetch(`http://127.0.0.1:${service.port}/v1/projects`);
    expect(unauthenticated.status).toBe(401);
  });

  it('keeps projects isolated and survives a restart', async () => {
    const home = tempHome();
    const service = await start(home);
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'alpha', name: 'Alpha' }) });
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'beta', name: 'Beta' }) });
    const list = (await (await api(service, '/v1/projects')).json()) as {
      items: Array<{ slug: string; rootPath: string; id: string }>;
    };
    const alpha = list.items.find((item) => item.slug === 'alpha');
    const beta = list.items.find((item) => item.slug === 'beta');
    expect(alpha?.rootPath).not.toBe(beta?.rootPath);

    // 每个项目库各自独立：beta 只有自己的 project/created，看不到 alpha 的事件。
    const alphaStore = openProjectStore(path.join(String(alpha?.rootPath), '.iflow', 'data', 'iflow.db'), String(alpha?.id));
    alphaStore.appendEvent('project/created', { slug: 'alpha' });
    const betaStore = openProjectStore(path.join(String(beta?.rootPath), '.iflow', 'data', 'iflow.db'), String(beta?.id));
    const betaEvents = betaStore.listEvents(0, 10);
    expect(betaEvents).toHaveLength(1);
    expect(betaEvents[0]?.type).toBe('project/created');
    expect((betaEvents[0]?.payload as Record<string, unknown>).slug).toBe('beta');
    alphaStore.close();
    betaStore.close();

    // 重启后控制面数据仍在，schema 不重复迁移。
    await service.close();
    running.length = 0;
    const restarted = await start(home);
    const after = (await (await api(restarted, '/v1/projects')).json()) as { items: Array<{ slug: string }> };
    expect(after.items.map((item) => item.slug).sort()).toEqual(['alpha', 'beta']);
  });
});
