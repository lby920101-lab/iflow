import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import type {
  Roleplay,
  WaitReason,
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
  HostSessionEvent,
} from '../host.js';
import { createUserMessage } from './messages.js';
import { createPresetSetup, type AgentSetup } from './preset.js';
import { attachUsageCollector, type UsageSample } from './usage.js';

/**
 * 单 turn 等待上限，超时先 cancel 再按 retry 重投（历史见 ADR 的成本治理）。
 *
 * 5 分钟只够小问答：一条"改代码 + 跑测试"的指令实测 40+ 步、8–12 分钟，
 * 被迫中断后会重投同一段文本，worker 重做一遍（一次 ¥0.8–0.9），3 次后请求 dead。
 * 15 分钟覆盖绝大多数真实 turn；确实要更长的项目用 `dispatch.turnTimeoutMs` 覆盖。
 */
export const DEFAULT_TURN_TIMEOUT_MS = 15 * 60_000;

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

/** DSH turn 以 `turn/end.reason.kind==='error'` 结束（whenIdle 不一定 reject）。 */
export class SessionTurnError extends WorkerSessionError {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'SessionTurnError';
  }
}

/** 状态同步结果（服务返回的权威版本）。 */
export interface WorkerStatusSyncResult {
  status: WorkerStatus;
  statusVersion: number;
}

/** 工人状态同步端口；真实实现见 `status-client.ts`，测试用假实现。 */
export interface WorkerStatusSync {
  update(project: string, workerId: string, report: WorkerStatusReport): Promise<WorkerStatusSyncResult>;
}

/** 工人会话索引端口（服务侧 `worker_session` 表）。 */
export interface WorkerSessionSync {
  start(project: string, workerId: string, input: WorkerSessionCreateInput): Promise<unknown>;
  /** 可选：T2.6 重启流程用它写结束原因。 */
  end?(project: string, workerId: string, sessionId: string, input: WorkerSessionEndInput): Promise<unknown>;
}

/** usage 上报端口（服务侧 `usage_record` 账本，P4 T4.1）。 */
export interface WorkerUsageSync {
  record(project: string, workerId: string, samples: UsageSample[]): Promise<unknown>;
}

/** 单次 flush 的最大批量；服务端 schema 上限 200。 */
const USAGE_BATCH_SIZE = 200;
/** 内存里最多保留多少条未上报样本；超过丢最旧的并显式报错（计费有损必须可见）。 */
const USAGE_BUFFER_LIMIT = 5_000;

export interface WorkerSessionSpec {
  /** 项目 slug：状态/会话同步端点按项目收口。 */
  project: string;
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
  /** DSH 会话日志引用；缺省按 DSH_HOME/cwd/sessionId 推导（T2.5）。 */
  logRef?: string;
  /** P0-1：当前会话绑定的任务引用（work_request.sourceRef）。 */
  taskRef?: string;
  /** preset 挂载后的附加组装（T2.4 工具策略）。 */
  extraSetup?: AgentSetup;
  /**
   * A3a：实验性 roleplay。`enabled=true` 且 style 非空时，在 setup 末尾
   * `agent.inject` 一条 `source.kind='iflow-roleplay'` 的启动消息；默认关。
   */
  roleplay?: Roleplay;
}

export interface AttachSessionSpec extends Omit<WorkerSessionSpec, 'sessionId'> {
  sessionId: string;
}

export interface WorkerSessionInfo {
  project: string;
  workerId: string;
  sessionId: string;
  cwd: string;
  presetId: string;
  statusVersion: number;
  /** DSH 会话日志目录/文件引用（T2.5 索引）。 */
  logRef: string;
  /** P0-1：当前会话绑定的任务引用。 */
  taskRef?: string;
  /** P0-3：最近一步的上下文规模（input + cache read），用于阈值切会话。 */
  contextTokens?: number;
}

/** `worker_wait` 工具登记的等待（turn 结束后生效）。 */
export interface WorkerWaitRegistration {
  reason: WaitReason;
  timeoutMs?: number;
  note?: string;
}

