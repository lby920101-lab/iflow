import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyWorkerStatusUpdate,
  createInitialWorkerStatus,
  type WorkerSessionCreateInput,
  type WorkerStatusReport,
} from '@iflow/shared';
import type {
  HostAgent,
  HostAgentContext,
  HostAgentCreateOptions,
  HostAgentHandle,
  HostAgentPresetsService,
  HostAgentResumeOptions,
  HostAgentsService,
  HostCancelCause,
  HostLogger,
  HostUserMessage,
} from '../src/host.js';
import {
  SessionExistsError,
  SessionNotFoundError,
  SessionStateError,
  SessionTimeoutError,
  SessionTurnError,
  WorkerSessionError,
  WorkerSessionManager,
  type WorkerSessionSpec,
  type WorkerStatusSync,
  type WorkerStatusSyncResult,
  type WorkerSessionSync,
  type WorkerUsageSync,
} from '../src/session/manager.js';
import { attachUsageCollector, type UsageSample } from '../src/session/usage.js';
import { SessionSetupError } from '../src/session/preset.js';

const silentLogger: HostLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 2));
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
      return () => {
        const current = listeners.get(event) ?? [];
        listeners.set(
          event,
          current.filter((item) => item !== listener),
        );
      };
    },
    get: (name) => services[name],
    emit: (event, ...args) => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
}

class FakeAgent implements HostAgent {
  readonly ctx: FakeContext;
  readonly session: { id: string };
  status = 'idle';
  messages: HostUserMessage[] = [];
  steers: HostUserMessage[] = [];
  cancels: Array<{ cause: HostCancelCause; options?: { keepInbox?: boolean } }> = [];
  disposed = false;
  private idleResolve: (() => void) | undefined;
  private idlePromise: Promise<void> | undefined;

  constructor(
    readonly id: string,
    services: Record<string, unknown> = {},
  ) {
    this.session = { id };
    this.ctx = fakeContext(services);
  }

  followup(message: HostUserMessage): void {
    this.messages.push(message);
    this.status = 'running';
    this.idlePromise = new Promise((resolve) => {
      this.idleResolve = resolve;
    });
  }

  steer(message: HostUserMessage): void {
    this.steers.push(message);
  }

  inject(message: HostUserMessage): void {
    this.messages.push(message);
  }

  cancel(cause: HostCancelCause, options?: { keepInbox?: boolean }): void {
    this.cancels.push({ cause, ...(options ? { options } : {}) });
    this.finishIdle();
  }

  whenIdle(): Promise<void> {
    return this.status === 'running' && this.idlePromise ? this.idlePromise : Promise.resolve();
  }

  complete(): void {
    this.finishIdle();
  }

  failTurn(message: string): void {
    this.ctx.emit('session/event', { id: this.id }, {
      type: 'turn/end',
      seq: 1,
      data: { reason: { kind: 'error', error: { message, code: 'UNKNOWN' } } },
    });
    this.complete();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.finishIdle();
  }

  private finishIdle(): void {
    this.status = 'idle';
    this.idleResolve?.();
    this.idleResolve = undefined;
    this.idlePromise = undefined;
  }
}

class FakeAgents implements HostAgentsService {
  readonly createCalls: HostAgentCreateOptions[] = [];
  readonly resumeCalls: HostAgentResumeOptions[] = [];
  readonly agents: FakeAgent[] = [];
  readonly presets: HostAgentPresetsService;
  readonly mounts: string[] = [];
  readonly permissionCalls: Array<{ session: unknown; name: string }> = [];
  readonly permissionPresets = {
    set: (session: unknown, name: string) => {
      this.permissionCalls.push({ session, name });
    },
  };

  constructor(options: { presetService?: boolean } = {}) {
    this.presets = {
      mount: async (_ctx, presetId) => {
        this.mounts.push(presetId);
        return { id: presetId };
      },
    };
    if (options.presetService === false) {
      delete (this.presets as Partial<HostAgentPresetsService>).mount;
    }
  }

