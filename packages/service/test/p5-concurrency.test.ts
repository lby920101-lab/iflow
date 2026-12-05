/**
 * P5 验收：并发 CAS、版本不丢、检索一致性、1k 页检索 P95（T5.8）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Board, BoardDetail, Card, WikiPageDetail, WikiRevisionSummary } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-p5-race-'));
  homes.push(home);
  return home;
}

async function start(): Promise<StartedService> {
  const service = await startService({
    home: tempHome(),
    token: 'race-token',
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

async function setup(service: StartedService, slug = 'demo'): Promise<void> {
  expect(
    (await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug, name: slug }) })).status,
  ).toBe(201);
}

async function createBoard(service: StartedService): Promise<Board> {
  const response = await api(service, '/v1/projects/demo/boards', {
    method: 'POST',
    body: JSON.stringify({ name: '并发板' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Board;
}

async function createCard(service: StartedService, boardId: string, body: Record<string, unknown>): Promise<Card> {
  const response = await api(service, `/v1/projects/demo/boards/${boardId}/cards`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Card;
}

async function createPage(service: StartedService, body: Record<string, unknown>): Promise<WikiPageDetail> {
  const response = await api(service, '/v1/projects/demo/wiki/pages', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as WikiPageDetail;
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('P5 验收：并发与一致性', () => {
  it('两/多路并发改卡：只有一个成功，其余 409 且拿到最新值，不丢更新', async () => {
    const service = await start();
    await setup(service);
    const board = await createBoard(service);
    const card = await createCard(service, board.id, { title: '初始', detail: '' });
    expect(card.rev).toBe(1);

    const attempts = ['A', 'B', 'C', 'D', 'E'];
    const responses = await Promise.all(
      attempts.map((name) =>
        api(service, `/v1/projects/demo/boards/${board.id}/cards/${card.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ rev: 1, title: `由 ${name} 修改` }),
        }),
      ),
    );
    const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409, 409, 409, 409]);

    const winnerIndex = responses.findIndex((response) => response.status === 200);
    const winner = (await responses[winnerIndex]?.json()) as Card;
    expect(winner.rev).toBe(2);
    const winnerTitle = attempts[winnerIndex] as string;

    const detail = (await (await api(service, '/v1/projects/demo/boards/' + board.id)).json()) as BoardDetail;
    const final = detail.cards.find((item) => item.id === card.id);
    expect(final).toMatchObject({ rev: 2, title: `由 ${winnerTitle} 修改` });

    // 每个冲突响应都带回「当前卡片」，调用方可以直接重试或展示，不会以为自己的写成功。
    for (let index = 0; index < responses.length; index += 1) {
      if (index === winnerIndex) continue;
      const body = (await responses[index]?.json()) as {
        error: { details: { code: string; expectedRev: number; current: Card } };
      };
      expect(body.error.details.code).toBe('card_conflict');
      expect(body.error.details.expectedRev).toBe(2);
      expect(body.error.details.current.rev).toBe(2);
      expect(body.error.details.current.title).toBe(`由 ${winnerTitle} 修改`);
    }
  });

  it('并发保存百科同一 rev：只有一次成功，历史行只增不减', async () => {
    const service = await start();
    await setup(service);
    const page = await createPage(service, { title: '并发页', bodyMd: 'v1' });

    const responses = await Promise.all(
      ['A', 'B', 'C'].map((name) =>
        api(service, `/v1/projects/demo/wiki/pages/${page.page.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ rev: 1, bodyMd: `${name} 写入`, author: name }),
        }),
      ),
    );
    const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409, 409]);

    const detail = (await (
      await api(service, `/v1/projects/demo/wiki/pages/${page.page.id}`)
    ).json()) as WikiPageDetail;
    expect(detail.page.currentRev).toBe(2);
    expect(detail.history).toHaveLength(2);
    expect(detail.revision.bodyMd).toMatch(/^[ABC] 写入$/);

    // 历史 r1 仍是原始内容（没有被并发写覆盖）。
    const r1 = (await (
      await api(service, `/v1/projects/demo/wiki/pages/${page.page.id}/revisions/1`)
    ).json()) as { bodyMd: string };
    expect(r1.bodyMd).toBe('v1');
  });

  it('检索随保存增量更新：旧正文/旧标题不再命中，新内容立即可搜', async () => {
    const service = await start();
    await setup(service);
    const page = await createPage(service, { title: '旧标题甲', bodyMd: '旧正文乙，包含独特词丙丁戊。' });

    const before = (await (
      await api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent('旧正文乙')}`)
    ).json()) as { items: unknown[] };
    expect(before.items).toHaveLength(1);

    const saved = await api(service, `/v1/projects/demo/wiki/pages/${page.page.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ rev: 1, title: '新标题己', bodyMd: '新正文庚，包含独特词辛壬癸。' }),
    });
    expect(saved.status).toBe(200);

    const oldBody = (await (
      await api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent('旧正文乙')}`)
    ).json()) as { items: unknown[] };
    expect(oldBody.items).toHaveLength(0);
    const oldTitle = (await (
      await api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent('旧标题甲')}`)
    ).json()) as { items: unknown[] };
    expect(oldTitle.items).toHaveLength(0);

    const newBody = (await (
      await api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent('新正文庚')}`)
    ).json()) as { items: Array<{ snippet: string }> };
    expect(newBody.items).toHaveLength(1);
    expect(newBody.items[0]?.snippet).toContain('[新正文庚]');
    const newTitle = (await (
      await api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent('新标题己')}`)
    ).json()) as { items: Array<{ titleSnippet: string }> };
    expect(newTitle.items).toHaveLength(1);
    expect(newTitle.items[0]?.titleSnippet).toContain('[新标题己]');

    // 历史仍可读（版本没被删）。
    const history = (await (
      await api(service, `/v1/projects/demo/wiki/pages/${page.page.id}/revisions`)
    ).json()) as { items: WikiRevisionSummary[] };
    expect(history.items.map((item) => item.rev)).toEqual([2, 1]);
  });

  it(
    '1k 页规模下全文检索 P95 < 300ms（标题 + 正文都索引）',
    async () => {
      const service = await start();
      await setup(service);
      for (let index = 0; index < 1_000; index += 1) {
        await createPage(service, {
          title: `第 ${index} 号页面`,
          bodyMd: `编号 ${index} 的预算说明：本页记录频道预算与结算规则。`,
          tags: ['预算'],
        });
      }

      const queries = ['预算', '频道预算', '结算规则', '第 999 号页面'];
      const timings: number[] = [];
      for (let round = 0; round < 5; round += 1) {
        for (const query of queries) {
          const start = performance.now();
          const response = await api(service, `/v1/projects/demo/wiki/search?q=${encodeURIComponent(query)}`);
          expect(response.status).toBe(200);
          const body = (await response.json()) as { items: unknown[] };
          expect(body.items.length).toBeGreaterThan(0);
          timings.push(performance.now() - start);
        }
      }
      timings.sort((a, b) => a - b);
      const p95 = timings[Math.floor((timings.length - 1) * 0.95)] as number;
      expect(p95).toBeLessThan(300);
    },
    90_000,
  );
});
