import type { DatabaseSync } from 'node:sqlite';
import type { BudgetPeriod, BudgetPatchInput } from '@iflow/shared';

export interface WorkerBudgetRow {
  workerId: string;
  currency: string;
  totalCents: number | null;
  perTaskCents: number | null;
  period: BudgetPeriod;
  warnRatioBp: number;
  warnedAt: string | null;
  updatedAt: string;
}

interface BudgetDbRow {
  worker_id: string;
  currency: string;
  total_cents: number | null;
  per_task_cents: number | null;
  period: string;
  warn_ratio_bp: number;
  warned_at: string | null;
  updated_at: string;
}

function toBudget(row: BudgetDbRow): WorkerBudgetRow {
  return {
    workerId: row.worker_id,
    currency: row.currency,
    totalCents: row.total_cents,
    perTaskCents: row.per_task_cents,
    period: row.period as BudgetPeriod,
    warnRatioBp: row.warn_ratio_bp,
    warnedAt: row.warned_at,
    updatedAt: row.updated_at,
  };
}

const DEFAULT_BUDGET: Omit<WorkerBudgetRow, 'workerId' | 'updatedAt'> = {
  currency: 'CNY',
  totalCents: null,
  perTaskCents: null,
  period: 'total',
  warnRatioBp: 8_000,
  warnedAt: null,
};

export interface BudgetRepository {
  /** 没有配置行时返回缺省值（不改库），避免建工人时多写一行。 */
  find(workerId: string): WorkerBudgetRow | undefined;
  upsert(workerId: string, patch: BudgetPatchInput, now: string): WorkerBudgetRow;
  markWarned(workerId: string, at: string): void;
  resetWarned(workerId: string, at: string): void;
}

export function createBudgetRepository(db: DatabaseSync, projectId: string): BudgetRepository {
  const select = (workerId: string): WorkerBudgetRow | undefined => {
    const row = db
      .prepare(`SELECT * FROM worker_budget WHERE project_id = ? AND worker_id = ?`)
      .get(projectId, workerId) as unknown as BudgetDbRow | undefined;
    return row ? toBudget(row) : undefined;
  };

  return {
    find: select,
    upsert: (workerId, patch, now) => {
      const current = select(workerId);
      const base: WorkerBudgetRow =
        current ?? {
          workerId,
          updatedAt: now,
          ...DEFAULT_BUDGET,
        };
      const next: WorkerBudgetRow = {
        ...base,
        ...(patch.totalCents === undefined ? {} : { totalCents: patch.totalCents }),
        ...(patch.perTaskCents === undefined ? {} : { perTaskCents: patch.perTaskCents }),
        ...(patch.period === undefined ? {} : { period: patch.period }),
        ...(patch.warnRatioBp === undefined ? {} : { warnRatioBp: patch.warnRatioBp }),
        // 预算一变就重新允许一次软阈值提示。
        warnedAt: null,
        updatedAt: now,
      };
      db.prepare(
        `INSERT INTO worker_budget
           (worker_id, project_id, currency, total_cents, per_task_cents, period, warn_ratio_bp, warned_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(worker_id) DO UPDATE SET
           currency = excluded.currency,
           total_cents = excluded.total_cents,
           per_task_cents = excluded.per_task_cents,
           period = excluded.period,
           warn_ratio_bp = excluded.warn_ratio_bp,
           warned_at = excluded.warned_at,
           updated_at = excluded.updated_at`,
      ).run(
        workerId,
        projectId,
        next.currency,
        next.totalCents,
        next.perTaskCents,
        next.period,
        next.warnRatioBp,
        next.warnedAt,
        next.updatedAt,
      );
      const created = select(workerId);
      if (!created) throw new Error(`worker_budget ${workerId} 写入后读不到`);
      return created;
    },
    markWarned: (workerId, at) => {
      db.prepare(`UPDATE worker_budget SET warned_at = ? WHERE project_id = ? AND worker_id = ?`).run(
        at,
        projectId,
        workerId,
      );
    },
    resetWarned: (workerId, at) => {
      db.prepare(`UPDATE worker_budget SET warned_at = NULL, updated_at = ? WHERE project_id = ? AND worker_id = ?`).run(
        at,
        projectId,
        workerId,
      );
    },
  };
}

/** 缺省预算（只读；不落库）——与 upsert 的缺省值一致。 */
export function defaultBudget(workerId: string, now: string): WorkerBudgetRow {
  return { workerId, updatedAt: now, ...DEFAULT_BUDGET };
}
