import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ApiTokenCreated,
  ApiTokenSummary,
  ExtBoard,
  ExtBoardDetail,
  ExtBudget,
  ExtCard,
  ExtChannel,
  ExtList,
  ExtMessage,
  ExtWhoAmI,
  ExtWikiPage,
  ExtWikiPageDetail,
  Project,
  Worker,
} from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

/**
 * P6 T6.1/T6.2/T6.7：token 生命周期、scope、提权防护、跨项目隔离、单 token 限流。
 */

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-ext-'));
  homes.push(home);
  return home;
}

interface StartOptions {
  extLimit?: { limit?: number; windowMs?: number };
}

async function start(options: StartOptions = {}): Promise<StartedService> {
  const service = await startService({
    home: tempHome(),
    token: 'local-token',
    printReady: false,
    logger: silentLogger,
    tick: { intervalMs: 60_000 },
    ...(options.extLimit === undefined ? {} : { rateLimit: { ext: options.extLimit } }),
  });
  running.push(service);
  return service;
}

function internal(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: {
      authorization: `Bearer ${service.token}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

function ext(service: StartedService, token: string, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

async function createProject(service: StartedService, slug = 'demo'): Promise<Project> {
  const response = await internal(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug.toUpperCase() }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

async function createWorker(service: StartedService, slug = 'demo', name = 'worker'): Promise<Worker> {
  const response = await internal(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function createToken(
  service: StartedService,
  slug: string,
  scopes: Array<'read' | 'write' | 'admin'>,
  name = 'third-party',
): Promise<ApiTokenCreated> {
  const response = await internal(service, `/v1/projects/${slug}/admin/tokens`, {
    method: 'POST',
    body: JSON.stringify({ name, scopes }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as ApiTokenCreated;
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('api token model (T6.1)', () => {
  it('issues iflow_<prefix>_<secret>, stores only sha256, lists only the prefix', async () => {
    const service = await start();
    const project = await createProject(service);
    const created = await createToken(service, project.slug, ['read', 'write']);

    expect(created.token).toMatch(/^iflow_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/u);
    expect(created.prefix).toMatch(/^[0-9a-f]{8}$/u);
    expect(created.createdAt).toBeTruthy();
    expect(created.revokedAt).toBeNull();

    // 列表只回前缀：没有明文、没有哈希。
    const list = (await (await internal(service, `/v1/projects/${project.slug}/admin/tokens`)).json()) as {
      items: ApiTokenSummary[];
    };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: created.id, name: 'third-party', prefix: created.prefix });
    const listText = JSON.stringify(list);
    expect(listText).not.toContain(created.token);
    expect(listText).not.toContain(hashOf(created.token));

    // 库里只有 sha256；明文不落库。
    const db = new DatabaseSync(path.join(project.rootPath, '.iflow', 'data', 'iflow.db'));
    try {
      const row = db.prepare(`SELECT hash, prefix, scopes_json FROM api_token WHERE id = ?`).get(created.id) as
        | { hash: string; prefix: string; scopes_json: string }
        | undefined;
      expect(row?.hash).toBe(hashOf(created.token));
      expect(row?.prefix).toBe(created.prefix);
      expect(JSON.parse(row?.scopes_json ?? '[]')).toEqual(['read', 'write']);
      expect(JSON.stringify(row)).not.toContain(created.token);
    } finally {
      db.close();
    }

    // 没有任何响应/事件泄露 token。
    const audit = await (await internal(service, `/v1/projects/${project.slug}/admin/audit`)).text();
    expect(audit).toContain('admin/token_created');
    expect(audit).not.toContain(created.token);
    expect(audit).not.toContain(hashOf(created.token));
  });

  it('binds the token to its project and reports scopes via whoami', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read']);

    const response = await ext(service, token.token, '/v1/ext/whoami');
    expect(response.status).toBe(200);
    const body = (await response.json()) as ExtWhoAmI;
    expect(body.tokenId).toBe(token.id);
    expect(body.tokenPrefix).toBe(`iflow_${token.prefix}`);
    expect(body.scopes).toEqual(['read']);
    expect(body.project).toEqual({ slug: project.slug, name: project.name });
  });

  it('rejects unknown tokens and local tokens on the ext namespace', async () => {
    const service = await start();
    const project = await createProject(service);
    await createToken(service, project.slug, ['read']);

    expect((await ext(service, 'iflow_deadbeef_' + 'a'.repeat(43), '/v1/ext/whoami')).status).toBe(401);
    expect((await ext(service, 'not-a-token', '/v1/ext/whoami')).status).toBe(401);
    // 本地 token 不用于对外通道（对外只认真实 ext token）。
    expect((await internal(service, '/v1/ext/whoami')).status).toBe(403);
  });
});

describe('ext read/write projection (T6.2)', () => {
  it('lets a third-party token create a channel, send a message and read the budget', async () => {
    const service = await start();
    const project = await createProject(service);
    await createWorker(service, project.slug, 'alice');
    const token = await createToken(service, project.slug, ['read', 'write']);

    const createdChannel = await ext(service, token.token, '/v1/ext/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'deploy', topic: '发布' }),
    });
    expect(createdChannel.status).toBe(201);
    const channel = (await createdChannel.json()) as ExtChannel;
    expect(channel).toMatchObject({ name: 'deploy', status: 'active', msgCount: 0, createdBy: 'user' });
    expect(createdChannel.headers.get('location')).toContain(`/v1/ext/channels/${channel.id}`);

    const sent = await ext(service, token.token, `/v1/ext/channels/${channel.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body: '构建完成' }),
    });
    expect(sent.status).toBe(201);
    const message = (await sent.json()) as { message: ExtMessage; deliveredTo: string[] };
    expect(message.message).toMatchObject({ channelId: channel.id, seq: 1, sender: 'user', body: '构建完成' });
    expect(message.deliveredTo).toEqual([]);

    const channels = (await (await ext(service, token.token, '/v1/ext/channels')).json()) as ExtList<ExtChannel>;
    expect(channels.items.map((item) => item.id)).toContain(channel.id);

    const messages = (await (
      await ext(service, token.token, `/v1/ext/channels/${channel.id}/messages`)
    ).json()) as ExtList<ExtMessage> & { mode: string };
    expect(messages.items[0]?.body).toBe('构建完成');
    expect(messages.mode).toBe('none');

    const budgets = (await (await ext(service, token.token, '/v1/ext/budgets')).json()) as ExtList<ExtBudget>;
    expect(budgets.items).toHaveLength(1);
    expect(budgets.items[0]).toMatchObject({ workerId: budgets.items[0]?.workerId, spentCents: 0, currency: 'CNY' });

    const workers = (await (await ext(service, token.token, '/v1/ext/workers')).json()) as ExtList<
      Worker & { workspacePath?: string }
    >;
    expect(workers.items).toHaveLength(1);
    // 最小投影：不能泄露本机工作区路径 / 工具策略。
    expect(workers.items[0]).not.toHaveProperty('workspacePath');
    expect(workers.items[0]).not.toHaveProperty('tools');
    expect(workers.items[0]).not.toHaveProperty('params');
  });

  it('allows admin scope to adjust a budget, and denies it to write scope', async () => {
    const service = await start();
    const project = await createProject(service);
    const worker = await createWorker(service, project.slug);
    const writer = await createToken(service, project.slug, ['read', 'write'], 'writer');
    const admin = await createToken(service, project.slug, ['read', 'write', 'admin'], 'admin');

    const denied = await ext(service, writer.token, `/v1/ext/workers/${worker.id}/budget`, {
      method: 'PATCH',
      body: JSON.stringify({ totalCents: 500 }),
    });
    expect(denied.status).toBe(403);

    const adjusted = await ext(service, admin.token, `/v1/ext/workers/${worker.id}/budget`, {
      method: 'PATCH',
      body: JSON.stringify({ totalCents: 500, perTaskCents: 100 }),
    });
    expect(adjusted.status).toBe(200);
    const budget = (await adjusted.json()) as ExtBudget;
    expect(budget).toMatchObject({ totalCents: 500, perTaskCents: 100, remainingCents: 500 });
  });
});

