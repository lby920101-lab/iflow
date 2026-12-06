import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyWorkerStatusUpdate,
  createInitialWorkerStatus,
  type DispatchClaimResponse,
  type DispatchCommand,
  type HealthResponse,
  type Project,
  type RuntimeFile,
  type Worker,
  type WorkerSession,
  type WorkerStatusReport,
  type WorkRequest,
} from '@iflow/shared';
import type {
  HostAgent,
  HostAgentContext,
  HostAgentCreateOptions,
  HostAgentHandle,
  HostAgentResumeOptions,
  HostAgentsService,
  HostCancelCause,
  HostLogger,
  HostUserMessage,
} from '../src/host.js';
import { DispatchRunner, isRetryable, mergeWorkRequests, type DispatchRunnerOptions } from '../src/dispatch/runner.js';
import {
  SessionTurnError,
  WorkerSessionManager,
  type WorkerSessionSync,
  type WorkerStatusSync,
  type WorkerStatusSyncResult,
} from '../src/session/manager.js';
import { ServiceClientError, type RequestOptions, type ServiceClient } from '../src/service/client.js';

const silentLogger: HostLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await sleep(5);
  }
}

interface FakeContext extends HostAgentContext {
  emit(event: string, ...args: unknown[]): void;
}

function fakeContext(services: Record<string, unknown> = {}): FakeContext {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    on: (event, listener) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => undefined;
    },
    get: (name) => services[name],
    emit: (event, ...args) => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
}

class RunnerAgent implements HostAgent {
  readonly ctx: FakeContext;
  status = 'idle';
  messages: HostUserMessage[] = [];
  disposed = false;
  cancels = 0;
  private idleResolve: (() => void) | undefined;
  private idlePromise: Promise<void> | undefined;

  constructor(
    readonly id: string,
    private readonly options: { error?: Error; autoComplete?: boolean; turnError?: string } = {},
  ) {
    this.ctx = fakeContext({
      agentPresets: { mount: async (_ctx: HostAgentContext, presetId: string) => ({ id: presetId }) },
    });
  }

  followup(message: HostUserMessage): void {
    if (this.options.error) throw this.options.error;
    this.messages.push(message);
    this.status = 'running';
    this.idlePromise = new Promise((resolve) => {
      this.idleResolve = resolve;
    });
    if (this.options.turnError) {
      this.ctx.emit('session/event', { id: this.id }, {
        type: 'turn/end',
        seq: 1,
        data: { reason: { kind: 'error', error: { message: this.options.turnError, code: 'UNKNOWN' } } },
      });
      queueMicrotask(() => this.complete());
    } else if (this.options.autoComplete) {
      queueMicrotask(() => this.complete());
    }
  }

  steer(): void {}
  inject(): void {}
  cancel(_cause: HostCancelCause): void {
    this.cancels += 1;
    this.complete();
  }
  whenIdle(): Promise<void> {
    return this.status === 'running' && this.idlePromise ? this.idlePromise : Promise.resolve();
  }
  complete(): void {
    this.status = 'idle';
    this.idleResolve?.();
    this.idleResolve = undefined;
    this.idlePromise = undefined;
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    this.complete();
  }
}

class RunnerAgents implements HostAgentsService {
  readonly agents: RunnerAgent[] = [];
  constructor(private readonly options: { error?: Error; autoComplete?: boolean; turnError?: string } = {}) {}

  get last(): RunnerAgent {
    const agent = this.agents.at(-1);
    if (!agent) throw new Error('no agent');
    return agent;
  }

  async create(options: HostAgentCreateOptions = {}): Promise<HostAgentHandle> {
    const agent = new RunnerAgent(options.sessionId ?? `sess-${this.agents.length + 1}`, this.options);
    this.agents.push(agent);
    await options.setup?.(agent.ctx, agent);
    return { agent, dispose: async () => agent.dispose() };
  }

