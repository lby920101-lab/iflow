/**
 * P5 端到端：**工具侧**（plugin tools）与 **SPA/HTTP 侧** 走同一领域层，行为一致（验收 4/5）。
 *
 * 这里不 mock 服务：真的起 iflow-service，工具用真的 ServiceClient 调 REST，
 * 再用 HTTP 读回同一份数据比对。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Board, BoardDetail, Card, DispatchQueue, WikiPageDetail, Worker } from '@iflow/shared';
import type { HostToolDefinition } from '../src/host.js';
import { createServiceClient, type ServiceClient } from '../src/service/client.js';
import type { WorkerSessionManager } from '../src/session/manager.js';
import { createBoardTools } from '../src/tools/board-tools.js';
import { createWikiTools } from '../src/tools/wiki-tools.js';
import type { ToolRuntime, ToolTextResult } from '../src/tools/common.js';
import { createLogger } from '../../service/src/logger.js';
import { startService, type StartedService } from '../../service/src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  homes.push(fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-p5-e2e-')));
  return homes[homes.length - 1] as string;
}

async function start(): Promise<StartedService> {
  const service = await startService({
    home: tempHome(),
    token: 'e2e-token',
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

function toolRuntime(service: StartedService, client: ServiceClient, workerId: string): ToolRuntime {
  const sessions = {
    workerIdForSession: (sessionId: string) => (sessionId === 'sess-e2e' ? workerId : undefined),
    info: () => ({
      project: 'demo',
      workerId,
      sessionId: 'sess-e2e',
      cwd: 'D:/work',
      presetId: 'standard',
      statusVersion: 1,
    }),
  } as unknown as WorkerSessionManager;
  return {
    getClient: () => client,
    sessions,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
}

async function run(tools: HostToolDefinition[], name: string, args: Record<string, unknown>): Promise<ToolTextResult> {
  const tool = tools.find((item) => item.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return (await tool.execute(args, { agent: { id: 'sess-e2e' } })) as ToolTextResult;
}

function parse<T>(result: ToolTextResult): T {
  return JSON.parse(result.data) as T;
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('P5 端到端：工具侧与 SPA 同一领域层', () => {
  it('board_* 工具写入后，SPA 读路径（GET /boards）看到同一份数据，且指派产生 work_request', async () => {
    const service = await start();
    expect((await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'demo' }) })).status).toBe(201);
    const workerResponse = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'Alice', presetId: 'standard' }),
    });
    const worker = (await workerResponse.json()) as Worker;

    const client = createServiceClient({ runtime: service.runtime, timeoutMs: 10_000 });
    const runtime = toolRuntime(service, client, worker.id);
    const boardTools = createBoardTools(runtime);

    const created = await run(boardTools, 'board_create', { name: 'P5 验收板' });
    expect(created.ok).toBe(true);
    const boardId = parse<{ board: Board }>(created).board.id;

    const added = await run(boardTools, 'board_add_card', {
      boardId,
      title: '用工具加的卡',
      assignee: worker.id,
      detail: '来自 board_add_card',
    });
    expect(added.ok).toBe(true);
    const card = parse<Card>(added);
    expect(card.rev).toBe(1);

    // SPA 侧走同一个 GET：看板快照里能看到工具写的卡。
    const detailResponse = await api(service, `/v1/projects/demo/boards/${boardId}`);
    const detail = (await detailResponse.json()) as BoardDetail;
    expect(detail.cards.map((item) => item.id)).toContain(card.id);
    expect(detail.cards.find((item) => item.id === card.id)?.detail).toBe('来自 board_add_card');

    // 指派 → work_request(source=board, interactive, dedupeKey=card:{id}:{rev})。
    const queue = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
    const request = queue.requests.find((item) => item.source === 'board');
    expect(request).toMatchObject({
      workerId: worker.id,
      sourceRef: card.id,
      priority: 'interactive',
      dedupeKey: `card:${card.id}:1`,
    });

    // 工具移动 → SPA 读路径看到同一列；rev 递增。
    const columnId = detail.columns[1]?.id ?? '';
    const moved = await run(boardTools, 'board_move_card', { boardId, cardId: card.id, rev: 1, columnId });
    expect(moved.ok).toBe(true);
    expect(parse<Card>(moved)).toMatchObject({ columnId, rev: 2 });
    const afterMove = (await (await api(service, `/v1/projects/demo/boards/${boardId}`)).json()) as BoardDetail;
    expect(afterMove.cards.find((item) => item.id === card.id)).toMatchObject({ columnId, rev: 2 });
  });

  it('wiki_* 工具写入 / 回滚后，SPA 读路径看到同一版本历史与检索结果', async () => {
    const service = await start();
    expect((await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'demo' }) })).status).toBe(201);
    const workerResponse = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'Alice', presetId: 'standard' }),
    });
    const worker = (await workerResponse.json()) as Worker;

    const client = createServiceClient({ runtime: service.runtime, timeoutMs: 10_000 });
    const wikiTools = createWikiTools(toolRuntime(service, client, worker.id));

    const created = await run(wikiTools, 'wiki_create_page', {
      title: '频道预算规则',
      bodyMd: '本月预算 100 元。',
    });
    expect(created.ok).toBe(true);
    const pageId = parse<{ page: { id: string } }>(created).page.id;

    const updated = await run(wikiTools, 'wiki_update_page', {
      pageId,
      rev: 1,
      bodyMd: '本月预算 200 元。',
      note: '调额',
    });
    expect(updated.ok).toBe(true);
    expect(parse<{ page: { currentRev: number } }>(updated).page.currentRev).toBe(2);

    // 旧 rev 保存 → 工具返回 409 提示，不覆盖。
    const stale = await run(wikiTools, 'wiki_update_page', { pageId, rev: 1, bodyMd: '覆盖失败' });
    expect(stale.ok).toBe(false);
    expect(stale.message).toContain('currentRev=2');

    // SPA 读路径：当前 r2，历史 2 条。
    const detail = (await (await api(service, `/v1/projects/demo/wiki/pages/${pageId}`)).json()) as WikiPageDetail;
    expect(detail.page.currentRev).toBe(2);
    expect(detail.revision.bodyMd).toBe('本月预算 200 元。');
    expect(detail.history).toHaveLength(2);

    // SPA 侧回滚到 r1 → 新 r3，内容回到旧版；工具读到同一份。
    const rollback = await api(service, `/v1/projects/demo/wiki/pages/${pageId}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ rev: 1, author: 'user' }),
    });
    expect(rollback.status).toBe(200);
    const rolled = (await rollback.json()) as WikiPageDetail;
    expect(rolled.page.currentRev).toBe(3);
    expect(rolled.revision.bodyMd).toBe('本月预算 100 元。');

    const read = await run(wikiTools, 'wiki_read_page', { pageId });
    const readData = parse<{ revision: { rev: number; bodyMd: string }; history: unknown[] }>(read);
    expect(readData.revision).toMatchObject({ rev: 3, bodyMd: '本月预算 100 元。' });
    expect(readData.history).toHaveLength(3);

    // 检索：3 字走 trigram、2 字走 LIKE；工具与 SPA 的 /wiki/search 一致。
    const toolSearch = await run(wikiTools, 'wiki_search', { q: '本月预算' });
    expect(toolSearch.ok).toBe(true);
    expect(parse<{ mode: string; items: Array<{ pageId: string }> }>(toolSearch).mode).toBe('trigram');
    const httpSearch = (await (
      await api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent('预算')}`)
    ).json()) as { mode: string; items: Array<{ page: { id: string } }> };
    expect(httpSearch.mode).toBe('like');
    expect(httpSearch.items[0]?.page.id).toBe(pageId);
  });
});
