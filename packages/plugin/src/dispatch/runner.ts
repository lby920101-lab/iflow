import {
  DEFAULT_LEASE_HEARTBEAT_MS,
  DispatchClaimResponseSchema,
  DispatchCommandListSchema,
  type DispatchClaimResponse,
  type DispatchCommand,
  type DispatchCommandAckResponse,
  type DispatchHeartbeatResponse,
  type DispatchSettleOutcome,
  type Project,
  type Worker,
  type WorkerSession,
  type WorkRequest,
} from '@iflow/shared';
import type { HostLogger } from '../host.js';
import type { ServiceClient } from '../service/client.js';
import { ServiceClientError } from '../service/client.js';
import { SessionSetupError } from '../session/preset.js';
import { SessionStateError, SessionTimeoutError, SessionTurnError } from '../session/manager.js';
import type { WorkerSessionInfo, WorkerSessionManager } from '../session/manager.js';

export interface DispatchRunnerOptions {
  client: ServiceClient;
  sessions: WorkerSessionManager;
  logger: HostLogger;
  /** 只跑这些项目；缺省跑所有未归档项目。 */
  projects?: string[];
  /** 项目/工人发现间隔；默认 5s。 */
  refreshMs?: number;
  /** 单次 claim 长轮询；默认 25s（服务上限）。 */
  claimWaitMs?: number;
  /** 单次指令长轮询；默认同 claimWaitMs（服务上限 25s）。 */
  commandWaitMs?: number;
  /** 租约心跳间隔；默认 60s。 */
  heartbeatMs?: number;
  /** 是否长轮询服务指令（interrupt/pause）；默认 true。 */
  commands?: boolean;
  /** 可重试失败的退避；默认 5s/30s/2m。 */
  retryDelaysMs?: number[];
  /** 工人没配 preset 时的兜底；默认 standard。 */
  defaultPresetId?: string;
  /** 工人 model 为空时的兜底；默认 deepseek-flash。 */
  defaultModel?: string;
  /** DSH 要求 provider+model 成对记录；默认 deepseek-account。 */
  defaultProvider?: string;
  /** P0-3：上下文超过该值在 turn 边界新建会话；默认 160k。 */
  contextResetTokens?: number;
  /** P0-3：上下文超过该值时在投递文本里附一行提醒；默认 120k。 */
  contextWarnTokens?: number;
  /** 测试注入。 */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onEvent?: (event: DispatchRunnerEvent) => void;
}

export type DispatchRunnerEvent =
  | { type: 'claimed'; project: string; workerId: string; leaseId: string; requestIds: string[] }
  | { type: 'turn'; project: string; workerId: string; sessionId: string }
  | { type: 'settled'; project: string; workerId: string; leaseId: string; outcome: DispatchSettleOutcome; accepted: boolean }
  | { type: 'command'; project: string; workerId: string; commandId: string; kind: DispatchCommand['kind'] }
  | { type: 'lease-lost'; project: string; workerId: string; leaseId: string }
  | { type: 'error'; project: string; workerId: string; message: string };

interface Poller {
  controller: AbortController;
  promise: Promise<void>;
}

const DEFAULT_RETRY_DELAYS = [5_000, 30_000, 120_000];

/** P0-3：会话上下文超过它就在下一个 turn 边界重建（实测 p50 40 万，目标 ≤6 万）。 */
export const DEFAULT_CONTEXT_RESET_TOKENS = 160_000;
/** P0-3：只提醒、不强制切会话的阈值。 */
export const DEFAULT_CONTEXT_WARN_TOKENS = 120_000;

/**
 * 插件侧执行闭环（T2.11）。
 *
 * 发现项目/工人 → 每个 idle 工人一条长轮询 claim → 有租约时确保会话
 * （冷恢复走 attach）→ 合并请求载荷 → followup → settle。
 * 失败分类：网络/超时/429/5xx 可重试（服务回队列），preset/参数/鉴权类不可重试。
 */
