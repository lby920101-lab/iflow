import {
  DispatchClaimResponseSchema,
  type DispatchClaimResponse,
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
import type { WorkerSessionManager } from '../session/manager.js';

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
  /** 可重试失败的退避；默认 5s/30s/2m。 */
  retryDelaysMs?: number[];
  /** 工人没配 preset 时的兜底；默认 standard。 */
  defaultPresetId?: string;
  /** 工人 model 为空时的兜底；默认 deepseek-flash。 */
  defaultModel?: string;
  /** DSH 要求 provider+model 成对记录；默认 deepseek-account。 */
  defaultProvider?: string;
  /** 测试注入。 */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onEvent?: (event: DispatchRunnerEvent) => void;
}

export type DispatchRunnerEvent =
  | { type: 'claimed'; project: string; workerId: string; leaseId: string; requestIds: string[] }
  | { type: 'turn'; project: string; workerId: string; sessionId: string }
  | { type: 'settled'; project: string; workerId: string; leaseId: string; outcome: DispatchSettleOutcome; accepted: boolean }
  | { type: 'error'; project: string; workerId: string; message: string };

interface Poller {
  controller: AbortController;
  promise: Promise<void>;
}

const DEFAULT_RETRY_DELAYS = [5_000, 30_000, 120_000];

/**
 * 插件侧执行闭环（T2.11）。
 *
 * 发现项目/工人 → 每个 idle 工人一条长轮询 claim → 有租约时确保会话
 * （冷恢复走 attach）→ 合并请求载荷 → followup → settle。
 * 失败分类：网络/超时/429/5xx 可重试（服务回队列），preset/参数/鉴权类不可重试。
 */
export class DispatchRunner {
  private readonly options: Required<Omit<DispatchRunnerOptions, 'projects' | 'onEvent' | 'now'>> & {
    projects?: string[];
    onEvent?: (event: DispatchRunnerEvent) => void;
    now: () => number;
  };
  private readonly pollers = new Map<string, Poller>();
  private reconcileAbort = new AbortController();
  private stopped = true;
  private reconcilePromise: Promise<void> | undefined;

  constructor(options: DispatchRunnerOptions) {
    this.options = {
      client: options.client,
      sessions: options.sessions,
      logger: options.logger,
      refreshMs: options.refreshMs ?? 5_000,
      claimWaitMs: options.claimWaitMs ?? 25_000,
      retryDelaysMs: options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS,
      defaultPresetId: options.defaultPresetId ?? 'standard',
      defaultModel: options.defaultModel ?? 'deepseek-flash',
      defaultProvider: options.defaultProvider ?? 'deepseek-account',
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
    this.reconcilePromise = this.reconcileLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.reconcileAbort.abort();
    for (const poller of this.pollers.values()) poller.controller.abort();
    const pending = [...this.pollers.values()].map((poller) => poller.promise);
    await Promise.all(pending.map((promise) => promise.catch(() => undefined)));
    this.pollers.clear();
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
    try {
      const worker = await this.options.client.request<Worker>(
        `/v1/projects/${encodeURIComponent(project.slug)}/workers/${encodeURIComponent(lease.workerId)}`,
        { signal },
      );
      this.options.sessions.setStatusVersion(lease.workerId, worker.statusVersion);
      this.options.sessions.clearWait(lease.workerId);
      const session = await this.ensureSession(project, worker);
      this.options.onEvent?.({
        type: 'turn',
        project: project.slug,
        workerId: lease.workerId,
        sessionId: session.sessionId,
      });
      await this.options.sessions.send(lease.workerId, mergeWorkRequests(requests));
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
        await this.settle(project, lease.workerId, lease.id, 'retry', delay, error);
      } else {
        await this.settle(project, lease.workerId, lease.id, 'failed', undefined, error);
      }
    }
  }

  private async ensureSession(project: Project, worker: Worker) {
    const existing = this.options.sessions.info(worker.id);
    if (existing) return existing;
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
      return this.options.sessions.attach({
        project: project.slug,
        workerId: worker.id,
        sessionId: current.sessionId,
        cwd: current.cwd,
        presetId,
        ...agentOptions,
        statusVersion: worker.statusVersion,
      });
    }
    return this.options.sessions.create({
      project: project.slug,
      workerId: worker.id,
      cwd: worker.workspacePath,
      presetId,
      ...agentOptions,
      statusVersion: worker.statusVersion,
    });
  }

  private async settle(
    project: Project,
    workerId: string,
    leaseId: string,
    outcome: DispatchSettleOutcome,
    retryAfterMs?: number,
    error?: unknown,
  ): Promise<void> {
    const body = {
      outcome,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      ...(error === undefined ? {} : { error: messageOf(error).slice(0, 2_000) }),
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
export function mergeWorkRequests(requests: WorkRequest[]): string {
  if (requests.length === 0) return '（无待办）';
  return requests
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
    .join('\n\n');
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
