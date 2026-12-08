import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  Board,
  BoardColumn,
  BoardDetail,
  Card,
  CardActivity,
  DispatchCommand,
  DispatchQueue,
  EventRecord,
  Worker,
  WorkerSession,
} from '@iflow/shared';
import { ORDER_INITIAL, ORDER_STEP } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-board-'));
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

async function createProject(service: StartedService, slug = 'demo'): Promise<void> {
  const response = await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug, name: slug }) });
  expect(response.status).toBe(201);
}

async function createWorker(service: StartedService, name: string): Promise<Worker> {
  const response = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify({ name, presetId: 'standard' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function createBoard(service: StartedService, body: Record<string, unknown> = { name: '迭代' }): Promise<Board> {
  const response = await api(service, '/v1/projects/demo/boards', { method: 'POST', body: JSON.stringify(body) });
  expect(response.status).toBe(201);
  return (await response.json()) as Board;
}

async function boardDetail(service: StartedService, boardId: string): Promise<BoardDetail> {
  const response = await api(service, `/v1/projects/demo/boards/${boardId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as BoardDetail;
}

async function createCard(
  service: StartedService,
  boardId: string,
  body: Record<string, unknown>,
): Promise<Card> {
  const response = await api(service, `/v1/projects/demo/boards/${boardId}/cards`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Card;
}

function patchCard(
  service: StartedService,
  boardId: string,
  cardId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return api(service, `/v1/projects/demo/boards/${boardId}/cards/${cardId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

function moveCard(
  service: StartedService,
  boardId: string,
  cardId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return api(service, `/v1/projects/demo/boards/${boardId}/cards/${cardId}/move`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

async function events(service: StartedService): Promise<EventRecord[]> {
  const response = await api(service, '/v1/projects/demo/events?since=0&once=1');
  expect(response.status).toBe(200);
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as EventRecord);
}

function columnByName(detail: BoardDetail, name: string): BoardColumn {
  const column = detail.columns.find((item) => item.name === name);
  if (!column) throw new Error(`缺少列 ${name}`);
  return column;
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('看板与卡片 CAS（T5.1/T5.2）', () => {
  it('建板带默认列；加卡追加到列尾且 order 从 1024 起', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const detail = await boardDetail(service, board.id);
    expect(detail.columns.map((column) => column.name)).toEqual(['待办', '进行中', '已完成']);
    expect(detail.columns.map((column) => column.order)).toEqual([ORDER_INITIAL, ORDER_INITIAL * 2, ORDER_INITIAL * 3]);

    const todo = columnByName(detail, '待办');
    const first = await createCard(service, board.id, { title: '第一张' });
    const second = await createCard(service, board.id, { title: '第二张' });
    expect(first.columnId).toBe(todo.id);
    expect(first.rev).toBe(1);
    expect(first.status).toBe('open');
    expect(first.order).toBe(ORDER_INITIAL);
    expect(second.order).toBe(ORDER_INITIAL + ORDER_STEP);
  });

  it('拒绝含 U+FFFD 的 card detail（编码损坏防护）', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);

    const badCreate = await api(service, `/v1/projects/demo/boards/${board.id}/cards`, {
      method: 'POST',
      body: JSON.stringify({ title: '坏编码', detail: '工人\uFFFD' }),
    });
    expect(badCreate.status).toBe(400);
    const createError = (await badCreate.json()) as { error: { details: { code: string } } };
    expect(createError.error.details.code).toBe('detail_encoding_invalid');

    const card = await createCard(service, board.id, { title: '好卡', detail: '工人' });
    const badPatch = await patchCard(service, board.id, card.id, { rev: 1, detail: '工人\uFFFD' });
    expect(badPatch.status).toBe(400);
    const patchError = (await badPatch.json()) as { error: { details: { code: string } } };
    expect(patchError.error.details.code).toBe('detail_encoding_invalid');

    const after = await boardDetail(service, board.id);
    expect(after.cards.find((item) => item.id === card.id)?.detail).toBe('工人');
  });

  it('后提交者拿到 409 与最新值，不丢更新', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const card = await createCard(service, board.id, { title: '原标题' });

    // 两个客户端都读到 rev=1；A 先写成功（rev→2）。
    const first = await patchCard(service, board.id, card.id, { rev: 1, title: 'A 的标题' });
    expect(first.status).toBe(200);
    const afterA = (await first.json()) as Card;
    expect(afterA.rev).toBe(2);

    // B 仍拿 rev=1 提交：必须 409，且 details.current 是最新值（不是静默覆盖）。
    const stale = await patchCard(service, board.id, card.id, { rev: 1, title: 'B 的标题' });
    expect(stale.status).toBe(409);
    const error = (await stale.json()) as {
      error: { code: string; details: { code: string; expectedRev: number; current: Card } };
    };
    expect(error.error.code).toBe('conflict');
    expect(error.error.details.code).toBe('card_conflict');
    expect(error.error.details.expectedRev).toBe(2);
    expect(error.error.details.current.title).toBe('A 的标题');
    expect(error.error.details.current.rev).toBe(2);

    // 用最新 rev 重试成功；旧写没有落地。
    const retry = await patchCard(service, board.id, card.id, { rev: 2, title: 'B 的标题' });
    expect(retry.status).toBe(200);
    const afterB = (await retry.json()) as Card;
    expect(afterB.title).toBe('B 的标题');
    expect(afterB.rev).toBe(3);
  });

  it('同值重复提交是幂等的（不 +rev、不写活动流水）', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const card = await createCard(service, board.id, { title: '稳定' });
    const before = await boardDetail(service, board.id);
    const first = await patchCard(service, board.id, card.id, { rev: 1, title: '稳定' });
    expect(first.status).toBe(200);
    const again = (await first.json()) as Card;
    expect(again.rev).toBe(1);
    const after = await boardDetail(service, board.id);
    expect(after.activity.length).toBe(before.activity.length);
  });

  it('同列连插 50 张不触发重排；只有间隙耗尽才重排一次', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const detail = await boardDetail(service, board.id);
    const todo = columnByName(detail, '待办');

    for (let index = 0; index < 50; index += 1) {
      await createCard(service, board.id, { title: `卡 ${index}` });
    }
    const afterAppend = await events(service);
    expect(afterAppend.filter((event) => event.type === 'board/reordered')).toHaveLength(0);

    const appended = (await boardDetail(service, board.id)).cards;
    expect(appended).toHaveLength(50);
    expect(appended.map((card) => card.order)).toEqual(
      Array.from({ length: 50 }, (_, index) => ORDER_INITIAL + index * ORDER_STEP),
    );

    // 连续头插：初始 1024 最多二分 10 次（1024→512→…→2→1），第 11 次耗尽触发一次重排。
    const firstCard = appended[0] as Card;
    let head: Card = firstCard;
    for (let index = 0; index < 10; index += 1) {
      head = await createCard(service, board.id, { title: `头插 ${index}`, beforeCardId: head.id });
    }
    expect((await events(service)).filter((event) => event.type === 'board/reordered')).toHaveLength(0);
    const exhausted = await createCard(service, board.id, { title: '头插溢出', beforeCardId: head.id });
    expect(exhausted.order).toBeGreaterThan(0);
    const reorders = (await events(service)).filter((event) => event.type === 'board/reordered');
    expect(reorders).toHaveLength(1);
    expect(reorders[0]?.payload).toMatchObject({ scope: 'card', columnId: todo.id, count: 60 });

    // 重排后列内顺序保持：新卡在最前，其余仍是追加顺序。
    const cards = (await boardDetail(service, board.id)).cards
      .filter((card) => card.columnId === todo.id)
      .sort((a, b) => a.order - b.order);
    expect(cards[0]?.title).toBe('头插溢出');
    const titles = cards.slice(1).map((card) => card.title);
    expect(titles.slice(-3)).toEqual(['卡 47', '卡 48', '卡 49']);
  });

  it('跨列移动改 column 与 order，rev 递增；旧 rev 409', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const detail = await boardDetail(service, board.id);
    const todo = columnByName(detail, '待办');
    const doing = columnByName(detail, '进行中');
    const card = await createCard(service, board.id, { title: '搬家' });

    const moved = await moveCard(service, board.id, card.id, { rev: 1, columnId: doing.id });
    expect(moved.status).toBe(200);
    const afterMove = (await moved.json()) as Card;
    expect(afterMove.columnId).toBe(doing.id);
    expect(afterMove.rev).toBe(2);
    expect(afterMove.order).toBe(ORDER_INITIAL);

    const stale = await moveCard(service, board.id, card.id, { rev: 1, columnId: todo.id });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: { details: { code: string } } }).error.details.code).toBe('card_conflict');

    // 同列同位置（已在末尾）是幂等 no-op。
    const noop = await moveCard(service, board.id, card.id, { rev: 2, columnId: doing.id });
    expect(noop.status).toBe(200);
    expect(((await noop.json()) as Card).rev).toBe(2);
  });

  it('依赖未完成不能流转；成环拒绝；done 卡不能在有 done 依赖方时重开', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const a = await createCard(service, board.id, { title: 'A' });
    const b = await createCard(service, board.id, { title: 'B', deps: [a.id] });

    const blocked = await patchCard(service, board.id, b.id, { rev: 1, status: 'done' });
    expect(blocked.status).toBe(409);
    const blockedBody = (await blocked.json()) as {
      error: { details: { code: string; blockers: Array<{ id: string }> } };
    };
    expect(blockedBody.error.details.code).toBe('dependency_incomplete');
    expect(blockedBody.error.details.blockers.map((item) => item.id)).toEqual([a.id]);

    const doneA = await patchCard(service, board.id, a.id, { rev: 1, status: 'done' });
    expect(doneA.status).toBe(200);
    const doneB = await patchCard(service, board.id, b.id, { rev: 1, status: 'done' });
    expect(doneB.status).toBe(200);

    // 重新打开 A：B 仍 done 并依赖 A → 409。
    const reopen = await patchCard(service, board.id, a.id, { rev: 2, status: 'open' });
    expect(reopen.status).toBe(409);
    expect(((await reopen.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'dependent_done',
    );

    // 成环：A 依赖 B（B 已依赖 A）→ 409 dependency_cycle。
    const cycle = await patchCard(service, board.id, a.id, { rev: 2, deps: [b.id] });
    expect(cycle.status).toBe(409);
    expect(((await cycle.json()) as { error: { details: { code: string; cycle: string[] } } }).error.details.code).toBe(
      'dependency_cycle',
    );

    // 自依赖是校验错误。
    const self = await patchCard(service, board.id, a.id, { rev: 2, deps: [a.id] });
    expect(self.status).toBe(409);
  });

  it('归档只读：板归档后写卡 409，读取仍可用；活动流水有记录', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const card = await createCard(service, board.id, { title: '归档前' });
    const updated = await patchCard(service, board.id, card.id, { rev: 1, detail: '详情' });
    expect(updated.status).toBe(200);

    const archive = await api(service, `/v1/projects/demo/boards/${board.id}/archive`, {
      method: 'POST',
      body: JSON.stringify({ actor: 'user' }),
    });
    expect(archive.status).toBe(200);
    expect(((await archive.json()) as Board).status).toBe('archived');

    const rejected = await patchCard(service, board.id, card.id, { rev: 2, title: '写完即被拒' });
    expect(rejected.status).toBe(409);
    expect(((await rejected.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'board_archived',
    );

    const detail = await boardDetail(service, board.id);
    expect(detail.board.status).toBe('archived');
    expect(detail.cards).toHaveLength(1);
    expect(detail.activity.map((item: CardActivity) => item.action)).toContain('updated');
  });

  it('列可增删排序；非空列不能删', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const detail = await boardDetail(service, board.id);
    const todo = columnByName(detail, '待办');

    const created = await api(service, `/v1/projects/demo/boards/${board.id}/columns`, {
      method: 'POST',
      body: JSON.stringify({ name: '待评审', beforeColumnId: todo.id }),
    });
    expect(created.status).toBe(201);
    const column = (await created.json()) as BoardColumn;
    expect(column.order).toBeLessThan(todo.order);
    const after = await boardDetail(service, board.id);
    expect(after.columns[0]?.name).toBe('待评审');

    // 列可排序：移到「已完成」之后（同一套稀疏序）。
    const lastColumn = after.columns[after.columns.length - 1];
    if (!lastColumn) throw new Error('缺少列');
    const reorderedResponse = await api(service, `/v1/projects/demo/boards/${board.id}/columns/${column.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ afterColumnId: lastColumn.id, actor: 'user' }),
    });
    expect(reorderedResponse.status).toBe(200);
    const reordered = await boardDetail(service, board.id);
    expect(reordered.columns[reordered.columns.length - 1]?.name).toBe('待评审');
    // 放回最前，后续「删除空列」的断言不受影响。
    const firstColumn = reordered.columns[0];
    if (firstColumn) {
      await api(service, `/v1/projects/demo/boards/${board.id}/columns/${column.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ beforeColumnId: firstColumn.id, actor: 'user' }),
      });
    }

    await createCard(service, board.id, { title: '占用列', columnId: todo.id });
    const blocked = await api(service, `/v1/projects/demo/boards/${board.id}/columns/${todo.id}`, {
      method: 'DELETE',
    });
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'column_not_empty',
    );

    const empty = await api(service, `/v1/projects/demo/boards/${board.id}/columns/${column.id}`, {
      method: 'DELETE',
    });
    expect(empty.status).toBe(200);
  });

  it('指派必须是项目内工人', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const worker = await createWorker(service, 'Alice');
    const card = await createCard(service, board.id, { title: '给她', assignee: worker.id });
    expect(card.assignee).toBe(worker.id);

    const response = await api(service, `/v1/projects/demo/boards/${board.id}/cards`, {
      method: 'POST',
      body: JSON.stringify({ title: '幽灵', assignee: 'no-such-worker' }),
    });
    expect(response.status).toBe(404);
  });

  it('指派写 work_request（source=board，interactive）；同 rev 重复指派不重复派工', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const card = await createCard(service, board.id, { title: '派工卡' });

    // 没指派前没有任何 board 来源的请求。
    const emptyQueue = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
    expect(emptyQueue.requests.filter((request) => request.source === 'board')).toHaveLength(0);

    const assigned = await patchCard(service, board.id, card.id, { rev: 1, assignee: alice.id });
    expect(assigned.status).toBe(200);
    const afterAssign = (await assigned.json()) as Card;
    expect(afterAssign.rev).toBe(2);

    const queueAfterAssign = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
    const boardRequests = queueAfterAssign.requests.filter((request) => request.source === 'board');
    expect(boardRequests).toHaveLength(1);
    expect(boardRequests[0]).toMatchObject({
      workerId: alice.id,
      source: 'board',
      sourceRef: card.id,
      priority: 'interactive',
      dedupeKey: `card:${card.id}:2`,
      status: 'queued',
    });
    expect((boardRequests[0]?.payload as { kind?: string }).kind).toBe('assigned');

    // 同 rev 同值重复指派：幂等 no-op，不 +rev 也不重复派工。
    const repeat = await patchCard(service, board.id, card.id, { rev: 2, assignee: alice.id });
    expect(repeat.status).toBe(200);
    expect(((await repeat.json()) as Card).rev).toBe(2);

    // 旧 rev 重复指派：409，同样不派工。
    const stale = await patchCard(service, board.id, card.id, { rev: 1, assignee: alice.id });
    expect(stale.status).toBe(409);

    const stillOne = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
    expect(stillOne.requests.filter((request) => request.source === 'board')).toHaveLength(1);

    // 状态变更：新 rev → 新请求，priority=batch。
    const done = await patchCard(service, board.id, card.id, { rev: 2, status: 'done' });
    expect(done.status).toBe(200);
    const afterDone = (await done.json()) as Card;
    expect(afterDone.rev).toBe(3);

    const queueAfterDone = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
    const all = queueAfterDone.requests.filter((request) => request.source === 'board');
    expect(all).toHaveLength(2);
    const statusRequest = all.find((request) => request.dedupeKey === `card:${card.id}:3`);
    expect(statusRequest).toMatchObject({ priority: 'batch', sourceRef: card.id });
    expect((statusRequest?.payload as { kind?: string }).kind).toBe('status_changed');
  });

  it('建卡时直接带负责人也会派工（source=board）', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const card = await createCard(service, board.id, { title: '开卡即指派', assignee: alice.id });
    const queue = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
    const request = queue.requests.find((item) => item.source === 'board');
    expect(request).toMatchObject({
      workerId: alice.id,
      priority: 'interactive',
      dedupeKey: `card:${card.id}:${card.rev}`,
    });
  });
});

