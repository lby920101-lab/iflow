import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  Channel,
  ChannelMember,
  DispatchQueue,
  EventRecord,
  Human,
  Message,
  MessageSearchResponse,
  Worker,
} from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-channels-'));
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
    commands: { longPollMaxMs: 1_000, redeliveryMs: 500 },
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
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug }),
  });
  expect(response.status).toBe(201);
}

async function createWorker(service: StartedService, name: string, slug = 'demo'): Promise<Worker> {
  const response = await api(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify({ name, presetId: 'standard' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function createHuman(service: StartedService, name: string, slug = 'demo'): Promise<Human> {
  const response = await api(service, `/v1/projects/${slug}/humans`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Human;
}

async function joinHuman(
  service: StartedService,
  channelId: string,
  humanId: string,
  slug = 'demo',
): Promise<void> {
  const response = await api(service, `/v1/projects/${slug}/channels/${channelId}/humans`, {
    method: 'POST',
    body: JSON.stringify({ humanId }),
  });
  expect(response.status).toBe(201);
}

async function setRoleplay(
  service: StartedService,
  worker: Worker,
  roleplay: { enabled: boolean; style?: string | null },
  slug = 'demo',
): Promise<void> {
  const response = await api(service, `/v1/projects/${slug}/workers/${worker.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ roleplay }),
  });
  expect(response.status).toBe(200);
}

async function setStatus(
  service: StartedService,
  worker: Worker,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<Worker> {
  const response = await api(service, `/v1/projects/demo/workers/${worker.id}/status`, {
    method: 'POST',
    body: JSON.stringify({ status, statusVersion: worker.statusVersion, ...extra }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { worker: Worker }).worker;
}

async function createChannel(
  service: StartedService,
  body: Record<string, unknown>,
  slug = 'demo',
): Promise<Channel> {
  const response = await api(service, `/v1/projects/${slug}/channels`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Channel;
}

function send(
  service: StartedService,
  channelId: string,
  body: Record<string, unknown>,
  slug = 'demo',
): Promise<Response> {
  return api(service, `/v1/projects/${slug}/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function patchMember(
  service: StartedService,
  channelId: string,
  workerId: string,
  listenLevel: string,
  updatedBy?: string,
): Promise<Response> {
  return api(service, `/v1/projects/demo/channels/${channelId}/members/${workerId}`, {
    method: 'PATCH',
    body: JSON.stringify({ listenLevel, ...(updatedBy ? { updatedBy } : {}) }),
  });
}

async function queue(service: StartedService): Promise<DispatchQueue> {
  return (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
}

async function events(service: StartedService, slug = 'demo'): Promise<EventRecord[]> {
  const response = await api(service, `/v1/projects/${slug}/events?since=0&once=1`);
  expect(response.status).toBe(200);
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as EventRecord);
}

async function messages(
  service: StartedService,
  channelId: string,
  query = '',
): Promise<{ items: Message[]; nextCursor: string | null }> {
  const response = await api(service, `/v1/projects/demo/channels/${channelId}/messages${query}`);
  expect(response.status).toBe(200);
  return (await response.json()) as { items: Message[]; nextCursor: string | null };
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('频道与成员（T3.1）', () => {
  it('creates a channel with members, lists it, and isolates projects', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');

    const channel = await createChannel(service, {
      name: '战情室',
      topic: '每日同步',
      msgLimit: 10,
      memberIds: [bob.id],
      createdBy: alice.id,
    });
    expect(channel).toMatchObject({
      name: '战情室',
      topic: '每日同步',
      msgLimit: 10,
      msgCount: 0,
      status: 'active',
      archivedAt: null,
      createdBy: alice.id,
    });
    expect(channel.id).toMatch(/[0-9a-f-]{36}/u);

    const list = (await (await api(service, '/v1/projects/demo/channels')).json()) as { items: Channel[] };
    expect(list.items.map((item) => item.id)).toEqual([channel.id]);

    const members = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}/members`)
    ).json()) as { items: ChannelMember[] };
    expect(members.items.map((member) => member.workerId).sort()).toEqual([alice.id, bob.id].sort());
    expect(members.items.every((member) => member.listenLevel === 'full')).toBe(true);

    const duplicate = await api(service, '/v1/projects/demo/channels', {
      method: 'POST',
      body: JSON.stringify({ name: '战情室' }),
    });
    expect(duplicate.status).toBe(409);

    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'other', name: 'Other' }) });
    const cross = await api(service, `/v1/projects/other/channels/${channel.id}`);
    expect(cross.status).toBe(404);
    const otherChannels = (await (
      await api(service, '/v1/projects/other/channels')
    ).json()) as { items: Channel[] };
    expect(otherChannels.items).toEqual([]);
  });

  it('patches, archives, and rejects writes to an archived channel', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const channel = await createChannel(service, { name: '设计', createdBy: alice.id, msgLimit: 2 });
    await send(service, channel.id, { body: '第一条', sender: alice.id });

    const patched = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ topic: '设计评审', msgLimit: 5 }),
      })
    ).json()) as Channel;
    expect(patched).toMatchObject({ topic: '设计评审', msgLimit: 5 });

    const lowered = await api(service, `/v1/projects/demo/channels/${channel.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ msgLimit: 0 }),
    });
    expect(lowered.status).toBe(400);

    const archived = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}/archive`, {
        method: 'POST',
        body: JSON.stringify({ actorId: alice.id }),
      })
    ).json()) as Channel;
    expect(archived.status).toBe('archived');
    expect(archived.archivedAt).not.toBeNull();

    // 重复归档幂等。
    const again = await api(service, `/v1/projects/demo/channels/${channel.id}/archive`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(again.status).toBe(200);
    expect(((await again.json()) as Channel).archivedAt).toBe(archived.archivedAt);

    const rejected = await send(service, channel.id, { body: '写不进去', sender: alice.id });
    expect(rejected.status).toBe(409);
    const error = (await rejected.json()) as { error: { code: string; message: string } };
    expect(error.error.code).toBe('channel_archived');
    expect(error.error.message).toContain('归档');

    // 归档频道仍可读、可检索。
    expect((await messages(service, channel.id)).items).toHaveLength(1);
  });

  it('audits listen level changes with who/when/from/to', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const channel = await createChannel(service, { name: '审计', createdBy: alice.id, memberIds: [bob.id] });

    const response = await patchMember(service, channel.id, bob.id, 'mention', bob.id);
    expect(response.status).toBe(200);
    const member = (await response.json()) as ChannelMember;
    expect(member.listenLevel).toBe('mention');

    // 同级别重复设置：幂等，不产生第二条审计。
    const same = (await (await patchMember(service, channel.id, bob.id, 'mention', bob.id)).json()) as ChannelMember;
    expect(same.updatedAt).toBe(member.updatedAt);

    const all = await events(service);
    const audits = all.filter((event) => event.type === 'channel.listen_level_changed');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.payload).toMatchObject({
      channelId: channel.id,
      workerId: bob.id,
      from: 'full',
      to: 'mention',
      updatedBy: bob.id,
    });
    expect((audits[0]?.payload as { at?: string }).at).toBeTruthy();
  });
});

describe('发送路径与监听级别（T3.2/T3.3）', () => {
  it('assigns monotonic seq, counts messages, and fans out by listen level', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const carol = await createWorker(service, 'Carol');
    const dave = await createWorker(service, 'Dave');
    const channel = await createChannel(service, {
      name: '协作',
      createdBy: alice.id,
      memberIds: [bob.id, carol.id, dave.id],
    });
    expect((await patchMember(service, channel.id, carol.id, 'mention')).status).toBe(200);
    expect((await patchMember(service, channel.id, dave.id, 'silent')).status).toBe(200);

    const first = await send(service, channel.id, { body: '@Carol 请看一下', sender: alice.id });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { message: Message; deliveredTo: string[] };
    expect(firstBody.message).toMatchObject({
      channelId: channel.id,
      seq: 1,
      sender: alice.id,
      kind: 'worker',
      body: '@Carol 请看一下',
      mentions: [carol.id],
    });
    // full: Bob；mention: 被 @ 的 Carol；silent: Dave 不推送；sender Alice 不推送自己。
    expect(firstBody.deliveredTo.sort()).toEqual([bob.id, carol.id].sort());

    const view = await queue(service);
    const firstRequests = view.requests.filter((request) => request.sourceRef === firstBody.message.id);
    expect(firstRequests.map((request) => request.workerId).sort()).toEqual([bob.id, carol.id].sort());
    expect(firstRequests.find((request) => request.workerId === carol.id)?.priority).toBe('interactive');
    expect(firstRequests.find((request) => request.workerId === bob.id)?.priority).toBe('batch');

    const second = await send(service, channel.id, { body: '没有提及', sender: alice.id });
    const secondBody = (await second.json()) as { message: Message; deliveredTo: string[] };
    expect(secondBody.message.seq).toBe(2);
    expect(secondBody.deliveredTo).toEqual([bob.id]);

    const current = (await (await api(service, `/v1/projects/demo/channels/${channel.id}`)).json()) as Channel;
    expect(current.msgCount).toBe(2);

    // 非成员不能发送。
    const eve = await createWorker(service, 'Eve');
    const rejected = await send(service, channel.id, { body: '我不是成员', sender: eve.id });
    expect(rejected.status).toBe(403);
    expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe('forbidden');

    // 引用校验。
    const badRef = await send(service, channel.id, { body: '引用不存在', sender: alice.id, refs: ['missing'] });
    expect(badRef.status).toBe(400);
    const goodRef = await send(service, channel.id, {
      body: '引用第一条',
      sender: alice.id,
      refs: [firstBody.message.id],
    });
    expect(goodRef.status).toBe(201);
    expect(((await goodRef.json()) as { message: Message }).message.refs).toEqual([firstBody.message.id]);
  });

  it('injects roleplay style into channel fan-out only when the worker enabled it', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const carol = await createWorker(service, 'Carol');
    await setRoleplay(service, bob, { enabled: true, style: '像同事聊天，先给结论。' });
    await setRoleplay(service, carol, { enabled: false, style: '不应出现' });
    const channel = await createChannel(service, { name: '风格', createdBy: alice.id, memberIds: [bob.id, carol.id] });

    const sent = await send(service, channel.id, { body: '进度如何？', sender: alice.id });
    expect(sent.status).toBe(201);
    const sentBody = (await sent.json()) as { message: Message };
    const view = await queue(service);
    const requests = view.requests.filter((request) => request.sourceRef === sentBody.message.id);
    const bobRequest = requests.find((request) => request.workerId === bob.id);
    const carolRequest = requests.find((request) => request.workerId === carol.id);
    const bobPayload = bobRequest?.payload as { text?: string; roleplayStyle?: string | null };
    const carolPayload = carolRequest?.payload as { text?: string; roleplayStyle?: string | null };
    expect(bobPayload.text).toContain('【频道表达风格】');
    expect(bobPayload.text).toContain('像同事聊天，先给结论。');
    expect(bobPayload.text).toContain('只影响你在这个频道里的表达方式');
    expect(bobPayload.roleplayStyle).toBe('像同事聊天，先给结论。');
    expect(carolPayload.text).not.toContain('频道表达风格');
    expect(carolPayload.roleplayStyle).toBeNull();
  });

  it('broadcasts @all from a human to worker members with interactive priority but keeps silent silent', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const carol = await createWorker(service, 'Carol');
    const dave = await createWorker(service, 'Dave');
    const human = await createHuman(service, 'owner');
    const channel = await createChannel(service, {
      name: '广播',
      createdBy: alice.id,
      memberIds: [bob.id, carol.id, dave.id],
    });
    await joinHuman(service, channel.id, human.id);
    await patchMember(service, channel.id, carol.id, 'mention');
    await patchMember(service, channel.id, dave.id, 'silent');

    const sent = await send(service, channel.id, { body: '@all 开会了', sender: human.id });
    expect(sent.status).toBe(201);
    const sentBody = (await sent.json()) as { message: Message; deliveredTo: string[] };
    expect(sentBody.message.kind).toBe('human');
    expect(sentBody.message.mentions.sort()).toEqual([alice.id, bob.id, carol.id, dave.id].sort());
    expect(sentBody.deliveredTo.sort()).toEqual([alice.id, bob.id, carol.id].sort());

    const view = await queue(service);
    const requests = view.requests.filter((request) => request.sourceRef === sentBody.message.id);
    expect(requests.map((request) => request.workerId).sort()).toEqual([alice.id, bob.id, carol.id].sort());
    expect(requests.every((request) => request.priority === 'interactive')).toBe(true);

    const aliased = await send(service, channel.id, { body: '@所有人 再提醒一次', sender: human.id });
    expect(aliased.status).toBe(201);
    const aliasedBody = (await aliased.json()) as { message: Message; deliveredTo: string[] };
    expect(aliasedBody.message.mentions.sort()).toEqual([alice.id, bob.id, carol.id, dave.id].sort());
    expect(aliasedBody.deliveredTo.sort()).toEqual([alice.id, bob.id, carol.id].sort());
  });

  it('blocks @all from workers with 403 and leaves no message, seq or fan-out', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const human = await createHuman(service, 'owner');
    const channel = await createChannel(service, { name: '闸门', createdBy: alice.id, memberIds: [bob.id] });
    await joinHuman(service, channel.id, human.id);
    const queueBefore = (await queue(service)).requests.length;

    for (const body of ['@all 开会了', '@所有人 开会了', '注意 @ALL']) {
      const blocked = await send(service, channel.id, { body, sender: alice.id });
      expect(blocked.status).toBe(403);
      expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('mention_all_forbidden');
    }

    // 不落库、不占 seq、不 fanOut。
    expect((await messages(service, channel.id)).items).toHaveLength(0);
    expect((await queue(service)).requests).toHaveLength(queueBefore);
    const fresh = (await (await api(service, `/v1/projects/demo/channels/${channel.id}`)).json()) as Channel;
    expect(fresh.msgCount).toBe(0);

    // human 仍可发；seq=1 说明工人的 403 没有吃掉序号。
    const humanSent = await send(service, channel.id, { body: '@all 现在开会', sender: human.id });
    expect(humanSent.status).toBe(201);
    const sentBody = (await humanSent.json()) as { message: Message; deliveredTo: string[] };
    expect(sentBody.message.seq).toBe(1);
    expect(sentBody.message.mentions).toContain(bob.id);

    // 边界：邮箱与 @alliance 不算广播，工人可正常发。
    expect((await send(service, channel.id, { body: 'a@all.com 不是广播', sender: alice.id })).status).toBe(201);
    expect((await send(service, channel.id, { body: '@alliance 也不是', sender: alice.id })).status).toBe(201);
  });

  it('keeps silent messages searchable but never pushes them', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const channel = await createChannel(service, { name: '静默', createdBy: alice.id, memberIds: [bob.id] });
    await patchMember(service, channel.id, bob.id, 'silent');

    await send(service, channel.id, { body: '静默频道里的关键词', sender: alice.id });
    expect((await queue(service)).requests).toEqual([]);

    const response = await api(service, `/v1/projects/demo/channels/${channel.id}/messages?q=关键词`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as MessageSearchResponse;
    expect(body.mode).toBe('trigram');
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.snippet).toContain('关键词');
  });
});

describe('超限原子事务（T3.4）', () => {
  it('interrupts running members, writes exactly one warning, and archives', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const carol = await createWorker(service, 'Carol');
    const channel = await createChannel(service, {
      name: '限额',
      createdBy: alice.id,
      memberIds: [bob.id, carol.id],
      msgLimit: 2,
    });
    await setStatus(service, bob, 'running');
    await setStatus(service, carol, 'idle');

    expect((await send(service, channel.id, { body: '一', sender: alice.id })).status).toBe(201);
    expect((await send(service, channel.id, { body: '二', sender: alice.id })).status).toBe(201);

    const overflow = await send(service, channel.id, { body: '三（应被拒）', sender: alice.id });
    expect(overflow.status).toBe(409);
    expect(((await overflow.json()) as { error: { code: string } }).error.code).toBe('channel_archived');

    const current = (await (await api(service, `/v1/projects/demo/channels/${channel.id}`)).json()) as Channel;
    expect(current.status).toBe('archived');
    expect(current.msgCount).toBe(2);

    const page = await messages(service, channel.id);
    expect(page.items).toHaveLength(3);
    // 默认最新在前；历史完整（seq 1..3）。
    expect(page.items.map((message) => message.seq)).toEqual([3, 2, 1]);
    const warning = page.items[0];
    expect(warning?.kind).toBe('system');
    expect(warning?.sender).toBe('system');
    expect(warning?.body).toBe(`频道 ${channel.id} 已达到消息上限，频道已归档。`);
    expect(page.items.filter((message) => message.kind === 'system')).toHaveLength(1);

    // 只有 running 成员收到中断指令；idle 成员不打扰。
    const bobCommands = (await (
      await api(service, `/v1/projects/demo/commands?workerId=${bob.id}&waitMs=0`)
    ).json()) as { items: Array<{ kind: string; reason: string }> };
    expect(bobCommands.items.map((command) => command.kind)).toEqual(['interrupt']);
    expect(bobCommands.items[0]?.reason).toBe('channel_overflow');
    expect((await api(service, `/v1/projects/demo/commands?workerId=${carol.id}&waitMs=0`)).status).toBe(204);

    // 重复写入不产生第二条警告。
    expect((await send(service, channel.id, { body: '再说一次', sender: alice.id })).status).toBe(409);
    expect((await messages(service, channel.id)).items).toHaveLength(3);

    const all = await events(service);
    expect(all.filter((event) => event.type === 'channel.archived')).toHaveLength(1);
    expect(all.filter((event) => event.type === 'message.created')).toHaveLength(3);
  });

  it('allows exactly one archive when many sends race at the limit', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const channel = await createChannel(service, { name: '并发限额', createdBy: alice.id, msgLimit: 3 });
    for (const body of ['一', '二', '三']) {
      expect((await send(service, channel.id, { body, sender: alice.id })).status).toBe(201);
    }

    const responses = await Promise.all(
      Array.from({ length: 12 }, (_value, index) =>
        send(service, channel.id, { body: `并发-${index}`, sender: alice.id }),
      ),
    );
    expect(responses.every((response) => response.status === 409)).toBe(true);

    const page = await messages(service, channel.id);
    expect(page.items).toHaveLength(4);
    expect(page.items.filter((message) => message.kind === 'system')).toHaveLength(1);
    const all = await events(service);
    expect(all.filter((event) => event.type === 'channel.archived')).toHaveLength(1);
  });

  it('keeps seq unique and complete under 1k sends', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const channel = await createChannel(service, { name: '压测', msgLimit: 2_000 });

    for (let batch = 0; batch < 40; batch += 1) {
      const responses = await Promise.all(
        Array.from({ length: 25 }, (_value, index) =>
          send(service, channel.id, { body: `压测消息 ${batch * 25 + index}` }),
        ),
      );
      expect(responses.every((response) => response.status === 201)).toBe(true);
    }

    const seqs: number[] = [];
    let beforeSeq: string | null = null;
    for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
      const query = '?limit=200' + (beforeSeq === null ? '' : `&beforeSeq=${beforeSeq}`);
      const page = await messages(service, channel.id, query);
      seqs.push(...page.items.map((message) => message.seq));
      beforeSeq = page.nextCursor;
      if (beforeSeq === null) break;
    }
    expect(seqs).toHaveLength(1_000);
    expect(new Set(seqs).size).toBe(1_000);
    expect(Math.min(...seqs)).toBe(1);
    expect(Math.max(...seqs)).toBe(1_000);

    const current = (await (await api(service, `/v1/projects/demo/channels/${channel.id}`)).json()) as Channel;
    expect(current.msgCount).toBe(1_000);
    expect(current.status).toBe('active');
  });
});

const SOAK_ENABLED = process.env.IFLOW_SOAK === '1';

describe.runIf(SOAK_ENABLED)('5 分钟持续压测（T3.9，IFLOW_SOAK=1）', () => {
  it(
    'sustains 1k msg/min for 5 minutes without losing or duplicating seq',
    async () => {
      const home = tempHome();
      const service = await start(home);
      await createProject(service);
      const channel = await createChannel(service, { name: '长稳压测', msgLimit: 6_000 });
      const total = 5_000;
      const intervalMs = 60; // 1000 msg/min
      const startedAt = Date.now();
      for (let index = 0; index < total; index += 1) {
        const wait = startedAt + index * intervalMs - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        const response = await send(service, channel.id, { body: `长稳消息 ${index}` });
        expect(response.status).toBe(201);
      }

      const seqs: number[] = [];
      let beforeSeq: string | null = null;
      for (let pageIndex = 0; pageIndex < 30; pageIndex += 1) {
        const query = '?limit=200' + (beforeSeq === null ? '' : `&beforeSeq=${beforeSeq}`);
        const page = await messages(service, channel.id, query);
        seqs.push(...page.items.map((message) => message.seq));
        beforeSeq = page.nextCursor;
        if (beforeSeq === null) break;
      }
      expect(seqs).toHaveLength(total);
      expect(new Set(seqs).size).toBe(total);
      expect(Math.min(...seqs)).toBe(1);
      expect(Math.max(...seqs)).toBe(total);
      const current = (await (await api(service, `/v1/projects/demo/channels/${channel.id}`)).json()) as Channel;
      expect(current.msgCount).toBe(total);
      expect(current.status).toBe('active');
    },
    360_000,
  );
});

describe('提及边界（T3.9）', () => {
  it('does not deliver an ambiguous @name; id mentions still work', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bobFirst = await createWorker(service, 'Bob');
    const bobSecond = await createWorker(service, 'Bob');
    const channel = await createChannel(service, {
      name: '重名',
      createdBy: alice.id,
      memberIds: [bobFirst.id, bobSecond.id],
    });
    await patchMember(service, channel.id, bobFirst.id, 'mention');
    await patchMember(service, channel.id, bobSecond.id, 'mention');

    const ambiguous = await send(service, channel.id, { body: '@Bob 请处理', sender: alice.id });
    const ambiguousBody = (await ambiguous.json()) as { message: Message; deliveredTo: string[] };
    expect(ambiguousBody.message.mentions).toEqual([]);
    expect(ambiguousBody.deliveredTo).toEqual([]);

    const byId = await send(service, channel.id, { body: `@${bobSecond.id} 请处理`, sender: alice.id });
    const byIdBody = (await byId.json()) as { message: Message; deliveredTo: string[] };
    expect(byIdBody.message.mentions).toEqual([bobSecond.id]);
    expect(byIdBody.deliveredTo).toEqual([bobSecond.id]);
  });
});

describe('检索（T3.6）', () => {
  it('uses trigram for 3+ chars and LIKE for 2 chars, with snippets', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const channel = await createChannel(service, { name: '检索', createdBy: alice.id });
    for (const body of ['协作频道说明', '另一个频道', 'hello world', 'hello there']) {
      expect((await send(service, channel.id, { body, sender: alice.id })).status).toBe(201);
    }

    const trigram = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}/messages?q=协作频`)
    ).json()) as MessageSearchResponse;
    expect(trigram.mode).toBe('trigram');
    expect(trigram.items).toHaveLength(1);
    expect(trigram.items[0]?.message.body).toBe('协作频道说明');
    expect(trigram.items[0]?.snippet).toContain('[协作频]');

    const fallback = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}/messages?q=频道`)
    ).json()) as MessageSearchResponse;
    expect(fallback.mode).toBe('like');
    expect(fallback.items).toHaveLength(2);
    expect(fallback.items.every((item) => item.snippet.includes('[频道]'))).toBe(true);

    const latin = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}/messages?q=hello`)
    ).json()) as MessageSearchResponse;
    expect(latin.mode).toBe('trigram');
    expect(latin.items).toHaveLength(2);

    const noQuery = await messages(service, channel.id, '?limit=2');
    expect(noQuery.items).toHaveLength(2);
    expect(noQuery.items.map((message) => message.seq)).toEqual([4, 3]);
    expect(noQuery.nextCursor).toBe('3');

    const older = await messages(service, channel.id, '?limit=2&beforeSeq=3');
    expect(older.items.map((message) => message.seq)).toEqual([2, 1]);
    const newer = await messages(service, channel.id, '?afterSeq=2');
    expect(newer.items.map((message) => message.seq)).toEqual([3, 4]);

    const bySender = (await (
      await api(service, `/v1/projects/demo/channels/${channel.id}/messages?q=hello&sender=user`)
    ).json()) as MessageSearchResponse;
    expect(bySender.items).toHaveLength(0);
    const invalidLimit = await api(service, `/v1/projects/demo/channels/${channel.id}/messages?q=hello&limit=0`);
    expect(invalidLimit.status).toBe(400);
  });
});

