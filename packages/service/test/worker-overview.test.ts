import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  Board,
  BoardDetail,
  Card,
  Channel,
  Project,
  Worker,
  WorkerOverview,
  WorkerTemplate,
} from '@iflow/shared';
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

async function start(): Promise<StartedService> {
  const service = await startService({
    home: tempDir('iflow-overview-home-'),
    dshHome: tempDir('iflow-overview-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, maxAttempts: 3, longPollMaxMs: 1_000 },
    tick: { intervalMs: 60_000 },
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

async function createProject(service: StartedService, slug = 'demo'): Promise<Project> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, timezone: 'Asia/Shanghai' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

async function createWorker(
  service: StartedService,
  body: Record<string, unknown>,
  slug = 'demo',
): Promise<Worker> {
  const response = await api(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function createTemplate(
  service: StartedService,
  body: Record<string, unknown>,
  slug = 'demo',
): Promise<WorkerTemplate> {
  const response = await api(service, `/v1/projects/${slug}/templates`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as WorkerTemplate;
}

async function overview(service: StartedService, workerId: string, slug = 'demo'): Promise<Response> {
  return api(service, `/v1/projects/${slug}/workers/${workerId}/overview`);
}

async function getOverview(service: StartedService, workerId: string, slug = 'demo'): Promise<WorkerOverview> {
  const response = await overview(service, workerId, slug);
  expect(response.status).toBe(200);
  return (await response.json()) as WorkerOverview;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe('worker overview (P16 A2a)', () => {
  it('aggregates worker, permissions, template tools, budget and persona skills', async () => {
    const service = await start();
    const project = await createProject(service);
    const template = await createTemplate(service, {
      name: 'ops',
      persona: 'template persona',
      tools: { deny: ['bash'] },
      listenPolicy: { level: 'mention' },
      defaultBudget: { totalCents: 500, perTaskCents: 50, period: 'day' },
    });
    const worker = await createWorker(service, {
      name: 'Ops',
      templateId: template.id,
      persona: 'Use skill 加载 iflow-collab、iflow-board for collaboration.',
    });

    const first = await getOverview(service, worker.id);
    expect(first.worker).toMatchObject({
      id: worker.id,
      name: 'Ops',
      persona: 'Use skill 加载 iflow-collab、iflow-board for collaboration.',
      kind: 'normal',
      status: 'idle',
      listenPolicy: { level: 'mention' },
    });
    expect(first.permissions).toMatchObject({ createWorker: false, manageHandoffs: true });
    expect(first.tools).toEqual({ allow: [], deny: ['bash'], source: 'template' });
    expect(first.budget).toEqual({
      totalCents: 500,
      perTaskCents: 50,
      period: 'day',
      spentCents: 0,
      remainingCents: 500,
    });
    expect(first.usage).toEqual({ totalCents: 0, todayCents: 0, weekCents: 0 });
    expect(first.skills.declared).toEqual(['iflow-collab', 'iflow-board']);
    expect(first.skills.available).toEqual([]);
    expect(first.skills.derivation).toBe('persona');
    expect(first.roleplay).toEqual({ enabled: false, style: null });
    expect(first.sessions).toEqual([]);
    expect(first.cards).toEqual([]);
    expect(first.channels).toEqual([]);

    fs.mkdirSync(path.join(project.rootPath, 'skills', 'foo'), { recursive: true });
    fs.writeFileSync(path.join(project.rootPath, 'skills', 'foo', 'SKILL.md'), '# foo\n');
    const withSkills = await getOverview(service, worker.id);
    expect(withSkills.skills.available).toEqual(['foo']);
    expect(withSkills.skills.derivation).toBe('persona+skills-dir');
  });

  it('distinguishes worker tool overrides, template tools and no tool config', async () => {
    const service = await start();
    await createProject(service);
    const template = await createTemplate(service, { name: 'tmpl', tools: { deny: ['bash'] } });
    const fromTemplate = await createWorker(service, { name: 'T', templateId: template.id });
    const explicit = await createWorker(service, { name: 'E', tools: { allow: ['read'], deny: ['write'] } });
    const none = await createWorker(service, { name: 'N' });

    expect((await getOverview(service, fromTemplate.id)).tools.source).toBe('template');
    expect((await getOverview(service, explicit.id)).tools).toEqual({
      allow: ['read'],
      deny: ['write'],
      source: 'worker',
    });
    expect((await getOverview(service, none.id)).tools).toEqual({ allow: [], deny: [], source: 'none' });
    // 无 worker_budget 行 → null，而不是伪造默认值。
    expect((await getOverview(service, none.id)).budget).toBeNull();
  });

  it('returns sessions with endedAt/exitReason and caps the list at 10', async () => {
    const service = await start();
    await createProject(service);
    const worker = await createWorker(service, { name: 'Sessions' });
    for (let index = 0; index < 12; index += 1) {
      const response = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions`, {
        method: 'POST',
        body: JSON.stringify({ sessionId: `sess-${index}`, cwd: worker.workspacePath, logRef: null }),
      });
      expect(response.status).toBe(201);
    }
    const open = await getOverview(service, worker.id);
    expect(open.sessions).toHaveLength(10);
    expect(open.sessions[0]?.endedAt).toBeNull();

    const end = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/sess-11/end`, {
      method: 'POST',
      body: JSON.stringify({ exitReason: 'turn_end' }),
    });
    expect(end.status).toBe(200);
    const afterEnd = await getOverview(service, worker.id);
    const ended = afterEnd.sessions.find((session) => session.sessionId === 'sess-11');
    expect(ended?.endedAt).not.toBeNull();
    expect(ended?.exitReason).toBe('turn_end');
  });

  it('includes assigned unarchived cards (open and done) with board/column names', async () => {
    const service = await start();
    await createProject(service);
    const worker = await createWorker(service, { name: 'Cards' });
    const other = await createWorker(service, { name: 'Other' });

    const boardResponse = await api(service, '/v1/projects/demo/boards', {
      method: 'POST',
      body: JSON.stringify({ name: '迭代' }),
    });
    expect(boardResponse.status).toBe(201);
    const board = (await boardResponse.json()) as Board;
    const detailResponse = await api(service, `/v1/projects/demo/boards/${board.id}`);
    const detail = (await detailResponse.json()) as BoardDetail;
    const column = detail.columns[0];
    if (!column) throw new Error('缺少默认列');

    const makeCard = async (body: Record<string, unknown>): Promise<Card> => {
      const response = await api(service, `/v1/projects/demo/boards/${board.id}/cards`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(201);
      return (await response.json()) as Card;
    };
    const open = await makeCard({ title: 'open card', columnId: column.id, assignee: worker.id });
    const done = await makeCard({ title: 'done card', columnId: column.id, assignee: worker.id, status: 'done' });
    await makeCard({ title: 'other card', columnId: column.id, assignee: other.id });

    const data = await getOverview(service, worker.id);
    expect(data.cards).toHaveLength(2);
    expect(data.cards).toEqual(
      expect.arrayContaining([
        {
          boardId: board.id,
          boardName: '迭代',
          columnId: column.id,
          columnName: column.name,
          cardId: open.id,
          title: 'open card',
          status: 'open',
        },
        {
          boardId: board.id,
          boardName: '迭代',
          columnId: column.id,
          columnName: column.name,
          cardId: done.id,
          title: 'done card',
          status: 'done',
        },
      ]),
    );
  });

  it('includes channels with listenLevel and archivedAt', async () => {
    const service = await start();
    await createProject(service);
    const worker = await createWorker(service, { name: 'Channels' });

    const activeResponse = await api(service, '/v1/projects/demo/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'general', msgLimit: 500 }),
    });
    const active = (await activeResponse.json()) as Channel;
    expect(
      (
        await api(service, `/v1/projects/demo/channels/${active.id}/members`, {
          method: 'POST',
          body: JSON.stringify({ workerId: worker.id, listenLevel: 'mention' }),
        })
      ).status,
    ).toBe(201);

    const archivedResponse = await api(service, '/v1/projects/demo/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'old', msgLimit: 500 }),
    });
    const archived = (await archivedResponse.json()) as Channel;
    await api(service, `/v1/projects/demo/channels/${archived.id}/members`, {
      method: 'POST',
      body: JSON.stringify({ workerId: worker.id, listenLevel: 'silent' }),
    });
    expect(
      (
        await api(service, `/v1/projects/demo/channels/${archived.id}/archive`, {
          method: 'POST',
          body: JSON.stringify({ actorId: 'user' }),
        })
      ).status,
    ).toBe(200);

    const data = await getOverview(service, worker.id);
    expect(data.channels).toEqual(
      expect.arrayContaining([
        { channelId: active.id, name: 'general', listenLevel: 'mention', archivedAt: null },
        {
          channelId: archived.id,
          name: 'old',
          listenLevel: 'silent',
          archivedAt: expect.any(String) as unknown as string,
        },
      ]),
    );
  });

  it('is read-only, returns 404 across projects and for unknown workers', async () => {
    const service = await start();
    await createProject(service);
    await createProject(service, 'other');
    const worker = await createWorker(service, { name: 'ReadOnly' });
    const foreign = await createWorker(service, { name: 'Foreign' }, 'other');

    const boardResponse = await api(service, '/v1/projects/demo/boards', {
      method: 'POST',
      body: JSON.stringify({ name: 'readonly' }),
    });
    const board = (await boardResponse.json()) as Board;
    const detail = (await (await api(service, `/v1/projects/demo/boards/${board.id}`)).json()) as BoardDetail;
    const column = detail.columns[0];
    if (!column) throw new Error('缺少默认列');
    const cardResponse = await api(service, `/v1/projects/demo/boards/${board.id}/cards`, {
      method: 'POST',
      body: JSON.stringify({ title: 'readonly card', columnId: column.id, assignee: worker.id }),
    });
    const card = (await cardResponse.json()) as Card;
    const channelResponse = await api(service, '/v1/projects/demo/channels', {
      method: 'POST',
      body: JSON.stringify({ name: 'readonly', msgLimit: 500 }),
    });
    const channel = (await channelResponse.json()) as Channel;
    await api(service, `/v1/projects/demo/channels/${channel.id}/members`, {
      method: 'POST',
      body: JSON.stringify({ workerId: worker.id, listenLevel: 'mention' }),
    });

    const beforeWorker = (await (await api(service, `/v1/projects/demo/workers/${worker.id}`)).json()) as Worker;
    const beforeCard = (await (
      await api(service, `/v1/projects/demo/boards/${board.id}/cards/${card.id}`)
    ).json()) as Card;
    const beforeChannel = (await (await api(service, `/v1/projects/demo/channels/${channel.id}`)).json()) as Channel;
    expect((await overview(service, worker.id)).status).toBe(200);
    const afterWorker = (await (await api(service, `/v1/projects/demo/workers/${worker.id}`)).json()) as Worker;
    const afterCard = (await (
      await api(service, `/v1/projects/demo/boards/${board.id}/cards/${card.id}`)
    ).json()) as Card;
    const afterChannel = (await (await api(service, `/v1/projects/demo/channels/${channel.id}`)).json()) as Channel;
    expect(afterWorker).toEqual(beforeWorker);
    expect(afterCard.rev).toBe(beforeCard.rev);
    expect(afterCard.updatedAt).toBe(beforeCard.updatedAt);
    expect(afterChannel.msgCount).toBe(beforeChannel.msgCount);

    expect((await overview(service, foreign.id)).status).toBe(404);
    expect((await overview(service, foreign.id, 'other')).status).toBe(200);
    expect((await overview(service, 'missing-worker')).status).toBe(404);
  });
});