  async resume(options: HostAgentResumeOptions): Promise<HostAgentHandle> {
    const agent = new RunnerAgent(options.resumeSessionId, this.options);
    this.agents.push(agent);
    await options.setup?.(agent.ctx, agent);
    return { agent, dispose: async () => agent.dispose() };
  }
}

class RunnerStatus implements WorkerStatusSync {
  state = createInitialWorkerStatus();
  async update(_project: string, _workerId: string, report: WorkerStatusReport): Promise<WorkerStatusSyncResult> {
    const result = applyWorkerStatusUpdate(this.state, report);
    if (!result.ok) throw new Error(result.code);
    this.state = result.state;
    return { status: result.state.status, statusVersion: result.state.statusVersion };
  }
}

class RunnerSessions implements WorkerSessionSync {
  readonly starts: Array<{ project: string; workerId: string; sessionId: string }> = [];
  async start(project: string, workerId: string, input: { sessionId: string; cwd: string }): Promise<unknown> {
    this.starts.push({ project, workerId, sessionId: input.sessionId });
    return input;
  }
}

const project: Project = {
  id: 'p1',
  slug: 'demo',
  name: 'Demo',
  rootPath: 'D:/proj',
  maxConcurrentWorkers: 4,
  timezone: 'Asia/Shanghai',
  createdAt: '2026-12-05T00:00:00.000Z',
  archivedAt: null,
};

function worker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: 'w1',
    projectId: 'p1',
    name: 'W',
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
    workspacePath: path.resolve('D:/work/w1'),
    accountId: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

function workRequest(overrides: Partial<WorkRequest> = {}): WorkRequest {
  return {
    id: 'req-1',
    projectId: 'p1',
    workerId: 'w1',
    source: 'manual',
    sourceRef: null,
    priority: 'interactive',
    status: 'leased',
    dedupeKey: 'k1',
    payload: { text: '写一份周报' },
    attempts: 1,
    nextAttemptAt: null,
    deferReason: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    settledAt: null,
    ...overrides,
  };
}

function claimResponse(): DispatchClaimResponse {
  const request = workRequest();
  return {
    lease: {
      id: 'lease-1',
      projectId: 'p1',
      workerId: 'w1',
      requestIds: [request.id],
      acquiredAt: '2026-12-05T00:00:00.000Z',
      heartbeatAt: '2026-12-05T00:00:00.000Z',
      expiresAt: '2026-12-05T00:05:00.000Z',
      status: 'active',
    },
    requests: [request],
  };
}

interface RecordedCall {
  path: string;
  options: RequestOptions;
}

class FakeClient implements ServiceClient {
  readonly baseUrl = 'http://fake';
  readonly runtime: RuntimeFile = {
    schemaVersion: 3,
    protocolVersion: 1,
    port: 1,
    token: 't',
    pid: 1,
    version: '0.1.0',
    startedAt: '2026-12-05T00:00:00.000Z',
    home: 'C:/tmp',
  };
  readonly calls: RecordedCall[] = [];
  readonly settleBodies: Array<Record<string, unknown>> = [];
  readonly acks: string[] = [];
  heartbeats = 0;
  heartbeatAccepted = true;
  /** 模拟服务端状态：worker 进入 running 后 reconcile 会停掉 idle 轮询。 */
  workerStatus?: Worker['status'];
  private claims = 0;
  private pendingCommands: DispatchCommand[] = [];
  private commandWaiters: Array<(items: DispatchCommand[]) => void> = [];
  private readonly worker: Worker;

  constructor(
    workerOverrides: Partial<Worker> = {},
    readonly commandOverrides: Partial<DispatchCommand> = {},
  ) {
    this.worker = worker(workerOverrides);
  }