export interface WorkerSessionManagerOptions {
  agents: HostAgentsService;
  logger: HostLogger;
  status?: WorkerStatusSync;
  sessions?: WorkerSessionSync;
  /** usage 账本上报端口（P4 T4.1）；缺省只采集不落库（单测/降级）。 */
  usage?: WorkerUsageSync;
  /** 单次 turn 等待上限；默认 5 分钟。 */
  timeoutMs?: number;
  /**
   * 工人会话的权限预设；默认由调用方传 `danger-full-access`（无人值守不弹审批）。
   * 宿主没有 permissionPresets 服务时只告警，会话仍创建。
   */
  permissionPreset?: string;
}

interface SessionEntry {
  handle: HostAgentHandle;
  agent: HostAgent;
  info: WorkerSessionInfo;
  /** 串行队列：同一工人同一时刻只跑一个 turn。 */
  queue: Promise<void>;
  active: boolean;
  /** 本 turn 内通过 worker_wait 登记、turn 结束后生效的等待。 */
  pendingWait?: WorkerWaitRegistration;
  waiting: boolean;
  waitTimer?: ReturnType<typeof setTimeout>;
  /** 本 turn 的 `turn/end.reason.kind==='error'`（whenIdle 不会 reject）。 */
  turnError?: SessionTurnError;
  offEvent?: () => void;
  /** usage 采集：先入内存缓冲，再异步批量上报（服务短暂不可用不阻塞 turn）。 */
  offUsage?: () => void;
  usageBuffer: UsageSample[];
  usageTimer?: ReturnType<typeof setTimeout>;
  /** 串行化 flush，避免定时器与 turn 结束同时上报同一批样本。 */
  usageQueue: Promise<void>;
  /** 重启幂等：重复点击共享同一个 promise。 */
  restarting?: Promise<WorkerSessionInfo>;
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

  /** agent/session id → workerId（worker_wait 工具用）。 */
  workerIdForSession(sessionId: string): string | undefined {
    for (const [workerId, entry] of this.sessions) {
      if (entry.info.sessionId === sessionId) return workerId;
    }
    return undefined;
  }

  /** 服务侧状态被外部改变（如 enqueue 唤醒 waiting）后，把本地 CAS 版本对齐。 */
  setStatusVersion(workerId: string, statusVersion: number): void {
    const entry = this.sessions.get(workerId);
    if (!entry) return;
    if (Number.isInteger(statusVersion) && statusVersion > 0) entry.info.statusVersion = statusVersion;
  }

  /**
   * 登记等待：只能在 turn 内调用；turn 结束后上报 waiting。
   * 超时由本地定时器转 attention(timeout)。
   */
  async registerWait(workerId: string, wait: WorkerWaitRegistration): Promise<void> {
    const entry = this.require(workerId);
    if (!entry.active) throw new SessionStateError('worker_wait 只能在 turn 内使用');
    entry.pendingWait = wait;
  }

  /** 信号到达/新工作唤醒：取消等待定时器，交给后续 send 重新上报 running。 */
  clearWait(workerId: string): void {
    const entry = this.sessions.get(workerId);
    if (!entry) return;
    entry.pendingWait = undefined;
    entry.waiting = false;
    if (entry.waitTimer) {
      clearTimeout(entry.waitTimer);
      entry.waitTimer = undefined;
    }
  }

  /**
   * 把当前缓冲的 usage 立即上报（P4 T4.1）。
   *
   * turn 结束/重启/释放会话前调用；失败不抛出到 turn，缓冲保留待下次重试。
   * 上报是幂等的（服务端按 sessionId+eventSeq 去重），所以失败重试安全。
   */
  async flushUsage(workerId: string): Promise<void> {
    const entry = this.sessions.get(workerId);
    if (!entry) return;
    const task = entry.usageQueue.then(() => this.drainUsage(entry));
    entry.usageQueue = task.catch(() => undefined);
    await task;
  }