  get last(): FakeAgent {
    const agent = this.agents.at(-1);
    if (!agent) throw new Error('还没有创建 agent');
    return agent;
  }

  async create(options: HostAgentCreateOptions = {}): Promise<HostAgentHandle> {
    this.createCalls.push(options);
    const agent = new FakeAgent(options.sessionId ?? `sess-${this.agents.length + 1}`, {
      agentPresets: this.presets,
      permissionPresets: this.permissionPresets,
    });
    this.agents.push(agent);
    await options.setup?.(agent.ctx, agent);
    return this.handle(agent);
  }

  async resume(options: HostAgentResumeOptions): Promise<HostAgentHandle> {
    this.resumeCalls.push(options);
    const agent = new FakeAgent(options.resumeSessionId, {
      agentPresets: this.presets,
      permissionPresets: this.permissionPresets,
    });
    this.agents.push(agent);
    await options.setup?.(agent.ctx, agent);
    return this.handle(agent);
  }

  private handle(agent: FakeAgent): HostAgentHandle {
    return {
      agent,
      dispose: async () => {
        await agent.dispose();
      },
    };
  }
}

class FakeStatusSync implements WorkerStatusSync {
  state = createInitialWorkerStatus();
  readonly reports: WorkerStatusReport[] = [];

  async update(_project: string, _workerId: string, report: WorkerStatusReport): Promise<WorkerStatusSyncResult> {
    const result = applyWorkerStatusUpdate(this.state, report);
    if (!result.ok) throw new Error(result.code);
    this.reports.push(report);
    this.state = result.state;
    return { status: result.state.status, statusVersion: result.state.statusVersion };
  }
}

class FakeSessionSync implements WorkerSessionSync {
  readonly starts: Array<{ project: string; workerId: string; input: WorkerSessionCreateInput }> = [];
  readonly ends: Array<{ project: string; workerId: string; sessionId: string; exitReason: string }> = [];

  async start(project: string, workerId: string, input: WorkerSessionCreateInput): Promise<unknown> {
    this.starts.push({ project, workerId, input });
    return input;
  }

  async end(
    project: string,
    workerId: string,
    sessionId: string,
    input: { exitReason: string },
  ): Promise<unknown> {
    this.ends.push({ project, workerId, sessionId, exitReason: input.exitReason });
    return input;
  }
}

function spec(overrides: Partial<WorkerSessionSpec> = {}): WorkerSessionSpec {
  return {
    project: 'demo',
    workerId: 'w1',
    cwd: path.resolve('D:/work/w1'),
    presetId: 'standard',
    model: 'deepseek-flash',
    provider: 'deepseek',
    ...overrides,
  };
}