export class DispatchRunner {
  private readonly options: Required<
    Omit<DispatchRunnerOptions, 'projects' | 'onEvent' | 'now' | 'commandWaitMs'>
  > & {
    projects?: string[];
    onEvent?: (event: DispatchRunnerEvent) => void;
    now: () => number;
    commandWaitMs: number;
  };
  private readonly pollers = new Map<string, Poller>();
  private readonly commandPollers = new Map<string, Poller>();
  /** 已执行的指令 id：重复投递只补 ack，不重复执行（D15 幂等）。 */
  private readonly handledCommands = new Set<string>();
  private reconcileAbort = new AbortController();
  /**
   * 心跳的独立生命周期：**不能**复用 claim 轮询的 AbortSignal。
   * worker 进入 running 后 reconcile 会停掉 idle 轮询并 abort 它的 signal；
   * 心跳若挂在同一个 signal 上会被一起杀掉，长 turn 的租约到期 → 同一请求重派 → 重复执行。
   */
  private heartbeatStop = new AbortController();
  private stopped = true;
  private reconcilePromise: Promise<void> | undefined;

  constructor(options: DispatchRunnerOptions) {
    this.options = {
      client: options.client,
      sessions: options.sessions,
      logger: options.logger,
      refreshMs: options.refreshMs ?? 5_000,
      claimWaitMs: options.claimWaitMs ?? 25_000,
      commandWaitMs: options.commandWaitMs ?? options.claimWaitMs ?? 25_000,
      heartbeatMs: options.heartbeatMs ?? DEFAULT_LEASE_HEARTBEAT_MS,
      commands: options.commands ?? true,
      retryDelaysMs: options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS,
      defaultPresetId: options.defaultPresetId ?? 'standard',
      defaultModel: options.defaultModel ?? 'deepseek-flash',
      defaultProvider: options.defaultProvider ?? 'deepseek-account',
      contextResetTokens: options.contextResetTokens ?? DEFAULT_CONTEXT_RESET_TOKENS,
      contextWarnTokens: options.contextWarnTokens ?? DEFAULT_CONTEXT_WARN_TOKENS,
      sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      now: options.now ?? Date.now,
      ...(options.projects ? { projects: options.projects } : {}),
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    };
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (this.reconcileAbort.signal.aborted) this.reconcileAbort = new AbortController();
    if (this.heartbeatStop.signal.aborted) this.heartbeatStop = new AbortController();
    this.reconcilePromise = this.reconcileLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.heartbeatStop.abort();
    this.reconcileAbort.abort();
    for (const poller of this.pollers.values()) poller.controller.abort();
    for (const poller of this.commandPollers.values()) poller.controller.abort();
    const pending = [...this.pollers.values(), ...this.commandPollers.values()].map((poller) => poller.promise);
    await Promise.all(pending.map((promise) => promise.catch(() => undefined)));
    this.pollers.clear();
    this.commandPollers.clear();
    await this.reconcilePromise?.catch(() => undefined);
    this.reconcilePromise = undefined;
  }

