import type { DatabaseSync } from 'node:sqlite';
import type {
  PriceWindow,
  PriceWindowCreateInput,
  Schedule,
  WorkWindow,
  WorkWindowCreateInput,
} from '@iflow/shared';

interface ScheduleRow {
  id: string;
  project_id: string;
  worker_id: string;
  kind: string;
  expr: string;
  tz: string;
  catchup: string;
  payload_json: string;
  enabled: number;
  next_run_at: string | null;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
}

interface WorkWindowRow {
  id: string;
  project_id: string;
  weekdays_json: string;
  start_min: number;
  end_min: number;
  tz: string;
  enforce: string;
  enabled: number;
  created_at: string;
}

interface PriceWindowRow {
  id: string;
  project_id: string;
  model: string | null;
  weekdays_json: string;
  start_min: number;
  end_min: number;
  tz: string;
  multiplier_bp: number;
  enabled: number;
  created_at: string;
}

function jsonArray(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is number => typeof item === 'number') : [];
  } catch {
    return [];
  }
}

function jsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toSchedule(row: ScheduleRow): Schedule {
  return {
    id: row.id,
    workerId: row.worker_id,
    kind: row.kind as Schedule['kind'],
    expr: row.expr,
    timezone: row.tz,
    catchup: row.catchup as Schedule['catchup'],
    payload: jsonObject(row.payload_json),
    enabled: row.enabled === 1,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toWorkWindow(row: WorkWindowRow): WorkWindow {
  return {
    id: row.id,
    weekdays: jsonArray(row.weekdays_json),
    startMin: row.start_min,
    endMin: row.end_min,
    timezone: row.tz,
    enforce: row.enforce as WorkWindow['enforce'],
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

function toPriceWindow(row: PriceWindowRow): PriceWindow {
  return {
    id: row.id,
    model: row.model,
    weekdays: jsonArray(row.weekdays_json),
    startMin: row.start_min,
    endMin: row.end_min,
    timezone: row.tz,
    multiplierBp: row.multiplier_bp,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

export interface ScheduleRepository {
  list(enabledOnly?: boolean): Schedule[];
  find(id: string): Schedule | undefined;
  insert(schedule: Omit<Schedule, 'nextRunAt' | 'lastRunAt'> & { nextRunAt: string | null }): Schedule;
  update(
    id: string,
    patch: {
      expr?: string;
      catchup?: Schedule['catchup'];
      payload?: Record<string, unknown>;
      enabled?: boolean;
      nextRunAt?: string | null;
      lastRunAt?: string | null;
    },
    now: string,
  ): Schedule | undefined;
  delete(id: string): boolean;
}

export function createScheduleRepository(db: DatabaseSync, projectId: string): ScheduleRepository {
  const select = (id: string): Schedule | undefined => {
    const row = db
      .prepare(`SELECT * FROM schedule WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as ScheduleRow | undefined;
    return row ? toSchedule(row) : undefined;
  };

  return {
    list: (enabledOnly = false) => {
      const rows = enabledOnly
        ? (db
            .prepare(`SELECT * FROM schedule WHERE project_id = ? AND enabled = 1 ORDER BY created_at, id`)
            .all(projectId) as unknown as ScheduleRow[])
        : (db.prepare(`SELECT * FROM schedule WHERE project_id = ? ORDER BY created_at, id`).all(
            projectId,
          ) as unknown as ScheduleRow[]);
      return rows.map(toSchedule);
    },
    find: select,
    insert: (schedule) => {
      db.prepare(
        `INSERT INTO schedule
           (id, project_id, worker_id, kind, expr, tz, catchup, payload_json, enabled, next_run_at, last_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      ).run(
        schedule.id,
        projectId,
        schedule.workerId,
        schedule.kind,
        schedule.expr,
        schedule.timezone,
        schedule.catchup,
        JSON.stringify(schedule.payload ?? {}),
        schedule.enabled ? 1 : 0,
        schedule.nextRunAt,
        schedule.createdAt,
        schedule.updatedAt,
      );
      const created = select(schedule.id);
      if (!created) throw new Error(`schedule ${schedule.id} 插入后读不到`);
      return created;
    },
    update: (id, patch, now) => {
      const sets: string[] = ['updated_at = ?'];
      const values: Array<string | number | null> = [now];
      if (patch.expr !== undefined) {
        sets.push('expr = ?');
        values.push(patch.expr);
      }
      if (patch.catchup !== undefined) {
        sets.push('catchup = ?');
        values.push(patch.catchup);
      }
      if (patch.payload !== undefined) {
        sets.push('payload_json = ?');
        values.push(JSON.stringify(patch.payload));
      }
      if (patch.enabled !== undefined) {
        sets.push('enabled = ?');
        values.push(patch.enabled ? 1 : 0);
      }
      if (patch.nextRunAt !== undefined) {
        sets.push('next_run_at = ?');
        values.push(patch.nextRunAt);
      }
      if (patch.lastRunAt !== undefined) {
        sets.push('last_run_at = ?');
        values.push(patch.lastRunAt);
      }
      db.prepare(`UPDATE schedule SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values, id, projectId);
      return select(id);
    },
    delete: (id) => {
      const result = db.prepare(`DELETE FROM schedule WHERE id = ? AND project_id = ?`).run(id, projectId);
      return Number(result.changes) === 1;
    },
  };
}

export interface WorkWindowRepository {
  list(enabledOnly?: boolean): WorkWindow[];
  find(id: string): WorkWindow | undefined;
  insert(id: string, input: Required<WorkWindowCreateInput>, now: string): WorkWindow;
  update(id: string, patch: Partial<Required<WorkWindowCreateInput>>): WorkWindow | undefined;
  delete(id: string): boolean;
}

export function createWorkWindowRepository(db: DatabaseSync, projectId: string): WorkWindowRepository {
  const select = (id: string): WorkWindow | undefined => {
    const row = db
      .prepare(`SELECT * FROM work_window WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as WorkWindowRow | undefined;
    return row ? toWorkWindow(row) : undefined;
  };
  return {
    list: (enabledOnly = false) => {
      const rows = enabledOnly
        ? (db
            .prepare(`SELECT * FROM work_window WHERE project_id = ? AND enabled = 1 ORDER BY start_min, id`)
            .all(projectId) as unknown as WorkWindowRow[])
        : (db.prepare(`SELECT * FROM work_window WHERE project_id = ? ORDER BY start_min, id`).all(
            projectId,
          ) as unknown as WorkWindowRow[]);
      return rows.map(toWorkWindow);
    },
    find: select,
    insert: (id, input, now) => {
      db.prepare(
        `INSERT INTO work_window
           (id, project_id, weekdays_json, start_min, end_min, tz, enforce, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        projectId,
        JSON.stringify([...new Set(input.weekdays)].sort((a, b) => a - b)),
        input.startMin,
        input.endMin,
        input.timezone,
        input.enforce,
        input.enabled ? 1 : 0,
        now,
      );
      const created = select(id);
      if (!created) throw new Error(`work_window ${id} 插入后读不到`);
      return created;
    },
    update: (id, patch) => {
      const sets: string[] = [];
      const values: Array<string | number> = [];
      if (patch.weekdays !== undefined) {
        sets.push('weekdays_json = ?');
        values.push(JSON.stringify([...new Set(patch.weekdays)].sort((a, b) => a - b)));
      }
      if (patch.startMin !== undefined) {
        sets.push('start_min = ?');
        values.push(patch.startMin);
      }
      if (patch.endMin !== undefined) {
        sets.push('end_min = ?');
        values.push(patch.endMin);
      }
      if (patch.enforce !== undefined) {
        sets.push('enforce = ?');
        values.push(patch.enforce);
      }
      if (patch.enabled !== undefined) {
        sets.push('enabled = ?');
        values.push(patch.enabled ? 1 : 0);
      }
      if (sets.length > 0) {
        db.prepare(`UPDATE work_window SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(
          ...values,
          id,
          projectId,
        );
      }
      return select(id);
    },
    delete: (id) => {
      const result = db.prepare(`DELETE FROM work_window WHERE id = ? AND project_id = ?`).run(id, projectId);
      return Number(result.changes) === 1;
    },
  };
}

export interface PriceWindowRepository {
  list(enabledOnly?: boolean): PriceWindow[];
  find(id: string): PriceWindow | undefined;
  insert(id: string, input: PriceWindowCreateInput & { timezone: string }, now: string): PriceWindow;
  update(id: string, patch: Partial<PriceWindowCreateInput>): PriceWindow | undefined;
  delete(id: string): boolean;
  count(): number;
}

export function createPriceWindowRepository(db: DatabaseSync, projectId: string): PriceWindowRepository {
  const select = (id: string): PriceWindow | undefined => {
    const row = db
      .prepare(`SELECT * FROM price_window WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as PriceWindowRow | undefined;
    return row ? toPriceWindow(row) : undefined;
  };
  return {
    list: (enabledOnly = false) => {
      const rows = enabledOnly
        ? (db
            .prepare(`SELECT * FROM price_window WHERE project_id = ? AND enabled = 1 ORDER BY start_min, id`)
            .all(projectId) as unknown as PriceWindowRow[])
        : (db.prepare(`SELECT * FROM price_window WHERE project_id = ? ORDER BY start_min, id`).all(
            projectId,
          ) as unknown as PriceWindowRow[]);
      return rows.map(toPriceWindow);
    },
    find: select,
    insert: (id, input, now) => {
      db.prepare(
        `INSERT INTO price_window
           (id, project_id, model, weekdays_json, start_min, end_min, tz, multiplier_bp, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        projectId,
        input.model ?? null,
        JSON.stringify([...new Set(input.weekdays)].sort((a, b) => a - b)),
        input.startMin,
        input.endMin,
        input.timezone,
        input.multiplierBp,
        input.enabled === false ? 0 : 1,
        now,
      );
      const created = select(id);
      if (!created) throw new Error(`price_window ${id} 插入后读不到`);
      return created;
    },
    update: (id, patch) => {
      const sets: string[] = [];
      const values: Array<string | number | null> = [];
      if (patch.model !== undefined) {
        sets.push('model = ?');
        values.push(patch.model);
      }
      if (patch.weekdays !== undefined) {
        sets.push('weekdays_json = ?');
        values.push(JSON.stringify([...new Set(patch.weekdays)].sort((a, b) => a - b)));
      }
      if (patch.startMin !== undefined) {
        sets.push('start_min = ?');
        values.push(patch.startMin);
      }
      if (patch.endMin !== undefined) {
        sets.push('end_min = ?');
        values.push(patch.endMin);
      }
      if (patch.multiplierBp !== undefined) {
        sets.push('multiplier_bp = ?');
        values.push(patch.multiplierBp);
      }
      if (patch.enabled !== undefined) {
        sets.push('enabled = ?');
        values.push(patch.enabled ? 1 : 0);
      }
      if (sets.length > 0) {
        db.prepare(`UPDATE price_window SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(
          ...values,
          id,
          projectId,
        );
      }
      return select(id);
    },
    delete: (id) => {
      const result = db.prepare(`DELETE FROM price_window WHERE id = ? AND project_id = ?`).run(id, projectId);
      return Number(result.changes) === 1;
    },
    count: () => {
      const row = db.prepare(`SELECT COUNT(*) AS count FROM price_window WHERE project_id = ?`).get(projectId) as unknown as {
        count: number;
      };
      return Number(row.count);
    },
  };
}
