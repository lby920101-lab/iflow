import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CLAIM_LONG_POLL_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_MERGE_REQUESTS,
  DEFAULT_MAX_TIMEOUT_ATTEMPTS,
  DEFAULT_MERGE_WINDOW_MS,
  DispatchClaimSchema,
  DispatchSettleSchema,
  encodeDeferReason,
  SYSTEM_SENDER,
  WorkEnqueueSchema,
  type DispatchClaimInput,
  type DispatchLease,
  type DispatchQueue,
  type DispatchSettleInput,
  type DispatchSettleResponse,
  type DispatchHeartbeatResponse,
  type WorkEnqueueResponse,
  type WorkRequest,
  type WorkRequestPriority,
  type Worker,
} from '@iflow/shared';
import { ERROR_CODES } from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { Project } from '@iflow/shared';
import type { ProjectStore } from '../store/project.js';
import type { DispatchRepository } from '../store/dispatch.js';
import { createDispatchRepository } from '../store/dispatch.js';
import { createChannelRepository } from '../store/channels.js';
import { createWorkerRepository } from '../store/worker.js';
import { withTransaction } from '../store/transaction.js';
import { DomainError } from './errors.js';
import type { ProjectService } from './projects.js';
import type { WorkerService } from './workers.js';

export interface DispatchOptions {
  mergeWindowMs?: number;
  maxMergeRequests?: number;
  leaseTtlMs?: number;
  maxAttempts?: number;
  /** 超时类重试的独立上限；缺省 {@link DEFAULT_MAX_TIMEOUT_ATTEMPTS}。 */
  maxTimeoutAttempts?: number;
  longPollMaxMs?: number;
  /** 覆盖默认闸门顺序（测试/未来策略注入）。 */
  gates?: readonly DispatchGate[];
  /** 测试注入时钟（毫秒）；默认 Date.now。 */
  now?: () => number;
}

interface ResolvedDispatchOptions {
  mergeWindowMs: number;
  maxMergeRequests: number;
  leaseTtlMs: number;
  maxAttempts: number;
  maxTimeoutAttempts: number;
  longPollMaxMs: number;
  gates: readonly DispatchGate[];
  now: () => number;
}

export interface DispatchClaimOutcome {
  lease: DispatchLease;
  requests: WorkRequest[];
}

/** 闸门上下文（D12：可插拔，新增策略不改调度主干）。 */
export interface DispatchGateContext {
  project: Project;
  worker: Worker;
  repo: DispatchRepository;
  /** `min(项目上限, claim 携带的 availableSlots)`。 */
  effectiveMax: number;
  /** 本次准备派工的请求（窗口闸门按优先级判断是否只放行 interactive）。 */
  eligible: WorkRequest[];
  /** 预算闸门端口（T4.3）；缺省视为不限制。 */
  budget?: DispatchBudgetPort;
  /** 时间窗闸门端口（T4.10）；缺省视为不限制。 */
  workWindow?: DispatchWorkWindowPort;
}

/** 预算闸门端口：由 `BudgetService` 实现，避免 domain 之间硬依赖。 */
export interface DispatchBudgetPort {
  check(slug: string, workerId: string): DispatchGateResult;
}

/** 时间窗闸门端口：由 `WorkWindowService` 实现。 */
export interface DispatchWorkWindowPort {
  check(project: Project, requests: readonly WorkRequest[]): DispatchGateResult;
}

/**
 * 闸门结果（T4.10）：只返回 boolean 表达不了「为什么没派工、下次何时放行」，
 * 因此统一为对象；旧闸门仍可返回 boolean（视为 `{passes}`）。
 */
export interface DispatchGateResult {
  passes: boolean;
  /** 去重原因码（写入 `work_request.defer_reason`）。 */
  reason?: string;
  /** 下次自动放行时刻（ISO）；有时间窗的闸门必须给。 */
  nextAt?: string;
  /** 放行时只允许这些优先级（窗口外只放行 interactive）；缺省全部允许。 */
  allowPriorities?: readonly WorkRequestPriority[];
  /** 放行时只允许这些请求 id（「立即执行一次」的 admin_release 标记）。 */
  allowRequestIds?: readonly string[];
}