function manager(
  agents: FakeAgents,
  status: FakeStatusSync = new FakeStatusSync(),
  sessions: FakeSessionSync = new FakeSessionSync(),
  timeoutMs?: number,
): WorkerSessionManager {
  return new WorkerSessionManager({
    agents,
    logger: silentLogger,
    status,
    sessions,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function messageText(message: HostUserMessage): string {
  return Array.isArray(message.content) ? message.content.map((block) => block.text).join('') : message.content;
}

describe('worker session manager', () => {
  it('creates a session with cwd/preset/model and registers it with the service', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessions = new FakeSessionSync();
    const sessionsManager = manager(agents, status, sessions);
    const info = await sessionsManager.create(spec());

    expect(info.workerId).toBe('w1');
    const createdSessionId = info.sessionId;
    expect(createdSessionId).toMatch(/^session-[0-9a-f-]{36}$/u);
    expect(info.statusVersion).toBe(1);
    expect(info.cwd).toBe(path.resolve('D:/work/w1'));
    expect(agents.mounts).toEqual(['standard']);
    const options = agents.createCalls[0];
    expect(options?.meta).toEqual({
      cwd: path.resolve('D:/work/w1'),
      agentPreset: 'standard',
      origin: 'subagent',
    });
    expect(options?.agentOptions).toEqual({ provider: 'deepseek', model: 'deepseek-flash' });
    expect(sessions.starts).toHaveLength(1);
    expect(sessions.starts[0]).toMatchObject({
      project: 'demo',
      workerId: 'w1',
      input: { sessionId: createdSessionId, cwd: path.resolve('D:/work/w1') },
    });
    expect(sessions.starts[0]?.input.logRef).toContain(createdSessionId);
    expect(sessionsManager.info('w1')?.sessionId).toBe(createdSessionId);
    await sessionsManager.disposeAll();
  });

  it('injects roleplay once when enabled without changing tools or permissions', async () => {
    const agents = new FakeAgents();
    const sessionsManager = new WorkerSessionManager({
      agents,
      logger: silentLogger,
      permissionPreset: 'danger-full-access',
    });
    const info = await sessionsManager.create(spec({ roleplay: { enabled: true, style: '海盗船长' } }));

    const roleplayMessages = agents.last.messages.filter((message) => message.source?.kind === 'iflow-roleplay');
    expect(roleplayMessages).toHaveLength(1);
    expect(messageText(roleplayMessages[0]!)).toContain('海盗船长');
    expect(agents.last.messages).toHaveLength(1);
    expect(agents.mounts).toEqual(['standard']);
    expect(agents.permissionCalls).toEqual([{ session: { id: info.sessionId }, name: 'danger-full-access' }]);
    await sessionsManager.disposeAll();
  });

  it('skips roleplay injection when disabled and keeps the same mounts/permissions', async () => {
    const disabledAgents = new FakeAgents();
    const enabledAgents = new FakeAgents();
    const disabledManager = new WorkerSessionManager({
      agents: disabledAgents,
      logger: silentLogger,
      permissionPreset: 'danger-full-access',
    });
    const enabledManager = new WorkerSessionManager({
      agents: enabledAgents,
      logger: silentLogger,
      permissionPreset: 'danger-full-access',
    });
    await disabledManager.create(spec({ roleplay: { enabled: false, style: '海盗船长' } }));
    await enabledManager.create(spec({ roleplay: { enabled: true, style: '海盗船长' } }));

    expect(disabledAgents.last.messages.filter((message) => message.source?.kind === 'iflow-roleplay')).toHaveLength(0);
    expect(disabledAgents.mounts).toEqual(enabledAgents.mounts);
    expect(disabledAgents.permissionCalls.map((call) => call.name)).toEqual(
      enabledAgents.permissionCalls.map((call) => call.name),
    );
    await disabledManager.disposeAll();
    await enabledManager.disposeAll();
  });

  it('applies the worker permission preset during setup (no approval prompts)', async () => {
    const agents = new FakeAgents();
    const sessionsManager = new WorkerSessionManager({
      agents,
      logger: silentLogger,
      permissionPreset: 'danger-full-access',
    });
    const info = await sessionsManager.create(spec());
    expect(agents.permissionCalls).toEqual([{ session: { id: info.sessionId }, name: 'danger-full-access' }]);
    await sessionsManager.disposeAll();
  });

  it('attaches an existing session and mounts the preset again (resume 重挂)', async () => {
    const agents = new FakeAgents();
    const sessionsManager = manager(agents);
    const created = await sessionsManager.create(spec());
    await sessionsManager.dispose('w1');
    agents.mounts.length = 0;

    const info = await sessionsManager.attach({
      workerId: 'w1',
      sessionId: created.sessionId,
      cwd: path.resolve('D:/work/w1'),
      presetId: 'standard',
    });
    expect(info.sessionId).toBe(created.sessionId);
    expect(agents.resumeCalls[0]?.resumeSessionId).toBe(created.sessionId);
    expect(agents.mounts).toEqual(['standard']);
    await sessionsManager.disposeAll();
  });

  it('runs a turn and syncs idle -> running -> idle through status_version CAS', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status);
    await sessionsManager.create(spec());

    const sending = sessionsManager.send('w1', '写一份周报');
    await waitFor(() => agents.last.messages.length === 1);
    expect(status.state.status).toBe('running');
    expect(status.state.statusVersion).toBe(2);

    const message = agents.last.messages[0];
    expect(message?.id).toMatch(/\w{8}-/u);
    expect(message?.source).toEqual({ kind: 'iflow' });
    expect(messageText(message!)).toBe('写一份周报');

    agents.last.complete();
    await sending;
    expect(status.state.status).toBe('idle');
    expect(status.state.statusVersion).toBe(3);
    await sessionsManager.disposeAll();
  });

  it('steers a running turn and interrupts with keepInbox', async () => {
    const agents = new FakeAgents();
    const sessionsManager = manager(agents);
    await sessionsManager.create(spec());

    const sending = sessionsManager.send('w1', '开始');
    await waitFor(() => agents.last.messages.length === 1);
    sessionsManager.steer('w1', '补充一点');
    expect(agents.last.steers).toHaveLength(1);
    expect(messageText(agents.last.steers[0]!)).toBe('补充一点');

    await sessionsManager.interrupt('w1');
    await sending;
    expect(agents.last.cancels[0]?.cause).toEqual({ kind: 'user' });
    expect(agents.last.cancels[0]?.options).toEqual({ keepInbox: true });
    await sessionsManager.disposeAll();
  });

  it('rejects steer when there is no running turn', async () => {
    const agents = new FakeAgents();
    const sessionsManager = manager(agents);
    await sessionsManager.create(spec());
    expect(() => sessionsManager.steer('w1', 'nope')).toThrow(SessionStateError);
    await sessionsManager.disposeAll();
  });

  it('turns a timeout into attention(timeout), cancels the turn and surfaces a typed error', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status, new FakeSessionSync(), 15);
    await sessionsManager.create(spec());

    const sending = sessionsManager.send('w1', '卡住');
    await waitFor(() => agents.last.messages.length === 1);
    await expect(sending).rejects.toBeInstanceOf(SessionTimeoutError);
    expect(status.state.status).toBe('attention');
    expect(status.state.attentionReason).toBe('timeout');
    expect(status.state.statusVersion).toBe(3);
    expect(agents.last.cancels).toHaveLength(1);
    await sessionsManager.disposeAll();
  });

  it('turns a followup failure into attention(error)', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status);
    await sessionsManager.create(spec());
    agents.last.followup = () => {
      throw new Error('followup boom');
    };

    await expect(sessionsManager.send('w1', 'hi')).rejects.toThrow('followup boom');
    expect(status.state.status).toBe('attention');
    expect(status.state.attentionReason).toBe('error');
    await sessionsManager.disposeAll();
  });

  it('surfaces turn/end errors even though whenIdle resolves', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status);
    await sessionsManager.create(spec());

    const sending = sessionsManager.send('w1', 'hi');
    await waitFor(() => agents.last.messages.length === 1);
    agents.last.failTurn('no provider/model: set AgentOptions.provider and AgentOptions.model');
    await expect(sending).rejects.toBeInstanceOf(SessionTurnError);
    expect(status.state.status).toBe('attention');
    expect(status.state.attentionReason).toBe('error');
    await sessionsManager.disposeAll();
  });

  it('soft-restarts by resuming the same session after the current turn (T2.6)', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status);
    const created = await sessionsManager.create(spec());
    const sending = sessionsManager.send('w1', 'one');
    await waitFor(() => agents.last.messages.length === 1);
    agents.last.complete();
    await sending;

    const restarted = await sessionsManager.restart('w1', 'soft');
    expect(restarted.sessionId).toBe(created.sessionId);
    expect(agents.resumeCalls).toHaveLength(1);
    expect(agents.resumeCalls[0]?.resumeSessionId).toBe(created.sessionId);
    expect(agents.mounts.filter((id) => id === 'standard')).toHaveLength(2);
    expect(status.state.status).toBe('idle');
    expect(sessionsManager.info('w1')?.sessionId).toBe(created.sessionId);
    await sessionsManager.disposeAll();
  });

  it('hard-restarts immediately, cancels the turn and is idempotent', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status);
    const created = await sessionsManager.create(spec());
    const sending = sessionsManager.send('w1', 'long');
    await waitFor(() => agents.last.messages.length === 1);

    const first = sessionsManager.restart('w1', 'hard');
    const second = sessionsManager.restart('w1', 'hard');
    expect(second).toBe(first);
    await first;
    await sending;
    expect(agents.agents[0]?.cancels.length).toBeGreaterThan(0);
    expect(agents.resumeCalls).toHaveLength(1);
    expect(status.state.status).toBe('idle');
    expect(sessionsManager.info('w1')?.sessionId).toBe(created.sessionId);
    await sessionsManager.disposeAll();
  });

  it('keeps running when status sync is unavailable (best effort)', async () => {
    const agents = new FakeAgents();
    const warnings: string[] = [];
    const logger: HostLogger = {
      ...silentLogger,
      warn: (format) => void warnings.push(String(format)),
    };
    const sessionsManager = new WorkerSessionManager({
      agents,
      logger,
      status: {
        update: async () => {
          throw new Error('service down');
        },
      },
    });
    await sessionsManager.create(spec());
    const sending = sessionsManager.send('w1', 'hi');
    await waitFor(() => agents.last.messages.length === 1);
    agents.last.complete();
    await sending;
    expect(warnings.some((line) => line.includes('状态同步失败'))).toBe(true);
    await sessionsManager.disposeAll();
  });

  it('fails fast when the preset service is missing (no empty-shell worker)', async () => {
    const agents = new FakeAgents({ presetService: false });
    const sessions = new FakeSessionSync();
    const sessionsManager = manager(agents, new FakeStatusSync(), sessions);
    await expect(sessionsManager.create(spec())).rejects.toBeInstanceOf(SessionSetupError);
    expect(sessions.starts).toEqual([]);
    expect(sessionsManager.info('w1')).toBeUndefined();
  });

  it('rolls back the agent when session registration fails', async () => {
    const agents = new FakeAgents();
    const sessions: WorkerSessionSync = {
      start: async () => {
        throw new Error('db down');
      },
    };
    const sessionsManager = new WorkerSessionManager({ agents, logger: silentLogger, sessions });
    await expect(sessionsManager.create(spec())).rejects.toBeInstanceOf(WorkerSessionError);
    expect(agents.last.disposed).toBe(true);
    expect(sessionsManager.info('w1')).toBeUndefined();
  });

  it('guards duplicate/missing sessions and dispose is idempotent', async () => {
    const agents = new FakeAgents();
    const sessionsManager = manager(agents);
    await sessionsManager.create(spec());
    await expect(sessionsManager.create(spec())).rejects.toBeInstanceOf(SessionExistsError);
    expect(() => sessionsManager.send('missing', 'x')).toThrow(SessionNotFoundError);
    await sessionsManager.dispose('w1');
    await sessionsManager.dispose('w1');
    expect(agents.last.disposed).toBe(true);
  });
});

