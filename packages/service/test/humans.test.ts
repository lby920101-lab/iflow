import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Channel, ChannelHumanMember, Human, Message, Project, Worker } from '@iflow/shared';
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
    home: tempDir('iflow-human-'),
    dshHome: tempDir('iflow-human-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000 },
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

async function project(service: StartedService, slug = 'demo'): Promise<Project> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, timezone: 'Asia/Shanghai' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

async function createHuman(service: StartedService, body: Record<string, unknown>): Promise<Human> {
  const response = await api(service, '/v1/projects/demo/humans', { method: 'POST', body: JSON.stringify(body) });
  expect(response.status).toBe(201);
  return (await response.json()) as Human;
}

async function createWorker(service: StartedService, name: string): Promise<Worker> {
  const response = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function createChannel(service: StartedService, name = 'general'): Promise<Channel> {
  const response = await api(service, '/v1/projects/demo/channels', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Channel;
}

async function join(service: StartedService, channelId: string, humanId: string): Promise<ChannelHumanMember> {
  const response = await api(service, `/v1/projects/demo/channels/${channelId}/humans`, {
    method: 'POST',
    body: JSON.stringify({ humanId }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as ChannelHumanMember;
}

function send(
  service: StartedService,
  channelId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return api(service, `/v1/projects/demo/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('人工账号（P9）', () => {
  it('creates, lists, updates and isolates humans per project', async () => {
    const service = await start();
    await project(service);

    const human = await createHuman(service, { name: 'alice', note: '本人' });
    expect(human).toMatchObject({ name: 'alice', note: '本人' });
    expect(human.id).toMatch(/[0-9a-f-]{36}/u);

    const list = (await (await api(service, '/v1/projects/demo/humans')).json()) as { items: Human[] };
    expect(list.items.map((item) => item.id)).toEqual([human.id]);

    const duplicate = await api(service, '/v1/projects/demo/humans', {
      method: 'POST',
      body: JSON.stringify({ name: 'alice' }),
    });
    expect(duplicate.status).toBe(409);

    const renamed = await api(service, `/v1/projects/demo/humans/${human.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Alice' }),
    });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as Human).name).toBe('Alice');

    await project(service, 'other');
    const cross = await api(service, `/v1/projects/other/humans/${human.id}`);
    expect(cross.status).toBe(404);
  });

  it('lets a human join a channel, send kind=human messages, and fan out with the human name', async () => {
    const service = await start();
    await project(service);
    const human = await createHuman(service, { name: 'alice' });
    const bob = await createWorker(service, 'Bob');
    const channel = await createChannel(service);

    const member = await join(service, channel.id, human.id);
    expect(member).toMatchObject({ channelId: channel.id, humanId: human.id, humanName: 'alice' });
    // 幂等加入不重复
    await join(service, channel.id, human.id);

    await api(service, `/v1/projects/demo/channels/${channel.id}/members`, {
      method: 'POST',
      body: JSON.stringify({ workerId: bob.id, listenLevel: 'full' }),
    });

    const response = await send(service, channel.id, { sender: human.id, kind: 'human', body: '@Bob 看一下 #1' });
    expect(response.status).toBe(201);
    const sent = (await response.json()) as { message: Message; deliveredTo: string[] };
    expect(sent.message).toMatchObject({ sender: human.id, kind: 'human', body: '@Bob 看一下 #1' });
    expect(sent.message.mentions).toEqual([bob.id]);
    expect(sent.deliveredTo).toEqual([bob.id]);

    const queue = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as {
      requests: Array<{ workerId: string; payload: { senderName?: string; sender?: string } }>;
    };
    const request = queue.requests.find((item) => item.workerId === bob.id);
    expect(request?.payload.senderName).toBe('alice');
    expect(request?.payload.sender).toBe(human.id);

    const page = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}/messages`)
    ).json()) as { items: Message[] };
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ sender: human.id, kind: 'human' });
  });

  it('rejects a human who is not a channel member and protects deletion while joined', async () => {
    const service = await start();
    await project(service);
    const human = await createHuman(service, { name: 'alice' });
    const channel = await createChannel(service);

    const denied = await send(service, channel.id, { sender: human.id, kind: 'human', body: 'hi' });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe('forbidden');

    await join(service, channel.id, human.id);
    const blockedDelete = await api(service, `/v1/projects/demo/humans/${human.id}`, { method: 'DELETE' });
    expect(blockedDelete.status).toBe(409);

    const removed = await api(service, `/v1/projects/demo/channels/${channel.id}/humans/${human.id}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    const deleted = await api(service, `/v1/projects/demo/humans/${human.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    const gone = await api(service, `/v1/projects/demo/humans/${human.id}`);
    expect(gone.status).toBe(404);
  });
});