export type DispatchGateVerdict = boolean | DispatchGateResult;

/** 闸门（可插拔，按序求值）。 */
export interface DispatchGate {
  readonly name: string;
  passes(context: DispatchGateContext): DispatchGateVerdict;
}

function verdict(result: DispatchGateVerdict): DispatchGateResult {
  return typeof result === 'boolean' ? { passes: result } : result;
}

/**
 * 默认闸门（按序求值）：项目暂停 → 工人状态 → 并发名额 → 工人租约 → 预算（P4）→ 时间窗（P4）。
 * 幂等去重在入队时由 `(project_id, dedupe_key)` 唯一约束完成。
 */
export const DEFAULT_DISPATCH_GATES: readonly DispatchGate[] = [
  {
    name: 'project-paused',
    // 归档由 enqueue/claim 前置检查拦掉；这里给 UI 一个明确原因。
    passes: ({ project }) =>
      project.archivedAt === null
        ? true
        : { passes: false, reason: 'project_archived' },
  },
  {
    name: 'worker-status',
    passes: ({ worker }) =>
      worker.status === 'idle' ? true : { passes: false, reason: `worker_status:${worker.status}` },
  },
  {
    name: 'project-concurrency',
    passes: ({ repo, effectiveMax }) =>
      repo.countActiveLeases() < effectiveMax ? true : { passes: false, reason: 'concurrency_full' },
  },
  {
    name: 'worker-lease',
    passes: ({ repo, worker }) =>
      repo.listActiveLeases(worker.id).length === 0 ? true : { passes: false, reason: 'worker_busy' },
  },
  {
    name: 'budget',
    passes: ({ budget, project, worker }) =>
      budget ? budget.check(project.slug, worker.id) : true,
  },
  {
    name: 'work-window',
    passes: ({ workWindow, project, eligible }) =>
      workWindow ? workWindow.check(project, eligible) : true,
  },
];

/**
 * 调度决策（P2 T2.3，D11/D12）。
 *
 * - 触发：`/work` 写 work_request（去重 + 合并窗）
 * - 决策：`claim` 求值闸门（项目/工人状态/并发/可插拔占位）→ 发租约
 * - 执行：插件跑 turn → `settle`；TTL 到期由 tick/启动扫描回收
 *
 * 所有「读-判-写」都包在 `withTransaction`（BEGIN IMMEDIATE）里；
 * claim 长轮询用进程内 waiter + 定时器，不轮询数据库。
 */
export class DispatchService {
  private readonly options: ResolvedDispatchOptions;
  private readonly waiters = new Set<() => void>();
  private readonly touched = new Set<string>();

  constructor(
    private readonly deps: {
      projects: ProjectService;
      workers: WorkerService;
      logger: Logger;
      /** 预算闸门端口（T4.3）。 */
      budget?: DispatchBudgetPort;
      /** 时间窗闸门端口（T4.10）。 */
      workWindow?: DispatchWorkWindowPort;
    },
    options: DispatchOptions = {},
  ) {
    this.options = {
      mergeWindowMs: options.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS,
      maxMergeRequests: options.maxMergeRequests ?? DEFAULT_MAX_MERGE_REQUESTS,
      leaseTtlMs: options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS,
      maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      maxTimeoutAttempts: options.maxTimeoutAttempts ?? DEFAULT_MAX_TIMEOUT_ATTEMPTS,
      longPollMaxMs: options.longPollMaxMs ?? DEFAULT_CLAIM_LONG_POLL_MS,
      gates: options.gates ?? DEFAULT_DISPATCH_GATES,
      now: options.now ?? (() => Date.now()),
    };
  }