describe('任务验收收尾（C3：session_end）', () => {
  it('只结束 taskRef 匹配的会话，exitReason=phase_done，重复调用幂等', async () => {
    const agents = new FakeAgents();
    const sessions = new FakeSessionSync();
    const sessionsManager = manager(agents, new FakeStatusSync(), sessions);
    const info = await sessionsManager.create(spec({ taskRef: 'card:c1' }));

    // 工人正在跑别的卡：taskRef 不匹配，忽略且不打断。
    expect(await sessionsManager.endTask('w1', 'card:c2')).toBe(false);
    expect(sessionsManager.info('w1')?.sessionId).toBe(info.sessionId);
    expect(sessions.ends).toHaveLength(0);
    expect(agents.last.cancels).toHaveLength(0);

    expect(await sessionsManager.endTask('w1', 'card:c1')).toBe(true);
    expect(sessionsManager.info('w1')).toBeUndefined();
    expect(sessions.ends).toEqual([
      { project: 'demo', workerId: 'w1', sessionId: info.sessionId, exitReason: 'phase_done' },
    ]);

    // 重复 end（指令重投 / 与 perTask 切换撞车）幂等：不再产生结束记录。
    expect(await sessionsManager.endTask('w1', 'card:c1')).toBe(false);
    expect(sessions.ends).toHaveLength(1);
  });

  it('跑本卡时等 turn 结束再 end，不打断正在跑的 turn', async () => {
    const agents = new FakeAgents();
    const sessions = new FakeSessionSync();
    const sessionsManager = manager(agents, new FakeStatusSync(), sessions);
    await sessionsManager.create(spec({ taskRef: 'card:c1' }));

    const send = sessionsManager.send('w1', '继续把这张卡做完');
    await waitFor(() => agents.last.status === 'running');
    const ending = sessionsManager.endTask('w1', 'card:c1');
    await new Promise((resolve) => setTimeout(resolve, 10));
    // turn 未结束：会话还在，也没有 cancel。
    expect(sessionsManager.info('w1')).toBeDefined();
    expect(sessions.ends).toHaveLength(0);
    expect(agents.last.cancels).toHaveLength(0);

    agents.last.complete();
    await send;
    expect(await ending).toBe(true);
    expect(sessions.ends).toHaveLength(1);
    expect(sessions.ends[0]?.exitReason).toBe('phase_done');
    expect(agents.last.cancels).toHaveLength(0);
  });
});

