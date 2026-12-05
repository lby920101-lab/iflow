import {
  AdminActionSchema,
  AdminRestartSchema,
  decodeDeferReason,
  type AdminActionResult,
  type AdminAuditEntry,
  type AdminWorkerView,
  type DispatchCommand,
  type Project,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { WorkerService } from './workers.js';
import type { UsageService } from './usage.js';
import type { BudgetService } from './budget.js';
import type { DispatchService } from './dispatch.js';
import type { CommandService } from './commands.js';
import { DomainError } from './errors.js';
import { createAccountRepository } from '../store/account.js';
import { createWorkerRepository } from '../store/worker.js';
import { withTransaction } from '../store/transaction.js';
import { startOfLocalDay } from './usage.js';

export interface AdminServiceOptions {
  projects: ProjectService;
  workers: WorkerService;
  usage: UsageService;
  budget: BudgetService;
  dispatch: DispatchService;
  commands: CommandService;
  logger: Logger;
  now?: () => number;
}

/** 审计筛选（T6.5 扩展）：类型（可用 `*` 前缀）/时间范围/条数。 */
export interface AdminAuditQuery {
  limit?: number;
  type?: string;
  since?: string;
  until?: string;
}

/**
 * 后台工人管理（T4.5）。
 *
 * 「中止」= 指令通道 interrupt + 工人置 `paused`：既停当前 turn，也挡住新派工。
 * 「重启」= 运行中先经指令通道中断（不动状态，避免旧 turn 未结束就被重派工）；
 * 暂停/待人工/等待/空闲的工人直接回 `idle`，由闸门决定能否继续派工
 * （预算仍超时会被 budget 闸门挡住，必须先调额）。
 *
 * 不新增第二条「停 turn」的路径：所有停止都走 P3 的 `dispatch_command`。
 */
export class AdminService {
  private readonly now: () => number;

  constructor(private readonly options: AdminServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** `GET /admin/workers`：状态、今日/累计花费、剩余、最近活动、队列摘要。 */
  list(slug: string): AdminWorkerView[] {
    const project = this.project(slug);
    const store = this.options.projects.projectStore(project);
    const workers = createWorkerRepository(store.db, project.id).list();
    const accounts = createAccountRepository(store.db, project.id);
    const dispatch = this.options.dispatch.queue(slug);
    const todayStart = new Date(startOfLocalDay(this.now(), project.timezone)).toISOString();
    return workers.map((worker) => {
      const budget = this.options.budget.view(slug, worker.id);
      const today = this.options.usage.costSince(slug, worker.id, todayStart);
      const total = this.options.usage.totalForWorker(slug, worker.id);
      const requests = dispatch.requests.filter((request) => request.workerId === worker.id);
      const deferred = requests.filter((request) => request.status === 'deferred');
      const withReason = requests.find((request) => request.deferReason !== null);
      const nextDeferred = deferred
        .map((request) => decodeDeferReason(request.deferReason)?.nextAt)
        .filter((value): value is string => value !== undefined)
        .sort()[0];
      const sessions = createWorkerRepository(store.db, project.id).listSessions(worker.id);
      const activeSession = sessions.find((session) => session.endedAt === null);
      return {
        workerId: worker.id,
        name: worker.name,
        kind: worker.kind,
        status: worker.status,
        attentionReason: worker.attentionReason,
        waitReason: worker.waitReason,
        model: worker.model,
        accountId: worker.accountId,
        accountName: worker.accountId === null ? null : (accounts.find(worker.accountId)?.name ?? null),
        todayCostCents: today.costCents,
        totalCostCents: total.costCents,
        remainingCents: budget.remainingCents,
        budgetTotalCents: budget.totalCents,
        budgetPeriod: budget.period,
        lastActivityAt: worker.lastActivityAt,
        activeSessionId: activeSession?.sessionId ?? null,
        queuedRequests: requests.filter((request) => request.status === 'queued').length,
        deferredRequests: deferred.length,
        nextDeferredAt: nextDeferred ?? null,
        deferReason: withReason?.deferReason ?? null,
      } satisfies AdminWorkerView;
    });
  }

  /** `POST /admin/workers/{id}/interrupt`：运行中/排队中都正确。 */
  interrupt(slug: string, workerId: string, raw: unknown): AdminActionResult {
    const project = this.writableProject(slug);
    const input = parse(AdminActionSchema, raw);
    const actor = input.actor ?? 'owner';
    const reason = input.reason ?? 'admin_interrupt';
    const worker = this.options.workers.get(slug, workerId);

    let updated = worker;
    if (worker.status !== 'paused') {
      updated = this.options.workers.systemSetStatus(slug, workerId, {
        status: 'paused',
        reason: 'admin_interrupt',
        actor,
      });
    }
    let command: DispatchCommand | undefined;
    if (worker.status === 'running' || worker.status === 'idle' || worker.status === 'waiting') {
      command = this.enqueueInterrupt(slug, workerId, reason);
    }
    const store = this.options.projects.projectStore(project);
    withTransaction(store.db, () => {
      store.appendEvent('admin/worker_interrupted', {
        workerId,
        actor,
        reason,
        from: worker.status,
        to: updated.status,
        commandId: command?.id ?? null,
      });
    });
    this.options.logger.info('admin worker interrupted', { project: slug, workerId, actor, from: worker.status });
    return { ok: true, worker: updated, ...(command === undefined ? {} : { commandId: command.id }) };
  }

  /** `POST /admin/workers/{id}/restart`：恢复派工能力（预算仍超时需先调额）。 */
  restart(slug: string, workerId: string, raw: unknown): AdminActionResult {
    const project = this.writableProject(slug);
    const input = parse(AdminRestartSchema, raw);
    const actor = input.actor ?? 'owner';
    const worker = this.options.workers.get(slug, workerId);
    const store = this.options.projects.projectStore(project);

    if (worker.status === 'running') {
      // 运行中：只发中断，状态交给插件收尾后的 idle 上报（避免旧 turn 未结束就重派工）。
      const command = this.enqueueInterrupt(slug, workerId, input.reason ?? 'admin_restart');
      withTransaction(store.db, () => {
        store.appendEvent('admin/worker_restarted', {
          workerId,
          actor,
          mode: input.mode ?? 'soft',
          from: worker.status,
          to: worker.status,
          commandId: command.id,
        });
      });
      this.options.dispatch.wakeWaiters();
      return { ok: true, worker, commandId: command.id };
    }

    const updated = this.options.workers.systemSetStatus(slug, workerId, {
      status: 'idle',
      reason: 'admin_restart',
      actor,
    });
    withTransaction(store.db, () => {
      store.appendEvent('admin/worker_restarted', {
        workerId,
        actor,
        mode: input.mode ?? 'soft',
        from: worker.status,
        to: updated.status,
        commandId: null,
      });
    });
    this.options.dispatch.wakeWaiters();
    this.options.logger.info('admin worker restarted', { project: slug, workerId, actor, from: worker.status });
    return { ok: true, worker: updated };
  }

  /** `POST /admin/workers/{id}/dispatch-now`：放行该工人的 deferred 请求。 */
  dispatchNow(slug: string, workerId: string, raw: unknown): AdminActionResult {
    const input = parse(AdminActionSchema, raw);
    const result = this.options.dispatch.releaseDeferredForWorker(slug, workerId, input.actor ?? 'owner');
    return { ok: true, released: result.released };
  }

  /** `GET /admin/audit`：管理/预算/对外 API 审计流水（最新在前），支持筛选。 */
  audit(slug: string, query: number | AdminAuditQuery = {}): AdminAuditEntry[] {
    const project = this.project(slug);
    const store = this.options.projects.projectStore(project);
    const options: AdminAuditQuery = typeof query === 'number' ? { limit: query } : query;
    const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 100)), 500);
    const type = options.type?.trim();
    if (type !== undefined && type.length > 0 && !/^[a-zA-Z0-9/_-]{1,120}\*?$/u.test(type)) {
      throw DomainError.badRequest('type 只允许字母数字与 /_-，可用 * 结尾做前缀匹配', { type });
    }
    for (const [name, value] of [
      ['since', options.since],
      ['until', options.until],
    ] as const) {
      if (value !== undefined && Number.isNaN(Date.parse(value))) {
        throw DomainError.badRequest(`${name} 必须是 ISO-8601 时间`, { [name]: value });
      }
    }
    if (options.since !== undefined && options.until !== undefined && options.since > options.until) {
      throw DomainError.badRequest('since 不能晚于 until', { since: options.since, until: options.until });
    }
    return store.listAudit({
      limit,
      ...(type === undefined || type.length === 0 ? {} : { type }),
      ...(options.since === undefined ? {} : { since: options.since }),
      ...(options.until === undefined ? {} : { until: options.until }),
    });
  }

  private enqueueInterrupt(slug: string, workerId: string, reason: string): DispatchCommand {
    const command = this.options.commands.enqueue(slug, { workerId, kind: 'interrupt', reason });
    this.options.commands.wake();
    return command;
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能进行后台操作: ${slug}`, { slug });
    }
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