  /** 启动对账：回收所有项目里已过 TTL 的孤儿租约（不碰未到期租约）。 */
  async startupScan(): Promise<void> {
    const now = this.nowIso();
    for (const project of this.deps.projects.list(true)) {
      try {
        const store = this.deps.projects.projectStore(project);
        this.expireProject(project, store, now);
      } catch (error) {
        this.deps.logger.warn('dispatch startup scan failed', {
          project: project.slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** tick：只扫本进程触达过的项目，避免每秒打开全部项目库。 */
  async tick(): Promise<void> {
    const now = this.nowIso();
    for (const slug of [...this.touched]) {
      try {
        const project = this.deps.projects.get(slug);
        const store = this.deps.projects.projectStore(project);
        this.expireProject(project, store, now);
        this.releaseDueDeferred(project, store, now);
      } catch (error) {
        if (error instanceof DomainError && error.status === 404) {
          this.touched.delete(slug);
          continue;
        }
        this.deps.logger.warn('dispatch tick failed', {
          project: slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** `POST /work`：统一触发入口；同 `(project, dedupe_key)` 幂等。 */
  enqueue(slug: string, raw: unknown): WorkEnqueueResponse {
    const project = this.writableProject(slug);
    const input = parse(WorkEnqueueSchema, raw);
    const store = this.deps.projects.projectStore(project);
    const repo = createDispatchRepository(store.db, project.id);
    const worker = createWorkerRepository(store.db, project.id).find(input.workerId);
    if (!worker) throw DomainError.notFound(`工人不存在: ${input.workerId}`, { workerId: input.workerId });

    const existing = repo.findRequestByDedupe(input.dedupeKey);
    if (existing) return { request: existing, deduped: true };

    // 信号到达：等待中的工人先回 idle，再由下面的新 request 重新排队（T2.13）。
    this.deps.workers.wake(slug, input.workerId);

    const nowMs = this.options.now();
    const now = new Date(nowMs).toISOString();
    const priority = input.priority ?? 'batch';
    // 合并窗按「首个待派 batch 请求」对齐：窗内后到的请求加入同一批，
    // 否则 claim 在首个请求就绪时会只拿到一条，起不到合并效果。
    const pendingWindow = repo.earliestReadyAt(input.workerId);
    const pendingReadyAt = pendingWindow ? Date.parse(pendingWindow) : Number.NaN;
    const nextAttemptAt =
      priority === 'batch' && this.options.mergeWindowMs > 0
        ? !Number.isNaN(pendingReadyAt) && pendingReadyAt > nowMs
          ? new Date(pendingReadyAt).toISOString()
          : new Date(nowMs + this.options.mergeWindowMs).toISOString()
        : null;
    const request = withTransaction(store.db, () => {
      const created = repo.insertRequest({
        id: randomUUID(),
        workerId: input.workerId,
        source: input.source,
        sourceRef: input.sourceRef ?? null,
        priority,
        dedupeKey: input.dedupeKey,
        payload: input.payload ?? {},
        nextAttemptAt,
        createdAt: now,
      });
      store.appendEvent('work/queued', {
        requestId: created.id,
        workerId: created.workerId,
        source: created.source,
        priority: created.priority,
        dedupeKey: created.dedupeKey,
      });
      return created;
    });
    this.touch(slug);
    this.notify();
    this.deps.logger.info('work queued', { project: slug, requestId: request.id, workerId: request.workerId });
    return { request, deduped: false };
  }

  /** 队列/租约视图（UI 与测试）；`workerId` 可选过滤。 */
  queue(slug: string, workerId?: string): DispatchQueue {
    const project = this.deps.projects.get(slug);
    const store = this.deps.projects.projectStore(project);
    const repo = createDispatchRepository(store.db, project.id);
    return {
      requests: repo.listOpenRequests(workerId),
      leases: repo.listActiveLeases(workerId),
      maxConcurrentWorkers: project.maxConcurrentWorkers,
      activeLeaseCount: repo.countActiveLeases(),
    };
  }

  /**
   * 「立即执行一次」（T4.12）：人工越过时间窗，把某工人的 deferred 请求放回队列。
   * 只改 deferred；queued 请求本来就会被派工。事务提交后再唤醒长轮询。
   */
  releaseDeferredForWorker(slug: string, workerId: string, actor = 'owner'): { released: number } {
    const project = this.writableProject(slug);
    const store = this.deps.projects.projectStore(project);
    const repo = createDispatchRepository(store.db, project.id);
    const worker = createWorkerRepository(store.db, project.id).find(workerId);
    if (!worker) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    const released = withTransaction(store.db, () => {
      const due = repo.releaseDeferredForWorker(workerId, encodeDeferReason({ code: 'admin_release' }));
      for (const request of due) {
        store.appendEvent('admin/dispatch_released', {
          requestId: request.id,
          workerId,
          actor,
        });
      }
      return due;
    });
    this.touch(slug);
    if (released.length > 0) {
      this.notify();
      this.deps.logger.info('deferred requests released manually', {
        project: slug,
        workerId,
        count: released.length,
        actor,
      });
    }
    return { released: released.length };
  }

  /** 唤醒所有 claim 长轮询（供其它域在事务提交后调用）。 */
  wakeWaiters(): void {
    this.notify();
  }

  /**
   * `POST /dispatch/claim`：长轮询（≤25s）。
   * 返回 undefined 表示超时/无活 → HTTP 204。
   */
  async claim(slug: string, raw: unknown, signal?: AbortSignal): Promise<DispatchClaimOutcome | undefined> {
    const project = this.deps.projects.get(slug);
    if (project.archivedAt !== null) throw DomainError.archived(`项目已归档，不能派工: ${slug}`, { slug });
    const input: DispatchClaimInput = parse(DispatchClaimSchema, raw);
    const store = this.deps.projects.projectStore(project);
    this.touch(slug);

    if (input.availableSlots === 0) return undefined;
    const waitMs = Math.min(input.waitMs ?? this.options.longPollMaxMs, this.options.longPollMaxMs);
    const deadline = this.options.now() + waitMs;

    for (;;) {
      this.assertOpen(signal);
      const claimed = this.tryClaim(project, store, input);
      if (claimed) return claimed;
      const now = this.options.now();
      if (now >= deadline) return undefined;
      const delay = Math.min(deadline - now, this.nextWaitMs(store, project, input.workerId));
      await this.waitForWake(Math.max(1, Math.min(delay, 1_000)), signal);
    }
  }

  /** `POST /dispatch/{leaseId}/settle`：done/failed 终结；retry 回队列或进 dead。 */
  settle(slug: string, leaseId: string, raw: unknown): DispatchSettleResponse {
    const project = this.deps.projects.get(slug);
    if (project.archivedAt !== null) throw DomainError.archived(`项目已归档，不能结算: ${slug}`, { slug });
    const input: DispatchSettleInput = parse(DispatchSettleSchema, raw);
    const store = this.deps.projects.projectStore(project);
    const repo = createDispatchRepository(store.db, project.id);
    const lease = repo.findLease(leaseId);
    if (!lease) throw DomainError.notFound(`租约不存在: ${leaseId}`, { leaseId });
    this.touch(slug);

    if (lease.status !== 'active') {
      return {
        accepted: false,
        reason: lease.status === 'expired' ? 'lease_expired' : 'lease_settled',
        lease,
        requests: lease.requestIds
          .map((id) => repo.findRequest(id))
          .filter((request): request is WorkRequest => request !== undefined),
      };
    }

    const now = this.nowIso();
    const result = withTransaction(store.db, () => {
      let requests: WorkRequest[];
      if (input.outcome === 'done') {
        requests = repo.finishLeasedRequests(lease, 'done', now);
      } else if (input.outcome === 'failed') {
        requests = repo.finishLeasedRequests(lease, 'failed', now);
      } else {
        const nextAttemptAt = new Date(this.options.now() + (input.retryAfterMs ?? 0)).toISOString();
        // 超时与普通失败分开计数：turn 超时往往已经做了大半工作，用 3 次预算判死会静默丢活。
        const timedOut = input.reason === 'timeout';
        requests = repo.retryLeasedRequests(
          lease,
          now,
          nextAttemptAt,
          timedOut ? this.options.maxTimeoutAttempts : this.options.maxAttempts,
          timedOut ? 'max_timeout_attempts' : 'max_attempts',
        );
      }
      repo.updateLeaseStatus(lease.id, 'settled');
      store.appendEvent('dispatch/lease_settled', {
        leaseId: lease.id,
        workerId: lease.workerId,
        outcome: input.outcome,
        requestIds: lease.requestIds,
        retryReason: input.reason ?? null,
        error: input.error ?? null,
      });
      for (const request of requests) {
        store.appendEvent(`work/${request.status}`, {
          requestId: request.id,
          leaseId: lease.id,
          attempts: request.attempts,
          settledAt: request.settledAt,
        });
      }
      return requests;
    });

    this.notify();
    this.notifyDead(project, store, result);
    this.deps.logger.info('lease settled', {
      project: slug,
      leaseId: lease.id,
      outcome: input.outcome,
      requests: result.map((request) => request.status),
    });
    return {
      accepted: true,
      reason: null,
      lease: { ...lease, status: 'settled' },
      requests: result,
    };
  }

  /**
   * dead 不再静默（P0-1/P0-3 的事故复盘）：频道来源的请求判死后，在来源频道写一条系统消息。
   *
   * 为什么放在服务端：只有服务知道"重试到上限"这件事，插件已经 settle 完退出；
   * 不写这条消息，失败只会留在 `work_request.status` 里，人不去查就永远不知道。
   */
  private notifyDead(project: Project, store: ProjectStore, requests: WorkRequest[]): void {
    const dead = requests.filter((request) => request.status === 'dead');
    if (dead.length === 0) return;
    try {
      const repo = createChannelRepository(store.db, project.id);
      for (const request of dead) {
        const payload = request.payload;
        const channelId =
          payload !== null && typeof payload === 'object' && typeof (payload as Record<string, unknown>).channelId === 'string'
            ? ((payload as Record<string, unknown>).channelId as string)
            : undefined;
        if (channelId === undefined) continue;
        const channel = repo.findChannel(channelId);
        if (!channel || channel.status !== 'active') continue;
        if (channel.msgCount + 1 > channel.msgLimit) continue;
        const now = this.nowIso();
        const seq = repo.allocateSeq(channel.id);
        repo.insertMessage({
          id: randomUUID(),
          channelId: channel.id,
          seq,
          sender: SYSTEM_SENDER,
          kind: 'system',
          body:
            `⚠️ 任务 ${request.id} 重试 ${request.attempts} 次后停止（原因：${request.deferReason ?? 'unknown'}）。` +
            `这条任务需要人工介入：拆小、改派，或在频道里说明后重新 @ 工人。`,
          mentions: [],
          refs: [],
          createdAt: now,
        });
        repo.incrementMsgCount(channel.id, 1);
        store.appendEvent('channel.dead_notice', {
          channelId: channel.id,
          requestId: request.id,
          attempts: request.attempts,
          reason: request.deferReason ?? null,
        });
      }
    } catch (error) {
      this.deps.logger.warn('dispatch dead notice failed', {
        project: project.slug,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * `POST /dispatch/{leaseId}/heartbeat`（T3.0）：长 turn 续期，避免 TTL 回收后重复派工。
   * 已结算/已过期/已过 TTL 的租约不续期、不复活；插件收到 `accepted=false` 应取消当前 turn。
   */
  heartbeat(slug: string, leaseId: string): DispatchHeartbeatResponse {
    const project = this.deps.projects.get(slug);
    if (project.archivedAt !== null) throw DomainError.archived(`项目已归档，不能续期: ${slug}`, { slug });
    const store = this.deps.projects.projectStore(project);
    const repo = createDispatchRepository(store.db, project.id);
    const lease = repo.findLease(leaseId);
    if (!lease) throw DomainError.notFound(`租约不存在: ${leaseId}`, { leaseId });
    this.touch(slug);

    const nowMs = this.options.now();
    if (lease.status !== 'active') {
      return {
        accepted: false,
        reason: lease.status === 'expired' ? 'lease_expired' : 'lease_settled',
        lease,
      };
    }
    if (Date.parse(lease.expiresAt) <= nowMs) {
      // TTL 已过：交给 tick 回收，不在这里复活（否则可能和重派工重叠）。
      return { accepted: false, reason: 'lease_expired', lease };
    }

    const heartbeatAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + this.options.leaseTtlMs).toISOString();
    withTransaction(store.db, () => {
      repo.heartbeatLease(lease.id, heartbeatAt, expiresAt);
    });
    const updated = repo.findLease(lease.id);
    return { accepted: true, reason: null, lease: updated ?? { ...lease, heartbeatAt, expiresAt } };
  }

  private tryClaim(project: Project, store: ProjectStore, input: DispatchClaimInput): DispatchClaimOutcome | undefined {
    const repo = createDispatchRepository(store.db, project.id);
    const nowMs = this.options.now();
    const now = new Date(nowMs).toISOString();
    const effectiveMax = Math.min(project.maxConcurrentWorkers, input.availableSlots ?? project.maxConcurrentWorkers);

    return withTransaction(store.db, () => {
      const worker = createWorkerRepository(store.db, project.id).find(input.workerId);
      if (!worker) throw DomainError.notFound(`工人不存在: ${input.workerId}`, { workerId: input.workerId });
      const eligible = repo.listEligible(input.workerId, now, this.options.maxMergeRequests);
      if (eligible.length === 0) return undefined;
      // 闸门骨架（D12）：按序求值；任一不过就留在队列，等 tick/notify 再试。
      const gateContext: DispatchGateContext = {
        project,
        worker,
        repo,
        effectiveMax,
        eligible,
        ...(this.deps.budget === undefined ? {} : { budget: this.deps.budget }),
        ...(this.deps.workWindow === undefined ? {} : { workWindow: this.deps.workWindow }),
      };
      let allowed = eligible;
      for (const gate of this.options.gates) {
        const result = verdict(gate.passes(gateContext));
        if (!result.passes) {
          this.defer(store, repo, eligible, gate.name, result);
          return undefined;
        }
        if (result.allowPriorities !== undefined || result.allowRequestIds !== undefined) {
          const allowedPriorities = result.allowPriorities;
          const allowedIds = result.allowRequestIds;
          const isAllowed = (request: WorkRequest): boolean => {
            const priorityOk = allowedPriorities === undefined || allowedPriorities.includes(request.priority);
            const idOk = allowedIds === undefined || allowedIds.includes(request.id);
            return priorityOk && idOk;
          };
          const filtered = allowed.filter(isAllowed);
          const blocked = allowed.filter((request) => !isAllowed(request));
          if (blocked.length > 0) this.defer(store, repo, blocked, gate.name, { ...result, passes: false });
          allowed = filtered;
        }
      }
      if (allowed.length === 0) return undefined;

      const lease: DispatchLease = {
        id: randomUUID(),
        projectId: project.id,
        workerId: input.workerId,
        requestIds: allowed.map((request) => request.id),
        acquiredAt: now,
        heartbeatAt: now,
        expiresAt: new Date(nowMs + this.options.leaseTtlMs).toISOString(),
        status: 'active',
      };
      repo.insertLease(lease);
      const changed = repo.markLeased(lease.requestIds);
      if (changed !== lease.requestIds.length) {
        throw new Error(`派工竞争：期望锁住 ${lease.requestIds.length} 条，实际 ${changed} 条`);
      }
      store.appendEvent('dispatch/lease_acquired', {
        leaseId: lease.id,
        workerId: lease.workerId,
        requestIds: lease.requestIds,
        expiresAt: lease.expiresAt,
      });
      for (const request of allowed) {
        store.appendEvent('work/leased', { requestId: request.id, leaseId: lease.id, attempts: request.attempts + 1 });
      }
      return {
        lease,
        requests: allowed.map((request) => ({ ...request, status: 'leased' as const, attempts: request.attempts + 1 })),
      };
    });
  }

  /**
   * 闸门拒绝：把「为什么没派工 / 下次何时放行」回填到排队请求（T4.10/R11）。
   * 只有状态或原因真的变化才写事件，避免插件每秒长轮询刷出事件噪声。
   */
  private defer(
    store: ProjectStore,
    repo: DispatchRepository,
    requests: readonly WorkRequest[],
    gateName: string,
    result: DispatchGateResult,
  ): void {
    if (requests.length === 0) return;
    const reason = encodeDeferReason({
      code: result.reason ?? gateName,
      ...(result.nextAt === undefined ? {} : { nextAt: result.nextAt }),
    });
    const status = result.nextAt === undefined ? 'queued' : 'deferred';
    const changing = requests.filter((request) => request.status !== status || request.deferReason !== reason);
    if (changing.length === 0) return;
    repo.deferRequests(
      changing.map((request) => request.id),
      reason,
      status,
      result.nextAt ?? null,
    );
    if (status === 'deferred') {
      for (const request of changing) {
        store.appendEvent('work/deferred', {
          requestId: request.id,
          workerId: request.workerId,
          gate: gateName,
          reason: result.reason ?? gateName,
          nextAt: result.nextAt ?? null,
        });
      }
    }
  }

  /** 到点的 deferred 放回队列并唤醒长轮询（验收 6：不重复唤醒）。 */
  private releaseDueDeferred(project: Project, store: ProjectStore, now: string): void {
    const repo = createDispatchRepository(store.db, project.id);
    const released = withTransaction(store.db, () => {
      const due = repo.releaseDueDeferred(now);
      for (const request of due) {
        store.appendEvent('work/deferred_released', {
          requestId: request.id,
          workerId: request.workerId,
        });
      }
      return due;
    });
    if (released.length === 0) return;
    this.notify();
    this.deps.logger.info('deferred requests released', { project: project.slug, count: released.length });
  }

  private expireProject(project: Project, store: ProjectStore, now: string): void {
    const repo = createDispatchRepository(store.db, project.id);
    const expired = repo.listExpiredLeases(now);
    if (expired.length === 0) return;
    for (const lease of expired) {
      withTransaction(store.db, () => {
        repo.updateLeaseStatus(lease.id, 'expired');
        const requests = repo.requeueLeasedRequests(lease, now, this.options.maxAttempts);
        store.appendEvent('dispatch/lease_expired', {
          leaseId: lease.id,
          workerId: lease.workerId,
          requestIds: lease.requestIds,
        });
        for (const request of requests) {
          store.appendEvent(request.status === 'dead' ? 'work/dead' : 'work/requeued', {
            requestId: request.id,
            leaseId: lease.id,
            attempts: request.attempts,
          });
        }
      });
    }
    this.notify();
    this.deps.logger.info('leases expired', { project: project.slug, count: expired.length });
  }

  /** 长轮询下一次醒来的延迟：合并窗内的请求按 next_attempt_at 定时。 */
  private nextWaitMs(store: ProjectStore, project: Project, workerId: string): number {
    const repo = createDispatchRepository(store.db, project.id);
    const earliest = repo.earliestReadyAt(workerId);
    if (!earliest) return 500;
    const readyAt = Date.parse(earliest);
    if (Number.isNaN(readyAt)) return 500;
    return Math.max(1, readyAt - this.options.now());
  }

  private waitForWake(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.delete(finish);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.waiters.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  private assertOpen(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new DomainError(ERROR_CODES.SHUTTING_DOWN, '服务正在退出', 503);
    }
  }

  private touch(slug: string): void {
    this.touched.add(slug);
  }

  private nowIso(): string {
    return new Date(this.options.now()).toISOString();
  }

  private writableProject(slug: string): Project {
    const project = this.deps.projects.get(slug);
    if (project.archivedAt !== null) throw DomainError.archived(`项目已归档，不能写入请求: ${slug}`, { slug });
    return project;
  }
}

function parse<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown } },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = (result.error as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues ?? [];
  throw DomainError.validation(
    '请求参数校验失败',
    issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}