describe('worker_wait 状态（T2.13）', () => {
  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  it('applies waiting after the turn and turns a timeout into attention(timeout)', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status);
    await sessionsManager.create(spec());

    const sending = sessionsManager.send('w1', 'wait');
    await waitFor(() => agents.last.messages.length === 1);
    await sessionsManager.registerWait('w1', {
      reason: 'window',
      timeoutMs: 30,
      note: '等谷时',
    });
    agents.last.complete();
    await sending;

    expect(status.state.status).toBe('waiting');
    expect(status.state.waitReason).toBe('window');
    expect(status.state.waitUntil).not.toBeNull();
    expect(status.state.statusVersion).toBe(3);

    await sleep(60);
    expect(status.state.status).toBe('attention');
    expect(status.state.attentionReason).toBe('timeout');
    await sessionsManager.disposeAll();
  });

  it('clearWait cancels the timeout and resetToIdle wakes the worker', async () => {
    const agents = new FakeAgents();
    const status = new FakeStatusSync();
    const sessionsManager = manager(agents, status);
    await sessionsManager.create(spec());

    const sending = sessionsManager.send('w1', 'wait');
    await waitFor(() => agents.last.messages.length === 1);
    await sessionsManager.registerWait('w1', { reason: 'user_decision', timeoutMs: 100 });
    agents.last.complete();
    await sending;
    expect(status.state.status).toBe('waiting');

    sessionsManager.clearWait('w1');
    await sessionsManager.resetToIdle('w1');
    expect(status.state.status).toBe('idle');
    await sleep(60);
    expect(status.state.status).toBe('idle');
    await sessionsManager.disposeAll();
  });

  it('refuses worker_wait outside a turn', async () => {
    const agents = new FakeAgents();
    const sessionsManager = manager(agents);
    await sessionsManager.create(spec());
    await expect(sessionsManager.registerWait('w1', { reason: 'window' })).rejects.toBeInstanceOf(SessionStateError);
    await sessionsManager.disposeAll();
  });
});

