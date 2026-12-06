import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ApiTokenCreated,
  Board,
  Channel,
  Message,
  Overview,
  Project,
  Worker,
} from '@iflow/shared';
import { OverviewSchema } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';
import { projectLayout } from '../src/domain/projects.js';
import { openProjectStore } from '../src/store/project.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

async function start(now?: () => number): Promise<StartedService> {
  const service = await startService({
    home: tempDir('iflow-overview-home-'),
    dshHome: tempDir('iflow-overview-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, maxAttempts: 3, longPollMaxMs: 1_000 },
    tick: { intervalMs: 60_000 },
    ...(now === undefined ? {} : { now }),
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

async function createProject(service: StartedService, slug: string): Promise<Project> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, timezone: 'Asia/Shanghai' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

async function createWorker(service: StartedService, slug: string, name = '工人 A'): Promise<Worker> {
  const response = await api(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function createChannel(service: StartedService, slug: string, name = 'general', msgLimit?: number): Promise<Channel> {
  const response = await api(service, `/v1/projects/${slug}/channels`, {
    method: 'POST',
    body: JSON.stringify({ name, ...(msgLimit === undefined ? {} : { msgLimit }) }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Channel;
}

async function sendMessage(service: StartedService, slug: string, channelId: string, body: string): Promise<Message> {
  const response = await api(service, `/v1/projects/${slug}/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { message: Message }).message;
}

async function createCard(service: StartedService, slug: string, title = '卡片'): Promise<Board> {
  const boardResponse = await api(service, `/v1/projects/${slug}/boards`, {
    method: 'POST',
    body: JSON.stringify({ name: 'board' }),
  });
  expect(boardResponse.status).toBe(201);
  const board = (await boardResponse.json()) as Board;
  const cardResponse = await api(service, `/v1/projects/${slug}/boards/${board.id}/cards`, {
    method: 'POST',
    body: JSON.stringify({ title }),
  });
  expect(cardResponse.status).toBe(201);
  return board;
}

async function overview(service: StartedService, query = ''): Promise<Response> {
  return api(service, `/v1/overview${query}`);
}

async function parseOverview(response: Response): Promise<Overview> {
  expect(response.status).toBe(200);
  return OverviewSchema.parse(await response.json());
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close()));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

describe('GET /v1/overview (P16 B2a)', () => {
  it('requires a local token and rejects ext tokens', async () => {
    const service = await start();
    const unauth = await fetch(`http://127.0.0.1:${service.port}/v1/overview`);
    expect(unauth.status).toBe(401);

    const project = await createProject(service, 'demo');
    const tokenResponse = await api(service, `/v1/projects/${project.slug}/admin/tokens`, {
      method: 'POST',
      body: JSON.stringify({ name: 'ext', scopes: ['read'] }),
    });
    expect(tokenResponse.status).toBe(201);
    const token = (await tokenResponse.json()) as ApiTokenCreated;
    const extResponse = await fetch(`http://127.0.0.1:${service.port}/v1/overview`, {
      headers: { authorization: `Bearer ${token.token}` },
    });
    expect(extResponse.status).toBe(403);

    expect((await overview(service)).status).toBe(200);
  });

  it('returns a stable empty payload with zero projects', async () => {
    const service = await start();
    const body = await parseOverview(await overview(service));
    expect(body.stats).toEqual({
      projects: 0,
      archivedProjects: 0,
      workers: 0,
      openCards: 0,
      messagesToday: 0,
    });
    expect(body.projects).toEqual([]);
    expect(body.activity).toEqual([]);
    expect(body.alerts).toEqual([]);
    expect(body.truncated).toBe(false);
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false);
  });

  it('aggregates active projects only and lists archived ones separately', async () => {
    const service = await start();
    await createProject(service, 'alpha');
    await createProject(service, 'beta');
    await createProject(service, 'arch');
    await createWorker(service, 'alpha', 'A1');
    await createWorker(service, 'alpha', 'A2');
    await createWorker(service, 'beta', 'B1');
    await createWorker(service, 'arch', 'ARCH1');
    await createCard(service, 'alpha');
    await createCard(service, 'arch');
    const channelA = await createChannel(service, 'alpha');
    await sendMessage(service, 'alpha', channelA.id, 'hello alpha');
    const channelArch = await createChannel(service, 'arch');
    await sendMessage(service, 'arch', channelArch.id, 'hello arch');
    const archWorker = await createWorker(service, 'arch', 'ARCH2');
    await api(service, `/v1/projects/arch/workers/${archWorker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({
        status: 'attention',
        statusVersion: archWorker.statusVersion,
        attentionReason: 'timeout',
      }),
    });
    const archived = await api(service, '/v1/projects/arch', { method: 'DELETE' });
    expect(archived.status).toBe(200);

    const active = await parseOverview(await overview(service));
    expect(active.stats).toEqual({
      projects: 2,
      archivedProjects: 1,
      workers: 3,
      openCards: 1,
      messagesToday: 1,
    });
    expect(active.projects.map((project) => project.slug).sort()).toEqual(['alpha', 'beta']);
    const activeOnly = await parseOverview(await overview(service, '?includeArchived=0'));
    expect(activeOnly.projects.map((project) => project.slug).sort()).toEqual(['alpha', 'beta']);
    expect(activeOnly.stats.projects).toBe(2);
    expect(activeOnly.stats.archivedProjects).toBe(1);

    const withArchived = await parseOverview(await overview(service, '?includeArchived=1'));
    expect(withArchived.projects).toHaveLength(3);
    const archCard = withArchived.projects.find((project) => project.slug === 'arch');
    expect(archCard?.archivedAt).not.toBeNull();
    expect(archCard?.workers.total).toBe(2);
    expect(archCard?.alerts).toContain('worker_attention');
    expect(withArchived.alerts.some((alert) => alert.projectSlug === 'arch')).toBe(false);
    expect(withArchived.stats).toEqual(activeOnly.stats);
    expect(withArchived.stats.archivedProjects).toBe(1);

    const a = withArchived.projects.find((project) => project.slug === 'alpha');
    expect(a?.workers).toEqual({ total: 2, idle: 2, running: 0, waiting: 0, attention: 0, paused: 0 });
    expect(a?.cards).toEqual({ open: 1, done: 0 });
    expect(a?.messages).toEqual({ today: 1, total: 1 });
    expect(a?.lastMessage?.preview).toBe('hello alpha');
  });

  it('does not raise alerts for paused workers', async () => {
    const service = await start();
    await createProject(service, 'paused');
    const worker = await createWorker(service, 'paused');
    const paused = await api(service, `/v1/projects/paused/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'paused', statusVersion: worker.statusVersion }),
    });
    expect(paused.status).toBe(200);

    const body = await parseOverview(await overview(service));
    expect(body.projects[0]?.workers.paused).toBe(1);
    expect(body.alerts).toEqual([]);
    expect(body.projects[0]?.alerts).toEqual([]);
  });

  it('builds a plain-text lastMessage preview capped at 80 chars', async () => {
    const service = await start();
    await createProject(service, 'preview');
    const channel = await createChannel(service, 'preview');
    await sendMessage(service, 'preview', channel.id, `**bold** <b>html</b>\n\n${'x'.repeat(120)}`);

    const body = await parseOverview(await overview(service));
    const message = body.projects[0]?.lastMessage;
    expect(message).not.toBeNull();
    expect(message?.seq).toBe(1);
    expect(message?.senderName.length).toBeGreaterThan(0);
    expect(message?.preview.length).toBeLessThanOrEqual(80);
    expect(message?.preview.startsWith('bold html')).toBe(true);
    expect(message?.preview).not.toContain('**');
    expect(message?.preview).not.toContain('<b>');
    expect(message?.preview).not.toContain('\n');

    await sendMessage(service, 'preview', channel.id, '😀'.repeat(100));
    const emojiBody = await parseOverview(await overview(service));
    const emojiPreview = emojiBody.projects[0]?.lastMessage?.preview ?? '';
    expect(Array.from(emojiPreview)).toHaveLength(80);
    expect(emojiPreview.length).toBeLessThanOrEqual(160);

    await createProject(service, 'empty');
    const all = await parseOverview(await overview(service));
    const empty = all.projects.find((project) => project.slug === 'empty');
    expect(empty?.lastMessage).toBeNull();
  });

  it('honours activityLimit 1–50 and returns newest activity first', async () => {
    let nowMs = Date.parse('2026-12-06T02:00:00Z');
    const service = await start(() => nowMs);
    await createProject(service, 'activity');
    const channel = await createChannel(service, 'activity');
    for (let i = 1; i <= 25; i += 1) {
      nowMs += 1000;
      await sendMessage(service, 'activity', channel.id, `message ${i}`);
    }

    const defaultBody = await parseOverview(await overview(service));
    expect(defaultBody.activity).toHaveLength(20);
    expect(defaultBody.activity[0]?.ref.messageSeq).toBe(25);
    const times = defaultBody.activity.map((item) => item.at);
    expect([...times].sort((a, b) => b.localeCompare(a))).toEqual(times);

    const one = await parseOverview(await overview(service, '?activityLimit=1'));
    expect(one.activity).toHaveLength(1);
    expect(one.activity[0]?.ref.messageSeq).toBe(25);

    expect((await overview(service, '?activityLimit=0')).status).toBe(400);
    expect((await overview(service, '?activityLimit=51')).status).toBe(400);
    expect((await overview(service, '?activityLimit=abc')).status).toBe(400);
  });

  it('counts today messages by the project timezone, not the browser timezone', async () => {
    let nowMs = Date.parse('2026-01-01T15:59:00Z'); // 23:59 Asia/Shanghai
    const service = await start(() => nowMs);
    const project = await createProject(service, 'tz');
    const channel = await createChannel(service, 'tz');
    const before = await sendMessage(service, 'tz', channel.id, 'before midnight');
    nowMs = Date.parse('2026-01-01T16:01:00Z'); // 00:01 Asia/Shanghai
    const after = await sendMessage(service, 'tz', channel.id, 'after midnight');
    // ChannelService 使用真实时钟；为了让跨日边界可控，直接把两条消息的时间改到目标时刻。
    const store = openProjectStore(projectLayout(project.rootPath).dbFile, project.id);
    store.db
      .prepare(`UPDATE message SET created_at = ? WHERE channel_id = ? AND seq = ?`)
      .run('2026-01-01T15:59:00.000Z', channel.id, before.seq);
    store.db
      .prepare(`UPDATE message SET created_at = ? WHERE channel_id = ? AND seq = ?`)
      .run('2026-01-01T16:01:00.000Z', channel.id, after.seq);
    store.close();

    const body = await parseOverview(await overview(service));
    expect(body.projects[0]?.messages).toEqual({ today: 1, total: 2 });
    expect(body.stats.messagesToday).toBe(1);
  });

  it('raises channel_overflow for an overflow archive event', async () => {
    const service = await start();
    await createProject(service, 'overflow');
    const channel = await createChannel(service, 'overflow', 'small', 1);
    await sendMessage(service, 'overflow', channel.id, 'first');
    const overflow = await api(service, `/v1/projects/overflow/channels/${channel.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body: 'second' }),
    });
    expect(overflow.status).not.toBe(201);

    const body = await parseOverview(await overview(service));
    expect(body.alerts.some((alert) => alert.code === 'channel_overflow')).toBe(true);
    expect(body.projects[0]?.alerts).toContain('channel_overflow');
  });

  it('keeps user activity after a burst of internal events and filters status noise', async () => {
    const service = await start();
    const project = await createProject(service, 'noise');
    const channel = await createChannel(service, 'noise');
    await sendMessage(service, 'noise', channel.id, 'visible message');
    const worker = await createWorker(service, 'noise', '噪声工人');
    const running = await api(service, `/v1/projects/noise/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'running', statusVersion: worker.statusVersion }),
    });
    const runningWorker = ((await running.json()) as { worker: Worker }).worker;
    const idle = await api(service, `/v1/projects/noise/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'idle', statusVersion: runningWorker.statusVersion }),
    });
    const idleWorker = ((await idle.json()) as { worker: Worker }).worker;

    const store = openProjectStore(projectLayout(project.rootPath).dbFile, project.id);
    for (let i = 0; i < 50; i += 1) store.appendEvent('usage/recorded', { i });
    for (let i = 0; i < 50; i += 1) store.appendEvent('work/queued', { i });
    store.close();

    const before = await parseOverview(await overview(service));
    expect(before.activity.some((item) => item.kind === 'message')).toBe(true);
    expect(before.activity.some((item) => item.type === 'usage/recorded' || item.type === 'work/queued')).toBe(false);
    expect(before.activity.some((item) => item.type === 'worker/status')).toBe(false);

    const attention = await api(service, `/v1/projects/noise/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({
        status: 'attention',
        statusVersion: idleWorker.statusVersion,
        attentionReason: 'timeout',
      }),
    });
    expect(attention.status).toBe(200);
    const after = await parseOverview(await overview(service));
    expect(after.activity.some((item) => item.type === 'worker/status')).toBe(true);
  });

  it('raises budget_exhausted for an attention worker even without a recent event', async () => {
    const service = await start();
    await createProject(service, 'budget');
    const worker = await createWorker(service, 'budget', '预算工人');
    const response = await api(service, `/v1/projects/budget/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({
        status: 'attention',
        statusVersion: worker.statusVersion,
        attentionReason: 'budget_exhausted',
      }),
    });
    expect(response.status).toBe(200);

    const body = await parseOverview(await overview(service));
    expect(body.projects[0]?.workers.attention).toBe(1);
    expect(body.alerts.map((alert) => alert.code)).toContain('budget_exhausted');
    expect(body.projects[0]?.alerts).toContain('budget_exhausted');
  });

  it('reads only the event tail and uses the (project_id, seq) index', async () => {
    const service = await start();
    const project = await createProject(service, 'tail');
    const store = openProjectStore(projectLayout(project.rootPath).dbFile, project.id);
    for (let i = 0; i < 1000; i += 1) store.appendEvent('bench/event', { i });
    const tail = store.recentEvents(5);
    expect(tail).toHaveLength(5);
    expect(tail[0]?.seq).toBeGreaterThan(tail[4]?.seq ?? 0);
    const plan = store.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT seq, type, payload_json, at FROM event_log
         WHERE project_id = ? ORDER BY seq DESC LIMIT ?`,
      )
      .all(project.id, 5) as unknown as Array<{ detail: string }>;
    expect(plan.some((row) => row.detail.includes('idx_event_log_project_seq'))).toBe(true);
    store.close();
  });

  it('stays within the 10-project latency and response budget', async () => {
    const service = await start();
    for (let i = 0; i < 10; i += 1) {
      const slug = `perf${i}`;
      await createProject(service, slug);
      await createWorker(service, slug, `工人${i}`);
      const channel = await createChannel(service, slug, `channel${i}`);
      await sendMessage(service, slug, channel.id, `hello ${i}`);
    }
    await parseOverview(await overview(service)); // warmup
    const durations: number[] = [];
    let last: Overview | undefined;
    for (let i = 0; i < 15; i += 1) {
      const started = performance.now();
      last = await parseOverview(await overview(service));
      durations.push(performance.now() - started);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.floor(0.95 * (durations.length - 1))] ?? 0;
    expect(last?.projects).toHaveLength(10);
    expect(p95).toBeLessThanOrEqual(150);
    expect(JSON.stringify(last).length).toBeLessThanOrEqual(100_000);
  }, 30_000);
});
