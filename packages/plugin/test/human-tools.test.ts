import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Channel, ChannelHumanMember, Human, Message } from '@iflow/shared';
import type { HostToolDefinition } from '../src/host.js';
import { ServiceClientError, type RequestOptions, type ServiceClient } from '../src/service/client.js';
import type { WorkerSessionManager } from '../src/session/manager.js';
import { createHumanTools } from '../src/tools/human-tools.js';
import type { ToolRuntime, ToolTextResult } from '../src/tools/common.js';

function human(overrides: Partial<Human> = {}): Human {
  return {
    id: 'h1',
    projectId: 'p1',
    name: 'alice',
    note: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

function channel(overrides: Partial<Channel> = {}): Channel {
  return {
    id: 'ch-1',
    projectId: 'p1',
    name: 'general',
    topic: null,
    msgLimit: 500,
    msgCount: 0,
    status: 'active',
    archivedAt: null,
    createdBy: 'user',
    createdAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

class FakeClient {
  readonly calls: Array<{ path: string; options: RequestOptions }> = [];
  humans: Human[] = [];
  channels: Channel[] = [channel()];
  members: ChannelHumanMember[] = [];
  messages: Array<Record<string, unknown>> = [];
  seq = 0;

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    this.calls.push({ path, options });
    const url = new URL(path, 'http://fake');
    const pathname = url.pathname;
    const method = options.method ?? 'GET';

    if (pathname === '/v1/projects/demo/humans') {
      if (method === 'GET') return { items: this.humans } as T;
      const body = options.body as { name: string; note?: string };
      const created = human({ id: `h${this.humans.length + 1}`, name: body.name, note: body.note ?? null });
      this.humans.push(created);
      return created as T;
    }
    if (pathname === '/v1/projects/demo/channels') {
      return { items: this.channels } as T;
    }
    const channelMatch = /^\/v1\/projects\/demo\/channels\/([^/]+)(\/.*)?$/u.exec(pathname);
    if (channelMatch) {
      const id = channelMatch[1] ?? '';
      const suffix = channelMatch[2] ?? '';
      const found = this.channels.find((item) => item.id === id);
      if (!found) throw new ServiceClientError('not_found', `频道不存在: ${id}`, 404);
      if (suffix === '/humans' && method === 'GET') return { items: this.members } as T;
      if (suffix === '/humans' && method === 'POST') {
        const body = options.body as { humanId: string };
        const target = this.humans.find((item) => item.id === body.humanId);
        if (!target) throw new ServiceClientError('not_found', '人工账号不存在', 404);
        const member: ChannelHumanMember = {
          channelId: id,
          humanId: target.id,
          humanName: target.name,
          joinedAt: '2026-12-05T00:00:00.000Z',
        };
        this.members.push(member);
        return member as T;
      }
      if (suffix === '/messages' && method === 'POST') {
        const body = options.body as { body: string; sender: string; kind: string; refs?: string[] };
        this.seq += 1;
        const message: Message = {
          id: `m-${this.seq}`,
          channelId: id,
          seq: this.seq,
          sender: body.sender,
          kind: body.kind as Message['kind'],
          body: body.body,
          mentions: [],
          refs: body.refs ?? [],
          createdAt: '2026-12-05T00:00:00.000Z',
        };
        this.messages.push(message as unknown as Record<string, unknown>);
        return { message, deliveredTo: ['w2'] } as T;
      }
    }
    throw new ServiceClientError('not_found', `unexpected ${path}`, 404);
  }
}

function setup(options: { workerSession?: string } = {}): { client: FakeClient; tools: HostToolDefinition[] } {
  const client = new FakeClient();
  const sessions = {
    workerIdForSession: (sessionId: string) => (sessionId === options.workerSession ? 'w1' : undefined),
    info: () => ({
      project: 'demo',
      workerId: 'w1',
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
  return { client, tools: createHumanTools(runtime) };
}

async function run(
  tools: HostToolDefinition[],
  name: string,
  args: Record<string, unknown>,
  sessionId = 'sess-human',
): Promise<ToolTextResult> {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return (await found.execute(args, { agent: { id: sessionId } })) as ToolTextResult;
}

const savedName = process.env.IFLOW_HUMAN_NAME;

beforeEach(() => {
  process.env.IFLOW_HUMAN_NAME = 'alice';
});

afterEach(() => {
  if (savedName === undefined) delete process.env.IFLOW_HUMAN_NAME;
  else process.env.IFLOW_HUMAN_NAME = savedName;
});

describe('人工账号工具（P9）', () => {
  it('resolves (and creates on first use) the chat human', async () => {
    const { client, tools } = setup();
    const response = await run(tools, 'human_whoami', { project: 'demo' });
    expect(response.ok).toBe(true);
    expect(response.data).toContain('alice');
    expect(client.humans).toHaveLength(1);
    expect(client.calls.some((call) => call.path === '/v1/projects/demo/humans' && call.options.method === 'POST')).toBe(true);

    const again = await run(tools, 'human_whoami', { project: 'demo' });
    expect(again.ok).toBe(true);
    expect(client.humans).toHaveLength(1);
  });

  it('posts as the human, joining the channel first, with kind=human', async () => {
    const { client, tools } = setup();
    client.humans.push(human());
    const response = await run(tools, 'human_post', { project: 'demo', channel: 'general', body: '开工' });
    expect(response.ok).toBe(true);
    expect(response.message).toContain('alice');
    expect(response.message).toContain('1 个工人');
    expect(client.members[0]).toMatchObject({ channelId: 'ch-1', humanId: 'h1' });
    const sent = client.calls.find((call) => call.path.endsWith('/ch-1/messages'));
    expect(sent?.options.body).toMatchObject({ sender: 'h1', kind: 'human', body: '开工' });
  });

  it('accepts a channel id and reports available names for an unknown channel', async () => {
    const { tools } = setup();
    const ok = await run(tools, 'human_post', { project: 'demo', channel: 'ch-1', body: 'hi' });
    expect(ok.ok).toBe(true);

    const missing = await run(tools, 'human_post', { project: 'demo', channel: 'nope', body: 'hi' });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('general');
  });

  it('rejects worker sessions so workers cannot impersonate the human', async () => {
    const { tools } = setup({ workerSession: 'sess-worker' });
    const response = await run(tools, 'human_post', { project: 'demo', channel: 'general', body: 'x' }, 'sess-worker');
    expect(response.ok).toBe(false);
    expect(response.message).toContain('人工');
  });
});