describe('usage collector (T2.10)', () => {
  it('normalizes assistant/message usage and dedupes by sessionId+seq', () => {
    const agent = new FakeAgent('sess-usage');
    const samples: UsageSample[] = [];
    const detach = attachUsageCollector(agent, { onChange: (sample) => samples.push(sample) });

    const event = {
      type: 'assistant/message',
      seq: 7,
      time: 1_000,
      data: {
        turn: 2,
        step: 3,
        usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 5, cacheWriteTokens: 1, totalTokens: 20 },
        message: { source: { model: 'deepseek-flash' } },
      },
    };
    agent.ctx.emit('session/event', { id: agent.id }, event);
    agent.ctx.emit('session/event', { id: agent.id }, event);
    // 无 usage 的取消消息不当 0 成本样本。
    agent.ctx.emit('session/event', { id: agent.id }, { type: 'assistant/message', seq: 8, data: {} });

    expect(samples).toEqual([
      {
        sessionId: 'sess-usage',
        seq: 7,
        turn: 2,
        step: 3,
        model: 'deepseek-flash',
        usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 5, cacheWriteTokens: 1, totalTokens: 20 },
        at: 1_000,
      },
    ]);
    detach();
    agent.ctx.emit('session/event', { id: agent.id }, { ...event, seq: 9 });
    expect(samples).toHaveLength(1);
  });

  it('uses the agent id when the session envelope shape is absent', () => {
    const agent = new FakeAgent('sess-direct');
    const samples: UsageSample[] = [];
    attachUsageCollector(agent, { onChange: (sample) => samples.push(sample) });
    agent.ctx.emit('session/event', {
      type: 'assistant/message',
      seq: 1,
      data: { usage: { inputTokens: 1, outputTokens: 1 } },
    });
    expect(samples[0]?.sessionId).toBe('sess-direct');
    expect(samples[0]?.model).toBeUndefined();
  });

  it('reports listener errors through onError instead of breaking the host', () => {
    const agent = new FakeAgent('sess-error');
    const errors: unknown[] = [];
    attachUsageCollector(agent, {
      onChange: () => {
        throw new Error('ledger down');
      },
      onError: (error) => errors.push(error),
    });
    agent.ctx.emit('session/event', {
      type: 'assistant/message',
      seq: 1,
      data: { usage: { inputTokens: 1, outputTokens: 1 } },
    });
    expect(errors).toHaveLength(1);
  });
});

