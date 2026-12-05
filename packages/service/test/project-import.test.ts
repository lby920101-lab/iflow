import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Project } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const dirs: string[] = [];
const logger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function start(home: string): Promise<StartedService> {
  const service = await startService({ home, token: 'test-token', printReady: false, logger });
  running.push(service);
  return service;
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json' },
  });
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('项目目录约定（ADR-7：.iflow/）', () => {
  it('把库和清单放进 .iflow，不在仓库根留 iflow.db', async () => {
    const home = tempDir('iflow-p8-home-');
    const repo = tempDir('iflow-p8-repo-');
    const service = await start(home);

    const response = await api(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'self', name: 'iflow 自身', rootPath: repo }),
    });
    expect(response.status).toBe(201);
    const project = (await response.json()) as Project;

    expect(fs.existsSync(path.join(repo, '.iflow', 'data', 'iflow.db'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'iflow.db'))).toBe(false);
    expect(fs.readFileSync(path.join(repo, '.iflow', '.gitignore'), 'utf8')).toContain('*');
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, '.iflow', 'project.json'), 'utf8')) as Record<string, string>;
    expect(manifest).toMatchObject({ format: 'iflow-project', version: 1, id: project.id, slug: 'self' });
  });

  it('换一个 IFLOW_HOME 后能按清单导入，且不重建库', async () => {
    const homeA = tempDir('iflow-p8-a-');
    const repo = tempDir('iflow-p8-repo2-');
    const serviceA = await start(homeA);
    const created = (await (
      await api(serviceA, '/v1/projects', {
        method: 'POST',
        body: JSON.stringify({ slug: 'imported', name: 'Imported', rootPath: repo }),
      })
    ).json()) as Project;
    await serviceA.close();

    const dbFile = path.join(repo, '.iflow', 'data', 'iflow.db');
    const before = fs.statSync(dbFile).size;

    const homeB = tempDir('iflow-p8-b-');
    const serviceB = await start(homeB);
    const imported = await api(serviceB, '/v1/projects/import', {
      method: 'POST',
      body: JSON.stringify({ rootPath: repo }),
    });
    expect(imported.status).toBe(201);
    const project = (await imported.json()) as Project;
    expect(project.id).toBe(created.id);
    expect(project.slug).toBe('imported');
    expect(fs.existsSync(dbFile)).toBe(true);
    expect(fs.statSync(dbFile).size).toBeGreaterThan(0);
    expect(before).toBeGreaterThan(0);

    // 再导入一次：slug 已登记 → 409（不重复登记）。
    const again = await api(serviceB, '/v1/projects/import', {
      method: 'POST',
      body: JSON.stringify({ rootPath: repo }),
    });
    expect(again.status).toBe(409);
  });

  it('目录已有 iflow 数据时拒绝 create，缺清单时拒绝 import', async () => {
    const home = tempDir('iflow-p8-home3-');
    const repo = tempDir('iflow-p8-repo3-');
    const service = await start(home);
    await api(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'dup', name: 'Dup', rootPath: repo }),
    });

    const conflict = await api(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'dup2', name: 'Dup2', rootPath: repo }),
    });
    expect(conflict.status).toBe(409);
    const body = (await conflict.json()) as { error?: { details?: { hint?: string } } };
    expect(body.error?.details?.hint ?? '').toContain('import');

    const emptyRepo = tempDir('iflow-p8-empty-');
    const missing = await api(service, '/v1/projects/import', {
      method: 'POST',
      body: JSON.stringify({ rootPath: emptyRepo }),
    });
    expect(missing.status).toBe(400);
  });
});