/* ---------------- C1：提交 / 验收（doc/plan/acceptance-handoff.md §3） ---------------- */

function submitCard(
  service: StartedService,
  boardId: string,
  cardId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return api(service, `/v1/projects/demo/boards/${boardId}/cards/${cardId}/submit`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function reviewCard(
  service: StartedService,
  boardId: string,
  cardId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return api(service, `/v1/projects/demo/boards/${boardId}/cards/${cardId}/review`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function latestActivity(detail: BoardDetail, cardId: string): CardActivity | undefined {
  return detail.activity.find((item) => item.cardId === cardId);
}

const evidence = {
  commit: 'abc1234',
  files: ['packages/shared/src/board.ts'],
  verification: ['pnpm vitest run packages/service/test/board.test.ts → 通过'],
  unverified: [] as string[],
};

describe('卡片提交与验收（C1：提交 ≠ 完成）', () => {
  it('提交证据必填；进「待验收」且位于「已完成」之前；status 仍 open', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const card = await createCard(service, board.id, { title: '待提交', assignee: alice.id, detail: '## 目标\n做点什么' });

    // 缺 verification → 400，列不变。
    const missing = await submitCard(service, board.id, card.id, {
      rev: 1,
      evidence: { files: ['a.ts'], unverified: [] },
      actor: alice.id,
    });
    expect(missing.status).toBe(400);

    const response = await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id });
    expect(response.status).toBe(200);
    const submitted = (await response.json()) as Card;
    expect(submitted.status).toBe('open');
    expect(submitted.rev).toBe(2);

    const detail = await boardDetail(service, board.id);
    expect(detail.columns.map((column) => column.name)).toEqual(['待办', '进行中', '待验收', '已完成']);
    const review = columnByName(detail, '待验收');
    const done = columnByName(detail, '已完成');
    expect(review.order).toBeGreaterThan(columnByName(detail, '进行中').order);
    expect(review.order).toBeLessThan(done.order);
    expect(detail.cards.find((item) => item.id === card.id)?.columnId).toBe(review.id);

    const after = detail.cards.find((item) => item.id === card.id);
    expect(after?.detail).toContain('## 提交证据');
    expect(after?.detail).toContain('- commit：abc1234');
    expect(after?.detail).toContain('  - packages/shared/src/board.ts');
    expect(after?.detail).toContain('  - pnpm vitest run packages/service/test/board.test.ts → 通过');
    expect(after?.detail).toContain('- 未验证：无');
    expect(after?.detail).toContain('## 目标');

    const submittedActivity = latestActivity(detail, card.id);
    expect(submittedActivity?.action).toBe('submitted');
    expect(submittedActivity?.detail).toMatchObject({ evidence });
  });

  it('已有「待评审」列时复用它，不新建「待验收」', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service, { name: '评审板', columns: ['待办', '进行中', '待评审', '已完成'] });
    const alice = await createWorker(service, 'Alice');
    const card = await createCard(service, board.id, { title: '复用评审列', assignee: alice.id });

    const response = await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id });
    expect(response.status).toBe(200);
    const detail = await boardDetail(service, board.id);
    expect(detail.columns.map((column) => column.name)).toEqual(['待办', '进行中', '待评审', '已完成']);
    expect(((await response.json()) as Card).columnId).toBe(columnByName(detail, '待评审').id);
  });

  it('accept：status=done + 移「已完成」+ reviewed(attempt=1)', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const card = await createCard(service, board.id, { title: '可验收', assignee: alice.id });
    const submitted = (await (
      await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id })
    ).json()) as Card;

    const response = await reviewCard(service, board.id, card.id, {
      rev: submitted.rev,
      verdict: 'accepted',
      note: '边界用例已覆盖',
      evidenceRefs: ['activity:submitted'],
      actor: bob.id,
    });
    expect(response.status).toBe(200);
    const reviewed = (await response.json()) as Card;
    expect(reviewed.status).toBe('done');
    expect(reviewed.rev).toBe(submitted.rev + 1);

    const detail = await boardDetail(service, board.id);
    expect(reviewed.columnId).toBe(columnByName(detail, '已完成').id);
    const activity = latestActivity(detail, card.id);
    expect(activity?.action).toBe('reviewed');
    expect(activity?.detail).toMatchObject({
      verdict: 'accepted',
      note: '边界用例已覆盖',
      evidenceRefs: ['activity:submitted'],
      attempt: 1,
    });
  });

  it('accept 给提交人入队 session_end（reason=card:<id>）；reject 不入队', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const card = await createCard(service, board.id, { title: '验收收尾', assignee: alice.id });
    const started = await api(service, `/v1/projects/demo/workers/${alice.id}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ sessionId: 'sess-c3', cwd: 'D:/work/alice' }),
    });
    expect(started.status).toBe(201);
    const submitted = (await (
      await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id })
    ).json()) as Card;

    const rejected = await reviewCard(service, board.id, card.id, {
      rev: submitted.rev,
      verdict: 'rejected',
      note: '先打回，不应结束会话',
      actor: bob.id,
    });
    expect(rejected.status).toBe(200);
    const rejectedCard = (await rejected.json()) as Card;
    const afterReject = await api(service, `/v1/projects/demo/commands?workerId=${alice.id}&waitMs=0`);
    expect(afterReject.status).toBe(204);

    const resubmitted = (await (
      await submitCard(service, board.id, card.id, { rev: rejectedCard.rev, evidence, actor: alice.id })
    ).json()) as Card;
    const accepted = await reviewCard(service, board.id, card.id, {
      rev: resubmitted.rev,
      verdict: 'accepted',
      note: '通过，收尾会话',
      actor: bob.id,
    });
    expect(accepted.status).toBe(200);

    const poll = await api(service, `/v1/projects/demo/commands?workerId=${alice.id}&waitMs=0`);
    expect(poll.status).toBe(200);
    const { items } = (await poll.json()) as { items: DispatchCommand[] };
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      workerId: alice.id,
      kind: 'session_end',
      reason: `card:${card.id}`,
      status: 'delivered',
    });

    // 插件按指令结束会话：ended_at 非空、exit_reason=phase_done；重复 end 幂等。
    const command = items[0] as DispatchCommand;
    const acked = await api(service, `/v1/projects/demo/commands/${command.id}/ack`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(acked.status).toBe(200);
    const endSession = (): Promise<Response> =>
      api(service, `/v1/projects/demo/workers/${alice.id}/sessions/sess-c3/end`, {
        method: 'POST',
        body: JSON.stringify({ exitReason: 'phase_done' }),
      });
    const endedResponse = await endSession();
    expect(endedResponse.status).toBe(200);
    const ended = (await endedResponse.json()) as WorkerSession;
    expect(ended.endedAt).not.toBeNull();
    expect(ended.exitReason).toBe('phase_done');
    const again = (await (await endSession()).json()) as WorkerSession;
    expect(again.endedAt).toBe(ended.endedAt);
    expect(again.exitReason).toBe('phase_done');
  });

  it('提交后改派 reviewer：评审人可验收，提交人自验仍被拒（作者按提交人判定）', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const card = await createCard(service, board.id, { title: '改派后验收', assignee: alice.id });
    const submitted = (await (
      await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id })
    ).json()) as Card;

    // 交接协议：提交后把 assignee 改派给评审人。改派是元数据，不应让提交失效。
    const reassignedResponse = await patchCard(service, board.id, card.id, {
      rev: submitted.rev,
      assignee: bob.id,
      actor: 'user',
    });
    expect(reassignedResponse.status).toBe(200);
    const reassigned = (await reassignedResponse.json()) as Card;
    expect(reassigned.assignee).toBe(bob.id);
    const afterReassign = await boardDetail(service, board.id);
    expect(latestActivity(afterReassign, card.id)?.action).toBe('assigned');

    // 作者（提交人 alice）仍不能自验；即使当前 assignee 已不是 alice。
    const selfReview = await reviewCard(service, board.id, card.id, {
      rev: reassigned.rev,
      verdict: 'accepted',
      note: '作者自验',
      actor: alice.id,
    });
    expect(selfReview.status).toBe(403);
    expect(((await selfReview.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'self_review_forbidden',
    );

    // 评审人 bob（当前 assignee）不是提交人，可以验收。
    const accepted = await reviewCard(service, board.id, card.id, {
      rev: reassigned.rev,
      verdict: 'accepted',
      note: '改派后正常验收',
      actor: bob.id,
    });
    expect(accepted.status).toBe(200);
    const reviewed = (await accepted.json()) as Card;
    expect(reviewed.status).toBe('done');
    const finalDetail = await boardDetail(service, board.id);
    expect(latestActivity(finalDetail, card.id)?.detail).toMatchObject({ verdict: 'accepted', attempt: 1 });

    // D6：收尾指令发给提交人 alice，而不是当前 assignee（评审人 bob）。
    const submitterQueue = await api(service, `/v1/projects/demo/commands?workerId=${alice.id}&waitMs=0`);
    expect(submitterQueue.status).toBe(200);
    const { items } = (await submitterQueue.json()) as { items: DispatchCommand[] };
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      workerId: alice.id,
      kind: 'session_end',
      reason: `card:${card.id}`,
      status: 'delivered',
    });
    // 评审人 bob 的会话不能被收尾。
    const reviewerQueue = await api(service, `/v1/projects/demo/commands?workerId=${bob.id}&waitMs=0`);
    expect(reviewerQueue.status).toBe(204);
  });

  it('reject：回「进行中」+ reviewed(attempt=2)；未重新提交不能再次验收；再提交证据替换不重复', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const card = await createCard(service, board.id, { title: '会打回', assignee: alice.id });
    const first = (await (
      await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id })
    ).json()) as Card;

    const rejectedResponse = await reviewCard(service, board.id, card.id, {
      rev: first.rev,
      verdict: 'rejected',
      note: '缺边界用例',
      actor: bob.id,
    });
    expect(rejectedResponse.status).toBe(200);
    const rejected = (await rejectedResponse.json()) as Card;
    expect(rejected.status).toBe('open');

    const afterReject = await boardDetail(service, board.id);
    expect(rejected.columnId).toBe(columnByName(afterReject, '进行中').id);
    expect(latestActivity(afterReject, card.id)?.detail).toMatchObject({
      verdict: 'rejected',
      note: '缺边界用例',
      attempt: 2,
    });

    // 最近一次活动是 reviewed，不是 submitted → 不能直接再次验收。
    const skipped = await reviewCard(service, board.id, card.id, {
      rev: rejected.rev,
      verdict: 'accepted',
      note: '跳过提交',
      actor: bob.id,
    });
    expect(skipped.status).toBe(409);
    expect(((await skipped.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'submit_required',
    );

    // 返工后重新提交：证据段替换（只剩一段、旧内容被换掉）。
    const secondEvidence = {
      ...evidence,
      commit: 'def5678',
      files: ['packages/service/src/domain/board.ts'],
      unverified: ['未跑全量 e2e'],
    };
    const second = (await (
      await submitCard(service, board.id, card.id, {
        rev: rejected.rev,
        evidence: secondEvidence,
        actor: alice.id,
      })
    ).json()) as Card;
    const afterResubmit = await boardDetail(service, board.id);
    const detailText = afterResubmit.cards.find((item) => item.id === card.id)?.detail ?? '';
    expect(detailText.split('## 提交证据')).toHaveLength(2);
    expect(detailText).toContain('- commit：def5678');
    expect(detailText).not.toContain('- commit：abc1234');
    expect(detailText).toContain('- 未验证：\n  - 未跑全量 e2e');

    const acceptedResponse = await reviewCard(service, board.id, card.id, {
      rev: second.rev,
      verdict: 'accepted',
      note: '通过',
      actor: bob.id,
    });
    expect(acceptedResponse.status).toBe(200);
    const accepted = (await acceptedResponse.json()) as Card;
    expect(accepted.status).toBe('done');
    const finalDetail = await boardDetail(service, board.id);
    expect(latestActivity(finalDetail, card.id)?.detail).toMatchObject({
      verdict: 'accepted',
      attempt: 2,
    });
  });

  it('作者不能自验：actor === assignee → 403 self_review_forbidden', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const card = await createCard(service, board.id, { title: '自验被拒', assignee: alice.id });
    const submitted = (await (
      await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id })
    ).json()) as Card;

    const response = await reviewCard(service, board.id, card.id, {
      rev: submitted.rev,
      verdict: 'accepted',
      note: '自己说自己行',
      actor: alice.id,
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'self_review_forbidden',
    );

    const detail = await boardDetail(service, board.id);
    const unchanged = detail.cards.find((item) => item.id === card.id);
    expect(unchanged?.status).toBe('open');
    expect(unchanged?.rev).toBe(submitted.rev);
    expect(latestActivity(detail, card.id)?.action).toBe('submitted');
  });

  it('没提交不能验收（最近一次活动不是 submitted）', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const card = await createCard(service, board.id, { title: '直接验收', assignee: alice.id });

    const neverSubmitted = await reviewCard(service, board.id, card.id, {
      rev: 1,
      verdict: 'accepted',
      note: '跳步',
      actor: bob.id,
    });
    expect(neverSubmitted.status).toBe(409);
    expect(
      ((await neverSubmitted.json()) as { error: { details: { code: string } } }).error.details.code,
    ).toBe('submit_required');

    // 提交后又被移动：最近一次活动是 moved，仍不能验收。
    const submitted = (await (
      await submitCard(service, board.id, card.id, { rev: 1, evidence: { ...evidence, unverified: [] }, actor: alice.id })
    ).json()) as Card;
    const detail = await boardDetail(service, board.id);
    const todo = columnByName(detail, '待办');
    const moved = await moveCard(service, board.id, card.id, { rev: submitted.rev, columnId: todo.id, actor: alice.id });
    expect(moved.status).toBe(200);
    const movedCard = (await moved.json()) as Card;
    const blocked = await reviewCard(service, board.id, card.id, {
      rev: movedCard.rev,
      verdict: 'accepted',
      note: '不是提交后直接验收',
      actor: bob.id,
    });
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'submit_required',
    );
  });

  it('工人直接置 done 被拒；人工（actor=user）可直接 done；被拒后也不能绕过', async () => {
    const service = await start(tempHome());
    await createProject(service);
    const board = await createBoard(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const card = await createCard(service, board.id, { title: '不许跳步', assignee: alice.id });

    const direct = await patchCard(service, board.id, card.id, { rev: 1, status: 'done', actor: alice.id });
    expect(direct.status).toBe(409);
    expect(((await direct.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'review_required',
    );

    // 被 reject 之后仍未 accepted，工人再直接 done 还是拒绝。
    const submitted = (await (
      await submitCard(service, board.id, card.id, { rev: 1, evidence, actor: alice.id })
    ).json()) as Card;
    const rejected = (await (
      await reviewCard(service, board.id, card.id, {
        rev: submitted.rev,
        verdict: 'rejected',
        note: '还不行',
        actor: bob.id,
      })
    ).json()) as Card;
    const afterReject = await patchCard(service, board.id, card.id, {
      rev: rejected.rev,
      status: 'done',
      actor: alice.id,
    });
    expect(afterReject.status).toBe(409);
    expect(((await afterReject.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'review_required',
    );

    // 人工验收放行（actor=user）。
    const human = await patchCard(service, board.id, card.id, { rev: rejected.rev, status: 'done', actor: 'user' });
    expect(human.status).toBe(200);
    expect(((await human.json()) as Card).status).toBe('done');
  });
});