describe('usage ledger wiring (T4.1)', () => {
  class FakeUsageSync implements WorkerUsageSync {
    readonly batches: Array<{ project: string; workerId: string; samples: UsageSample[] }> = [];
    failNext = 0;

    async record(project: string, workerId: string, samples: UsageSample[]): Promise<unknown> {
      if (this.failNext > 0) {
        this.failNext -= 1;
        throw new Error('ledger down');
      }
      this.batches.push({ project, workerId, samples: [...samples] });
      return { inserted: samples.length };
    }

    get samples(): UsageSample[] {
      return this.batches.flatMap((batch) => batch.samples);
    }
  }

  function usageSample(seq: number): unknown {
    return {
      type: 'assistant/message',
      seq,
      time: 1_000 + seq,
      data: {
        turn: 1,
        step: seq,
        usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3 },
        message: { source: { model: 'deepseek-flash' } },
      },
    };
  }

  it('flushes collected samples to the usage port when the turn ends', async () => {
    const agents = new FakeAgents();
    const usageSync = new FakeUsageSync();
    const sessionsManager = new WorkerSessionManager({ agents, logger: silentLogger, usage: usageSync });
    await sessionsManager.create(spec());
    const agent = agents.last;

    const sending = sessionsManager.send('w1', 'hello');
    await waitFor(() => agent.messages.length === 1);
    agent.ctx.emit('session/event', { id: agent.id }, usageSample(5));
    agent.complete();
    await sending;

    expect(usageSync.samples).toHaveLength(1);
    expect(usageSync.samples[0]).toMatchObject({
      sessionId: agent.id,
      seq: 5,
      model: 'deepseek-flash',
      usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3 },
    });
    await sessionsManager.disposeAll();
  });

  it('keeps the buffer on failure and retries on the next flush (idempotent server key)', async () => {
    const agents = new FakeAgents();
    const usageSync = new FakeUsageSync();
    const sessionsManager = new WorkerSessionManager({ agents, logger: silentLogger, usage: usageSync });
    await sessionsManager.create(spec());
    const agent = agents.last;

    const sending = sessionsManager.send('w1', 'hello');
    await waitFor(() => agent.messages.length === 1);
    usageSync.failNext = 1;
    agent.ctx.emit('session/event', { id: agent.id }, usageSample(6));
    agent.complete();
    await sending;
    expect(usageSync.samples).toHaveLength(0);

    await sessionsManager.flushUsage('w1');
    expect(usageSync.samples.map((sample) => sample.seq)).toEqual([6]);
    await sessionsManager.disposeAll();
  });
});