  pushCommand(overrides: Partial<DispatchCommand> = {}): DispatchCommand {
    const command: DispatchCommand = {
      id: `cmd-${this.pendingCommands.length}-${Math.random().toString(36).slice(2)}`,
      projectId: 'p1',
      workerId: 'w1',
      kind: 'interrupt',
      reason: null,
      status: 'delivered',
      createdAt: '2026-12-05T00:00:00.000Z',
      deliveredAt: null,
      ackedAt: null,
      ...this.commandOverrides,
      ...overrides,
    };
    this.pendingCommands.push(command);
    this.flushCommands();
    return command;
  }

  private flushCommands(): void {
    if (this.pendingCommands.length === 0 || this.commandWaiters.length === 0) return;
    const items = this.pendingCommands.splice(0);
    for (const waiter of this.commandWaiters.splice(0)) waiter(items);
  }

  async health(): Promise<HealthResponse> {
    return { ok: true, version: '0.1.0', protocolVersion: 1, schemaVersion: 3, pid: 1, uptimeMs: 1, db: 'ok' };
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    this.calls.push({ path, options });
    if (path === '/v1/projects') return { items: [project] } as T;
    if (path === '/v1/projects/demo/workers') {
      return { items: [{ ...this.worker, ...(this.workerStatus ? { status: this.workerStatus } : {}) }] } as T;
    }
    if (path === '/v1/projects/demo/workers/w1') {
      return { ...this.worker, ...(this.workerStatus ? { status: this.workerStatus } : {}) } as T;
    }
    if (path === '/v1/projects/demo/workers/w1/status') {
      const body = (options.body ?? {}) as Record<string, unknown>;
      return { worker: { ...this.worker, status: body.status }, changed: true } as T;
    }
    if (path === '/v1/projects/demo/workers/w1/sessions') return { items: [] as WorkerSession[] } as T;
    if (path.startsWith('/v1/projects/demo/commands?')) {
      if (this.pendingCommands.length > 0) return { items: this.pendingCommands.splice(0) } as T;
      return new Promise<T>((_resolve, reject) => {
        const abort = (): void => reject(new ServiceClientError('aborted', 'stopped'));
        if (options.signal?.aborted) abort();
        else {
          this.commandWaiters.push((items) => _resolve({ items } as T));
          options.signal?.addEventListener('abort', abort, { once: true });
        }
      });
    }
    if (path.includes('/commands/') && path.endsWith('/ack')) {
      this.acks.push(path);
      const id = path.split('/').at(-2) ?? '';
      return { command: { ...this.pushCommandSnapshot(id) }, changed: true } as T;
    }
    if (path.endsWith('/heartbeat')) {
      this.heartbeats += 1;
      return {
        accepted: this.heartbeatAccepted,
        reason: this.heartbeatAccepted ? null : 'lease_expired',
        lease: claimResponse().lease,
      } as T;
    }
    if (path === '/v1/projects/demo/dispatch/claim') {
      this.claims += 1;
      if (this.claims === 1) return claimResponse() as T;
      return new Promise<T>((_resolve, reject) => {
        const abort = (): void => reject(new ServiceClientError('aborted', 'stopped'));
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener('abort', abort, { once: true });
      });
    }
    if (path.startsWith('/v1/projects/demo/dispatch/') && path.endsWith('/settle')) {
      const body = (options.body ?? {}) as Record<string, unknown>;
      this.settleBodies.push(body);
      return { accepted: true, reason: null, lease: claimResponse().lease, requests: [] } as T;
    }
    throw new ServiceClientError('not_found', `unexpected path ${path}`, 404);
  }

  private pushCommandSnapshot(id: string): DispatchCommand {
    return {
      id,
      projectId: 'p1',
      workerId: 'w1',
      kind: 'interrupt',
      reason: null,
      status: 'acked',
      createdAt: '2026-12-05T00:00:00.000Z',
      deliveredAt: '2026-12-05T00:00:00.000Z',
      ackedAt: '2026-12-05T00:00:01.000Z',
    };
  }
}

