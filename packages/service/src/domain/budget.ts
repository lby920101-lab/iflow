import {
  BudgetPatchSchema,
  microsToCents,
  type BudgetPatchInput,
  type Project,
  type WorkerBudget,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { WorkerService } from './workers.js';
import type { DispatchGateResult } from './dispatch.js';
import { DomainError } from './errors.js';
import { createBudgetRepository, defaultBudget } from '../store/budget.js';
import { createDispatchRepository } from '../store/dispatch.js';
import { createUsageRepository } from '../store/usage.js';
import { createWorkerRepository } from '../store/worker.js';
import { withTransaction } from '../store/transaction.js';
import { startOfBudgetPeriod } from './usage.js';

export interface BudgetServiceOptions {
  projects: ProjectService;
  workers: WorkerService;
  logger: Logger;
  now?: () => number;
}

/** 硬阈值动作需要写指令通道；用端口避免 domain 互相 import。 */
export interface BudgetInterruptPort {
  interrupt(slug: string, workerId: string, reason: string): void;
}

interface BudgetState {
  budget: ReturnType<typeof defaultBudget>;
  spentMicros: number;
  periodSpentMicros: number;
  taskSpentMicros: number;
  /** 计入上限的花费（period=total 用累计，否则用周期）。 */
  limitSpentMicros: number;
  limitMicros: number | null;
  perTaskMicros: number | null;
  exhausted: boolean;
  taskExhausted: boolean;
  ratioBp: number | null;
  periodStartedAt: string | null;
}

/**
 * 预算域（T4.3/T4.4）：软/硬阈值、周期口径、硬中止编排。
 *
 * 口径（写进 ADR）：
 * - `totalCents` 是**当前周期**的上限：`period=total` 时就是累计总额；
 *   改成 day/week/month 后按项目时区滚动（同一列，两种语义由 period 决定）。
 * - `perTaskCents` 用「最近一次租约 acquired_at 之后的 usage」近似一次任务。
 * - 硬阈值只对 `running/idle/waiting` 生效；`paused` 是人工状态，不自动改。
 */
export class BudgetService {
  private readonly now: () => number;
  private interruptPort: BudgetInterruptPort | undefined;

  constructor(private readonly options: BudgetServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** 服务装配时注入指令通道（避免 domain → domain 的构造环）。 */
  setInterruptPort(port: BudgetInterruptPort): void {
    this.interruptPort = port;
  }

  /** `GET /workers/{id}/budget`。 */
  view(slug: string, workerId: string): WorkerBudget {
    const project = this.project(slug);
    const state = this.state(project, workerId);
    const limitCents = state.budget.totalCents;
    return {
      workerId,
      currency: 'CNY',
      totalCents: state.budget.totalCents,
      perTaskCents: state.budget.perTaskCents,
      period: state.budget.period,
      warnRatioBp: state.budget.warnRatioBp,
      spentMicros: state.spentMicros,
      spentCents: microsToCents(state.spentMicros),
      periodSpentMicros: state.periodSpentMicros,
      periodSpentCents: microsToCents(state.periodSpentMicros),
      remainingCents:
        limitCents === null
          ? null
          : Math.max(0, limitCents - microsToCents(state.limitSpentMicros)),
      periodStartedAt: state.periodStartedAt,
      updatedAt: state.budget.updatedAt,
    };
  }

  /** `PATCH /workers/{id}/budget`：调额（带审计）。 */
  update(slug: string, workerId: string, raw: unknown, operator = 'owner'): WorkerBudget {
    const project = this.writableProject(slug);
    const store = this.options.projects.projectStore(project);
    const workers = createWorkerRepository(store.db, project.id);
    if (!workers.find(workerId)) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    const patch: BudgetPatchInput = parse(BudgetPatchSchema, raw);
    const repo = createBudgetRepository(store.db, project.id);
    const before = repo.find(workerId);
    const now = new Date(this.now()).toISOString();
    withTransaction(store.db, () => {
      const after = repo.upsert(workerId, patch, now);
      store.appendEvent('admin/budget_updated', {
        workerId,
        operator,
        before: before ?? null,
        after: {
          totalCents: after.totalCents,
          perTaskCents: after.perTaskCents,
          period: after.period,
          warnRatioBp: after.warnRatioBp,
        },
        fields: Object.keys(patch),
      });
    });
    this.options.logger.info('worker budget updated', { project: slug, workerId, operator, fields: Object.keys(patch) });
    return this.view(slug, workerId);
  }

  /** 调度闸门：预算余额（硬阈值）。 */
  check(slug: string, workerId: string): DispatchGateResult {
    const project = this.options.projects.get(slug);
    const state = this.state(project, workerId);
    if (state.exhausted) return { passes: false, reason: 'budget_exhausted' };
    if (state.taskExhausted) return { passes: false, reason: 'budget_per_task_exhausted' };
    return { passes: true };
  }

  /**
   * usage 入账后判定（T4.3）：
   * 1. 软阈值：跨过 warn_ratio 时写一条 `budget/warn`（每个预算周期一次）；
   * 2. 硬阈值：置 `attention(budget_exhausted)` 并经指令通道中止当前 turn。
   * 幂等：已是 attention(budget_exhausted) 时不再重复发指令/写事件。
   */
  afterUsage(slug: string, workerId: string): void {
    const project = this.options.projects.get(slug);
    const state = this.state(project, workerId);
    const budget = state.budget;

    if (state.exhausted || state.taskExhausted) {
      this.hardStop(slug, project, workerId, state);
      return;
    }
    if (budget.totalCents === null || state.ratioBp === null) return;
    if (state.ratioBp < budget.warnRatioBp || budget.warnedAt !== null) return;
    const store = this.options.projects.projectStore(project);
    const repo = createBudgetRepository(store.db, project.id);
    const now = new Date(this.now()).toISOString();
    withTransaction(store.db, () => {
      repo.markWarned(workerId, now);
      store.appendEvent('budget/warn', {
        workerId,
        spentCents: microsToCents(state.limitSpentMicros),
        totalCents: budget.totalCents,
        warnRatioBp: budget.warnRatioBp,
        period: budget.period,
      });
    });
    this.options.logger.warn('worker budget warn threshold crossed', {
      project: slug,
      workerId,
      spentCents: microsToCents(state.limitSpentMicros),
      totalCents: budget.totalCents,
      warnRatioBp: budget.warnRatioBp,
    });
  }

  private hardStop(slug: string, project: Project, workerId: string, state: BudgetState): void {
    const store = this.options.projects.projectStore(project);
    const worker = createWorkerRepository(store.db, project.id).find(workerId);
    if (!worker) return;
    const limitLabel = state.taskExhausted ? 'per_task' : 'total';
    const limitCents = state.taskExhausted ? state.budget.perTaskCents : state.budget.totalCents;
    const reachedCents = microsToCents(state.taskExhausted ? state.taskSpentMicros : state.limitSpentMicros);
    const alreadyStopped =
      worker.status === 'attention' && worker.attentionReason === 'budget_exhausted';
    if (alreadyStopped) return;

    if (worker.status === 'paused') {
      // 人工暂停优先；只记录一次事件，不发指令（没有运行中的 turn 也该由人处理）。
      withTransaction(store.db, () => {
        store.appendEvent('budget/hard_limit', {
          workerId,
          limit: limitLabel,
          limitCents,
          spentCents: reachedCents,
          action: 'paused_skip',
        });
      });
      return;
    }

    const updated = this.options.workers.systemSetStatus(slug, workerId, {
      status: 'attention',
      attentionReason: 'budget_exhausted',
      reason: state.taskExhausted ? 'budget_per_task_exhausted' : 'budget_exhausted',
      actor: 'system',
    });
    withTransaction(store.db, () => {
      store.appendEvent('budget/hard_limit', {
        workerId,
        limit: limitLabel,
        limitCents,
        spentCents: reachedCents,
        action: 'attention_and_interrupt',
        statusVersion: updated.statusVersion,
      });
    });
    this.interruptPort?.interrupt(slug, workerId, 'budget_exhausted');
    this.options.logger.warn('worker budget hard limit reached', {
      project: slug,
      workerId,
      limit: limitLabel,
      limitCents,
      spentCents: reachedCents,
    });
  }

  private state(project: Project, workerId: string): BudgetState {
    const store = this.options.projects.projectStore(project);
    if (!createWorkerRepository(store.db, project.id).find(workerId)) {
      throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    }
    const nowMs = this.now();
    const budget = createBudgetRepository(store.db, project.id).find(workerId) ?? defaultBudget(workerId, new Date(nowMs).toISOString());
    const usage = createUsageRepository(store.db, project.id);
    const spentMicros = usage.sumCostMicros(workerId);
    const periodStartMs = startOfBudgetPeriod(budget.period, nowMs, project.timezone);
    const periodStartedAt = periodStartMs === null ? null : new Date(periodStartMs).toISOString();
    const periodSpentMicros = periodStartedAt === null ? spentMicros : usage.sumCostMicrosSince(workerId, periodStartedAt);
    const limitSpentMicros = budget.period === 'total' ? spentMicros : periodSpentMicros;
    const limitMicros = budget.totalCents === null ? null : budget.totalCents * 1_000_000;
    const perTaskMicros = budget.perTaskCents === null ? null : budget.perTaskCents * 1_000_000;

    const lease = createDispatchRepository(store.db, project.id).lastLease(workerId);
    const taskSpentMicros =
      lease === undefined
        ? 0
        : usage.listByRange(lease.acquiredAt, new Date(nowMs + 1).toISOString(), workerId)
            .reduce((sum, record) => sum + record.costMicros, 0);

    return {
      budget,
      spentMicros,
      periodSpentMicros,
      taskSpentMicros,
      limitSpentMicros,
      limitMicros,
      perTaskMicros,
      exhausted: limitMicros !== null && limitSpentMicros >= limitMicros,
      taskExhausted: perTaskMicros !== null && taskSpentMicros >= perTaskMicros,
      ratioBp: limitMicros === null || limitMicros === 0 ? null : Math.floor((limitSpentMicros * 10_000) / limitMicros),
      periodStartedAt,
    };
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改预算: ${slug}`, { slug });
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