  private scheduleUsageFlush(entry: SessionEntry): void {
    if (!this.options.usage) return;
    if (entry.usageTimer) return;
    entry.usageTimer = setTimeout(() => {
      entry.usageTimer = undefined;
      void this.flushUsage(entry.info.workerId).catch(() => undefined);
    }, 0);
    entry.usageTimer.unref?.();
  }

  private async drainUsage(entry: SessionEntry): Promise<void> {
    const usage = this.options.usage;
    if (!usage) return;
    while (entry.usageBuffer.length > 0) {
      const batch = entry.usageBuffer.slice(0, USAGE_BATCH_SIZE);
      try {
        await usage.record(entry.info.project, entry.info.workerId, batch);
        entry.usageBuffer.splice(0, batch.length);
      } catch (error) {
        this.options.logger.warn(
          `[iflow] usage 上报失败 worker=${entry.info.workerId} pending=${entry.usageBuffer.length}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }
    }
  }

  /** 可重试失败后把工人从 attention 拉回 idle，让调度器能再派工。 */
  async resetToIdle(workerId: string): Promise<void> {
    const entry = this.require(workerId);
    this.clearWait(workerId);
    await this.report(entry, { status: 'idle' });
  }

  async create(spec: WorkerSessionSpec): Promise<WorkerSessionInfo> {
    if (this.sessions.has(spec.workerId)) throw new SessionExistsError(spec.workerId);
    this.assertCwd(spec.cwd);
    const setup = this.createSetup(spec);
    // DSH 的自动 sessionId（session-1、session-2…）是进程内计数器；宿主重启后
    // 计数器归零，会和磁盘上已有会话撞名（SessionAlreadyExistsError）。工人会话
    // 必须显式分配全局唯一 id，否则重启后第一条派工会直接 dead letter。
    const sessionId = spec.sessionId ?? `session-${randomUUID()}`;
    const handle = await this.options.agents.create({
      ...this.createOptions(spec, setup),
      sessionId,
    });
    const info: WorkerSessionInfo = {
      project: spec.project,
      workerId: spec.workerId,
      sessionId: handle.agent.id,
      cwd: path.resolve(spec.cwd),
      presetId: spec.presetId,
      statusVersion: spec.statusVersion ?? 1,
      logRef: spec.logRef ?? defaultLogRef(handle.agent.id, spec.cwd),
      ...(spec.taskRef === undefined ? {} : { taskRef: spec.taskRef }),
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
    const setup = this.createSetup(spec);
    const handle = await this.options.agents.resume({
      resumeSessionId: spec.sessionId,
      ...(spec.provider || spec.model
        ? { agentOptions: { ...(spec.provider ? { provider: spec.provider } : {}), ...(spec.model ? { model: spec.model } : {}) } }
        : {}),
      setup,
    });
    const info: WorkerSessionInfo = {
      project: spec.project,
      workerId: spec.workerId,
      sessionId: handle.agent.id,
      cwd: path.resolve(spec.cwd),
      presetId: spec.presetId,
      statusVersion: spec.statusVersion ?? 1,
      logRef: spec.logRef ?? defaultLogRef(handle.agent.id, spec.cwd),
      ...(spec.taskRef === undefined ? {} : { taskRef: spec.taskRef }),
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
    this.clearWait(workerId);
    entry.agent.cancel({ kind: 'user' }, { keepInbox: true });
    if (entry.active) return; // runTurn 的 whenIdle 会收敛并上报 idle
    await entry.agent.whenIdle().catch(() => undefined);
    await this.report(entry, { status: 'idle' });
  }

  /**
   * 重启会话（T2.6）：同一 worker 的并发重启共享一个 promise（幂等）。
   * - soft：等当前/排队 turn 自然结束后 dispose + resume 同一 sessionId；
   * - hard：立即 cancel 当前 turn，等 idle 后 dispose + resume。
   * 冷恢复走 `attach`，preset 会重新 mount（ADR-1 §8）。
   */
  restart(workerId: string, mode: 'soft' | 'hard'): Promise<WorkerSessionInfo> {
    const entry = this.require(workerId);
    if (entry.restarting) return entry.restarting;
    const info = { ...entry.info };
    const task = (async (): Promise<WorkerSessionInfo> => {
      if (mode === 'hard') {
        this.clearWait(workerId);
        entry.agent.cancel({ kind: 'user' }, { keepInbox: true });
        await entry.agent.whenIdle().catch(() => undefined);
      } else {
        await entry.queue.catch(() => undefined);
      }
      await this.dispose(workerId);
      const attached = await this.attach({
        project: info.project,
        workerId: info.workerId,
        sessionId: info.sessionId,
        cwd: info.cwd,
        presetId: info.presetId,
        statusVersion: info.statusVersion,
        ...(info.taskRef === undefined ? {} : { taskRef: info.taskRef }),
      });
      await this.resetToIdle(workerId).catch(() => undefined);
      return attached;
    })().finally(() => {
      const current = this.sessions.get(workerId);
      if (current) current.restarting = undefined;
    });
    entry.restarting = task;
    return task;
  }

  /**
   * 任务验收后的收尾（D6）：仅在会话 `taskRef` 匹配时结束。
   *
   * - `taskRef !== expected`（工人正在跑别的卡）→ 忽略，不打断别的任务；
   * - 正在跑本卡 → 先等当前/排队 turn 结束（不中断正在写的结果），再重新校验
   *   会话仍是同一个任务，最后 `end`；
   * - 会话已结束/已被切走 → no-op，保证重复指令幂等；服务端 `ended_at` 非空也直接返回。
   */
  async endTask(
    workerId: string,
    expectedTaskRef: string,
    exitReason: WorkerSessionEndInput['exitReason'] = 'phase_done',
  ): Promise<boolean> {
    const entry = this.sessions.get(workerId);
    if (!entry) return false;
    if (entry.info.taskRef !== expectedTaskRef) {
      this.options.logger.info(
        `[iflow] skip session end worker=${workerId} task=${entry.info.taskRef ?? 'none'} expected=${expectedTaskRef}`,
      );
      return false;
    }
    // 跑本卡时 turn 可能还在执行：send 串行队列结束后再收尾，避免打断正在写的结果。
    await entry.queue.catch(() => undefined);
    const current = this.sessions.get(workerId);
    if (!current || current !== entry) return false;
    if (current.info.taskRef !== expectedTaskRef) return false;
    const result = await this.end(workerId, exitReason);
    return result.ok;
  }

  /** P0-1：结束当前任务会话；end 失败则保留本地会话并返回失败（最多重试 1 次）。 */
  async end(
    workerId: string,
    exitReason: WorkerSessionEndInput['exitReason'] = 'turn_end',
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const entry = this.sessions.get(workerId);
    if (!entry) return { ok: true };
    const info = entry.info;
    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        if (this.options.sessions?.end) {
          await this.options.sessions.end(info.project, info.workerId, info.sessionId, {
            exitReason,
            lastLogRef: info.logRef,
          });
        }
        this.options.logger.info(
          `[iflow] worker session ended worker=${workerId} session=${info.sessionId} reason=${exitReason}`,
        );
        await this.dispose(workerId);
        return { ok: true };
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        this.options.logger.warn(
          `[iflow] worker session end sync failed worker=${workerId} attempt=${attempt + 1}: ${lastError}`,
        );
      }
    }
    return { ok: false, error: lastError || 'sessions_end_failed' };
  }

  /** 释放会话；运行中的 turn 先 cancel。冷恢复所需历史仍在磁盘上。 */
  async dispose(workerId: string): Promise<void> {
    const entry = this.sessions.get(workerId);
    if (!entry) return;
    this.clearWait(workerId);
    entry.offUsage?.();
    // 最后一次 best-effort 上报：失败只告警，不阻塞关闭。
    await this.flushUsage(workerId).catch(() => undefined);
    this.sessions.delete(workerId);
    entry.offEvent?.();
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
    entry.pendingWait = undefined;
    entry.turnError = undefined;
    try {
      await this.report(entry, { status: 'running' });
      entry.agent.followup(message);
      await withTimeoutReject(entry.agent.whenIdle(), this.timeoutMs);
      if (entry.turnError) {
        const turnError = entry.turnError;
        entry.turnError = undefined;
        throw turnError;
      }
      const wait = entry.pendingWait;
      entry.pendingWait = undefined;
      if (wait) await this.applyWait(entry, wait);
      else await this.report(entry, { status: 'idle' });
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
      // 先结清 usage 再释放 active：runner 的 settle 在 send() 之后，账本先于请求入账。
      await this.flushUsage(entry.info.workerId).catch(() => undefined);
      entry.active = false;
    }
  }

  private async applyWait(entry: SessionEntry, wait: WorkerWaitRegistration): Promise<void> {
    const waitUntil = wait.timeoutMs === undefined ? null : new Date(Date.now() + wait.timeoutMs).toISOString();
    await this.report(entry, {
      status: 'waiting',
      waitReason: wait.reason,
      ...(waitUntil === null ? {} : { waitUntil }),
    });
    entry.waiting = true;
    this.options.logger.info(
      `[iflow] worker waiting worker=${entry.info.workerId} reason=${wait.reason}${wait.timeoutMs === undefined ? '' : ` timeout=${wait.timeoutMs}ms`}`,
    );
    if (wait.timeoutMs === undefined) return;
    entry.waitTimer = setTimeout(() => {
      entry.waitTimer = undefined;
      if (!entry.waiting) return;
      entry.waiting = false;
      void this.report(entry, { status: 'attention', attentionReason: 'timeout' });
    }, wait.timeoutMs);
    entry.waitTimer.unref?.();
  }

  private async report(
    entry: SessionEntry,
    update: {
      status: WorkerStatus;
      waitReason?: WorkerWaitRegistration['reason'];
      waitUntil?: string;
      attentionReason?: 'timeout' | 'error';
    },
  ): Promise<void> {
    const status = this.options.status;
    if (!status) return;
    const report: WorkerStatusReport = {
      status: update.status,
      statusVersion: entry.info.statusVersion,
      ...(update.waitReason ? { waitReason: update.waitReason } : {}),
      ...(update.waitUntil ? { waitUntil: update.waitUntil } : {}),
      ...(update.attentionReason ? { attentionReason: update.attentionReason } : {}),
    };
    try {
      const result = await status.update(entry.info.project, entry.info.workerId, report);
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
      await sessions.start(info.project, info.workerId, {
        sessionId: info.sessionId,
        cwd: info.cwd,
        logRef: info.logRef,
      });
    } catch (error) {
      throw new WorkerSessionError(
        `登记工人会话失败 worker=${info.workerId} session=${info.sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }
  }

  /**
   * setup 组装：preset 挂载 → extraSetup（工具策略）→ roleplay 注入。
   * 宿主 HostAgent 目前没有 system-prompt 挂载点，因此 roleplay 统一走
   * `agent.inject` 的启动消息；注入失败只 warn，不影响会话创建。
   */
  private createSetup(spec: WorkerSessionSpec): ReturnType<typeof createPresetSetup> {
    return createPresetSetup(
      spec.presetId,
      async (agentCtx, agent) => {
        if (spec.extraSetup) await spec.extraSetup(agentCtx, agent);
        this.injectRoleplay(agent, spec.roleplay);
      },
      {
        ...(this.options.permissionPreset ? { permissionPreset: this.options.permissionPreset } : {}),
        warn: (message) => this.options.logger.warn(message),
      },
    );
  }

  private injectRoleplay(agent: HostAgent, roleplay: Roleplay | undefined): void {
    if (!roleplay || !roleplay.enabled) return;
    const style = (roleplay.style ?? '').trim();
    if (style.length === 0) {
      this.options.logger.warn('[iflow] roleplay enabled but style is empty; skip injection');
      return;
    }
    try {
      agent.inject(
        createUserMessage(
          `[iflow roleplay] 以下内容只影响表达风格，不改变工具、权限、监听或任务目标：\n\n${style}`,
          'iflow-roleplay',
        ),
      );
    } catch (error) {
      this.options.logger.warn(
        `[iflow] roleplay injection failed worker=${agent.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private createOptions(spec: WorkerSessionSpec, setup: ReturnType<typeof createPresetSetup>): HostAgentCreateOptions {
    return {
      ...(spec.sessionId ? { sessionId: spec.sessionId } : {}),
      // origin=subagent：DSH 侧栏/搜索按此隐藏工人会话（sessionVisible），
      // 避免每个工人会话都出现在 chat 的「未分组」里。只是展示元数据，不改工具/调度。
      meta: { cwd: path.resolve(spec.cwd), agentPreset: spec.presetId, origin: 'subagent' },
      setup,
      ...(spec.provider || spec.model
        ? { agentOptions: { ...(spec.provider ? { provider: spec.provider } : {}), ...(spec.model ? { model: spec.model } : {}) } }
        : {}),
    };
  }

  private toEntry(handle: HostAgentHandle, info: WorkerSessionInfo): SessionEntry {
    const entry: SessionEntry = {
      handle,
      agent: handle.agent,
      info,
      queue: Promise.resolve(),
      active: false,
      waiting: false,
      usageBuffer: [],
      usageQueue: Promise.resolve(),
    };
    const ctx = handle.agent.ctx;
    if (ctx) {
      entry.offEvent = ctx.on('session/event', (...args: unknown[]) => {
        const event = (args[1] ?? args[0]) as HostSessionEvent | undefined;
        if (!event || event.type !== 'turn/end') return;
        const data = event.data as
          | { reason?: { kind?: string; error?: { message?: string; code?: string } } }
          | undefined;
        const reason = data?.reason;
        if (reason?.kind !== 'error') return;
        entry.turnError = new SessionTurnError(reason.error?.message ?? 'turn 以错误结束', reason.error?.code);
      });
      if (this.options.usage) {
        entry.offUsage = attachUsageCollector(handle.agent, {
          onChange: (sample) => {
            // P0-3：记录最近一步的上下文规模（input + cache read = 整段 prompt）。
            entry.info.contextTokens = sample.usage.inputTokens + (sample.usage.cacheReadTokens ?? 0);
            entry.usageBuffer.push(sample);
            if (entry.usageBuffer.length > USAGE_BUFFER_LIMIT) {
              const dropped = entry.usageBuffer.splice(0, entry.usageBuffer.length - USAGE_BUFFER_LIMIT);
              this.options.logger.error(
                `[iflow] usage 缓冲溢出 worker=${info.workerId} dropped=${dropped.length}（计费有损，请检查服务）`,
              );
            }
            this.scheduleUsageFlush(entry);
          },
          onError: (error) => {
            this.options.logger.warn(
              `[iflow] usage 采集失败 worker=${info.workerId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        });
      }
    }
    return entry;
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

/**
 * DSH 会话目录（T2.5 索引）：`$DSH_HOME/sessions/--<normalized-cwd>--/<sessionId>`。
 * 只记录引用，不解析日志内容；DSH 升级改变格式时不影响索引。
 *
 * 归一化必须与 DSH 一致：路径分隔符/盘符冒号变 `-`，但**点与下划线保留**
 * （`.iflow/workspaces` 这类目录名很常见；P9 修复了原先把 `.` 也替换掉、
 * 导致默认工人工作区日志全部 404 的问题）。
 */
export function defaultLogRef(sessionId: string, cwd: string): string {
  const root = process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
  const normalized = path.resolve(cwd).replace(/[^A-Za-z0-9._]+/gu, '-');
  return path.join(root, 'sessions', `--${normalized}--`, sessionId);
}
