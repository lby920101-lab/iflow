import type { DatabaseSync } from 'node:sqlite';
import type {
  DispatchLease,
  DispatchLeaseStatus,
  WorkRequest,
  WorkRequestPriority,
  WorkRequestSource,
  WorkRequestStatus,
} from '@iflow/shared';

interface WorkRequestRow {
  id: string;
  project_id: string;
  worker_id: string;
  source: string;
  source_ref: string | null;
  priority: string;
  status: string;
  dedupe_key: string;
  payload_json: string;
  attempts: number;
  next_attempt_at: string | null;
  defer_reason: string | null;
  created_at: string;
  settled_at: string | null;
}

interface DispatchLeaseRow {
  id: string;
  project_id: string;
  worker_id: string;
  request_ids_json: string;
  acquired_at: string;
  heartbeat_at: string;
  expires_at: string;
  status: string;
}

function parsePayload(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

function toRequest(row: WorkRequestRow): WorkRequest {
  return {
    id: row.id,
    projectId: row.project_id,
    workerId: row.worker_id,
    source: row.source as WorkRequestSource,
    sourceRef: row.source_ref,
    priority: row.priority as WorkRequestPriority,
    status: row.status as WorkRequestStatus,
    dedupeKey: row.dedupe_key,
    payload: parsePayload(row.payload_json),
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    deferReason: row.defer_reason,
    createdAt: row.created_at,
    settledAt: row.settled_at,
  };
}

function toLease(row: DispatchLeaseRow): DispatchLease {
  let requestIds: string[] = [];
  try {
    const parsed = JSON.parse(row.request_ids_json) as unknown;
    if (Array.isArray(parsed)) requestIds = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    requestIds = [];
  }
  return {
    id: row.id,
    projectId: row.project_id,
    workerId: row.worker_id,
    requestIds,
    acquiredAt: row.acquired_at,
    heartbeatAt: row.heartbeat_at,
    expiresAt: row.expires_at,
    status: row.status as DispatchLeaseStatus,
  };
}

export interface NewWorkRequest {
  id: string;
  workerId: string;
  source: WorkRequestSource;
  sourceRef: string | null;
  priority: WorkRequestPriority;
  dedupeKey: string;
  payload: unknown;
  nextAttemptAt: string | null;
  createdAt: string;
}

export interface DispatchRepository {
  findRequest(id: string): WorkRequest | undefined;
  findRequestByDedupe(dedupeKey: string): WorkRequest | undefined;
  insertRequest(request: NewWorkRequest): WorkRequest;
  /** 非终态请求（queued/leased/running/deferred），UI 队列视图用。 */
  listOpenRequests(workerId?: string): WorkRequest[];
  /** 当前可派工的 queued 请求（按优先级、created_at）。 */
  listEligible(workerId: string, nowIso: string, limit: number): WorkRequest[];
  /** 该工人全部 queued 请求（闸门拒绝时回填 defer_reason 用）。 */
  listQueued(workerId: string): WorkRequest[];
  /** 写去重原因；`status='deferred'` 时同时置 deferred 与 next_attempt_at。 */
  deferRequests(requestIds: string[], reasonJson: string, status: 'queued' | 'deferred', nextAttemptAt: string | null): number;
  /** 到点的 deferred 请求放回队列；返回被放行的请求（事件由领域层写）。 */
  releaseDueDeferred(nowIso: string): WorkRequest[];
  /** 「立即执行一次」：把某工人所有 deferred 请求放回队列（人工越过时间窗）。 */
  releaseDeferredForWorker(workerId: string, reasonJson: string | null): WorkRequest[];
  earliestReadyAt(workerId: string): string | null;
  markLeased(requestIds: string[]): number;
  countActiveLeases(): number;
  listActiveLeases(workerId?: string): DispatchLease[];
  /** 该工人最近一次租约（按 acquired_at 倒序）；单任务预算用它切任务起点。 */
  lastLease(workerId: string): DispatchLease | undefined;
  findLease(id: string): DispatchLease | undefined;
  insertLease(lease: DispatchLease): void;
  updateLeaseStatus(id: string, status: DispatchLeaseStatus): void;
  /** 续期：只改心跳与到期时间；是否允许续期由领域层判定。 */
  heartbeatLease(id: string, heartbeatAt: string, expiresAt: string): void;
  listExpiredLeases(nowIso: string): DispatchLease[];
  requeueLeasedRequests(lease: DispatchLease, nowIso: string, maxAttempts: number): WorkRequest[];
  failLeasedRequests(lease: DispatchLease, nowIso: string): WorkRequest[];
  finishLeasedRequests(lease: DispatchLease, status: 'done' | 'failed', nowIso: string): WorkRequest[];
  retryLeasedRequests(
    lease: DispatchLease,
    nowIso: string,
    nextAttemptAt: string,
    maxAttempts: number,
    deadReason?: string,
  ): WorkRequest[];
}

export function createDispatchRepository(db: DatabaseSync, projectId: string): DispatchRepository {
  const selectRequest = (id: string): WorkRequest | undefined => {
    const row = db.prepare(`SELECT * FROM work_request WHERE id = ? AND project_id = ?`).get(id, projectId) as unknown as
      | WorkRequestRow
      | undefined;
    return row ? toRequest(row) : undefined;
  };

  const selectLease = (id: string): DispatchLease | undefined => {
    const row = db.prepare(`SELECT * FROM dispatch_lease WHERE id = ? AND project_id = ?`).get(id, projectId) as unknown as
      | DispatchLeaseRow
      | undefined;
    return row ? toLease(row) : undefined;
  };

  const placeholders = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

  return {
    findRequest: selectRequest,
    findRequestByDedupe: (dedupeKey) => {
      const row = db
        .prepare(`SELECT * FROM work_request WHERE project_id = ? AND dedupe_key = ?`)
        .get(projectId, dedupeKey) as unknown as WorkRequestRow | undefined;
      return row ? toRequest(row) : undefined;
    },
    insertRequest: (request) => {
      db.prepare(
        `INSERT INTO work_request (
           id, project_id, worker_id, source, source_ref, priority, status, dedupe_key,
           payload_json, attempts, next_attempt_at, defer_reason, created_at, settled_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, 0, ?, NULL, ?, NULL)`,
      ).run(
        request.id,
        projectId,
        request.workerId,
        request.source,
        request.sourceRef,
        request.priority,
        request.dedupeKey,
        JSON.stringify(request.payload ?? {}),
        request.nextAttemptAt,
        request.createdAt,
      );
      const created = selectRequest(request.id);
      if (!created) throw new Error(`work_request ${request.id} 插入后读不到`);
      return created;
    },
    listOpenRequests: (workerId) => {
      const rows = workerId
        ? (db
            .prepare(
              `SELECT * FROM work_request
                WHERE project_id = ? AND worker_id = ? AND status IN ('queued','leased','running','deferred')
                ORDER BY created_at, id`,
            )
            .all(projectId, workerId) as unknown as WorkRequestRow[])
        : (db
            .prepare(
              `SELECT * FROM work_request
                WHERE project_id = ? AND status IN ('queued','leased','running','deferred')
                ORDER BY created_at, id`,
            )
            .all(projectId) as unknown as WorkRequestRow[]);
      return rows.map(toRequest);
    },
    listEligible: (workerId, nowIso, limit) => {
      const rows = db
        .prepare(
          `SELECT * FROM work_request
            WHERE project_id = ? AND worker_id = ? AND status = 'queued'
              AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            ORDER BY CASE priority WHEN 'interactive' THEN 0 ELSE 1 END, created_at, id
            LIMIT ?`,
        )
        .all(projectId, workerId, nowIso, limit) as unknown as WorkRequestRow[];
      return rows.map(toRequest);
    },
    listQueued: (workerId) => {
      const rows = db
        .prepare(`SELECT * FROM work_request WHERE project_id = ? AND worker_id = ? AND status = 'queued' ORDER BY created_at, id`)
        .all(projectId, workerId) as unknown as WorkRequestRow[];
      return rows.map(toRequest);
    },
    deferRequests: (requestIds, reasonJson, status, nextAttemptAt) => {
      if (requestIds.length === 0) return 0;
      const result = db
        .prepare(
          `UPDATE work_request
              SET status = ?, defer_reason = ?, next_attempt_at = ?
            WHERE project_id = ? AND status IN ('queued','deferred') AND id IN (${placeholders(requestIds.length)})`,
        )
        .run(status, reasonJson, nextAttemptAt, projectId, ...requestIds);
      return Number(result.changes);
    },
    releaseDueDeferred: (nowIso) => {
      const rows = db
        .prepare(
          `SELECT * FROM work_request
            WHERE project_id = ? AND status = 'deferred'
              AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?
            ORDER BY next_attempt_at, id`,
        )
        .all(projectId, nowIso) as unknown as WorkRequestRow[];
      const released: WorkRequest[] = [];
      for (const row of rows) {
        db.prepare(
          `UPDATE work_request
              SET status = 'queued', defer_reason = NULL, next_attempt_at = NULL
            WHERE id = ? AND project_id = ? AND status = 'deferred'`,
        ).run(row.id, projectId);
        const next = selectRequest(row.id);
        if (next) released.push(next);
      }
      return released;
    },
    releaseDeferredForWorker: (workerId, reasonJson) => {
      const rows = db
        .prepare(
          `SELECT * FROM work_request
            WHERE project_id = ? AND worker_id = ? AND status = 'deferred'
            ORDER BY created_at, id`,
        )
        .all(projectId, workerId) as unknown as WorkRequestRow[];
      const released: WorkRequest[] = [];
      for (const row of rows) {
        db.prepare(
          `UPDATE work_request
              SET status = 'queued', defer_reason = ?, next_attempt_at = NULL
            WHERE id = ? AND project_id = ? AND status = 'deferred'`,
        ).run(reasonJson, row.id, projectId);
        const next = selectRequest(row.id);
        if (next) released.push(next);
      }
      return released;
    },
    earliestReadyAt: (workerId) => {
      const row = db
        .prepare(
          `SELECT MIN(next_attempt_at) AS next FROM work_request
            WHERE project_id = ? AND worker_id = ? AND status = 'queued'`,
        )
        .get(projectId, workerId) as unknown as { next: string | null } | undefined;
      return row?.next ?? null;
    },
    markLeased: (requestIds) => {
      if (requestIds.length === 0) return 0;
      const result = db
        .prepare(
          `UPDATE work_request
              SET status = 'leased', attempts = attempts + 1, defer_reason = NULL, next_attempt_at = NULL
            WHERE project_id = ? AND status = 'queued' AND id IN (${placeholders(requestIds.length)})`,
        )
        .run(projectId, ...requestIds);
      return Number(result.changes);
    },
    countActiveLeases: () => {
      const row = db
        .prepare(`SELECT COUNT(*) AS count FROM dispatch_lease WHERE project_id = ? AND status = 'active'`)
        .get(projectId) as unknown as { count: number };
      return Number(row.count);
    },
    listActiveLeases: (workerId) => {
      const rows = workerId
        ? (db
            .prepare(
              `SELECT * FROM dispatch_lease WHERE project_id = ? AND status = 'active' AND worker_id = ? ORDER BY acquired_at`,
            )
            .all(projectId, workerId) as unknown as DispatchLeaseRow[])
        : (db
            .prepare(`SELECT * FROM dispatch_lease WHERE project_id = ? AND status = 'active' ORDER BY acquired_at`)
            .all(projectId) as unknown as DispatchLeaseRow[]);
      return rows.map(toLease);
    },
    findLease: selectLease,
    lastLease: (workerId) => {
      const row = db
        .prepare(
          `SELECT * FROM dispatch_lease WHERE project_id = ? AND worker_id = ? ORDER BY acquired_at DESC LIMIT 1`,
        )
        .get(projectId, workerId) as unknown as DispatchLeaseRow | undefined;
      return row ? toLease(row) : undefined;
    },
    insertLease: (lease) => {
      db.prepare(
        `INSERT INTO dispatch_lease (id, project_id, worker_id, request_ids_json, acquired_at, heartbeat_at, expires_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`,
      ).run(
        lease.id,
        projectId,
        lease.workerId,
        JSON.stringify(lease.requestIds),
        lease.acquiredAt,
        lease.heartbeatAt,
        lease.expiresAt,
      );
    },
    updateLeaseStatus: (id, status) => {
      db.prepare(`UPDATE dispatch_lease SET status = ? WHERE id = ? AND project_id = ?`).run(status, id, projectId);
    },
    heartbeatLease: (id, heartbeatAt, expiresAt) => {
      db.prepare(
        `UPDATE dispatch_lease SET heartbeat_at = ?, expires_at = ?
          WHERE id = ? AND project_id = ? AND status = 'active'`,
      ).run(heartbeatAt, expiresAt, id, projectId);
    },
    listExpiredLeases: (nowIso) => {
      const rows = db
        .prepare(
          `SELECT * FROM dispatch_lease
            WHERE project_id = ? AND status = 'active' AND expires_at <= ?
            ORDER BY expires_at`,
        )
        .all(projectId, nowIso) as unknown as DispatchLeaseRow[];
      return rows.map(toLease);
    },
    requeueLeasedRequests: (lease, nowIso, maxAttempts) => {
      const updated: WorkRequest[] = [];
      for (const id of lease.requestIds) {
        const request = selectRequest(id);
        if (!request || (request.status !== 'leased' && request.status !== 'running')) continue;
        if (request.attempts >= maxAttempts) {
          db.prepare(
            `UPDATE work_request SET status = 'dead', defer_reason = ?, settled_at = ? WHERE id = ? AND project_id = ?`,
          ).run('max_attempts', nowIso, id, projectId);
        } else {
          db.prepare(
            `UPDATE work_request SET status = 'queued', next_attempt_at = ?, settled_at = NULL WHERE id = ? AND project_id = ?`,
          ).run(nowIso, id, projectId);
        }
        const next = selectRequest(id);
        if (next) updated.push(next);
      }
      return updated;
    },
    failLeasedRequests: (lease, nowIso) => {
      const updated: WorkRequest[] = [];
      for (const id of lease.requestIds) {
        db.prepare(
          `UPDATE work_request SET status = 'failed', settled_at = ? WHERE id = ? AND project_id = ? AND status IN ('leased','running')`,
        ).run(nowIso, id, projectId);
        const next = selectRequest(id);
        if (next) updated.push(next);
      }
      return updated;
    },
    finishLeasedRequests: (lease, status, nowIso) => {
      const updated: WorkRequest[] = [];
      for (const id of lease.requestIds) {
        db.prepare(
          `UPDATE work_request SET status = ?, settled_at = ? WHERE id = ? AND project_id = ? AND status IN ('leased','running')`,
        ).run(status, nowIso, id, projectId);
        const next = selectRequest(id);
        if (next) updated.push(next);
      }
      return updated;
    },
    retryLeasedRequests: (lease, nowIso, nextAttemptAt, maxAttempts, deadReason) => {
      const updated: WorkRequest[] = [];
      for (const id of lease.requestIds) {
        const request = selectRequest(id);
        if (!request || (request.status !== 'leased' && request.status !== 'running')) continue;
        if (request.attempts >= maxAttempts) {
          db.prepare(
            `UPDATE work_request SET status = 'dead', defer_reason = ?, settled_at = ? WHERE id = ? AND project_id = ?`,
          ).run(deadReason ?? 'max_attempts', nowIso, id, projectId);
        } else {
          db.prepare(
            `UPDATE work_request SET status = 'queued', next_attempt_at = ?, settled_at = NULL WHERE id = ? AND project_id = ?`,
          ).run(nextAttemptAt, id, projectId);
        }
        const next = selectRequest(id);
        if (next) updated.push(next);
      }
      return updated;
    },
  };
}