  private async reconcileLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        const projects = await this.options.client.request<{ items: Project[] }>('/v1/projects');
        const allowed = this.options.projects;
        const visible = projects.items.filter(
          (project) => project.archivedAt === null && (!allowed || allowed.includes(project.slug)),
        );
        const seen = new Set<string>();
        for (const project of visible) {
          const workers = await this.options.client.request<{ items: Worker[] }>(
            `/v1/projects/${encodeURIComponent(project.slug)}/workers`,
          );
          for (const worker of workers.items) {
            const key = `${project.slug}:${worker.id}`;
            seen.add(key);
            // 指令通道与工人状态无关：运行中的 turn 也要能收到 interrupt/pause（D15）。
            if (this.options.commands) this.startCommandPoller(project, worker.id);
            if (worker.status === 'idle' && !this.pollers.has(key)) {
              this.startPoller(project, worker.id);
            } else if (worker.status !== 'idle') {
              this.stopPoller(key);
            }
          }
        }
        for (const key of [...this.pollers.keys()]) {
          if (!seen.has(key)) this.stopPoller(key);
        }
        for (const key of [...this.commandPollers.keys()]) {
          if (!seen.has(key)) this.stopCommandPoller(key);
        }
      } catch (error) {
        if (!this.stopped) this.options.logger.warn(`[iflow] 调度发现失败: ${messageOf(error)}`);
      }
      if (!this.stopped) await this.sleep(this.options.refreshMs, this.reconcileAbort.signal);
    }
  }

  private startPoller(project: Project, workerId: string): void {
    const key = `${project.slug}:${workerId}`;
    const controller = new AbortController();
    const promise = this.runPoller(project, workerId, controller.signal)
      .catch((error) => {
        if (!controller.signal.aborted) this.emitError(project.slug, workerId, error);
      })
      .finally(() => {
        controller.abort();
        if (this.pollers.get(key)?.controller === controller) this.pollers.delete(key);
      });
    this.pollers.set(key, { controller, promise });
  }

  private stopPoller(key: string): void {
    const poller = this.pollers.get(key);
    if (!poller) return;
    poller.controller.abort();
    this.pollers.delete(key);
  }

  private startCommandPoller(project: Project, workerId: string): void {
    const key = `${project.slug}:${workerId}`;
    if (this.commandPollers.has(key)) return;
    const controller = new AbortController();
    const promise = this.runCommandPoller(project, workerId, controller.signal)
      .catch((error) => {
        if (!controller.signal.aborted) this.emitError(project.slug, workerId, error);
      })
      .finally(() => {
        controller.abort();
        if (this.commandPollers.get(key)?.controller === controller) this.commandPollers.delete(key);
      });
    this.commandPollers.set(key, { controller, promise });
  }

  private stopCommandPoller(key: string): void {
    const poller = this.commandPollers.get(key);
    if (!poller) return;
    poller.controller.abort();
    this.commandPollers.delete(key);
  }

  private async runCommandPoller(project: Project, workerId: string, signal: AbortSignal): Promise<void> {
    let backoff = 0;
    while (!this.stopped && !signal.aborted) {
      try {
        const response = await this.pollCommands(project, workerId, signal);
        if (!response || response.items.length === 0) {
          backoff = 0;
          continue;
        }
        for (const command of response.items) {
          if (this.stopped || signal.aborted) return;
          await this.executeCommand(project, command, signal);
        }
        backoff = 0;
      } catch (error) {
        if (this.stopped || signal.aborted || isAborted(error)) return;
        if (error instanceof ServiceClientError && (error.status === 404 || error.status === 401)) return;
        backoff = backoff === 0 ? 500 : Math.min(backoff * 2, 10_000);
        this.emitError(project.slug, workerId, error);
        await this.sleep(backoff, signal);
      }
    }
  }

  private async pollCommands(
    project: Project,
    workerId: string,
    signal: AbortSignal,
  ): Promise<{ items: DispatchCommand[] } | undefined> {
    const waitMs = this.options.commandWaitMs;
    const query = new URLSearchParams({ workerId, waitMs: String(waitMs) });
    const response = await this.options.client.request<unknown>(
      `/v1/projects/${encodeURIComponent(project.slug)}/commands?${query.toString()}`,
      { timeoutMs: waitMs + 5_000, signal },
    );
    if (response === undefined) return undefined; // 204：长轮询无指令
    return DispatchCommandListSchema.parse(response);
  }

  private async executeCommand(project: Project, command: DispatchCommand, signal: AbortSignal): Promise<void> {
    if (!this.handledCommands.has(command.id)) {
      if (command.kind === 'session_end') {
        // 验收收尾：不 interrupt；先记 id 再异步执行，避免"等 turn 结束"阻塞指令长轮询与 ack。
        this.rememberCommand(command.id);
        this.handleSessionEnd(project, command);
      } else {
        // 其余指令保持原有语义：先中断当前 turn，pause 再改工人状态。
        if (this.options.sessions.info(command.workerId)) {
          await this.options.sessions.interrupt(command.workerId);
        }
        if (command.kind === 'pause') {
          await this.pauseWorker(project, command.workerId, signal);
        }
        this.rememberCommand(command.id);
      }
    }
    await this.ackCommand(project, command.id, signal);
    this.options.logger.info(
      `[iflow] dispatch command handled worker=${command.workerId} id=${command.id} kind=${command.kind}`,
    );
    this.options.onEvent?.({
      type: 'command',
      project: project.slug,
      workerId: command.workerId,
      commandId: command.id,
      kind: command.kind,
    });
  }

  /**
   * `session_end`（D6）：只结束 `taskRef === reason` 的任务会话。
   * 正在跑本卡时由 manager 等 turn 结束再 end；跑别的卡则忽略。
   */
  private handleSessionEnd(project: Project, command: DispatchCommand): void {
    const reason = command.reason?.trim() ?? '';
    if (!reason.startsWith('card:') || reason.length <= 'card:'.length) {
      this.options.logger.warn(
        `[iflow] ignore session_end worker=${command.workerId} id=${command.id} reason=${command.reason ?? 'null'}`,
      );
      return;
    }
    void this.options.sessions
      .endTask(command.workerId, reason, 'phase_done')
      .then((ended) => {
        this.options.logger.info(
          `[iflow] session_end handled worker=${command.workerId} id=${command.id} task=${reason} ended=${ended}`,
        );
      })
      .catch((error: unknown) => {
        this.options.logger.warn(
          `[iflow] session_end failed worker=${command.workerId} id=${command.id}: ${messageOf(error)}`,
        );
      });
  }

  private async pauseWorker(project: Project, workerId: string, signal: AbortSignal): Promise<void> {
    const path = `/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(workerId)}`;
    const worker = await this.options.client.request<Worker>(path, { signal });
    if (worker.status === 'paused') return;
    await this.options.client.request(`${path}/status`, {
      method: 'POST',
      body: { status: 'paused', statusVersion: worker.statusVersion },
      signal,
    });
  }

  private async ackCommand(project: Project, commandId: string, signal: AbortSignal): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await this.options.client.request<DispatchCommandAckResponse>(
          `/v1/projects/${encodeURIComponent(project.slug)}/commands/${encodeURIComponent(commandId)}/ack`,
          { method: 'POST', body: {}, timeoutMs: 5_000, signal },
        );
        void response;
        return;
      } catch (error_) {
        lastError = error_;
        if (signal.aborted) return;
        if (attempt < 2) await this.options.sleep(250 * (attempt + 1));
      }
    }
    this.options.logger.warn(`[iflow] 指令 ack 失败 id=${commandId}: ${messageOf(lastError)}`);
  }

  private rememberCommand(commandId: string): void {
    this.handledCommands.add(commandId);
    // 有界去重：只保留最近 512 条，进程长跑不会无限增长。
    while (this.handledCommands.size > 512) {
      const oldest = this.handledCommands.values().next().value;
      if (oldest === undefined) break;
      this.handledCommands.delete(oldest);
    }
  }

  private async runPoller(project: Project, workerId: string, signal: AbortSignal): Promise<void> {
    let backoff = 0;
    while (!this.stopped && !signal.aborted) {
      try {
        const claim = await this.claim(project, workerId, signal);
        if (!claim) {
          backoff = 0;
          continue;
        }
        await this.execute(project, claim, signal);
        backoff = 0;
      } catch (error) {
        if (this.stopped || signal.aborted || isAborted(error)) return;
        if (error instanceof ServiceClientError && (error.status === 404 || error.status === 401)) return;
        backoff = backoff === 0 ? 500 : Math.min(backoff * 2, 10_000);
        this.emitError(project.slug, workerId, error);
        await this.sleep(backoff, signal);
      }
    }
  }

  private async claim(project: Project, workerId: string, signal: AbortSignal): Promise<DispatchClaimResponse | undefined> {
    const body = {
      workerId,
      availableSlots: project.maxConcurrentWorkers,
      waitMs: this.options.claimWaitMs,
    };
    const response = await this.options.client.request<unknown>(
      `/v1/projects/${encodeURIComponent(project.slug)}/dispatch/claim`,
      {
        method: 'POST',
        body,
        timeoutMs: this.options.claimWaitMs + 5_000,
        signal,
      },
    );
    if (response === undefined) return undefined; // 204：长轮询无活
    return DispatchClaimResponseSchema.parse(response);
  }

  private async execute(project: Project, claim: DispatchClaimResponse, signal: AbortSignal): Promise<void> {
    const { lease, requests } = claim;
    this.options.onEvent?.({
      type: 'claimed',
      project: project.slug,
      workerId: lease.workerId,
      leaseId: lease.id,
      requestIds: lease.requestIds,
    });
    const stopHeartbeat = this.startHeartbeat(project, lease);
    try {
      const worker = await this.options.client.request<Worker>(
        `/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(lease.workerId)}`,
        { signal },
      );
      this.options.sessions.setStatusVersion(lease.workerId, worker.statusVersion);
      this.options.sessions.clearWait(lease.workerId);
      const prepared = await this.ensureSession(project, worker, taskKeyOf(requests));
      this.options.onEvent?.({
        type: 'turn',
        project: project.slug,
        workerId: lease.workerId,
        sessionId: prepared.info.sessionId,
      });
      // P0-2：新会话的首条消息带引导包；P0-3：上下文偏高时附一行提醒。
      const taskText = mergeWorkRequests(requests);
      // P18：模板/工人显式选择的技能，在每次派工时提示优先加载（不改变 DSH 的可用技能目录）。
      const skillHint = skillInstruction(worker.skills);
      const withSkills = skillHint ? `${skillHint}\n\n${taskText}` : taskText;
      const withBootstrap = prepared.bootstrap ? `${prepared.bootstrap}\n\n---\n\n${withSkills}` : withSkills;
      const text = prepared.note ? `${prepared.note}\n\n${withBootstrap}` : withBootstrap;
      await this.options.sessions.send(lease.workerId, text);
      await this.settle(project, lease.workerId, lease.id, 'done');
    } catch (error) {
      const retryable = isRetryable(error);
      this.options.logger.warn(
        `[iflow] 执行失败 project=${project.slug} worker=${lease.workerId} retryable=${retryable}: ${messageOf(error)}`,
      );
      if (retryable) {
        await this.options.sessions.resetToIdle(lease.workerId).catch(() => undefined);
        const attempts = requests[0]?.attempts ?? 1;
        const delay = this.options.retryDelaysMs[Math.min(Math.max(attempts - 1, 0), this.options.retryDelaysMs.length - 1)] ?? 0;
        // 超时单独标记：服务端按更宽的预算计（3 → 6），不因一次长 turn 中断就把活判死。
        const reason = error instanceof SessionTimeoutError ? 'timeout' : 'error';
        await this.settle(project, lease.workerId, lease.id, 'retry', delay, error, reason);
      } else {
        await this.settle(project, lease.workerId, lease.id, 'failed', undefined, error);
      }
    } finally {
      stopHeartbeat();
    }
  }

  /**
   * 租约心跳（T3.0）：turn 运行期间每 `heartbeatMs` 续期一次。
   * 服务返回 `accepted=false`（租约已被回收/过期）时取消当前 turn，
   * 避免服务把请求重派给别的工人后出现重复执行。
   */
  private startHeartbeat(project: Project, lease: DispatchClaimResponse['lease']): () => void {
    const controller = new AbortController();
    const onStop = (): void => controller.abort();
    if (this.heartbeatStop.signal.aborted) controller.abort();
    else this.heartbeatStop.signal.addEventListener('abort', onStop, { once: true });
    const run = async (): Promise<void> => {
      while (!controller.signal.aborted) {
        await this.sleep(this.options.heartbeatMs, controller.signal);
        if (controller.signal.aborted) return;
        try {
          const response = await this.options.client.request<DispatchHeartbeatResponse>(
            `/v1/projects/${encodeURIComponent(project.slug)}/dispatch/${encodeURIComponent(lease.id)}/heartbeat`,
            { method: 'POST', body: {}, timeoutMs: 5_000, signal: controller.signal },
          );
          if (!response?.accepted) {
            this.options.logger.warn(
              `[iflow] 租约已失效 lease=${lease.id} reason=${response?.reason ?? 'unknown'}，取消当前 turn`,
            );
            this.options.onEvent?.({
              type: 'lease-lost',
              project: project.slug,
              workerId: lease.workerId,
              leaseId: lease.id,
            });
            await this.options.sessions.interrupt(lease.workerId).catch(() => undefined);
            return;
          }
        } catch (error) {
          if (controller.signal.aborted || isAborted(error)) return;
          this.options.logger.warn(`[iflow] 租约心跳失败 lease=${lease.id}: ${messageOf(error)}`);
        }
      }
    };
    void run();
    return () => {
      controller.abort();
      this.heartbeatStop.signal.removeEventListener('abort', onStop);
    };
  }

  /**
   * P17：roleplay 由服务在每条频道派工文本里注入，session setup 不再传 roleplay，
   * 避免风格设定常驻会话、影响任务思考与工具选择。
   */
  private async ensureSession(
    project: Project,
    worker: Worker,
    taskKey?: string,
  ): Promise<{ info: WorkerSessionInfo; bootstrap?: string; note?: string }> {
    const existing = this.options.sessions.info(worker.id);
    const contextTokens = existing?.contextTokens;
    const overReset =
      contextTokens !== undefined && contextTokens >= this.options.contextResetTokens;
    const overWarn = contextTokens !== undefined && contextTokens >= this.options.contextWarnTokens;
    const switchByTask = Boolean(
      worker.sessionPolicy?.perTask && taskKey && existing && shouldSwitchTask(existing.taskRef, taskKey),
    );
    const note = this.contextNote(overWarn);

    if (existing && (switchByTask || overReset)) {
      // 先取引导包：超限（card_too_long）就不切会话，避免"切了却没有状态"。
      // 取不到（服务抖动/老版本没有该端点）不阻断切换——任务文本还在，工作区也在磁盘上。
      const bootstrap = await this.fetchBootstrap(project, worker, taskKey);
      if (bootstrap.skipped !== undefined && bootstrap.skipped !== 'request_failed') {
        this.options.logger.warn(
          `[iflow] 引导包不可用（${bootstrap.skipped}），保留旧会话 worker=${worker.id} ctx=${contextTokens ?? '?'}`,
        );
        return { info: existing, ...(note === undefined ? {} : { note }) };
      }
      const reason = switchByTask ? '任务切换' : '上下文超阈值';
      this.options.logger.info(
        `[iflow] ${reason}，结束旧会话 worker=${worker.id} from=${existing.taskRef ?? 'none'} to=${
          taskKey ?? 'none'
        } ctx=${contextTokens ?? '?'}`,
      );
      const ended = await this.options.sessions.end(worker.id, 'turn_end');
      if (!ended.ok) {
        await this.recordTaskSwitchFailed(project, worker.id, existing.taskRef, taskKey, ended.error);
        return { info: existing, ...(note === undefined ? {} : { note }) };
      }
      await this.recordTaskSwitch(project, worker.id, existing.taskRef, taskKey);
    } else if (existing) {
      if (taskKey) existing.taskRef = taskKey;
      return {
        info: existing,
        ...(note === undefined ? {} : { note }),
      };
    }

    const sessions = await this.options.client.request<{ items: WorkerSession[] }>(
      `/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(worker.id)}/sessions`,
    );
    const current = sessions.items.find((session) => session.endedAt === null);
    const presetId = worker.presetId ?? this.options.defaultPresetId;
    const model = worker.model ?? this.options.defaultModel;
    if (!worker.presetId) {
      this.options.logger.warn(`[iflow] 工人 ${worker.id} 未配置 preset，回退 ${this.options.defaultPresetId}`);
    }
    if (!worker.model) {
      this.options.logger.warn(`[iflow] 工人 ${worker.id} 未配置 model，回退 ${this.options.defaultModel}`);
    }
    const agentOptions = {
      provider: this.options.defaultProvider,
      model,
    };
    if (current) {
      try {
        const info = await this.options.sessions.attach({
          project: project.slug,
          workerId: worker.id,
          sessionId: current.sessionId,
          cwd: current.cwd,
          presetId,
          ...agentOptions,
          statusVersion: worker.statusVersion,
          ...(taskKey === undefined ? { taskRef: 'none' } : { taskRef: taskKey }),
        });
        return { info, ...(note === undefined ? {} : { note }) };
      } catch (error) {
        if (!isSessionLogMissing(error)) throw error;
        // DSH home 被重置 / 换机 / 从备份恢复后，service 里可能残留「未结束」会话，
        // 而它的会话日志已经不存在：resume 必然失败。先结束这条残留记录再新建，
        // 否则每轮派工都会失败重试到 dead（2026-12-08 实测：@all 五连 dead notice）。
        this.options.logger.warn(
          `[iflow] 工人会话日志缺失，结束残留会话并新建 worker=${worker.id} session=${current.sessionId}: ${messageOf(error)}`,
        );
        await this.closeResidualSession(project, worker, current.sessionId);
      }
    }
    // 新建会话：带上引导包（≤6k 字符），否则新会话只能重新探索。
    const bootstrap = await this.fetchBootstrap(project, worker, taskKey);
    const info = await this.options.sessions.create({
      project: project.slug,
      workerId: worker.id,
      cwd: worker.workspacePath,
      presetId,
      ...agentOptions,
      statusVersion: worker.statusVersion,
      ...(taskKey === undefined ? { taskRef: 'none' } : { taskRef: taskKey }),
    });
    const withBootstrap =
      bootstrap.skipped === undefined && bootstrap.text ? { bootstrap: bootstrap.text } : {};
    return { info, ...withBootstrap, ...(note === undefined ? {} : { note }) };
  }

  /**
   * 结束一条「日志已丢失」的残留会话记录（服务端按 sessionId 幂等收尾）。
   * 失败只告警：新建会话继续，下一次派工会再尝试收尾，不把派工卡死在这里。
   */
  private async closeResidualSession(project: Project, worker: Worker, sessionId: string): Promise<void> {
    try {
      await this.options.client.request(
        `/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(worker.id)}/sessions/${encodeURIComponent(sessionId)}/end`,
        { method: 'POST', body: { exitReason: 'restarted' } },
      );
    } catch (error) {
      this.options.logger.warn(
        `[iflow] 结束残留会话失败 worker=${worker.id} session=${sessionId}: ${messageOf(error)}`,
      );
    }
  }

  /** P0-3：上下文偏高时给 worker 一行提示（只提醒，不阻断）。 */
  private contextNote(overWarn: boolean): string | undefined {
    if (!overWarn) return undefined;
    return '【上下文提醒】本会话累积上下文已超过告警阈值；做完当前任务后建议结束会话，下一个任务会自动新建会话并带引导包，避免每步都重读历史。';
  }

  /** P0-2：只在新建会话时取引导包；失败/超限返回 skipped，调用方保留旧会话。 */
  private async fetchBootstrap(
    project: Project,
    worker: Worker,
    taskKey?: string,
  ): Promise<{ skipped?: string; text?: string; chars?: number; estTokens?: number }> {
    const query = taskKey === undefined ? '' : `?taskKey=${encodeURIComponent(taskKey)}`;
    try {
      const result = await this.options.client.request<{
        skipped?: string;
        text?: string;
        chars?: number;
        estTokens?: number;
      }>(`/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(worker.id)}/bootstrap${query}`, {
        timeoutMs: 5_000,
      });
      const parsed = result ?? {};
      this.options.logger.info(
        `[iflow] 引导包 worker=${worker.id} chars=${parsed.chars ?? 0} estTokens=${parsed.estTokens ?? 0} skipped=${parsed.skipped ?? 'no'}`,
      );
      return parsed;
    } catch (error) {
      this.options.logger.warn(`[iflow] 引导包获取失败 worker=${worker.id}: ${messageOf(error)}`);
      return { skipped: 'request_failed' };
    }
  }

  private async recordTaskSwitch(
    project: Project,
    workerId: string,
    from: string | undefined,
    to: string | undefined,
  ): Promise<void> {
    await this.options.client
      .request(
        `/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(workerId)}/sessions/task-switch`,
        { method: 'POST', body: { from: from ?? null, to: to ?? null, taskKey: to ?? null } },
      )
      .catch((error: unknown) => {
        this.options.logger.warn(
          `[iflow] 记录 task_switch 失败 worker=${workerId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  private async recordTaskSwitchFailed(
    project: Project,
    workerId: string,
    from: string | undefined,
    to: string | undefined,
    reason: string,
  ): Promise<void> {
    await this.options.client
      .request(
        `/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(workerId)}/sessions/task-switch-failed`,
        { method: 'POST', body: { from: from ?? null, to: to ?? null, taskKey: to ?? null, reason } },
      )
      .catch((error: unknown) => {
        this.options.logger.warn(
          `[iflow] 记录 task_switch_failed 失败 worker=${workerId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  private async settle(
    project: Project,
    workerId: string,
    leaseId: string,
    outcome: DispatchSettleOutcome,
    retryAfterMs?: number,
    error?: unknown,
    reason?: 'timeout' | 'error',
  ): Promise<void> {
    const body = {
      outcome,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      ...(error === undefined ? {} : { error: messageOf(error).slice(0, 2_000) }),
      ...(reason === undefined ? {} : { reason }),
    };
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await this.options.client.request<{ accepted: boolean }>(
          `/v1/projects/${encodeURIComponent(project.slug)}/dispatch/${encodeURIComponent(leaseId)}/settle`,
          { method: 'POST', body, timeoutMs: 5_000 },
        );
        this.options.onEvent?.({
          type: 'settled',
          project: project.slug,
          workerId,
          leaseId,
          outcome,
          accepted: response?.accepted ?? false,
        });
        return;
      } catch (error_) {
        lastError = error_;
        if (attempt < 2) await this.options.sleep(250 * (attempt + 1));
      }
    }
    this.options.logger.error(`[iflow] settle 失败 lease=${leaseId}: ${messageOf(lastError)}`);
  }

  private async sleep(ms: number, signal: AbortSignal): Promise<void> {
    await Promise.race([
      this.options.sleep(ms),
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true })),
    ]);
  }

  private emitError(project: string, workerId: string, error: unknown): void {
    const message = messageOf(error);
    this.options.logger.warn(`[iflow] dispatch runner error project=${project} worker=${workerId}: ${message}`);
    this.options.onEvent?.({ type: 'error', project, workerId, message });
  }
}

