import path from 'node:path';
import type {
  WorkerSessionCreateInput,
  WorkerSessionEndInput,
  WorkerStatus,
  WorkerStatusReport,
} from '@iflow/shared';
import type {
  HostAgent,
  HostAgentCreateOptions,
  HostAgentHandle,
  HostAgentsService,
  HostLogger,
} from '../host.js';
import { createUserMessage } from './messages.js';
import { createPresetSetup, type AgentSetup } from './preset.js';

export const DEFAULT_TURN_TIMEOUT_MS = 5 * 60_000;

export class WorkerSessionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WorkerSessionError';
  }
}

export class SessionExistsError extends WorkerSessionError {
  constructor(readonly workerId: string) {
    super(`工人 ${workerId} 已有活动会话`);
    this.name = 'SessionExistsError';
  }
}

export class SessionNotFoundError extends WorkerSessionError {
  constructor(readonly workerId: string) {
    super(`工人 ${workerId} 没有活动会话`);
    this.name = 'SessionNotFoundError';
  }
}

export class SessionTimeoutError extends WorkerSessionError {
  constructor(readonly timeoutMs: number) {
    super(`等待 turn 结束超时（${timeoutMs}ms）`);
    this.name = 'SessionTimeoutError';
  }
}

export class SessionStateError extends WorkerSessionError {
  constructor(message: string) {
    super(message);
    this.name = 'SessionStateError';
  }
}

/** 状态同步结果（服务返回的权威版本）。 */
export interface WorkerStatusSyncResult {
  status: WorkerStatus;
  statusVersion: number;
}

/** 工人状态同步端口；真实实现见 `status-client.ts`，测试用假实现。 */
export interface WorkerStatusSync {
  update(workerId: string, report: WorkerStatusReport): Promise<WorkerStatusSyncResult>;
}

/** 工人会话索引端口（服务侧 `worker_session` 表）。 */
export interface WorkerSessionSync {
  start(workerId: string, input: WorkerSessionCreateInput): Promise<unknown>;
  /** 可选：T2.6 重启流程用它写结束原因。 */
  end?(workerId: string, sessionId: string, input: WorkerSessionEndInput): Promise<unknown>;
}

export interface WorkerSessionSpec {
  workerId: string;
  /** 工人工作区绝对路径（DSH `meta.cwd`）。 */
  cwd: string;
  /** DSH agent preset，必填：create 无 preset 参数，必须在 setup 挂载。 */
  presetId: string;
  /** 可指定 session id；省略时用宿主生成的 id。 */
  sessionId?: string;
  provider?: string;
  model?: string;
  /** 服务侧当前 status_version（默认 1）。 */
  statusVersion?: number;
  /** preset 挂载后的附加组装（T2.4 工具策略）。 */
  extraSetup?: AgentSetup;
}

export interface AttachSessionSpec extends Omit<WorkerSessionSpec, 'sessionId'> {
  sessionId: string;
}

export interface WorkerSessionInfo {
  workerId: string;
  sessionId: string;
  cwd: string;
  presetId: string;
  statusVersion: number;
}

export interface WorkerSessionManagerOptions {
  agents: HostAgentsService;
  logger: HostLogger;
  status?: WorkerStatusSync;
  sessions?: WorkerSessionSync;
  /** 单次 turn 等待上限；默认 5 分钟。 */
  timeoutMs?: number;
}

interface SessionEntry {
  handle: HostAgentHandle;
  agent: HostAgent;
  info: WorkerSessionInfo;
  /** 串行队列：同一工人同一时刻只跑一个 turn。 */
  queue: Promise<void>;
  active: boolean;
}

