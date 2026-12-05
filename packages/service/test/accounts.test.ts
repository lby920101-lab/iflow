import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Account, Project, Worker } from '@iflow/shared';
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
    home: tempDir('iflow-account-'),
    dshHome: tempDir('iflow-account-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000 },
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

async function setup(service: StartedService): Promise<Project> {
  const project = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug: 'demo', name: 'demo', timezone: 'Asia/Shanghai' }),
  });
  expect(project.status).toBe(201);
  return (await project.json()) as Project;
}

async function createWorker(service: StartedService, body: Record<string, unknown> = {}): Promise<Worker> {
  const worker = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify({ name: 'W', ...body }),
  });
  expect(worker.status).toBe(201);
  return (await worker.json()) as Worker;
}

async function createAccount(service: StartedService, body: Record<string, unknown>): Promise<Account> {
  const response = await api(service, '/v1/projects/demo/accounts', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Account;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('accounts (T4.6)', () => {
  it('creates an account with a password file, never returns the secret, and locks ACL', async () => {
    const service = await start();
    const project = await setup(service);
    const password = 'T47-P@ssw0rd-UNIQUE-9f3a';
    const account = await createAccount(service, { name: 'alice', note: '身份', password });
    expect(account.hasPassword).toBe(true);
    expect(JSON.stringify(account)).not.toContain(password);
    expect(Object.keys(account).sort()).toEqual(['createdAt', 'hasPassword', 'id', 'name', 'note', 'updatedAt']);

    const file = path.join(project.rootPath, '.iflow', 'accounts', `${account.id}.secret`);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(password);
    if (process.platform === 'win32') {
      const acl = execFileSync('icacls', [file], { encoding: 'utf8', windowsHide: true });
      // /inheritance:r 之后不应再有继承 ACE（(I) 标记）。
      expect(acl).not.toContain('(I)');
      expect(acl.toUpperCase()).toContain((process.env.USERNAME ?? '').toUpperCase());
    } else {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }

    const list = await api(service, '/v1/projects/demo/accounts');
    const items = ((await list.json()) as { items: Account[] }).items;
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain(password);
  });

  it('allows a blank password file and binds it without affecting the worker', async () => {
    const service = await start();
    const project = await setup(service);
    const account = await createAccount(service, { name: 'blank', password: '' });
    expect(account.hasPassword).toBe(true);
    const file = path.join(project.rootPath, '.iflow', 'accounts', `${account.id}.secret`);
    expect(fs.statSync(file).size).toBe(0);

    // 建工人时绑定 + 账户 bind 接口两条路径都成立。
    const boundAtCreate = await createWorker(service, { name: 'W1', accountId: account.id });
    expect(boundAtCreate.accountId).toBe(account.id);
    const worker = await createWorker(service, { name: 'W2' });
    const bound = await api(service, `/v1/projects/demo/accounts/${account.id}/bind`, {
      method: 'POST',
      body: JSON.stringify({ workerId: worker.id }),
    });
    expect(bound.status).toBe(200);
    const fetched = await api(service, `/v1/projects/demo/workers/${worker.id}`);
    expect(((await fetched.json()) as Worker).accountId).toBe(account.id);

    // 工人仍可正常派工：绑定只是身份字段。
    const work = await api(service, '/v1/projects/demo/work', {
      method: 'POST',
      body: JSON.stringify({ workerId: worker.id, source: 'manual', dedupeKey: 'k1', payload: { text: 'hi' } }),
    });
    expect([200, 201]).toContain(work.status);
  });

  it('rejects unknown accounts on worker create/patch and keeps them project-scoped', async () => {
    const service = await start();
    await setup(service);
    const create = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'W', accountId: 'missing-account' }),
    });
    expect(create.status).toBe(404);

    const worker = await createWorker(service);
    const patch = await api(service, `/v1/projects/demo/workers/${worker.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ accountId: 'missing-account' }),
    });
    expect(patch.status).toBe(404);
  });

  it('clears/removes the password file and refuses to delete a bound account', async () => {
    const service = await start();
    const project = await setup(service);
    const account = await createAccount(service, { name: 'bob', password: 'secret' });
    const file = path.join(project.rootPath, '.iflow', 'accounts', `${account.id}.secret`);
    const worker = await createWorker(service, { accountId: account.id });

    const delBound = await api(service, `/v1/projects/demo/accounts/${account.id}`, { method: 'DELETE' });
    expect(delBound.status).toBe(409);

    const cleared = await api(service, `/v1/projects/demo/accounts/${account.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ password: null }),
    });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as Account).hasPassword).toBe(false);
    expect(fs.existsSync(file)).toBe(false);

    const unbound = await api(service, `/v1/projects/demo/workers/${worker.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ accountId: null }),
    });
    expect(unbound.status).toBe(200);

    const deleted = await api(service, `/v1/projects/demo/accounts/${account.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
  });
});