function buildRunner(
  client: FakeClient,
  agents: RunnerAgents,
  status: RunnerStatus,
  sessions: RunnerSessions,
  events: string[],
  overrides: Partial<DispatchRunnerOptions> = {},
): { runner: DispatchRunner; manager: WorkerSessionManager } {
  const manager = new WorkerSessionManager({
    agents,
    logger: silentLogger,
    status,
    sessions,
  });
  const runner = new DispatchRunner({
    client,
    sessions: manager,
    logger: silentLogger,
    refreshMs: 10,
    claimWaitMs: 100,
    commandWaitMs: 100,
    heartbeatMs: 60_000,
    retryDelaysMs: [5, 10, 15],
    onEvent: (event) => events.push(event.type),
    ...overrides,
  });
  return { runner, manager };
}

describe('dispatch runner (T2.11)', () => {
  it('claims, creates a session, merges payloads, sends and settles done', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({ autoComplete: true });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events);

    runner.start();
    await waitFor(() => events.includes('settled'));
    await runner.stop();

    expect(events).toContain('claimed');
    expect(events).toContain('turn');
    expect(client.settleBodies[0]?.outcome).toBe('done');
    expect(sessions.starts).toHaveLength(1);
    expect(sessions.starts[0]).toMatchObject({ project: 'demo', workerId: 'w1' });
    expect(sessions.starts[0]?.sessionId).toMatch(/^session-[0-9a-f-]{36}$/u);
    const message = agents.last.messages[0];
    expect(message).toBeDefined();
    const text = Array.isArray(message?.content) ? message.content.map((block) => block.text).join('') : '';
    expect(text).toContain('req-1');
    expect(text).toContain('写一份周报');
    expect(status.state.status).toBe('idle');
    await manager.disposeAll();
  });

  it('settles retry with backoff for a retryable failure and resets the worker to idle', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({ error: new ServiceClientError('timeout', 'llm timeout') });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events);

    runner.start();
    await waitFor(() => events.includes('settled'));
    await runner.stop();

    expect(client.settleBodies[0]).toMatchObject({ outcome: 'retry', retryAfterMs: 5 });
    expect(status.state.status).toBe('idle');
    await manager.disposeAll();
  });

  it('settles failed for a non-retryable failure', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({ error: new ServiceClientError('validation_failed', 'bad preset', 400) });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events);

    runner.start();
    await waitFor(() => events.includes('settled'));
    await runner.stop();

    expect(client.settleBodies[0]?.outcome).toBe('failed');
    expect(status.state.status).toBe('attention');
    await manager.disposeAll();
  });

  it('detects a turn/end error and settles failed instead of reporting done', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({
      turnError: 'agent "session-1" has no provider/model: set AgentOptions.provider and AgentOptions.model',
    });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events);

    runner.start();
    await waitFor(() => events.includes('settled'));
    await runner.stop();

    expect(client.settleBodies[0]?.outcome).toBe('failed');
    expect(status.state.status).toBe('attention');
    await manager.disposeAll();
  });
});