describe('频道级中断（T3.5）', () => {
  it('queues interrupt commands for running members with reason and audit', async () => {
    const home = tempHome();
    const service = await start(home);
    await createProject(service);
    const alice = await createWorker(service, 'Alice');
    const bob = await createWorker(service, 'Bob');
    const carol = await createWorker(service, 'Carol');
    const channel = await createChannel(service, {
      name: '中断',
      createdBy: alice.id,
      memberIds: [bob.id, carol.id],
    });
    await setStatus(service, bob, 'running');
    await setStatus(service, carol, 'running');

    const response = await api(service, `/v1/projects/demo/channels/${channel.id}/interrupt`, {
      method: 'POST',
      body: JSON.stringify({ reason: '人工叫停', actorId: alice.id }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { channelId: string; interrupted: string[]; commandIds: string[] };
    expect(body.channelId).toBe(channel.id);
    expect(body.interrupted.sort()).toEqual([bob.id, carol.id].sort());
    expect(body.commandIds).toHaveLength(2);

    for (const worker of [bob, carol]) {
      const commands = (await (
        await api(service, `/v1/projects/demo/commands?workerId=${worker.id}&waitMs=0`)
      ).json()) as { items: Array<{ kind: string; reason: string }> };
      expect(commands.items[0]).toMatchObject({ kind: 'interrupt', reason: '人工叫停' });
    }

    const all = await events(service);
    const audit = all.filter((event) => event.type === 'channel.interrupted');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.payload).toMatchObject({
      channelId: channel.id,
      actorId: alice.id,
      reason: '人工叫停',
    });
  });
});
