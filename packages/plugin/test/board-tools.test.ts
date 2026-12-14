import { describe, expect, it } from 'vitest';
import type { Board, BoardColumn, BoardDetail, Card, Worker } from '@iflow/shared';
import type { HostToolDefinition } from '../src/host.js';
import { ServiceClientError, type RequestOptions, type ServiceClient } from '../src/service/client.js';
import type { WorkerSessionManager } from '../src/session/manager.js';
import { createBoardTools } from '../src/tools/board-tools.js';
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

function board(overrides: Partial<Board> = {}): Board {
  return {
    id: 'b-1',
    projectId: 'p1',
    name: '迭代',
    description: null,
    status: 'active',
    archivedAt: null,
    createdBy: 'w1',
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

function column(overrides: Partial<BoardColumn> = {}): BoardColumn {
  return { id: 'c-1', boardId: 'b-1', name: '待办', order: 1024, createdAt: at, updatedAt: at, ...overrides };
}

function card(overrides: Partial<Card> = {}): Card {
  return {
    id: 'k-1',
    boardId: 'b-1',
    columnId: 'c-1',
    projectId: 'p1',
    title: '卡片',
    detail: '',
    assignee: null,
    deps: [],
    status: 'open',
    order: 1024,
    rev: 1,
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

interface RecordedCall {
  path: string;
  options: RequestOptions;
}

class FakeClient {
  readonly calls: RecordedCall[] = [];
  readonly caller = worker();
  boards: Board[] = [board()];
  columns: BoardColumn[] = [column()];
  cards: Card[] = [card()];

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    this.calls.push({ path, options });
    const url = new URL(path, 'http://fake');
    const pathname = url.pathname;
    const method = options.method ?? 'GET';
    if (pathname === `/v1/projects/demo/workers/${this.caller.id}`) return this.caller as T;
    if (pathname === '/v1/projects/demo/boards') {
      if (method === 'POST') {
        const body = options.body as { name: string; description?: string };
        const created = board({ id: `b-${this.boards.length + 1}`, name: body.name, description: body.description ?? null });
        this.boards.push(created);
        if (!this.columns.some((item) => item.boardId === created.id)) {
          this.columns.push(
            column({
              id: `c-${this.columns.length + 1}`,
              boardId: created.id,
              name: '待办',
              order: 1024,
            }),
          );
        }
        return created as T;
      }
      return { items: this.boards } as T;
    }
    const detailMatch = /^\/v1\/projects\/demo\/boards\/([^/]+)$/u.exec(pathname);
    if (detailMatch && method === 'GET') {
      const found = this.boards.find((item) => item.id === detailMatch[1]);
      if (!found) throw new ServiceClientError('not_found', '看板不存在', 404);
      const detail: BoardDetail = {
        board: found,
        columns: this.columns.filter((item) => item.boardId === found.id),
        cards: this.cards.filter((item) => item.boardId === found.id),
        activity: [],
      };
      return detail as T;
    }
    const cardsMatch = /^\/v1\/projects\/demo\/boards\/([^/]+)\/cards$/u.exec(pathname);
    if (cardsMatch && method === 'POST') {
      const body = options.body as Partial<Card> & { actor?: string };
      const created = card({
        id: `k-${this.cards.length + 1}`,
        title: body.title ?? '新卡',
        assignee: body.assignee ?? null,
        deps: body.deps ?? [],
        rev: 1,
      });
      this.cards.push(created);
      return created as T;
    }
    const cardMatch = /^\/v1\/projects\/demo\/boards\/([^/]+)\/cards\/([^/]+)$/u.exec(pathname);
    if (cardMatch && method === 'PATCH') {
      const body = options.body as Partial<Card> & { rev: number; actor?: string };
      const found = this.cards.find((item) => item.id === cardMatch[2]);
      if (!found) throw new ServiceClientError('not_found', '卡片不存在', 404);
      if (body.rev !== found.rev) {
        throw new ServiceClientError('conflict', '卡片已被更新（rev 冲突）', 409, {
          code: 'card_conflict',
          expectedRev: found.rev,
          current: found,
        });
      }
      Object.assign(found, body, { rev: found.rev + 1 });
      found.updatedAt = at;
      return found as T;
    }
    const moveMatch = /^\/v1\/projects\/demo\/boards\/([^/]+)\/cards\/([^/]+)\/move$/u.exec(pathname);
    if (moveMatch && method === 'POST') {
      const body = options.body as { rev: number; columnId: string };
      const found = this.cards.find((item) => item.id === moveMatch[2]);
      if (!found) throw new ServiceClientError('not_found', '卡片不存在', 404);
      if (body.rev !== found.rev) {
        throw new ServiceClientError('conflict', '卡片已被更新（rev 冲突）', 409, {
          code: 'card_conflict',
          expectedRev: found.rev,
          current: found,
        });
      }
      found.columnId = body.columnId;
      found.rev += 1;
      return found as T;
    }
    const submitMatch = /^\/v1\/projects\/demo\/boards\/([^/]+)\/cards\/([^/]+)\/submit$/u.exec(pathname);
    if (submitMatch && method === 'POST') {
      const body = options.body as { rev: number; evidence?: unknown; actor?: string };
      const found = this.cards.find((item) => item.id === submitMatch[2]);
      if (!found) throw new ServiceClientError('not_found', '卡片不存在', 404);
      if (body.rev !== found.rev) {
        throw new ServiceClientError('conflict', '卡片已被更新（rev 冲突）', 409, {
          code: 'card_conflict',
          expectedRev: found.rev,
          current: found,
        });
      }
      found.rev += 1;
      found.columnId = 'c-review';
      return found as T;
    }
    const reviewMatch = /^\/v1\/projects\/demo\/boards\/([^/]+)\/cards\/([^/]+)\/review$/u.exec(pathname);
    if (reviewMatch && method === 'POST') {
      const body = options.body as {
        rev: number;
        verdict: 'accepted' | 'rejected';
        note: string;
        evidenceRefs?: string[];
        actor?: string;
      };
      const found = this.cards.find((item) => item.id === reviewMatch[2]);
      if (!found) throw new ServiceClientError('not_found', '卡片不存在', 404);
      if (body.actor === found.assignee) {
        throw new ServiceClientError('forbidden', '作者不能验收自己的卡片', 403, {
          code: 'self_review_forbidden',
        });
      }
      if (body.rev !== found.rev) {
        throw new ServiceClientError('conflict', '卡片已被更新（rev 冲突）', 409, {
          code: 'card_conflict',
          expectedRev: found.rev,
          current: found,
        });
      }
      found.rev += 1;
      found.status = body.verdict === 'accepted' ? 'done' : 'open';
      found.columnId = body.verdict === 'accepted' ? 'c-done' : 'c-doing';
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
  return { client, tools: createBoardTools(runtime) };
}

async function run(tools: HostToolDefinition[], name: string, args: Record<string, unknown>): Promise<ToolTextResult> {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return (await found.execute(args, { agent: { id: 'sess-1' } })) as ToolTextResult;
}

describe('看板工具（T5.6）', () => {
  it('board_create 注入 createdBy/actor，并返回列 id；board_list 可分页或取单板快照', async () => {
    const { client, tools } = setup();
    const created = await run(tools, 'board_create', { name: '发布板', description: '发版用' });
    expect(created.ok).toBe(true);
    const post = client.calls.find((call) => call.path === '/v1/projects/demo/boards' && call.options.method === 'POST');
    expect(post?.options.body).toMatchObject({ name: '发布板', createdBy: 'w1', actor: 'w1', description: '发版用' });
    const createdData = JSON.parse(created.data) as { board: { id: string }; columns: Array<{ id: string }> };
    expect(createdData.board.id).toBe('b-2');
    expect(createdData.columns[0]?.id).toBe('c-2');

    const list = await run(tools, 'board_list', {});
    expect(list.ok).toBe(true);
    expect(list.data).toContain('迭代');

    const snapshot = await run(tools, 'board_list', { boardId: 'b-1' });
    const snapshotData = JSON.parse(snapshot.data) as { cards: Array<{ id: string; rev: number }> };
    expect(snapshotData.cards[0]).toMatchObject({ id: 'k-1', rev: 1 });
  });

  it('board_add_card 注入 actor 并支持指派（服务端会因此派工）', async () => {
    const { client, tools } = setup();
    const added = await run(tools, 'board_add_card', {
      boardId: 'b-1',
      title: '写 ADR',
      assignee: 'w2',
      deps: ['k-1'],
    });
    expect(added.ok).toBe(true);
    const post = client.calls.find((call) => call.path === '/v1/projects/demo/boards/b-1/cards');
    expect(post?.options.body).toMatchObject({
      title: '写 ADR',
      assignee: 'w2',
      deps: ['k-1'],
      actor: 'w1',
    });
    expect(added.message).toContain('派工');
    expect(JSON.parse(added.data)).toMatchObject({ title: '写 ADR', assignee: 'w2', rev: 1 });
  });

  it('board_update_card 改 detail/assignee/deps，旧 rev 409 时提示当前 rev', async () => {
    const { client, tools } = setup();
    const updated = await run(tools, 'board_update_card', {
      boardId: 'b-1',
      cardId: 'k-1',
      rev: 1,
      detail: '## 验收\n- npm run check',
      assignee: 'w2',
      deps: [],
      status: 'done',
    });
    expect(updated.ok).toBe(true);
    expect(JSON.parse(updated.data)).toMatchObject({ rev: 2, assignee: 'w2', status: 'done' });
    const patch = client.calls.find(
      (call) => call.path === '/v1/projects/demo/boards/b-1/cards/k-1' && call.options.method === 'PATCH',
    );
    expect(patch?.options.body).toMatchObject({
      rev: 1,
      detail: '## 验收\n- npm run check',
      assignee: 'w2',
      deps: [],
      status: 'done',
      actor: 'w1',
    });

    const stale = await run(tools, 'board_update_card', { boardId: 'b-1', cardId: 'k-1', rev: 1, title: 'x' });
    expect(stale.ok).toBe(false);
    expect(stale.message).toContain('当前 rev=2');
    expect(stale.message).toContain('card_conflict');
  });

  it('board_move_card 带 rev：成功 +1；旧 rev 409 时提示当前 rev', async () => {
    const { tools } = setup();
    const moved = await run(tools, 'board_move_card', { boardId: 'b-1', cardId: 'k-1', rev: 1, columnId: 'c-2' });
    expect(moved.ok).toBe(true);
    expect(JSON.parse(moved.data)).toMatchObject({ columnId: 'c-2', rev: 2 });

    const stale = await run(tools, 'board_move_card', { boardId: 'b-1', cardId: 'k-1', rev: 1, columnId: 'c-1' });
    expect(stale.ok).toBe(false);
    expect(stale.message).toContain('当前 rev=2');
    expect(stale.message).toContain('card_conflict');
  });

  it('board_submit_card 带 rev + 证据 + actor；证据缺项时本地拒绝', async () => {
    const { client, tools } = setup();
    const missing = await run(tools, 'board_submit_card', {
      boardId: 'b-1',
      cardId: 'k-1',
      rev: 1,
      evidence: { files: [], verification: ['ok'], unverified: [] },
    });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('files');
    expect(client.calls.filter((call) => call.path.endsWith('/submit'))).toHaveLength(0);

    const submitted = await run(tools, 'board_submit_card', {
      boardId: 'b-1',
      cardId: 'k-1',
      rev: 1,
      evidence: { commit: 'abc1234', files: ['a.ts'], verification: ['pnpm vitest run'], unverified: [] },
    });
    expect(submitted.ok).toBe(true);
    const call = client.calls.find((item) => item.path.endsWith('/submit'));
    expect(call?.options.body).toEqual({
      rev: 1,
      evidence: { commit: 'abc1234', files: ['a.ts'], verification: ['pnpm vitest run'], unverified: [] },
      actor: 'w1',
    });
    expect(submitted.message).toContain('待评审');
  });

  it('board_review_card 注入 actor + verdict/note；作者自验错误原样返回', async () => {
    const { client, tools } = setup();
    const reviewed = await run(tools, 'board_review_card', {
      boardId: 'b-1',
      cardId: 'k-1',
      rev: 1,
      verdict: 'rejected',
      note: '缺边界用例',
      evidenceRefs: ['activity:submitted'],
    });
    expect(reviewed.ok).toBe(true);
    const call = client.calls.find((item) => item.path.endsWith('/review'));
    expect(call?.options.body).toEqual({
      rev: 1,
      verdict: 'rejected',
      note: '缺边界用例',
      evidenceRefs: ['activity:submitted'],
      actor: 'w1',
    });
    expect(JSON.parse(reviewed.data)).toMatchObject({ status: 'open', rev: 2 });
    expect(reviewed.message).toContain('打回');

    const badVerdict = await run(tools, 'board_review_card', {
      boardId: 'b-1',
      cardId: 'k-1',
      rev: 2,
      verdict: 'maybe',
      note: 'x',
    });
    expect(badVerdict.ok).toBe(false);
    expect(badVerdict.message).toContain('accepted');

    const selfCase = setup();
    selfCase.client.cards[0]!.assignee = 'w1';
    const selfReview = await run(selfCase.tools, 'board_review_card', {
      boardId: 'b-1',
      cardId: 'k-1',
      rev: 1,
      verdict: 'accepted',
      note: '自己验自己',
    });
    expect(selfReview.ok).toBe(false);
    expect(selfReview.message).toContain('作者不能验收自己的卡片');
  });

  it('工具策略 deny 时拒绝执行（读写分离的执行层裁剪）', async () => {
    const { tools } = setup(worker({ tools: { deny: ['board_add_card'] } }));
    const denied = await run(tools, 'board_add_card', { boardId: 'b-1', title: '被禁' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('board_add_card');
    const read = await run(tools, 'board_list', {});
    expect(read.ok).toBe(true);
  });

  it('参数缺失时返回可读错误', async () => {
    const { tools } = setup();
    const missing = await run(tools, 'board_add_card', { boardId: 'b-1' });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('title');
    const badRev = await run(tools, 'board_move_card', { boardId: 'b-1', cardId: 'k-1', rev: 0, columnId: 'c-1' });
    expect(badRev.ok).toBe(false);
    expect(badRev.message).toContain('rev');
  });
});