describe('privilege escalation guards (T6.7)', () => {
  it('makes every internal endpoint 403 for a valid ext token and audits it', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read', 'write', 'admin']);

    const paths: Array<[string, string]> = [
      ['GET', '/v1/projects'],
      ['GET', `/v1/projects/${project.slug}`],
      ['GET', `/v1/projects/${project.slug}/admin/workers`],
      ['GET', `/v1/projects/${project.slug}/admin/audit`],
      ['GET', `/v1/projects/${project.slug}/events`],
      ['GET', '/v1/health'],
      ['POST', '/v1/shutdown'],
      ['GET', '/ui'],
    ];
    for (const [method, pathname] of paths) {
      const response = await ext(service, token.token, pathname, { method });
      expect(response.status, `${method} ${pathname}`).toBe(403);
    }

    // token 管理是本地通道专属：ext token 连创建/轮换都到不了。
    const create = await ext(service, token.token, `/v1/projects/${project.slug}/admin/tokens`, {
      method: 'POST',
      body: JSON.stringify({ name: 'evil', scopes: ['admin'] }),
    });
    expect(create.status).toBe(403);
    const rotate = await ext(service, token.token, `/v1/projects/${project.slug}/admin/tokens/${token.id}/revoke`, {
      method: 'POST',
    });
    expect(rotate.status).toBe(403);

    const audit = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/audit?type=ext/auth_failed`)
    ).json()) as { items: Array<{ type: string; payload: Record<string, unknown> }> };
    const reasons = audit.items.map((item) => item.payload.reason);
    expect(reasons).toContain('internal_path_forbidden');
    expect(audit.items.every((item) => item.type === 'ext/auth_failed')).toBe(true);
    const text = JSON.stringify(audit);
    expect(text).not.toContain(token.token);
  });

  it('denies write routes to a read token and records the denial', async () => {
    const service = await start();
    const project = await createProject(service);
    const readToken = await createToken(service, project.slug, ['read'], 'reader');

    const response = await ext(service, readToken.token, '/v1/ext/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'nope' }),
    });
    expect(response.status).toBe(403);

    const audit = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/audit?type=ext/*`)
    ).json()) as { items: Array<{ type: string; payload: Record<string, unknown> }> };
    expect(audit.items.some((item) => item.payload.reason === 'scope_denied')).toBe(true);
  });

  it('rejects a revoked token with 401 and keeps an audit trail', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read']);

    expect((await ext(service, token.token, '/v1/ext/whoami')).status).toBe(200);
    const revoked = await internal(service, `/v1/projects/${project.slug}/admin/tokens/${token.id}/revoke`, {
      method: 'POST',
    });
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as ApiTokenSummary).revokedAt).not.toBeNull();

    expect((await ext(service, token.token, '/v1/ext/whoami')).status).toBe(401);

    const audit = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/audit?type=ext/auth_failed`)
    ).json()) as { items: Array<{ payload: Record<string, unknown> }> };
    expect(audit.items.some((item) => item.payload.reason === 'revoked_token')).toBe(true);
  });

  it('never crosses project boundaries, even with a valid token', async () => {
    const service = await start();
    const alpha = await createProject(service, 'alpha');
    const beta = await createProject(service, 'beta');
    const token = await createToken(service, alpha.slug, ['read', 'write']);

    const betaChannel = await internal(service, `/v1/projects/${beta.slug}/channels`, {
      method: 'POST',
      body: JSON.stringify({ name: 'beta-only' }),
    });
    const betaBody = (await betaChannel.json()) as ExtChannel;

    const list = (await (await ext(service, token.token, '/v1/ext/channels')).json()) as ExtList<ExtChannel>;
    expect(list.items.map((item) => item.id)).not.toContain(betaBody.id);
    expect((await ext(service, token.token, `/v1/ext/channels/${betaBody.id}`)).status).toBe(404);
    expect((await ext(service, token.token, '/v1/ext/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'alpha-only' }),
    })).status).toBe(201);

    const alphaChannels = (await (await internal(service, `/v1/projects/${alpha.slug}/channels`)).json()) as {
      items: Array<{ name: string }>;
    };
    expect(alphaChannels.items.map((item) => item.name)).toContain('alpha-only');
    expect(alphaChannels.items.map((item) => item.name)).not.toContain('beta-only');
  });

  it('projects boards, cards and wiki reads; a write scope can move a card', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read', 'write']);

    const board = (await (
      await internal(service, `/v1/projects/${project.slug}/boards`, {
        method: 'POST',
        body: JSON.stringify({ name: 'delivery' }),
      })
    ).json()) as { id: string };
    const columns = (await (
      await internal(service, `/v1/projects/${project.slug}/boards/${board.id}/columns`)
    ).json()) as { items: Array<{ id: string; name: string }> };
    expect(columns.items.length).toBeGreaterThanOrEqual(2);

    const card = (await (
      await internal(service, `/v1/projects/${project.slug}/boards/${board.id}/cards`, {
        method: 'POST',
        body: JSON.stringify({ title: '发布检查', detail: 'checklist' }),
      })
    ).json()) as { id: string; rev: number; columnId: string };

    const boards = (await (await ext(service, token.token, '/v1/ext/boards')).json()) as ExtList<ExtBoard>;
    expect(boards.items.map((item) => item.id)).toContain(board.id);

    const detail = (await (
      await ext(service, token.token, `/v1/ext/boards/${board.id}`)
    ).json()) as ExtBoardDetail;
    expect(detail.board.name).toBe('delivery');
    expect(detail.columns).toHaveLength(columns.items.length);
    expect(detail.cards[0]?.title).toBe('发布检查');

    const cards = (await (
      await ext(service, token.token, `/v1/ext/boards/${board.id}/cards`)
    ).json()) as ExtList<ExtCard>;
    expect(cards.items.map((item) => item.id)).toEqual([card.id]);

    const moved = await ext(service, token.token, `/v1/ext/boards/${board.id}/cards/${card.id}/move`, {
      method: 'POST',
      body: JSON.stringify({ rev: card.rev, columnId: columns.items[1]?.id }),
    });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as ExtCard).columnId).toBe(columns.items[1]?.id);

    const page = (await (
      await internal(service, `/v1/projects/${project.slug}/wiki/pages`, {
        method: 'POST',
        body: JSON.stringify({ title: 'Runbook', bodyMd: 'deploy steps and rollback' }),
      })
    ).json()) as { page: { id: string } };
    const pages = (await (await ext(service, token.token, '/v1/ext/wiki/pages')).json()) as ExtList<ExtWikiPage>;
    expect(pages.items.map((item) => item.id)).toContain(page.page.id);
    const wikiDetail = (await (
      await ext(service, token.token, `/v1/ext/wiki/pages/${page.page.id}`)
    ).json()) as ExtWikiPageDetail;
    expect(wikiDetail.revision.bodyMd).toContain('rollback');
    const wikiSearch = (await (
      await ext(service, token.token, '/v1/ext/wiki/search?q=rollback')
    ).json()) as { items: Array<{ page: ExtWikiPage; snippet: string }>; mode: string };
    expect(wikiSearch.items.length).toBeGreaterThanOrEqual(1);
    expect(wikiSearch.mode).not.toBe('none');

    // 消息检索：q 命中时返回 {message, snippet}。
    const channel = (await (
      await ext(service, token.token, '/v1/ext/channels', {
        method: 'POST',
        body: JSON.stringify({ name: 'ops' }),
      })
    ).json()) as ExtChannel;
    await ext(service, token.token, `/v1/ext/channels/${channel.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body: '发布完成，等待验收' }),
    });
    const found = (await (
      await ext(service, token.token, `/v1/ext/channels/${channel.id}/messages?q=验收`)
    ).json()) as { items: Array<{ message: ExtMessage; snippet: string }>; mode: string };
    expect(found.items[0]?.message.body).toContain('验收');
    expect(found.mode).not.toBe('none');
  });

  it('filters the audit trail by type and time without flooding it on GET', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read', 'write']);

    // 只读请求不产生 ext/request 审计（只计数聚合）。
    expect((await ext(service, token.token, '/v1/ext/whoami')).status).toBe(200);
    const beforeWrite = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/audit?type=ext/request`)
    ).json()) as { items: unknown[] };
    expect(beforeWrite.items).toHaveLength(0);

    expect((await ext(service, token.token, '/v1/ext/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'audited' }),
    })).status).toBe(201);

    const writes = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/audit?type=ext/request`)
    ).json()) as { items: Array<{ type: string; payload: Record<string, unknown> }> };
    expect(writes.items).toHaveLength(1);
    expect(writes.items[0]?.payload).toMatchObject({ method: 'POST', operationId: 'createChannel', status: 201 });

    const adminEvents = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/audit?type=admin/*`)
    ).json()) as { items: Array<{ type: string }> };
    expect(adminEvents.items.length).toBeGreaterThanOrEqual(1);
    expect(adminEvents.items.every((item) => item.type.startsWith('admin/'))).toBe(true);

    const future = new Date(Date.now() + 60_000).toISOString();
    const empty = (await (
      await internal(service, `/v1/projects/${project.slug}/admin/audit?since=${encodeURIComponent(future)}`)
    ).json()) as { items: unknown[] };
    expect(empty.items).toHaveLength(0);
  });

  it('rate-limits per token with Retry-After without consuming the internal buckets', async () => {
    const service = await start({ extLimit: { limit: 2, windowMs: 60_000 } });
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read']);

    // 内部流量先打满很多次，不应占用 ext 配额。
    for (let index = 0; index < 10; index += 1) {
      expect((await internal(service, '/v1/projects')).status).toBe(200);
    }

    expect((await ext(service, token.token, '/v1/ext/whoami')).status).toBe(200);
    expect((await ext(service, token.token, '/v1/ext/whoami')).status).toBe(200);
    const limited = await ext(service, token.token, '/v1/ext/whoami');
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);

    // ext 429 不影响内部通道（全局桶没被吃）。
    expect((await internal(service, '/v1/projects')).status).toBe(200);
  });
});

function hashOf(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
