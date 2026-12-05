import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  WikiPage,
  WikiPageDetail,
  WikiRevision,
  WikiRevisionSummary,
  WikiSearchResponse,
} from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-wiki-'));
  homes.push(home);
  return home;
}

async function start(home: string): Promise<StartedService> {
  const service = await startService({
    home,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, maxAttempts: 3, longPollMaxMs: 1_000 },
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

async function createProject(service: StartedService): Promise<void> {
  const response = await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'demo' }) });
  expect(response.status).toBe(201);
}

async function createPage(service: StartedService, body: Record<string, unknown>): Promise<WikiPageDetail> {
  const response = await api(service, '/v1/projects/demo/wiki/pages', { method: 'POST', body: JSON.stringify(body) });
  expect(response.status).toBe(201);
  return (await response.json()) as WikiPageDetail;
}

function patchPage(service: StartedService, pageId: string, body: Record<string, unknown>): Promise<Response> {
  return api(service, `/v1/projects/demo/wiki/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify(body) });
}

async function getPage(service: StartedService, pageId: string): Promise<WikiPageDetail> {
  const response = await api(service, `/v1/projects/demo/wiki/pages/${pageId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as WikiPageDetail;
}

function search(service: StartedService, q: string, extra = ''): Promise<WikiSearchResponse> {
  return api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent(q)}${extra}`).then(
    async (response) => (await response.json()) as WikiSearchResponse,
  );
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('百科版本与回滚（T5.4）', () => {
  it('创建即 r1；每次保存新增版本，历史行内容不丢', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const created = await createPage(service, { title: '频道预算', bodyMd: '# 预算\n\n本月预算 100 元。', tags: ['预算'] });
    expect(created.page.currentRev).toBe(1);
    expect(created.page.slug).toBe('频道预算');
    expect(created.revision.bodyMd).toContain('本月预算');
    expect(created.history).toHaveLength(1);

    const saved = await patchPage(service, created.page.id, {
      rev: 1,
      bodyMd: '# 预算\n\n本月预算 200 元。',
      title: '频道预算 v2',
      author: 'alice',
      note: '调额',
    });
    expect(saved.status).toBe(200);
    const afterSave = (await saved.json()) as WikiPageDetail;
    expect(afterSave.page.currentRev).toBe(2);
    expect(afterSave.revision.bodyMd).toContain('200 元');
    expect(afterSave.page.title).toBe('频道预算 v2');
    expect(afterSave.history.map((item: WikiRevisionSummary) => item.rev)).toEqual([2, 1]);

    // 旧版本仍完整可读（没有被更新）。
    const old = await api(service, `/v1/projects/demo/wiki/pages/${created.page.id}/revisions/1`);
    expect(old.status).toBe(200);
    const oldBody = (await old.json()) as WikiRevision;
    expect(oldBody.bodyMd).toContain('100 元');
    expect(oldBody.title).toBe('频道预算');
  });

  it('回滚 = 用旧内容生成新 rev，历史条数只增不减', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const created = await createPage(service, { title: '回滚测试', bodyMd: 'v1 内容' });
    const second = (await (
      await patchPage(service, created.page.id, { rev: 1, bodyMd: 'v2 内容', author: 'bob' })
    ).json()) as WikiPageDetail;
    expect(second.page.currentRev).toBe(2);

    const rolled = await api(service, `/v1/projects/demo/wiki/pages/${created.page.id}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ rev: 1, author: 'carol' }),
    });
    expect(rolled.status).toBe(200);
    const afterRollback = (await rolled.json()) as WikiPageDetail;
    expect(afterRollback.page.currentRev).toBe(3);
    expect(afterRollback.revision.bodyMd).toBe('v1 内容');
    expect(afterRollback.revision.author).toBe('carol');
    expect(afterRollback.revision.note).toBe('rollback to r1');
    expect(afterRollback.history).toHaveLength(3);

    // 历史不丢：r2 仍是升级后的内容。
    const r2 = (await (
      await api(service, `/v1/projects/demo/wiki/pages/${created.page.id}/revisions/2`)
    ).json()) as WikiRevision;
    expect(r2.bodyMd).toBe('v2 内容');

    // 回滚到不存在的版本 → 404；回滚到当前版本 → 幂等不新增。
    const missing = await api(service, `/v1/projects/demo/wiki/pages/${created.page.id}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ rev: 99 }),
    });
    expect(missing.status).toBe(404);
    const noop = await api(service, `/v1/projects/demo/wiki/pages/${created.page.id}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ rev: 3 }),
    });
    expect(noop.status).toBe(200);
    expect(((await noop.json()) as WikiPageDetail).page.currentRev).toBe(3);
  });

  it('保存可带 rev 做 CAS；旧 rev 409 并带回当前内容', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const created = await createPage(service, { title: '并发页', bodyMd: '原始' });
    const first = await patchPage(service, created.page.id, { rev: 1, bodyMd: 'A 写入' });
    expect(first.status).toBe(200);

    const stale = await patchPage(service, created.page.id, { rev: 1, bodyMd: 'B 写入' });
    expect(stale.status).toBe(409);
    const error = (await stale.json()) as {
      error: { details: { code: string; expectedRev: number; current: { page: WikiPage; revision: WikiRevision } } };
    };
    expect(error.error.details.code).toBe('page_conflict');
    expect(error.error.details.expectedRev).toBe(2);
    expect(error.error.details.current.revision.bodyMd).toBe('A 写入');

    // 不带 rev 是显式 last-write-wins（工具/脚本的便利路径），但历史仍保留。
    const forced = await patchPage(service, created.page.id, { bodyMd: 'B 写入' });
    expect(forced.status).toBe(200);
    expect(((await forced.json()) as WikiPageDetail).page.currentRev).toBe(3);
  });

  it('归档只读：写 409，读/检索仍可用；slug 重名自动加后缀', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const first = await createPage(service, { title: '同名页', bodyMd: '预算说明' });
    const second = await createPage(service, { title: '同名页', bodyMd: '另一个' });
    expect(first.page.slug).toBe('同名页');
    expect(second.page.slug).toBe('同名页-2');

    const archived = await api(service, `/v1/projects/demo/wiki/pages/${first.page.id}/archive`, {
      method: 'POST',
      body: JSON.stringify({ author: 'user' }),
    });
    expect(archived.status).toBe(200);
    expect(((await archived.json()) as WikiPageDetail).page.status).toBe('archived');

    const rejected = await patchPage(service, first.page.id, { bodyMd: '不许写' });
    expect(rejected.status).toBe(409);
    expect(((await rejected.json()) as { error: { details: { code: string } } }).error.details.code).toBe('page_archived');

    const read = await getPage(service, first.page.id);
    expect(read.page.status).toBe('archived');
    expect(read.revision.bodyMd).toBe('预算说明');

    const defaultSearch = await search(service, '预算说明');
    expect(defaultSearch.items.map((hit) => hit.page.id)).not.toContain(first.page.id);
    const withArchived = await search(service, '预算说明', '&includeArchived=1');
    expect(withArchived.items.map((hit) => hit.page.id)).toContain(first.page.id);
  });
});

