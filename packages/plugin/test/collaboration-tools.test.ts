import { describe, expect, it, vi } from 'vitest';
import type { Worker } from '@iflow/shared';
import type { HostToolDefinition } from '../src/host.js';
import { ServiceClientError, type RequestOptions, type ServiceClient } from '../src/service/client.js';
import type { WorkerSessionManager } from '../src/session/manager.js';
import { createHandoffTools } from '../src/tools/handoff-tools.js';
import { createTemplateTools } from '../src/tools/template-tools.js';
import { createWorkerTools } from '../src/tools/worker-tools.js';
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

interface RecordedCall {
  path: string;
  options: RequestOptions;
}

class FakeClient {
  readonly calls: RecordedCall[] = [];
  caller: Worker = worker();
  workers: Worker[] = [this.caller];
  handoffs: Array<Record<string, unknown>> = [];
  templates: Array<Record<string, unknown>> = [];

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    this.calls.push({ path, options });
    if (path === '/v1/projects/demo/workers/w1') return this.caller as T;
    if (path === '/v1/projects/demo/workers') {
      if (options.method === 'POST') {
        const created = worker({ id: 'w-created', name: (options.body as { name: string }).name });
        this.workers.push(created);
        return created as T;
      }
      return { items: this.workers } as T;
    }
    const workerMatch = /^\/v1\/projects\/demo\/workers\/([^/]+)$/u.exec(path);
    if (workerMatch) {
      const id = workerMatch[1];
      const found = this.workers.find((item) => item.id === id);
      if (!found) throw new ServiceClientError('not_found', `工人不存在: ${id}`, 404);
      if (options.method === 'PATCH') return { ...found, ...(options.body as object) } as T;
      return found as T;
    }
    if (path.startsWith('/v1/projects/demo/workers/') && path.endsWith('/status')) {
      return { worker: { ...this.caller, status: (options.body as { status: string }).status }, changed: true } as T;
    }
    if (path === '/v1/projects/demo/handoffs' && options.method === 'POST') {
      const record = { id: 'h1', ...(options.body as object) };
      this.handoffs.push(record);
      return record as T;
    }
    if (path.startsWith('/v1/projects/demo/handoffs')) return { items: this.handoffs } as T;
    if (path === '/v1/projects/demo/templates' && options.method === 'POST') {
      const record = { id: 't1', ...(options.body as object) };
      this.templates.push(record);
      return record as T;
    }
    if (path.startsWith('/v1/projects/demo/templates')) return { items: this.templates } as T;
    throw new ServiceClientError('not_found', `unexpected ${path}`, 404);
  }
}

function setup(caller: Worker = worker()): {
  client: FakeClient;
  tools: HostToolDefinition[];
  sessions: { interrupt: ReturnType<typeof vi.fn>; restart: ReturnType<typeof vi.fn> };
  runtime: ToolRuntime;
} {
  const client = new FakeClient();
  client.caller = caller;
  client.workers = [caller];
  const interrupt = vi.fn(async () => undefined);
  const restart = vi.fn(async () => ({ project: 'demo', workerId: caller.id, sessionId: 'sess-1', statusVersion: 2, cwd: 'D:/work', presetId: 'standard' }));
  const sessions = {
    workerIdForSession: (sessionId: string) => (sessionId === 'sess-1' ? caller.id : undefined),
    info: () => ({ project: 'demo', workerId: caller.id, sessionId: 'sess-1', cwd: 'D:/work', presetId: 'standard', statusVersion: 1 }),
    interrupt,
    restart,
  } as unknown as WorkerSessionManager;
  const runtime: ToolRuntime = {
    getClient: () => client as unknown as ServiceClient,
    sessions,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  const tools = [...createWorkerTools(runtime), ...createHandoffTools(runtime), ...createTemplateTools(runtime)];
  return { client, tools, sessions: { interrupt, restart }, runtime };
}

function tool(tools: HostToolDefinition[], name: string): HostToolDefinition {
  const found = tools.find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

async function run(tools: HostToolDefinition[], name: string, args: Record<string, unknown>): Promise<ToolTextResult> {
  return (await tool(tools, name).execute(args, { agent: { id: 'sess-1' } })) as ToolTextResult;
}

describe('worker/handoff/template tools (T2.4/T2.7/T2.8)', () => {
  it('lists workers and denies create for a normal worker', async () => {
    const { tools } = setup(worker());
    expect((await run(tools, 'worker_list', {})).ok).toBe(true);
    const denied = await run(tools, 'worker_create', { name: 'New' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('createWorker');
  });

  it('allows create/template management for an HR worker', async () => {
    const { tools } = setup(worker({ kind: 'hr' }));
    const created = await run(tools, 'worker_create', { name: 'New' });
    expect(created.ok).toBe(true);
    const template = await run(tools, 'template_create', { name: 'Tpl', presetId: 'standard' });
    expect(template.ok).toBe(true);
  });

  it('enforces the worker tool allow/deny policy', async () => {
    const { tools } = setup(worker({ tools: { deny: ['template_list'] } }));
    const denied = await run(tools, 'template_list', {});
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('策略禁用');
    expect((await run(tools, 'worker_list', {})).ok).toBe(true);
  });

  it('keeps target lookups inside the caller project (cross-project 404)', async () => {
    const { tools, client } = setup(worker({ kind: 'hr' }));
    const result = await run(tools, 'worker_update', { workerId: 'b-worker', name: 'x' });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('not_found');
    expect(client.calls.some((call) => call.path === '/v1/projects/demo/workers/b-worker')).toBe(true);
    expect(client.calls.every((call) => !call.path.includes('/projects/beta/'))).toBe(true);
  });

  it('lets a worker interrupt itself but requires permission for others', async () => {
    const normal = setup(worker());
    expect((await run(normal.tools, 'worker_interrupt', { workerId: 'w1' })).ok).toBe(true);
    const denied = await run(normal.tools, 'worker_interrupt', { workerId: 'w2' });
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('interruptOthers');

    const hr = setup(worker({ kind: 'hr' }));
    hr.client.workers.push(worker({ id: 'w2', name: 'Target' }));
    expect((await run(hr.tools, 'worker_interrupt', { workerId: 'w2' })).ok).toBe(true);
  });

  it('creates a handoff with fromWorkerId filled from the caller', async () => {
    const { tools, client } = setup(worker());
    const response = await run(tools, 'handoff_create', {
      toWorkerId: 'w2',
      task: '交接',
      contextRefs: ['x'],
      decisions: [],
      openQuestions: [],
      artifacts: [],
      nextActions: ['go'],
    });
    expect(response.ok).toBe(true);
    const body = client.calls.find((call) => call.path === '/v1/projects/demo/handoffs')?.options.body as Record<
      string,
      unknown
    >;
    expect(body.fromWorkerId).toBe('w1');
    expect(body.toWorkerId).toBe('w2');
    expect(body.task).toBe('交接');
  });
});
