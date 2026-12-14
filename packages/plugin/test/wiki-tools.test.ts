import { describe, expect, it } from 'vitest';
import type { WikiPage, WikiPageDetail, WikiRevision, WikiRevisionSummary, Worker } from '@iflow/shared';
import type { HostToolDefinition } from '../src/host.js';
import { ServiceClientError, type RequestOptions, type ServiceClient } from '../src/service/client.js';
import type { WorkerSessionManager } from '../src/session/manager.js';
import { createWikiTools } from '../src/tools/wiki-tools.js';
import type { ToolRuntime, ToolTextResult } from '../src/tools/common.js';

function worker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: 'w1',
    projectId: 'p1',
    name: 'Caller',
    kind: 'normal',
    persona: null,
    presetId: 'standard',
    model: 'deepseek-flash',
    params: {},
    tools: {},
    skills: [],
    listenPolicy: {},
    status: 'idle',
    waitReason: null,
    waitUntil: null,
    attentionReason: null,
    statusVersion: 1,
    lastActivityAt: null,
    workspacePath: 'D:/work/w1',
    accountId: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

const at = '2026-12-05T00:00:00.000Z';

function page(overrides: Partial<WikiPage> = {}): WikiPage {
  return {
    id: 'p-1',
    projectId: 'p1',
    title: '频道预算',
    slug: '频道预算',
    currentRev: 2,
    tags: ['预算'],
    parentId: null,
    status: 'active',
    archivedAt: null,
    createdBy: 'w1',
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

function revision(overrides: Partial<WikiRevision> = {}): WikiRevision {
  return {
    id: 'r-2',
    pageId: 'p-1',
    rev: 2,
    title: '频道预算',
    bodyMd: '本月预算 200 元',
    tags: ['预算'],
    author: 'w1',
    note: null,
    createdAt: at,
    ...overrides,
  };
}

function summary(rev: number): WikiRevisionSummary {
  return {
    id: `r-${rev}`,
    pageId: 'p-1',
    rev,
    title: '频道预算',
    author: 'w1',
    note: null,
    bodyChars: 10,
    createdAt: at,
  };
}

interface RecordedCall {
  path: string;
  options: RequestOptions;
}

class FakeClient {
  readonly calls: RecordedCall[] = [];
  readonly caller = worker();
  pages: WikiPage[] = [page()];
  revisions: WikiRevision[] = [revision({ rev: 1, bodyMd: '本月预算 100 元' }), revision()];

  private detail(found: WikiPage): WikiPageDetail {
    const current = this.revisions.find((item) => item.pageId === found.id && item.rev === found.currentRev);
    if (!current) throw new ServiceClientError('not_found', '版本缺失', 404);
    return { page: found, revision: current, history: [summary(2), summary(1)] };
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    this.calls.push({ path, options });
    const url = new URL(path, 'http://fake');
    const pathname = url.pathname;
    const method = options.method ?? 'GET';
    if (pathname === `/v1/projects/demo/workers/${this.caller.id}`) return this.caller as T;

    if (pathname === '/v1/projects/demo/wiki/search') {
      const q = url.searchParams.get('q') ?? '';
      return {
        mode: q.length >= 3 ? 'trigram' : 'like',
        nextCursor: null,
        items: [
          { page: this.pages[0], rev: 2, titleSnippet: `[${q}]`, snippet: `…[${q}]…` },
        ],
      } as T;
    }
    if (pathname === '/v1/projects/demo/wiki/pages' && method === 'POST') {
      const body = options.body as { title: string; bodyMd?: string; tags?: string[] };
      const created = page({
        id: `p-${this.pages.length + 1}`,
        title: body.title,
        slug: body.title,
        currentRev: 1,
        tags: body.tags ?? [],
      });
      this.pages.push(created);
      this.revisions.push(revision({ id: `r-new-${created.id}`, pageId: created.id, rev: 1, bodyMd: body.bodyMd ?? '' }));
      return this.detail(created) as T;
    }
    const bySlug = /^\/v1\/projects\/demo\/wiki\/pages\/by-slug\/([^/]+)$/u.exec(pathname);
    if (bySlug) {
      const found = this.pages.find((item) => item.slug === decodeURIComponent(bySlug[1] ?? ''));
      if (!found) throw new ServiceClientError('not_found', '页面不存在', 404);
      return this.detail(found) as T;
    }
    const pageMatch = /^\/v1\/projects\/demo\/wiki\/pages\/([^/]+)$/u.exec(pathname);
    if (pageMatch) {
      const found = this.pages.find((item) => item.id === pageMatch[1]);
      if (!found) throw new ServiceClientError('not_found', '页面不存在', 404);
      if (method === 'GET') return this.detail(found) as T;
      if (method === 'PATCH') {
        const body = options.body as { rev?: number; bodyMd?: string; title?: string; tags?: string[]; note?: string };
        if (body.rev !== undefined && body.rev !== found.currentRev) {
          throw new ServiceClientError('conflict', '页面已被更新（rev 冲突）', 409, {
            code: 'page_conflict',
            expectedRev: found.currentRev,
            current: { page: found, revision: this.detail(found).revision },
          });
        }
        const nextRev = found.currentRev + 1;
        found.currentRev = nextRev;
        if (body.title) found.title = body.title;
        if (body.tags) found.tags = body.tags;
        this.revisions.push(
          revision({ id: `r-${nextRev}`, rev: nextRev, bodyMd: body.bodyMd ?? 'x', note: body.note ?? null }),
        );
        return this.detail(found) as T;
      }
    }
    const revisionMatch = /^\/v1\/projects\/demo\/wiki\/pages\/([^/]+)\/revisions\/(\d+)$/u.exec(pathname);
    if (revisionMatch && method === 'GET') {
      const rev = Number(revisionMatch[2]);
      const found = this.revisions.find((item) => item.pageId === revisionMatch[1] && item.rev === rev);
      if (!found) throw new ServiceClientError('not_found', '版本不存在', 404);
      return found as T;
    }
    throw new ServiceClientError('not_found', `unexpected ${path}`, 404);
  }
}

function setup(caller: Worker = worker()): { client: FakeClient; tools: HostToolDefinition[] } {
  const client = new FakeClient();
  const sessions = {
    workerIdForSession: (sessionId: string) => (sessionId === 'sess-1' ? caller.id : undefined),
    info: () => ({
      project: 'demo',
      workerId: caller.id,
      sessionId: 'sess-1',
      cwd: 'D:/work',
      presetId: 'standard',
      statusVersion: 1,
    }),
  } as unknown as WorkerSessionManager;
  Object.assign(client.caller, caller);
  const runtime: ToolRuntime = {
    getClient: () => client as unknown as ServiceClient,
    sessions,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  return { client, tools: createWikiTools(runtime) };
}

async function run(tools: HostToolDefinition[], name: string, args: Record<string, unknown>): Promise<ToolTextResult> {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return (await found.execute(args, { agent: { id: 'sess-1' } })) as ToolTextResult;
}

describe('百科工具（T5.6）', () => {
  it('wiki_create_page 以调用工人为作者，返回 r1 与 slug', async () => {
    const { client, tools } = setup();
    const created = await run(tools, 'wiki_create_page', {
      title: '发布流程',
      bodyMd: '# 步骤\n\n1. 冻结',
      tags: ['流程'],
    });
    expect(created.ok).toBe(true);
    const post = client.calls.find((call) => call.path === '/v1/projects/demo/wiki/pages' && call.options.method === 'POST');
    expect(post?.options.body).toMatchObject({ title: '发布流程', author: 'w1', tags: ['流程'] });
    expect(JSON.parse(created.data)).toMatchObject({ page: { slug: '发布流程', currentRev: 1 }, rev: 1 });
  });

  it('wiki_update_page 支持 pageId 或 slug；旧 rev 409 时提示 currentRev', async () => {
    const { client, tools } = setup();
    const bySlug = await run(tools, 'wiki_update_page', {
      slug: '频道预算',
      bodyMd: '本月预算 300 元',
      rev: 2,
      note: '调额',
    });
    expect(bySlug.ok).toBe(true);
    const bySlugCall = client.calls.find((call) => call.path.includes('/wiki/pages/by-slug/'));
    expect(bySlugCall).toBeDefined();
    const patch = client.calls.find(
      (call) => call.path === '/v1/projects/demo/wiki/pages/p-1' && call.options.method === 'PATCH',
    );
    expect(patch?.options.body).toMatchObject({ bodyMd: '本月预算 300 元', rev: 2, author: 'w1', note: '调额' });
    expect(JSON.parse(bySlug.data)).toMatchObject({ page: { currentRev: 3 } });

    const stale = await run(tools, 'wiki_update_page', { pageId: 'p-1', bodyMd: '旧 rev', rev: 1 });
    expect(stale.ok).toBe(false);
    expect(stale.message).toContain('currentRev=3');
    expect(stale.message).toContain('page_conflict');
  });

  it('wiki_read_page 可读指定历史版本，并返回历史摘要', async () => {
    const { tools } = setup();
    const read = await run(tools, 'wiki_read_page', { pageId: 'p-1' });
    expect(read.ok).toBe(true);
    const current = JSON.parse(read.data) as { revision: { rev: number; bodyMd: string }; history: unknown[] };
    expect(current.revision).toMatchObject({ rev: 2, bodyMd: '本月预算 200 元' });
    expect(current.history).toHaveLength(2);

    const old = await run(tools, 'wiki_read_page', { slug: '频道预算', rev: 1 });
    expect(old.ok).toBe(true);
    expect((JSON.parse(old.data) as { revision: { rev: number; bodyMd: string } }).revision).toMatchObject({
      rev: 1,
      bodyMd: '本月预算 100 元',
    });

    const missing = await run(tools, 'wiki_read_page', { slug: '不存在' });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('pageId 或 slug');
  });

  it('wiki_search 透出 mode 与高亮片段', async () => {
    const { tools } = setup();
    const hit = await run(tools, 'wiki_search', { q: '预算' });
    expect(hit.ok).toBe(true);
    expect(hit.message).toContain('like');
    const data = JSON.parse(hit.data) as { mode: string; items: Array<{ snippet: string; titleSnippet: string }> };
    expect(data.mode).toBe('like');
    expect(data.items[0]?.snippet).toContain('[预算]');
    expect(data.items[0]?.titleSnippet).toContain('[预算]');
  });

  it('读工具被 deny 时拒绝；写工具没有额外权限位（归档只读由服务端强制）', async () => {
    const deniedSetup = setup(worker({ tools: { deny: ['wiki_search'] } }));
    const denied = await run(deniedSetup.tools, 'wiki_search', { q: '预算' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('wiki_search');

    const { tools } = setup();
    expect((await run(tools, 'wiki_create_page', { title: '可写' })).ok).toBe(true);
  });
});
