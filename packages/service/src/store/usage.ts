import type { DatabaseSync } from 'node:sqlite';
import type { ModelPrice, UsageRecord, UsageRecordKind } from '@iflow/shared';

interface UsageRecordRow {
  id: string;
  project_id: string;
  worker_id: string;
  kind: string;
  session_id: string | null;
  event_seq: number | null;
  turn: number | null;
  step: number | null;
  attempt: number | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
  input_per_mtok_cents: number;
  output_per_mtok_cents: number;
  cache_read_per_mtok_cents: number;
  price_effective_from: string | null;
  multiplier_bp: number;
  price_window_id: string | null;
  base_cost_micros: number;
  cost_micros: number;
  cost_cents: number;
  note: string | null;
  at: string;
  created_at: string;
}

export interface NewUsageRecord {
  id: string;
  workerId: string;
  kind: UsageRecordKind;
  sessionId: string | null;
  eventSeq: number | null;
  turn: number | null;
  step: number | null;
  attempt: number | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  inputPerMtokCents: number;
  outputPerMtokCents: number;
  cacheReadPerMtokCents: number;
  priceEffectiveFrom: string | null;
  multiplierBp: number;
  priceWindowId: string | null;
  baseCostMicros: number;
  costMicros: number;
  costCents: number;
  note: string | null;
  at: string;
  createdAt: string;
}

export interface UsageAggregateRow {
  key: string;
  cost_micros: number;
  records: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
}

export interface UsageTurnRow {
  worker_id: string;
  worker_name: string;
  session_id: string;
  turn: number;
  cost_micros: number;
  cost_cents: number;
  context_tokens: number;
  steps: number;
  cold_miss: number;
  output_tokens: number;
  started_at: string;
  ended_at: string;
}

function toRecord(row: UsageRecordRow): UsageRecord {
  return {
    id: row.id,
    workerId: row.worker_id,
    kind: row.kind as UsageRecordKind,
    sessionId: row.session_id,
    eventSeq: row.event_seq,
    turn: row.turn,
    step: row.step,
    attempt: row.attempt,
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    cacheWriteTokens: row.cache_write_tokens,
    totalTokens: row.total_tokens,
    inputPerMtokCents: row.input_per_mtok_cents,
    outputPerMtokCents: row.output_per_mtok_cents,
    cacheReadPerMtokCents: row.cache_read_per_mtok_cents,
    priceEffectiveFrom: row.price_effective_from,
    multiplierBp: row.multiplier_bp,
    priceWindowId: row.price_window_id,
    baseCostMicros: row.base_cost_micros,
    costMicros: row.cost_micros,
    costCents: row.cost_cents,
    note: row.note,
    at: row.at,
    createdAt: row.created_at,
  };
}

function toPrice(row: {
  model: string;
  effective_from: string;
  input_per_mtok_cents: number;
  output_per_mtok_cents: number;
  cache_read_per_mtok_cents: number;
  note: string | null;
}): ModelPrice {
  return {
    model: row.model,
    effectiveFrom: row.effective_from,
    inputPerMtokCents: row.input_per_mtok_cents,
    outputPerMtokCents: row.output_per_mtok_cents,
    cacheReadPerMtokCents: row.cache_read_per_mtok_cents,
    ...(row.note === null ? {} : { note: row.note }),
  };
}

export interface UsageRepository {
  listPrices(): ModelPrice[];
  insertPrice(price: ModelPrice): void;
  /** 幂等插入（`UNIQUE(session_id, event_seq)`）；返回新增条数。 */
  insertRecords(records: readonly NewUsageRecord[]): number;
  findBySessionSeq(sessionId: string, eventSeq: number): UsageRecord | undefined;
  listByWorker(workerId: string, query: { from?: string; to?: string; limit: number; before?: string }): UsageRecord[];
  listByRange(from: string, to: string, workerId?: string): UsageRecord[];
  /** 累计金额（微-分）；含调账记录。 */
  sumCostMicros(workerId?: string): number;
  /** 指定时刻之后的累计金额（微-分）；预算周期用。 */
  sumCostMicrosSince(workerId: string, since: string): number;
  aggregate(by: 'worker' | 'day' | 'model', from: string, to: string, workerId?: string): UsageAggregateRow[];
  countByRange(from: string, to: string): number;
  /** P2-1：按 worker/session/turn 聚合，cost 降序；只取 kind=usage 且 turn/session 非空。 */
  listTurns(query: { workerId?: string; since?: string; limit: number }): UsageTurnRow[];
}