describe('百科检索（T5.5）', () => {
  it('标题与正文都命中；2 字走 LIKE、3+ 字走 trigram，高亮带方括号', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const page = await createPage(service, {
      title: '频道预算规则',
      bodyMd: '协作频道的预算按月结算，超出后自动中止。',
    });

    const twoCharTitle = await search(service, '频道');
    expect(twoCharTitle.mode).toBe('like');
    expect(twoCharTitle.items).toHaveLength(1);
    expect(twoCharTitle.items[0]?.page.id).toBe(page.page.id);
    expect(twoCharTitle.items[0]?.titleSnippet).toContain('[频道]');

    const twoCharBody = await search(service, '预算');
    expect(twoCharBody.mode).toBe('like');
    expect(twoCharBody.items[0]?.snippet).toContain('[预算]');

    const phrase = await search(service, '按月结算');
    expect(phrase.mode).toBe('trigram');
    expect(phrase.items).toHaveLength(1);
    expect(phrase.items[0]?.snippet).toContain('[按月结算]');

    const titlePhrase = await search(service, '频道预算');
    expect(titlePhrase.mode).toBe('trigram');
    expect(titlePhrase.items[0]?.titleSnippet).toContain('[频道预算]');

    const none = await search(service, '不存在的词');
    expect(none.items).toHaveLength(0);
    const empty = await search(service, '');
    expect(empty.mode).toBe('none');
  });
});
