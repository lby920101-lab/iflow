import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiTokenCreated, ExtChannel, Project, Worker } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

/**
 * P6 T6.5：诊断包导出。
 *
 * 快照断言：结构稳定；**零明文**（runtime token / API token / sha256 / 账户密码）。
 */

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-diagnostics-'));
  homes.push(home);
  return home;
}

async function start(): Promise<StartedService> {
  const service = await startService({
    home: tempHome(),
    token: 'local-token',
    printReady: false,
    logger: silentLogger,
    tick: { intervalMs: 60_000 },
  });
  running.push(service);
  return service;
}

function internal(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: 'Bearer local-token', 'content-type': 'application/json' },
  });
}

const PASSWORD = 'DIAG-UNIQUE-P@ssw0rd-9f2a';

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('diagnostics package (T6.5)', () => {
  it('exports a stable, fully redacted JSON document', async () => {
    const service = await start();
    const project = (await (
      await internal(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) })
    ).json()) as Project;
    const worker = (await (
      await internal(service, `/v1/projects/${project.slug}/workers`, {
        method: 'POST',
        body: JSON.stringify({ name: 'alice' }),
      })
    ).json()) as Worker;
    await internal(service, `/v1/projects/${project.slug}/accounts`, {
      method: 'POST',
      body: JSON.stringify({ name: 'acct', password: PASSWORD, note: '身份' }),
    });
    const token = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/tokens`, {
        method: 'POST',
        body: JSON.stringify({ name: 'diag', scopes: ['read', 'write'] }),
      })
    ).json()) as ApiTokenCreated;

    // 造一条写审计。
    const channel = (await (
      await fetch(`http://127.0.0.1:${service.port}/v1/ext/channels`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'diag-channel' }),
      })
    ).json()) as ExtChannel;
    expect(channel.name).toBe('diag-channel');

    const response = await internal(service, `/v1/projects/${project.slug}/admin/diagnostics`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const text = await response.text();
    const document = JSON.parse(text) as Record<string, unknown>;

    // 快照：顶层结构稳定（新增字段必须同步这里）。
    expect(Object.keys(document).sort()).toEqual(
      ['audit', 'cost', 'counts', 'dispatch', 'meta', 'metrics', 'project', 'service', 'tokens', 'workers'].sort(),
    );
    expect(document.cost).toMatchObject({ windowHours: 24, turns: 0, topTurns: [] });
    expect(document.meta).toMatchObject({ format: 'iflow-diagnostics', formatVersion: 1, redacted: true });
    expect(document.service).toMatchObject({ protocolVersion: 1 });
    expect(document.project).toMatchObject({ slug: 'demo', name: 'Demo' });
    expect((document.workers as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'alice', id: worker.id });
    expect((document.tokens as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: token.id,
      prefix: token.prefix,
      scopes: ['read', 'write'],
    });
    expect(JSON.stringify(document)).toContain('ext/request');

    // 零明文：本地 token / API token / sha256 / 账户密码 / 工作区路径。
    const forbidden = [
      'local-token',
      token.token,
      hashOf(token.token),
      PASSWORD,
      worker.workspacePath,
    ];
    for (const value of forbidden) {
      expect(text, `诊断包泄露: ${value}`).not.toContain(value);
    }
    expect(text).not.toMatch(/iflow_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}/u);
    expect(text).not.toMatch(/\b[0-9a-f]{64}\b/u);
    expect(JSON.stringify(document)).not.toContain('"hash"');
  });

  it('exports NDJSON where every line is an independently redacted JSON object', async () => {
    const service = await start();
    const project = (await (
      await internal(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) })
    ).json()) as Project;
    await internal(service, `/v1/projects/${project.slug}/workers`, {
      method: 'POST',
      body: JSON.stringify({ name: 'alice' }),
    });
    const token = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/tokens`, {
        method: 'POST',
        body: JSON.stringify({ name: 'diag', scopes: ['read'] }),
      })
    ).json()) as ApiTokenCreated;

    const response = await internal(service, `/v1/projects/${project.slug}/admin/diagnostics?format=ndjson`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const text = await response.text();
    const lines = text.split('\n').filter((line) => line.length > 0);
    expect(lines.length).toBe(10);
    const kinds: string[] = [];
    for (const line of lines) {
      const parsed = JSON.parse(line) as { kind: string; data: unknown };
      expect(typeof parsed.kind).toBe('string');
      kinds.push(parsed.kind);
      expect(line).not.toContain(token.token);
      expect(line).not.toMatch(/\b[0-9a-f]{64}\b/u);
    }
    expect(kinds).toEqual(['meta', 'service', 'project', 'workers', 'dispatch', 'tokens', 'audit', 'counts', 'cost', 'metrics']);
  });

  it('is local-channel only: an ext token gets 403', async () => {
    const service = await start();
    const project = (await (
      await internal(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) })
    ).json()) as Project;
    const token = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/tokens`, {
        method: 'POST',
        body: JSON.stringify({ name: 'reader', scopes: ['read', 'admin'] }),
      })
    ).json()) as ApiTokenCreated;
    const response = await fetch(
      `http://127.0.0.1:${service.port}/v1/projects/${project.slug}/admin/diagnostics`,
      { headers: { authorization: `Bearer ${token.token}` } },
    );
    expect(response.status).toBe(403);
  });
});

function hashOf(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
