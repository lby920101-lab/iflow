import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

/**
 * T1.9 隔离测试。
 *
 * 说明：本地单用户只发一个 runtime token，token 本身不区分项目（overall.md §3.2）；
 * 「项目间不互通」由「一项目一库 + 所有读写经 slug/项目库」保证。这里验证：
 * 1) API 只能按 slug 访问；未知/穿越 slug 一律 404；
 * 2) 两个项目的库文件/目录互不重叠，事件流互不串；
 * 3) 归档只影响可见性，历史事件仍可读。
 */

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-isolation-'));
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

async function events(service: StartedService, slug: string, since = 0): Promise<Array<Record<string, unknown>>> {
  const response = await api(service, `/v1/projects/${slug}/events?since=${since}&once=1`);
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

describe('project isolation', () => {
  it('keeps project directories and databases disjoint', async () => {
    const service = await start(tempHome());
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'alpha', name: 'Alpha' }) });
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'beta', name: 'Beta' }) });
    const list = (await (await api(service, '/v1/projects')).json()) as {
      items: Array<{ slug: string; rootPath: string }>;
    };
    const alpha = list.items.find((item) => item.slug === 'alpha');
    const beta = list.items.find((item) => item.slug === 'beta');
    expect(alpha?.rootPath).toBeDefined();
    expect(beta?.rootPath).toBeDefined();
    const alphaRoot = path.resolve(String(alpha?.rootPath));
    const betaRoot = path.resolve(String(beta?.rootPath));
    expect(alphaRoot).not.toBe(betaRoot);
    expect(path.relative(alphaRoot, betaRoot)).toMatch(/^\.\.[\\/]/u);
    expect(fs.existsSync(path.join(alphaRoot, '.iflow', 'data', 'iflow.db'))).toBe(true);
    expect(fs.existsSync(path.join(betaRoot, '.iflow', 'data', 'iflow.db'))).toBe(true);
  });

  it('never leaks one project events into another stream', async () => {
    const service = await start(tempHome());
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'alpha', name: 'Alpha' }) });
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'beta', name: 'Beta' }) });
    await api(service, '/v1/projects/alpha', { method: 'PATCH', body: JSON.stringify({ name: 'Alpha 2' }) });

    const alphaEvents = await events(service, 'alpha');
    const betaEvents = await events(service, 'beta');
    expect(alphaEvents.map((event) => event.type)).toEqual(['project/created', 'project/updated']);
    expect(betaEvents.map((event) => event.type)).toEqual(['project/created']);
  });

  it('rejects unknown and traversal slugs without touching other projects', async () => {
    const service = await start(tempHome());
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'alpha', name: 'Alpha' }) });

    expect((await api(service, '/v1/projects/unknown')).status).toBe(404);
    expect((await api(service, '/v1/projects/..%2Fbeta')).status).toBe(404);
    expect((await api(service, '/v1/projects/..%2F..%2Falpha')).status).toBe(404);
    expect((await api(service, '/v1/projects/alpha')).status).toBe(200);
  });

  it('archives without destroying history and refuses slug reuse', async () => {
    const service = await start(tempHome());
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'alpha', name: 'Alpha' }) });
    await api(service, '/v1/projects/alpha', { method: 'DELETE' });

    expect(((await (await api(service, '/v1/projects')).json()) as { items: unknown[] }).items).toHaveLength(0);
    const archivedEvents = await events(service, 'alpha');
    expect(archivedEvents.map((event) => event.type)).toEqual(['project/created', 'project/archived']);

    const recreate = await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'alpha', name: 'Again' }) });
    expect(recreate.status).toBe(409);
  });

  it('accepts an explicit rootPath and still isolates it from IFLOW_HOME', async () => {
    const home = tempHome();
    const service = await start(home);
    const customRoot = path.join(home, 'custom-root');
    const created = await api(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'custom', name: 'Custom', rootPath: customRoot }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { rootPath: string };
    expect(path.resolve(body.rootPath)).toBe(path.resolve(customRoot));
    expect(fs.existsSync(path.join(customRoot, '.iflow', 'data', 'iflow.db'))).toBe(true);
  });
});
