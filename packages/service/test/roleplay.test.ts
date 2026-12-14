import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT_MIGRATIONS } from '../src/store/project.js';
import { runMigrations } from '../src/store/migrate.js';
import type { Project, Worker, WorkerOverview, WorkerTemplate } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const dirs: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

async function start(): Promise<StartedService> {
  const service = await startService({
    home: tempDir('iflow-roleplay-home-'),
    dshHome: tempDir('iflow-roleplay-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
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

async function createProject(service: StartedService, slug = 'demo'): Promise<Project> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, timezone: 'Asia/Shanghai' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

async function createTemplate(
  service: StartedService,
  body: Record<string, unknown>,
): Promise<WorkerTemplate> {
  const response = await api(service, '/v1/projects/demo/templates', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as WorkerTemplate;
}

async function createWorker(service: StartedService, body: Record<string, unknown>): Promise<Worker> {
  const response = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('roleplay config + migration (P16 A3a)', () => {
  it('migrates v16 rows to roleplay_json {} without losing data', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-roleplay-migrate-'));
    dirs.push(dir);
    const db = new DatabaseSync(path.join(dir, 'project.db'));
    try {
      expect(runMigrations(db, PROJECT_MIGRATIONS, 16)).toBe(16);
      db.prepare(
        `INSERT INTO worker (id, project_id, name, workspace_path, created_at)
         VALUES ('w-old', 'p1', '旧工人', '/tmp/w-old', '2026-01-01T00:00:00.000Z')`,
      ).run();
      db.prepare(
        `INSERT INTO worker_template (id, project_id, name, created_at)
         VALUES ('t-old', 'p1', '旧模板', '2026-01-01T00:00:00.000Z')`,
      ).run();

      expect(runMigrations(db, PROJECT_MIGRATIONS)).toBe(20);
      const workerColumns = db.prepare(`PRAGMA table_info(worker)`).all() as unknown as Array<{ name: string }>;
      const templateColumns = db.prepare(`PRAGMA table_info(worker_template)`).all() as unknown as Array<{ name: string }>;
      expect(workerColumns.map((column) => column.name)).toContain('roleplay_json');
      expect(templateColumns.map((column) => column.name)).toContain('roleplay_json');
      // P18 迁移（v20）：旧工人/模板补 skills_json = '[]'。
      expect(workerColumns.map((column) => column.name)).toContain('skills_json');
      expect(templateColumns.map((column) => column.name)).toContain('skills_json');
      expect(
        (db.prepare(`SELECT roleplay_json FROM worker WHERE id = 'w-old'`).get() as unknown as { roleplay_json: string })
          .roleplay_json,
      ).toBe('{}');
      expect(
        (
          db.prepare(`SELECT roleplay_json FROM worker_template WHERE id = 't-old'`).get() as unknown as {
            roleplay_json: string;
          }
        ).roleplay_json,
      ).toBe('{}');
      expect(
        (db.prepare(`SELECT skills_json FROM worker WHERE id = 'w-old'`).get() as unknown as { skills_json: string })
          .skills_json,
      ).toBe('[]');
      expect(
        (
          db.prepare(`SELECT skills_json FROM worker_template WHERE id = 't-old'`).get() as unknown as {
            skills_json: string;
          }
        ).skills_json,
      ).toBe('[]');
    } finally {
      db.close();
    }
  });

  it('inherits template roleplay, allows explicit override/patch, and exposes it in overview', async () => {
    const service = await start();
    await createProject(service);
    const template = await createTemplate(service, {
      name: 'roleplay-template',
      roleplay: { enabled: true, style: '海盗船长' },
    });
    expect(template.roleplay).toEqual({ enabled: true, style: '海盗船长' });

    const inherited = await createWorker(service, { name: '继承', templateId: template.id });
    expect(inherited.roleplay).toEqual({ enabled: true, style: '海盗船长' });

    const explicit = await createWorker(service, {
      name: '显式',
      roleplay: { enabled: true, style: '侦探' },
    });
    expect(explicit.roleplay).toEqual({ enabled: true, style: '侦探' });

    const fallback = await createWorker(service, { name: '默认' });
    expect(fallback.roleplay).toEqual({ enabled: false, style: null });

    const empty = await createWorker(service, { name: '空配置', roleplay: {} });
    expect(empty.roleplay).toEqual({ enabled: false, style: null });

    const patched = await api(service, `/v1/projects/demo/workers/${inherited.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ roleplay: { style: '骑士' } }),
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as Worker).roleplay).toEqual({ enabled: true, style: '骑士' });

    const disabled = await api(service, `/v1/projects/demo/workers/${inherited.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ roleplay: { enabled: false } }),
    });
    expect(((await disabled.json()) as Worker).roleplay).toEqual({ enabled: false, style: '骑士' });

    const overviewResponse = await api(service, `/v1/projects/demo/workers/${inherited.id}/overview`);
    expect(overviewResponse.status).toBe(200);
    expect(((await overviewResponse.json()) as WorkerOverview).roleplay).toEqual({ enabled: false, style: '骑士' });

    const list = (await (await api(service, '/v1/projects/demo/workers')).json()) as { items: Worker[] };
    expect(list.items.find((worker) => worker.id === inherited.id)?.roleplay).toEqual({
      enabled: false,
      style: '骑士',
    });
  });

  it('patches template roleplay and validates style length/unknown fields', async () => {
    const service = await start();
    await createProject(service);
    const template = await createTemplate(service, { name: 'tpl' });
    expect(template.roleplay).toEqual({ enabled: false, style: null });

    const patched = await api(service, `/v1/projects/demo/templates/${template.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ roleplay: { enabled: true, style: '医生' } }),
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as WorkerTemplate).roleplay).toEqual({ enabled: true, style: '医生' });

    const fromPatched = await createWorker(service, { name: '继承补丁', templateId: template.id });
    expect(fromPatched.roleplay).toEqual({ enabled: true, style: '医生' });

    const tooLong = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: '太长', roleplay: { enabled: true, style: 'x'.repeat(4_001) } }),
    });
    expect(tooLong.status).toBe(400);

    const unknown = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: '未知字段', roleplay: { enabled: true, style: 'x', extra: 1 } }),
    });
    expect(unknown.status).toBe(400);
  });
});
