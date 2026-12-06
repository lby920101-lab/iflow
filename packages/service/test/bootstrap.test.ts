import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Board, Card, Channel, Project, Worker } from '@iflow/shared';
import { parseTaskKey } from '../src/domain/bootstrap.js';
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

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close()));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('parseTaskKey', () => {
  it('maps card/chat keys and ignores everything else', () => {
    expect(parseTaskKey('card:c1')).toEqual({ cardId: 'c1' });
    expect(parseTaskKey('chat:ch1')).toEqual({ channelId: 'ch1' });
    expect(parseTaskKey('none')).toEqual({});
    expect(parseTaskKey(undefined)).toEqual({});
  });
});

describe('GET /workers/:id/bootstrap', () => {
  it('packages card + channel + files into a bounded packet', async () => {
    const service = await start(tempDir('iflow-bootstrap-'));
    const workspace = tempDir('iflow-bootstrap-ws-');
    fs.writeFileSync(path.join(workspace, 'notes.md'), '# notes\n\nhello\n', 'utf8');

    const project = await json<Project>(
      await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'demo' }) }),
    );
    expect(project.slug).toBe('demo');

    const worker = await json<Worker>(
      await api(service, '/v1/projects/demo/workers', {
        method: 'POST',
        body: JSON.stringify({ name: 'dev', presetId: 'standard', workspacePath: workspace }),
      }),
    );
    const channel = await json<Channel>(
      await api(service, '/v1/projects/demo/channels', {
        method: 'POST',
        body: JSON.stringify({ name: 'task', topic: '任务频道' }),
      }),
    );
    await api(service, `/v1/projects/demo/channels/${channel.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body: '第一条任务消息', sender: 'user', kind: 'user' }),
    });
    const board = await json<Board>(
      await api(service, '/v1/projects/demo/boards', { method: 'POST', body: JSON.stringify({ name: '主看板' }) }),
    );
    const card = await json<Card>(
      await api(service, `/v1/projects/demo/boards/${board.id}/cards`, {
        method: 'POST',
        body: JSON.stringify({ title: '实现引导包', detail: '## 要做\n- 拼装引导包\n' }),
      }),
    );

    const result = await json<{
      text: string;
      chars: number;
      estTokens: number;
      sections: { card: number; wiki: number; channel: number; files: number };
    }>(
      await api(
        service,
        `/v1/projects/demo/workers/${worker.id}/bootstrap?taskKey=${encodeURIComponent(`card:${card.id}`)}`,
      ),
    );

    expect(result.text).toContain('实现引导包');
    expect(result.text).toContain('notes.md');
    expect(result.chars).toBeLessThanOrEqual(6_000);
    expect(result.estTokens).toBeLessThanOrEqual(4_000);
    expect(result.sections.card).toBeGreaterThan(0);
    expect(result.sections.files).toBeGreaterThan(0);
  });

  it('skips (does not switch) when the card alone blows the budget', async () => {
    const service = await start(tempDir('iflow-bootstrap-big-'));
    await json<Project>(
      await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'demo' }) }),
    );
    const worker = await json<Worker>(
      await api(service, '/v1/projects/demo/workers', {
        method: 'POST',
        body: JSON.stringify({ name: 'dev', presetId: 'standard' }),
      }),
    );
    const board = await json<Board>(
      await api(service, '/v1/projects/demo/boards', { method: 'POST', body: JSON.stringify({ name: '主看板' }) }),
    );
    const card = await json<Card>(
      await api(service, `/v1/projects/demo/boards/${board.id}/cards`, {
        method: 'POST',
        body: JSON.stringify({ title: '超长卡', detail: 'x'.repeat(9_000) }),
      }),
    );

    const result = await json<{ skipped?: string }>(
      await api(
        service,
        `/v1/projects/demo/workers/${worker.id}/bootstrap?taskKey=${encodeURIComponent(`card:${card.id}`)}`,
      ),
    );
    expect(result.skipped).toBe('card_too_long');
  });
});
