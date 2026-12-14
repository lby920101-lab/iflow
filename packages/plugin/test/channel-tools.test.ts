import { describe, expect, it } from 'vitest';
import type { Channel, ChannelMember, Message, Worker } from '@iflow/shared';
import type { HostToolDefinition } from '../src/host.js';
import { ServiceClientError, type RequestOptions, type ServiceClient } from '../src/service/client.js';
import type { WorkerSessionManager } from '../src/session/manager.js';
import { createChannelTools } from '../src/tools/channel-tools.js';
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

function channel(overrides: Partial<Channel> = {}): Channel {
  return {
    id: 'ch-1',
    projectId: 'p1',
    name: '战情室',
    topic: null,
    msgLimit: 500,
    msgCount: 0,
    status: 'active',
    archivedAt: null,
    createdBy: 'w2',
    createdAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

interface RecordedCall {
  path: string;
  options: RequestOptions;
}

class FakeClient {
  readonly calls: RecordedCall[] = [];
  caller = worker();
  channels: Channel[] = [channel()];
  members: ChannelMember[] = [];
  messages: Message[] = [];
  seq = 0;

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    this.calls.push({ path, options });
    const url = new URL(path, 'http://fake');
    const pathname = url.pathname;
    const method = options.method ?? 'GET';
    if (pathname === `/v1/projects/demo/workers/${this.caller.id}`) return this.caller as T;
    if (pathname === '/v1/projects/demo/channels') {
      if (method === 'POST') {
        const body = options.body as Partial<Channel>;
        const created = channel({
          id: `ch-${this.channels.length + 1}`,
          name: body.name ?? '新频道',
          topic: body.topic ?? null,
          msgLimit: body.msgLimit ?? 500,
          createdBy: body.createdBy ?? 'w1',
        });
        this.channels.push(created);
        return created as T;
      }
      return { items: this.channels } as T;
    }
    const channelMatch = /^\/v1\/projects\/demo\/channels\/([^/]+)(\/.*)?$/u.exec(pathname);
    if (channelMatch) {
      const id = channelMatch[1] ?? '';
      const suffix = channelMatch[2] ?? '';
      const found = this.channels.find((item) => item.id === id);
      if (!found) throw new ServiceClientError('not_found', `频道不存在: ${id}`, 404);
      if (suffix === '' && method === 'GET') return found as T;
      if (suffix === '' && method === 'PATCH') return { ...found, ...(options.body as object) } as T;
      if (suffix === '/archive' && method === 'POST') {
        found.status = 'archived';
        found.archivedAt = '2026-12-05T01:00:00.000Z';
        return found as T;
      }
      if (suffix === '/interrupt' && method === 'POST') {
        return { channelId: id, interrupted: ['w2'], commandIds: ['cmd-1'] } as T;
      }
      if (suffix === '/members' && method === 'POST') {
        const body = options.body as { workerId: string; listenLevel?: ChannelMember['listenLevel'] };
        const member: ChannelMember = {
          channelId: id,
          workerId: body.workerId,
          workerName: body.workerId,
          listenLevel: body.listenLevel ?? 'full',
          joinedAt: '2026-12-05T00:00:00.000Z',
          updatedBy: null,
          updatedAt: null,
        };
        this.members.push(member);
        return member as T;
      }
      const memberMatch = /^\/members\/([^/]+)$/u.exec(suffix);
      if (memberMatch && method === 'PATCH') {
        const workerId = memberMatch[1] ?? '';
        const member = this.members.find((item) => item.channelId === id && item.workerId === workerId);
        if (!member) throw new ServiceClientError('not_found', '不是成员', 404);
        const body = options.body as { listenLevel: ChannelMember['listenLevel']; updatedBy?: string };
        member.listenLevel = body.listenLevel;
        member.updatedBy = body.updatedBy ?? null;
        member.updatedAt = '2026-12-05T01:00:00.000Z';
        return member as T;
      }
      if (suffix === '/messages' && method === 'POST') {
        const body = options.body as { body: string; sender: string; refs?: string[] };
        this.seq += 1;
        const message: Message = {
          id: `m-${this.seq}`,
          channelId: id,
          seq: this.seq,
          sender: body.sender,
          kind: 'worker',
          body: body.body,
          mentions: [],
          refs: body.refs ?? [],
          createdAt: '2026-12-05T00:00:00.000Z',
        };
        this.messages.push(message);
        return { message, deliveredTo: ['w2'] } as T;
      }
      if (suffix === '/messages' && method === 'GET') {
        return {
          items: this.messages.map((message) => ({ message, snippet: `[${message.body}]` })),
          nextCursor: null,
          mode: 'trigram',
        } as T;
      }
    }
    throw new ServiceClientError('not_found', `unexpected ${path}`, 404);
  }
}

function setup(caller: Worker = worker()): { client: FakeClient; tools: HostToolDefinition[] } {
  const client = new FakeClient();
  client.caller = caller;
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
  const runtime: ToolRuntime = {
    getClient: () => client as unknown as ServiceClient,
    sessions,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  return { client, tools: createChannelTools(runtime) };
}

async function run(tools: HostToolDefinition[], name: string, args: Record<string, unknown>): Promise<ToolTextResult> {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return (await found.execute(args, { agent: { id: 'sess-1' } })) as ToolTextResult;
}

describe('频道工具（T3.3/T3.7）', () => {
  it('creates a channel as the caller and lists channels including archived', async () => {
    const { client, tools } = setup();
    const created = await run(tools, 'channel_create', { name: '发布', memberIds: ['w2'], msgLimit: 20 });
    expect(created.ok).toBe(true);
    const post = client.calls.find(
      (call) => call.path === '/v1/projects/demo/channels' && call.options.method === 'POST',
    );
    expect(post?.options.body).toMatchObject({ name: '发布', createdBy: 'w1', msgLimit: 20, memberIds: ['w2'] });

    const list = await run(tools, 'channel_list', {});
    expect(list.ok).toBe(true);
    expect(list.data).toContain('战情室');
  });

  it('lets the creator archive, and requires archiveChannel for other workers', async () => {
    const creator = setup(worker({ id: 'w2' }));
    creator.client.channels[0]!.createdBy = 'w2';
    expect((await run(creator.tools, 'channel_archive', { channelId: 'ch-1' })).ok).toBe(true);

    const normal = setup(worker());
    const denied = await run(normal.tools, 'channel_archive', { channelId: 'ch-1' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('archiveChannel');

    const hr = setup(worker({ kind: 'hr' }));
    expect((await run(hr.tools, 'channel_archive', { channelId: 'ch-1' })).ok).toBe(true);
  });

  it('requires interruptChannel for channel-level interrupt', async () => {
    const normal = setup(worker());
    const denied = await run(normal.tools, 'channel_interrupt', { channelId: 'ch-1', reason: '测试' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('interruptChannel');

    const hr = setup(worker({ kind: 'hr' }));
    const response = await run(hr.tools, 'channel_interrupt', { channelId: 'ch-1', reason: '测试' });
    expect(response.ok).toBe(true);
    expect(response.message).toContain('1');
    const interruptCall = hr.client.calls.find((call) => call.path.endsWith('/ch-1/interrupt'));
    expect(interruptCall?.options.body).toMatchObject({ reason: '测试', actorId: 'w1' });
  });

  it('sets the caller listen level without an approval gate and audits updatedBy', async () => {
    const { client, tools } = setup();
    client.members.push({
      channelId: 'ch-1',
      workerId: 'w1',
      workerName: 'Caller',
      listenLevel: 'full',
      joinedAt: '2026-12-05T00:00:00.000Z',
      updatedBy: null,
      updatedAt: null,
    });
    const response = await run(tools, 'channel_set_listen_level', { channelId: 'ch-1', level: 'mention' });
    expect(response.ok).toBe(true);
    expect(response.data).toContain('mention');
    const patch = client.calls.find((call) => call.path.endsWith('/ch-1/members/w1'));
    expect(patch?.options.body).toMatchObject({ listenLevel: 'mention', updatedBy: 'w1' });
  });

  it('joins and subscribes when the caller is not yet a member', async () => {
    const { client, tools } = setup();
    const response = await run(tools, 'message_subscribe', { channelId: 'ch-1', level: 'silent' });
    expect(response.ok).toBe(true);
    expect(response.data).toContain('silent');
    expect(client.members[0]).toMatchObject({ channelId: 'ch-1', workerId: 'w1', listenLevel: 'silent' });
  });

  it('sends messages as the caller and searches with snippets', async () => {
    const { client, tools } = setup();
    const sent = await run(tools, 'message_send', { channelId: 'ch-1', body: '你好 @w2', refs: ['m-0'] });
    expect(sent.ok).toBe(true);
    expect(client.messages[0]).toMatchObject({ channelId: 'ch-1', sender: 'w1', body: '你好 @w2', refs: ['m-0'] });

    const search = await run(tools, 'message_search', { channelId: 'ch-1', q: '你好' });
    expect(search.ok).toBe(true);
    expect(search.data).toContain('snippet');
    expect(client.calls.some((call) => call.path.includes('/messages?q=%E4%BD%A0%E5%A5%BD'))).toBe(true);
  });

  it('lets HR add another worker and a normal worker add only itself', async () => {
    const hr = setup(worker({ kind: 'hr' }));
    const added = await run(hr.tools, 'channel_add_member', { channelId: 'ch-1', workerId: 'w2', listenLevel: 'mention' });
    expect(added.ok).toBe(true);
    expect(hr.client.members[0]).toMatchObject({ channelId: 'ch-1', workerId: 'w2', listenLevel: 'mention' });

    const normal = setup(worker());
    const denied = await run(normal.tools, 'channel_add_member', { channelId: 'ch-1', workerId: 'w2' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('createWorker');
    expect((await run(normal.tools, 'channel_add_member', { channelId: 'ch-1' })).ok).toBe(true);
  });

  it('honours tools.deny for channel tools', async () => {
    const { tools } = setup(worker({ tools: { deny: ['channel_create'] } }));
    const denied = await run(tools, 'channel_create', { name: 'x' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('策略禁用');
  });
});