export function createUsageRepository(db: DatabaseSync, projectId: string): UsageRepository {
  const insert = (record: NewUsageRecord): boolean => {
    const result = db
      .prepare(
        `INSERT OR IGNORE INTO usage_record (
           id, project_id, worker_id, kind, session_id, event_seq, turn, step, attempt, model,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
           input_per_mtok_cents, output_per_mtok_cents, cache_read_per_mtok_cents,
           price_effective_from, multiplier_bp, price_window_id,
           base_cost_micros, cost_micros, cost_cents, note, at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        projectId,
        record.workerId,
        record.kind,
        record.sessionId,
        record.eventSeq,
        record.turn,
        record.step,
        record.attempt,
        record.model,
        record.inputTokens,
        record.outputTokens,
        record.cacheReadTokens,
        record.cacheWriteTokens,
        record.totalTokens,
        record.inputPerMtokCents,
        record.outputPerMtokCents,
        record.cacheReadPerMtokCents,
        record.priceEffectiveFrom,
        record.multiplierBp,
        record.priceWindowId,
        record.baseCostMicros,
        record.costMicros,
        record.costCents,
        record.note,
        record.at,
        record.createdAt,
      );
    return Number(result.changes) === 1;
  };

  return {
    listPrices: () => {
      const rows = db
        .prepare(`SELECT * FROM model_price ORDER BY model, effective_from`)
        .all() as unknown as Array<{
        model: string;
        effective_from: string;
        input_per_mtok_cents: number;
        output_per_mtok_cents: number;
        cache_read_per_mtok_cents: number;
        note: string | null;
      }>;
      return rows.map(toPrice);
    },
    insertPrice: (price) => {
      db.prepare(
        `INSERT OR REPLACE INTO model_price
           (model, effective_from, input_per_mtok_cents, output_per_mtok_cents, cache_read_per_mtok_cents, note)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        price.model,
        price.effectiveFrom,
        price.inputPerMtokCents,
        price.outputPerMtokCents,
        price.cacheReadPerMtokCents,
        price.note ?? null,
      );
    },
    insertRecords: (records) => {
      let inserted = 0;
      for (const record of records) if (insert(record)) inserted += 1;
      return inserted;
    },
    findBySessionSeq: (sessionId, eventSeq) => {
      const row = db
        .prepare(`SELECT * FROM usage_record WHERE project_id = ? AND session_id = ? AND event_seq = ?`)
        .get(projectId, sessionId, eventSeq) as unknown as UsageRecordRow | undefined;
      return row ? toRecord(row) : undefined;
    },
    listByWorker: (workerId, query) => {
      const conditions = ['project_id = ?', 'worker_id = ?'];
      const values: Array<string | number> = [projectId, workerId];
      if (query.from !== undefined) {
        conditions.push('at >= ?');
        values.push(query.from);
      }
      if (query.to !== undefined) {
        conditions.push('at < ?');
        values.push(query.to);
      }
      if (query.before !== undefined) {
        conditions.push('at < ?');
        values.push(query.before);
      }
      values.push(query.limit);
      const rows = db
        .prepare(`SELECT * FROM usage_record WHERE ${conditions.join(' AND ')} ORDER BY at DESC, id DESC LIMIT ?`)
        .all(...values) as unknown as UsageRecordRow[];
      return rows.map(toRecord);
    },
    listByRange: (from, to, workerId) => {
      const rows = workerId
        ? (db
            .prepare(
              `SELECT * FROM usage_record
                WHERE project_id = ? AND at >= ? AND at < ? AND worker_id = ?
                ORDER BY at, id`,
            )
            .all(projectId, from, to, workerId) as unknown as UsageRecordRow[])
        : (db
            .prepare(`SELECT * FROM usage_record WHERE project_id = ? AND at >= ? AND at < ? ORDER BY at, id`)
            .all(projectId, from, to) as unknown as UsageRecordRow[]);
      return rows.map(toRecord);
    },
    sumCostMicros: (workerId) => {
      const row = workerId
        ? (db
            .prepare(`SELECT COALESCE(SUM(cost_micros), 0) AS total FROM usage_record WHERE project_id = ? AND worker_id = ?`)
            .get(projectId, workerId) as unknown as { total: number })
        : (db
            .prepare(`SELECT COALESCE(SUM(cost_micros), 0) AS total FROM usage_record WHERE project_id = ?`)
            .get(projectId) as unknown as { total: number });
      return Number(row.total);
    },
    sumCostMicrosSince: (workerId, since) => {
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(cost_micros), 0) AS total FROM usage_record
            WHERE project_id = ? AND worker_id = ? AND at >= ?`,
        )
        .get(projectId, workerId, since) as unknown as { total: number };
      return Number(row.total);
    },
    aggregate: (by, from, to, workerId) => {
      const key =
        by === 'worker' ? 'worker_id' : by === 'model' ? `COALESCE(model, '(unknown)')` : `substr(at, 1, 10)`;
      const conditions = ['project_id = ?', 'at >= ?', 'at < ?'];
      const values: Array<string | number> = [projectId, from, to];
      if (workerId !== undefined) {
        conditions.push('worker_id = ?');
        values.push(workerId);
      }
      const rows = db
        .prepare(
          `SELECT ${key} AS key,
                  COALESCE(SUM(cost_micros), 0) AS cost_micros,
                  COUNT(*) AS records,
                  COALESCE(SUM(input_tokens), 0) AS input_tokens,
                  COALESCE(SUM(output_tokens), 0) AS output_tokens,
                  COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
                  COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens
             FROM usage_record
            WHERE ${conditions.join(' AND ')}
            GROUP BY key
            ORDER BY cost_micros DESC, key`,
        )
        .all(...values) as unknown as UsageAggregateRow[];
      return rows.map((row) => ({ ...row, key: String(row.key), records: Number(row.records) }));
    },
    countByRange: (from, to) => {
      const row = db
        .prepare(`SELECT COUNT(*) AS count FROM usage_record WHERE project_id = ? AND at >= ? AND at < ?`)
        .get(projectId, from, to) as unknown as { count: number };
      return Number(row.count);
    },
    listTurns: (query) => {
      const conditions = [
        'u.project_id = ?',
        `u.kind = 'usage'`,
        'u.turn IS NOT NULL',
        'u.session_id IS NOT NULL',
      ];
      const values: Array<string | number> = [projectId];
      if (query.workerId !== undefined) {
        conditions.push('u.worker_id = ?');
        values.push(query.workerId);
      }
      if (query.since !== undefined) {
        conditions.push('u.at >= ?');
        values.push(query.since);
      }
      values.push(Math.min(Math.max(1, Math.trunc(query.limit)), 1_000));
      const rows = db
        .prepare(
          `SELECT u.worker_id,
                  COALESCE(w.name, u.worker_id) AS worker_name,
                  u.session_id,
                  u.turn,
                  COALESCE(SUM(u.cost_micros), 0) AS cost_micros,
                  COALESCE(SUM(u.cost_cents), 0) AS cost_cents,
                  COALESCE(MAX(u.input_tokens + u.cache_read_tokens), 0) AS context_tokens,
                  COUNT(*) AS steps,
                  COALESCE(SUM(CASE WHEN u.cache_read_tokens = 0 AND u.input_tokens > 0 THEN 1 ELSE 0 END), 0) AS cold_miss,
                  COALESCE(SUM(u.output_tokens), 0) AS output_tokens,
                  MIN(u.at) AS started_at,
                  MAX(u.at) AS ended_at
             FROM usage_record u
             LEFT JOIN worker w ON w.id = u.worker_id AND w.project_id = u.project_id
            WHERE ${conditions.join(' AND ')}
            GROUP BY u.worker_id, u.session_id, u.turn
            ORDER BY cost_micros DESC, u.turn DESC
            LIMIT ?`,
        )
        .all(...values) as unknown as UsageTurnRow[];
      return rows.map((row) => ({
        ...row,
        worker_id: String(row.worker_id),
        worker_name: String(row.worker_name),
        session_id: String(row.session_id),
        turn: Number(row.turn),
        cost_micros: Number(row.cost_micros),
        cost_cents: Number(row.cost_cents),
        context_tokens: Number(row.context_tokens),
        steps: Number(row.steps),
        cold_miss: Number(row.cold_miss),
        output_tokens: Number(row.output_tokens),
      }));
    },
  };
}