describe('指令通道与租约心跳（T3.0）', () => {
  it('renews the lease while a long turn runs', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({ autoComplete: false });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events, { heartbeatMs: 10 });

    runner.start();
    await waitFor(() => events.includes('turn'));
    await waitFor(() => client.heartbeats >= 1);
    expect(client.calls.some((call) => call.path.endsWith('/heartbeat'))).toBe(true);

    agents.last.complete();
    await waitFor(() => events.includes('settled'));
    await runner.stop();
    expect(client.settleBodies[0]?.outcome).toBe('done');
    await manager.disposeAll();
  });

  it('keeps renewing after the worker turns running and its idle poller is stopped', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({ autoComplete: false });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events, { heartbeatMs: 10 });

    runner.start();
    await waitFor(() => events.includes('turn'));
    // 服务端看到 running → reconcile（refreshMs=10）会 stopPoller 并 abort 轮询 signal。
    client.workerStatus = 'running';
    await waitFor(() => client.calls.filter((call) => call.path.endsWith('/heartbeat')).length >= 1);
    const before = client.heartbeats;
    await new Promise((resolve) => setTimeout(resolve, 60));
    // 修复前：心跳挂在轮询 signal 上，poller 一停心跳也停，这里会相等。
    expect(client.heartbeats).toBeGreaterThan(before);

    agents.last.complete();
    await waitFor(() => events.includes('settled'));
    await runner.stop();
    await manager.disposeAll();
  });

  it('cancels the turn and emits lease-lost when the service refuses renewal', async () => {
    const client = new FakeClient();
    client.heartbeatAccepted = false;
    const agents = new RunnerAgents({ autoComplete: false });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events, { heartbeatMs: 10 });

    runner.start();
    await waitFor(() => events.includes('turn'));
    await waitFor(() => events.includes('lease-lost'));
    await waitFor(() => events.includes('settled'));
    await runner.stop();

    expect(status.state.status).toBe('idle');
    expect(client.settleBodies[0]?.outcome).toBe('done');
    await manager.disposeAll();
  });

  it('executes an interrupt command, acks it, and only executes the same id once', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({ autoComplete: false });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events, { commandWaitMs: 50 });

    runner.start();
    await waitFor(() => events.includes('turn'));
    const command = client.pushCommand({ id: 'cmd-same', kind: 'interrupt' });
    client.pushCommand({ id: 'cmd-same', kind: 'interrupt' });
    await waitFor(() => events.includes('command'));
    await waitFor(() => client.acks.length >= 2);
    await waitFor(() => events.includes('settled'));

    expect(client.acks.every((path) => path.includes(command.id))).toBe(true);
    expect(agents.last.cancels).toBe(1);
    expect(status.state.status).toBe('idle');
    await runner.stop();
    await manager.disposeAll();
  });

  it('applies a pause command by reporting paused status', async () => {
    const client = new FakeClient();
    const agents = new RunnerAgents({ autoComplete: false });
    const status = new RunnerStatus();
    const sessions = new RunnerSessions();
    const events: string[] = [];
    const { runner, manager } = buildRunner(client, agents, status, sessions, events, { commandWaitMs: 50 });

    runner.start();
    await waitFor(() => events.includes('turn'));
    client.pushCommand({ kind: 'pause' });
    await waitFor(() => events.includes('command'));

    const statusCall = client.calls.find((call) => call.path.endsWith('/status'));
    expect(statusCall?.options.body).toMatchObject({ status: 'paused' });
    expect(client.acks).toHaveLength(1);
    await runner.stop();
    await manager.disposeAll();
  });
});

describe('runner helpers', () => {
  it('merges requests into one prompt with request ids', () => {
    const text = mergeWorkRequests([
      workRequest({ id: 'a', payload: { text: 'one' } }),
      workRequest({ id: 'b', payload: 'two' }),
    ]);
    expect(text).toContain('a');
    expect(text).toContain('one');
    expect(text).toContain('b');
    expect(text).toContain('two');
    expect(text.indexOf('a')).toBeLessThan(text.indexOf('b'));
  });

  it('classifies retryable vs non-retryable failures', () => {
    expect(isRetryable(new ServiceClientError('timeout', 'x'))).toBe(true);
    expect(isRetryable(new ServiceClientError('network_error', 'x'))).toBe(true);
    expect(isRetryable(new ServiceClientError('rate_limited', 'x', 429))).toBe(true);
    expect(isRetryable(new ServiceClientError('internal', 'x', 500))).toBe(true);
    expect(isRetryable(new ServiceClientError('validation_failed', 'x', 400))).toBe(false);
    expect(isRetryable(new SessionTurnError('no provider/model: set AgentOptions'))).toBe(false);
    expect(isRetryable(new SessionTurnError('temporary stream failure'))).toBe(true);
    expect(isRetryable(new Error('context length exceeded'))).toBe(false);
  });
});