/**
 * 宿主侧工人会话管理器（T2.2 / T2.10）。
 *
 * - `create`：`agents.create` + setup 挂 preset（工具/系统提示词）；
 * - `attach`：`agents.resume` 冷恢复，同样走 setup（resume 后重挂 preset）；
 * - `send`：followup → whenIdle，状态 `idle→running→idle`，失败/超时进 attention；
 * - `steer` / `interrupt` / `dispose`：对齐 ADR-1 V3 的 steer/cancel/dispose 语义。
 *
 * 状态同步是 best-effort（服务短暂不可用不阻塞 turn），但会记录 warning；
 * 会话索引登记失败则回滚：不让“宿主里有会话、服务里查不到”长期存在。
 */
export class WorkerSessionManager {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly timeoutMs: number;

  constructor(private readonly options: WorkerSessionManagerOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  }

  info(workerId: string): WorkerSessionInfo | undefined {
    return this.sessions.get(workerId)?.info;
  }

  getAgent(workerId: string): HostAgent | undefined {
    return this.sessions.get(workerId)?.agent;
  }

  async create(spec: WorkerSessionSpec): Promise<WorkerSessionInfo> {
    if (this.sessions.has(spec.workerId)) throw new SessionExistsError(spec.workerId);
    this.assertCwd(spec.cwd);
    const setup = createPresetSetup(spec.presetId, spec.extraSetup);
    const handle = await this.options.agents.create(this.createOptions(spec, setup));
    const info: WorkerSessionInfo = {
      workerId: spec.workerId,
      sessionId: handle.agent.id,
      cwd: path.resolve(spec.cwd),
      presetId: spec.presetId,
      statusVersion: spec.statusVersion ?? 1,
    };
    try {
      await this.registerSession(info);
    } catch (error) {
      await handle.dispose().catch(() => undefined);
      throw error;
    }
    this.sessions.set(spec.workerId, this.toEntry(handle, info));
    this.options.logger.info(`[iflow] worker session created worker=${spec.workerId} session=${info.sessionId}`);
    return info;
  }

  /** 冷恢复：sessionId 必须存在；resume 会重新执行 setup（含 preset 挂载）。 */
  async attach(spec: AttachSessionSpec): Promise<WorkerSessionInfo> {
    if (this.sessions.has(spec.workerId)) throw new SessionExistsError(spec.workerId);
    this.assertCwd(spec.cwd);
    const setup = createPresetSetup(spec.presetId, spec.extraSetup);
    const handle = await this.options.agents.resume({
      resumeSessionId: spec.sessionId,
      ...(spec.provider || spec.model
        ? { agentOptions: { ...(spec.provider ? { provider: spec.provider } : {}), ...(spec.model ? { model: spec.model } : {}) } }
        : {}),
      setup,
    });
    const info: WorkerSessionInfo = {
      workerId: spec.workerId,
      sessionId: handle.agent.id,
      cwd: path.resolve(spec.cwd),
      presetId: spec.presetId,
      statusVersion: spec.statusVersion ?? 1,
    };
    try {
      await this.registerSession(info);
    } catch (error) {
      await handle.dispose().catch(() => undefined);
      throw error;
    }
    this.sessions.set(spec.workerId, this.toEntry(handle, info));
    this.options.logger.info(`[iflow] worker session attached worker=${spec.workerId} session=${info.sessionId}`);
    return info;
  }

  /** 投递一条消息并等到 turn 结束（同一工人串行）。 */
  send(workerId: string, text: string): Promise<void> {
    const entry = this.require(workerId);
    const message = createUserMessage(text);
    const task = entry.queue.then(() => this.runTurn(entry, message));
    entry.queue = task.catch(() => undefined);
    return task;
  }

  /** 对运行中的 turn 追加指令（下一 step 生效）。 */
  steer(workerId: string, text: string): void {
    const entry = this.require(workerId);
    if (entry.agent.status !== 'running' && !entry.active) {
      throw new SessionStateError('steer 只适用于正在运行的 turn');
    }
    entry.agent.steer(createUserMessage(text));
  }