/** 合并同一租约里的多条待办为一个 turn 的用户消息。 */
export function taskKeyOf(requests: WorkRequest[]): string | undefined {
  const ranked = [...requests].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority === 'interactive' ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
  for (const request of ranked) {
    const payload = request.payload as Record<string, unknown> | null;
    if (request.source === 'board') {
      const cardId = typeof payload?.cardId === 'string' ? payload.cardId : request.sourceRef;
      if (cardId) return `card:${cardId}`;
    }
  }
  for (const request of ranked) {
    if (request.source !== 'channel') continue;
    const payload = request.payload as Record<string, unknown> | null;
    const channelId = typeof payload?.channelId === 'string' ? payload.channelId : request.sourceRef;
    if (channelId) return `chat:${channelId}`;
  }
  return undefined;
}

export function shouldSwitchTask(from: string | undefined, to: string): boolean {
  if (!from || from === to) return false;
  const fromCard = from.startsWith('card:');
  const toCard = to.startsWith('card:');
  if (fromCard && toCard) return from !== to;
  if (fromCard !== toCard) return true;
  return false;
}

/** 模板/工人选择的技能 → 派工提示；没有选择时返回 undefined（不增加 token）。 */
export function skillInstruction(skills: readonly string[] | undefined): string | undefined {
  const names = (skills ?? []).map((name) => name.trim()).filter((name) => name.length > 0);
  if (names.length === 0) return undefined;
  return (
    `【技能配置】请先用 skill 工具加载以下技能（按任务需要选用）：${names.map((name) => `\`${name}\``).join('、')}。` +
    '若某项当前不可用，说明后继续；其他可用技能也可按需加载。'
  );
}

export function mergeWorkRequests(requests: WorkRequest[]): string {
  if (requests.length === 0) return '（无待办）';
  // 同一请求被重投时，明确告诉 worker「这是续跑」：否则它会当成新任务，
  // 把已经做完的部分再做一遍（实测一次重投 ≈ ¥0.8）。
  const retried = requests.find((request) => request.attempts > 1);
  const header = retried
    ? `【续跑 · 第 ${retried.attempts} 次】上一次执行被中断（多为 turn 超时，已完成的修改通常还在）。\n` +
      `先花 1 步确认现状（git status / 文件是否已存在 / 频道回报），**不要重做已完成的部分**，只补剩余项。\n\n`
    : '';
  return (
    header +
    requests
      .map((request, index) => {
        const payload = request.payload;
        let text: string;
        if (typeof payload === 'string') {
          text = payload;
        } else if (payload && typeof payload === 'object') {
          const record = payload as Record<string, unknown>;
          const candidate = record.text ?? record.message ?? record.body;
          text = typeof candidate === 'string' ? candidate : JSON.stringify(payload);
        } else {
          text = String(payload ?? '');
        }
        return `【任务 ${index + 1}/${requests.length} · ${request.id}】\n${text}`;
      })
      .join('\n\n')
  );
}

/**
 * 会话日志已经不存在（DSH 的 `SessionPersistenceNotFoundError`）。
 * 错误可能被宿主/框架包一层，所以 `name` 与 `message` 都看。
 */
export function isSessionLogMissing(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'SessionPersistenceNotFoundError' ||
    /SessionPersistenceNotFoundError/u.test(error.message)
  );
}

/** 失败分类：预置/参数/鉴权类不可重试，网络/超时/429/5xx 可重试。 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof SessionSetupError || error instanceof SessionStateError) return false;
  if (error instanceof ServiceClientError) {
    if (error.code === 'network_error' || error.code === 'timeout') return true;
    if (error.code === 'aborted') return false;
    if (error.status === 429) return true;
    if (error.status !== undefined && error.status >= 500) return true;
    return false;
  }
  if (error instanceof SessionTimeoutError) return true;
  if (error instanceof SessionTurnError) {
    return !/provider\/model|no provider|invalid model|model selection|unauthorized|auth|quota|insufficient|context length|budget/i.test(
      error.message,
    );
  }
  if (error instanceof Error && /provider\/model|no provider|invalid model|model selection|quota|insufficient|context length|unauthorized|budget/i.test(error.message)) {
    return false;
  }
  return true;
}

function isAborted(error: unknown): boolean {
  return error instanceof ServiceClientError && error.code === 'aborted';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
