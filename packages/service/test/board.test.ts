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
  DispatchQueue,
  EventRecord,
  Worker,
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