  /** 中断当前 turn，保留 inbox（ADR-1 V3.4）。 */
  async interrupt(workerId: string): Promise<void> {
    const entry = this.require(workerId);
    entry.agent.cancel({ kind: 'user' }, { keepInbox: true });
    if (entry.active) return; // runTurn 的 whenIdle 会收敛并上报 idle
    await entry.agent.whenIdle().catch(() => undefined);
    await this.report(entry, { status: 'idle' });
  }

  /** 释放会话；运行中的 turn 先 cancel。冷恢复所需历史仍在磁盘上。 */
  async dispose(workerId: string): Promise<void> {
    const entry = this.sessions.get(workerId);
    if (!entry) return;
    this.sessions.delete(workerId);
    if (entry.agent.status === 'running') {
      entry.agent.cancel({ kind: 'user' }, { keepInbox: true });
    }
    await entry.handle.dispose();
    this.options.logger.info(`[iflow] worker session disposed worker=${workerId} session=${entry.info.sessionId}`);
  }

  async disposeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((workerId) => this.dispose(workerId)));
  }

  private async runTurn(entry: SessionEntry, message: Parameters<HostAgent['followup']>[0]): Promise<void> {
    entry.active = true;
    try {
      await this.report(entry, { status: 'running' });
      entry.agent.followup(message);
      await withTimeoutReject(entry.agent.whenIdle(), this.timeoutMs);
      await this.report(entry, { status: 'idle' });
    } catch (error) {
      if (error instanceof SessionTimeoutError) {
        try {
          entry.agent.cancel({ kind: 'user' }, { keepInbox: true });
        } catch {
          // 忽略取消失败：状态仍要进 attention。
        }
        await this.report(entry, { status: 'attention', attentionReason: 'timeout' });
      } else {
        await this.report(entry, { status: 'attention', attentionReason: 'error' });
      }
      throw error;
    } finally {
      entry.active = false;
    }
  }

  private async report(entry: SessionEntry, update: { status: WorkerStatus; attentionReason?: 'timeout' | 'error' }): Promise<void> {
    const status = this.options.status;
    if (!status) return;
    const report: WorkerStatusReport = {
      status: update.status,
      statusVersion: entry.info.statusVersion,
      ...(update.attentionReason ? { attentionReason: update.attentionReason } : {}),
    };
    try {
      const result = await status.update(entry.info.workerId, report);
      entry.info.statusVersion = result.statusVersion;
    } catch (error) {
      this.options.logger.warn(
        `[iflow] 工人状态同步失败 worker=${entry.info.workerId} status=${update.status}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async registerSession(info: WorkerSessionInfo): Promise<void> {
    const sessions = this.options.sessions;
    if (!sessions) return;
    try {
      await sessions.start(info.workerId, { sessionId: info.sessionId, cwd: info.cwd });
    } catch (error) {
      throw new WorkerSessionError(
        `登记工人会话失败 worker=${info.workerId} session=${info.sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }
  }

  private createOptions(spec: WorkerSessionSpec, setup: ReturnType<typeof createPresetSetup>): HostAgentCreateOptions {
    return {
      ...(spec.sessionId ? { sessionId: spec.sessionId } : {}),
      meta: { cwd: path.resolve(spec.cwd), agentPreset: spec.presetId },
      setup,
      ...(spec.provider || spec.model
        ? { agentOptions: { ...(spec.provider ? { provider: spec.provider } : {}), ...(spec.model ? { model: spec.model } : {}) } }
        : {}),
    };
  }

  private toEntry(handle: HostAgentHandle, info: WorkerSessionInfo): SessionEntry {
    return { handle, agent: handle.agent, info, queue: Promise.resolve(), active: false };
  }

  private require(workerId: string): SessionEntry {
    const entry = this.sessions.get(workerId);
    if (!entry) throw new SessionNotFoundError(workerId);
    return entry;
  }

  private assertCwd(cwd: string): void {
    if (!path.isAbsolute(cwd)) throw new WorkerSessionError(`工人工作区必须是绝对路径: ${cwd}`);
  }
}

async function withTimeoutReject<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new SessionTimeoutError(timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
