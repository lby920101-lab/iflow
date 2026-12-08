import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Board, Card, Channel, Project, Worker } from '@iflow/shared';
import { assembleBootstrap, parseTaskKey } from '../src/domain/bootstrap.js';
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

interface BootstrapPayload {
  text: string;
  chars: number;
  estTokens: number;
  sections: { card: number; rework: number; wiki: number; channel: number; files: number };
  truncated: string[];
}

interface BootstrapFixture {
  service: StartedService;
  project: Project;
  worker: Worker;
  board: Board;
  card: Card;
}

async function bootstrapFixture(prefix: string): Promise<BootstrapFixture> {
  const service = await start(tempDir(prefix));
  const workspace = tempDir(`${prefix}ws-`);
  fs.writeFileSync(path.join(workspace, 'notes.md'), '# notes\n\nhello\n', 'utf8');
  const project = await json<Project>(
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'demo' }) }),
  );
  const worker = await json<Worker>(
    await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'dev', presetId: 'standard', workspacePath: workspace }),
    }),
  );
  const board = await json<Board>(
    await api(service, '/v1/projects/demo/boards', { method: 'POST', body: JSON.stringify({ name: '主看板' }) }),
  );
  const card = await json<Card>(
    await api(service, `/v1/projects/demo/boards/${board.id}/cards`, {
      method: 'POST',
      body: JSON.stringify({ title: '实现引导包', detail: '## 要做\n- 拼装引导包\n' }),
    }),
  );
  return { service, project, worker, board, card };
}

async function fetchBootstrap(
  fixture: BootstrapFixture,
  card: Card = fixture.card,
): Promise<BootstrapPayload> {
  return json<BootstrapPayload>(
    await api(
      fixture.service,
      `/v1/projects/demo/workers/${fixture.worker.id}/bootstrap?taskKey=${encodeURIComponent(`card:${card.id}`)}`,
    ),
  );
}
async function readCard(fixture: BootstrapFixture, cardId: string): Promise<Card> {
  return json<Card>(
    await api(fixture.service, `/v1/projects/demo/boards/${fixture.board.id}/cards/${cardId}`),
  );
}

async function submit(
  fixture: BootstrapFixture,
  card: Card,
  actor = 'author',
): Promise<Card> {
  return json<Card>(
    await api(fixture.service, `/v1/projects/demo/boards/${fixture.board.id}/cards/${card.id}/submit`, {
      method: 'POST',
      body: JSON.stringify({
        rev: card.rev,
        evidence: { files: ['notes.md'], verification: ['pnpm vitest run'], unverified: [] },
        actor,
      }),
    }),
  );
}

async function review(
  fixture: BootstrapFixture,
  card: Card,
  verdict: 'accepted' | 'rejected',
  note: string,
  evidenceRefs: string[] = [],
  actor = 'reviewer',
): Promise<Card> {
  return json<Card>(
    await api(fixture.service, `/v1/projects/demo/boards/${fixture.board.id}/cards/${card.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ rev: card.rev, verdict, note, evidenceRefs, actor }),
    }),
  );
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

  it('renders the last rejected review between card and wiki, and bumps attempt', async () => {
    const fixture = await bootstrapFixture('iflow-bootstrap-rework-');
    await json(
      await api(fixture.service, '/v1/projects/demo/wiki/pages', {
        method: 'POST',
        body: JSON.stringify({ title: 'WIKI_MARKER', bodyMd: '# WIKI_MARKER\n\n说明\n' }),
      }),
    );

    const firstSubmit = await submit(fixture, fixture.card);
    await review(fixture, firstSubmit, 'rejected', '缺边界用例', ['commit:abc123']);
    const first = await fetchBootstrap(fixture);

    expect(first.text).toContain('## 上次打回');
    expect(first.text).toContain('第 2 次尝试');
    expect(first.text).toContain('缺边界用例');
    expect(first.text).toContain('commit:abc123');
    expect(first.sections.rework).toBeGreaterThan(0);
    expect(first.sections.rework).toBeLessThanOrEqual(600);

    const cardAt = first.text.indexOf('## 当前任务卡');
    const reworkAt = first.text.indexOf('## 上次打回');
    const wikiAt = first.text.indexOf('## 项目 wiki 索引');
    expect(cardAt).toBeGreaterThanOrEqual(0);
    expect(reworkAt).toBeGreaterThan(cardAt);
    expect(wikiAt).toBeGreaterThan(reworkAt);

    const rejectedCard = await readCard(fixture, fixture.card.id);
    expect(rejectedCard.status).toBe('open');
    const secondSubmit = await submit(fixture, rejectedCard);
    await review(fixture, secondSubmit, 'rejected', '仍缺边界用例');
    const second = await fetchBootstrap(fixture);
    expect(second.text).toContain('第 3 次尝试');
  });

  it('omits the rework section without a rejected review (none / accepted)', async () => {
    const fixture = await bootstrapFixture('iflow-bootstrap-norework-');

    const none = await fetchBootstrap(fixture);
    expect(none.text).not.toContain('## 上次打回');
    expect(none.sections.rework).toBe(0);

    const submitted = await submit(fixture, fixture.card);
    const accepted = await review(fixture, submitted, 'accepted', '验收通过');
    expect(accepted.status).toBe('done');

    const afterAccept = await fetchBootstrap(fixture);
    expect(afterAccept.text).not.toContain('## 上次打回');
    expect(afterAccept.sections.rework).toBe(0);
  });

  it('caps the rework section at 600 chars while keeping the reason', async () => {
    const fixture = await bootstrapFixture('iflow-bootstrap-longrework-');
    const longNote = '边界用例缺失，需要补测试。'.repeat(80);

    const submitted = await submit(fixture, fixture.card);
    await review(fixture, submitted, 'rejected', longNote, ['commit:deadbeef']);
    const result = await fetchBootstrap(fixture);

    expect(result.text).toContain('## 上次打回');
    expect(result.text).toContain('原因：边界用例缺失');
    expect(result.sections.rework).toBeLessThanOrEqual(600);
    expect(result.chars).toBeLessThanOrEqual(6_000);
  });
});

describe('assembleBootstrap', () => {
  it('prunes files → channel → wiki → rework, never the card, and keeps render order', () => {
    const header = 'H'.repeat(80);
    const parts = {
      card: 'C'.repeat(100),
      rework: 'R'.repeat(100),
      wiki: 'W'.repeat(200),
      channel: 'N'.repeat(200),
      files: 'F'.repeat(200),
    };
    const cardHeaderRework = header.length + parts.card.length + parts.rework.length + 16;

    const kept = assembleBootstrap(header, parts, cardHeaderRework + 5);
    expect(kept.truncated).toEqual(['files', 'channel', 'wiki']);
    expect(kept.body).toContain(parts.card);
    expect(kept.body).toContain(parts.rework);
    expect(kept.sections.rework).toBe(parts.rework.length);

    const dropped = assembleBootstrap(header, parts, cardHeaderRework - 1);
    expect(dropped.truncated).toEqual(['files', 'channel', 'wiki', 'rework']);
    expect(dropped.body).toContain(parts.card);
    expect(dropped.body).not.toContain(parts.rework);
    expect(dropped.sections.rework).toBe(0);

    const all = assembleBootstrap(header, parts, 10_000);
    expect(all.truncated).toEqual([]);
    const positions = [parts.card, parts.rework, parts.wiki, parts.channel, parts.files].map((part) =>
      all.body.indexOf(part),
    );
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });
});
