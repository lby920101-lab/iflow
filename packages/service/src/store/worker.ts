import type { DatabaseSync } from 'node:sqlite';
import {
  applyWorkerStatusUpdate,
  normalizeRoleplay,
  normalizeSessionPolicy,
  type Worker,
  type WorkerPatchInput,
  type WorkerSession,
  type WorkerSessionEndInput,
  type WorkerStatusReport,
  type WorkerStatusUpdate,
  workerStatusState,
} from '@iflow/shared';

interface WorkerRow {
  id: string;
  project_id: string;
  name: string;
  kind: string;
  persona: string | null;
  preset_id: string | null;
  model: string | null;
  params_json: string;
  tools_json: string;
  skills_json: string;
  listen_policy_json: string;
  roleplay_json: string;
  session_policy_json: string;
  status: string;
  wait_reason: string | null;
  wait_until: string | null;
  attention_reason: string | null;
  status_version: number;
  last_activity_at: string | null;
  workspace_path: string;
  account_id: string | null;
  created_at: string;
}

interface WorkerSessionRow {
  worker_id: string;
  session_id: string;
  cwd: string;
  started_at: string;
  ended_at: string | null;
  exit_reason: string | null;
  last_log_ref: string | null;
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

function jsonStrings(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toWorker(row: WorkerRow): Worker {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    kind: row.kind as Worker['kind'],
    persona: row.persona,
    presetId: row.preset_id,
    model: row.model,
    params: jsonObject(row.params_json),
    tools: jsonObject(row.tools_json),
    skills: jsonStrings(row.skills_json),
    listenPolicy: jsonObject(row.listen_policy_json),
    roleplay: normalizeRoleplay(jsonObject(row.roleplay_json)),
    sessionPolicy: normalizeSessionPolicy(jsonObject(row.session_policy_json)),
    status: row.status as Worker['status'],
    waitReason: row.wait_reason as Worker['waitReason'],
    waitUntil: row.wait_until,
    attentionReason: row.attention_reason as Worker['attentionReason'],
    statusVersion: row.status_version,
    lastActivityAt: row.last_activity_at,
    workspacePath: row.workspace_path,
    accountId: row.account_id,
    createdAt: row.created_at,
  };
}

function toSession(row: WorkerSessionRow): WorkerSession {
  return {
    workerId: row.worker_id,
    sessionId: row.session_id,
    cwd: row.cwd,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    exitReason: row.exit_reason as WorkerSession['exitReason'],
    lastLogRef: row.last_log_ref,
  };
}

/** 同一 session_id 被另一个工人占用：冷恢复不能把 A 的历史挂到 B 上。 */
export class WorkerSessionConflictError extends Error {
  constructor(
    readonly sessionId: string,
    readonly ownerWorkerId: string,
  ) {
    super(`会话 ${sessionId} 已属于工人 ${ownerWorkerId}`);
    this.name = 'WorkerSessionConflictError';
  }
}

export interface WorkerRepository {
  list(): Worker[];
  find(id: string): Worker | undefined;
  insert(worker: Worker): void;
  update(id: string, patch: WorkerPatchInput): Worker | undefined;
  /** 单条 CAS UPDATE；调用方负责把事件写入同一事务。 */
  applyStatus(id: string, report: WorkerStatusReport, now: string): WorkerStatusUpdate;
  /**
   * 服务侧发起的强制状态变更（预算中止 / 后台重启）：CAS 仍用当前版本，
   * 同状态但原因不同的「attention 换原因」也允许（版本 +1）。
   * 返回 undefined 表示 CAS 失败（并发改动），由调用方决定重试或报冲突。
   */
  forceStatus(
    id: string,
    status: Worker['status'],
    attentionReason: Worker['attentionReason'],
    now: string,
  ): Worker | undefined;
  startSession(session: WorkerSession): WorkerSession;
  findSession(sessionId: string): WorkerSession | undefined;
  listSessions(workerId: string): WorkerSession[];
  endSession(workerId: string, sessionId: string, input: WorkerSessionEndInput, now: string): WorkerSession | undefined;
}

/**
 * 工人仓储（每个项目库一个实例，`project_id` 由闭包绑定，R8 硬隔离）。
 * 不做事务提交：业务层用 `withTransaction` 把仓储写入与 event_log 放进同一事务。
 */
export function createWorkerRepository(db: DatabaseSync, projectId: string): WorkerRepository {
  const selectById = (id: string): Worker | undefined => {
    const row = db.prepare(`SELECT * FROM worker WHERE id = ? AND project_id = ?`).get(id, projectId) as unknown as
      | WorkerRow
      | undefined;
    return row ? toWorker(row) : undefined;
  };

  return {
    list: () =>
      (
        db
          .prepare(`SELECT * FROM worker WHERE project_id = ? ORDER BY created_at, id`)
          .all(projectId) as unknown as WorkerRow[]
      ).map(toWorker),

    find: selectById,

    insert: (worker) => {
      db.prepare(
        `INSERT INTO worker (
           id, project_id, name, kind, persona, preset_id, model,
           params_json, tools_json, skills_json, listen_policy_json, roleplay_json, session_policy_json,
           status, wait_reason, wait_until, attention_reason, status_version,
           last_activity_at, workspace_path, account_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        worker.id,
        projectId,
        worker.name,
        worker.kind,
        worker.persona,
        worker.presetId,
        worker.model,
        JSON.stringify(worker.params),
        JSON.stringify(worker.tools),
        JSON.stringify(worker.skills),
        JSON.stringify(worker.listenPolicy),
        JSON.stringify(worker.roleplay),
        JSON.stringify(worker.sessionPolicy),
        worker.status,
        worker.waitReason,
        worker.waitUntil,
        worker.attentionReason,
        worker.statusVersion,
        worker.lastActivityAt,
        worker.workspacePath,
        worker.accountId,
        worker.createdAt,
      );
    },

    update: (id, patch) => {
      const sets: string[] = [];
      const values: Array<string | null> = [];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.persona !== undefined) {
        sets.push('persona = ?');
        values.push(patch.persona);
      }
      if (patch.presetId !== undefined) {
        sets.push('preset_id = ?');
        values.push(patch.presetId);
      }
      if (patch.model !== undefined) {
        sets.push('model = ?');
        values.push(patch.model);
      }
      if (patch.params !== undefined) {
        sets.push('params_json = ?');
        values.push(JSON.stringify(patch.params));
      }
      if (patch.tools !== undefined) {
        sets.push('tools_json = ?');
        values.push(JSON.stringify(patch.tools));
      }
      if (patch.skills !== undefined) {
        sets.push('skills_json = ?');
        values.push(JSON.stringify(patch.skills));
      }
      if (patch.listenPolicy !== undefined) {
        sets.push('listen_policy_json = ?');
        values.push(JSON.stringify(patch.listenPolicy));
      }
      if (patch.roleplay !== undefined) {
        sets.push('roleplay_json = ?');
        values.push(JSON.stringify(patch.roleplay));
      }
      if (patch.sessionPolicy !== undefined) {
        sets.push('session_policy_json = ?');
        values.push(JSON.stringify(patch.sessionPolicy));
      }
      if (patch.accountId !== undefined) {
        sets.push('account_id = ?');
        values.push(patch.accountId);
      }
      if (sets.length > 0) {
        db.prepare(`UPDATE worker SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values, id, projectId);
      }
      return selectById(id);
    },

    applyStatus: (id, report, now) => {
      const current = selectById(id);
      if (!current) throw new Error(`工人 ${id} 不存在`);
      const result = applyWorkerStatusUpdate(workerStatusState(current), report);
      if (!result.ok || !result.changed) return result;
      const update = db
        .prepare(
          `UPDATE worker
              SET status = ?, wait_reason = ?, wait_until = ?, attention_reason = ?,
                  status_version = ?, last_activity_at = ?
            WHERE id = ? AND project_id = ? AND status_version = ?`,
        )
        .run(
          result.state.status,
          result.state.waitReason,
          result.state.waitUntil,
          result.state.attentionReason,
          result.state.statusVersion,
          now,
          id,
          projectId,
          current.statusVersion,
        );
      if (Number(update.changes) !== 1) {
        const latest = selectById(id);
        if (!latest) throw new Error(`工人 ${id} 在状态更新期间被删除`);
        return { ok: false, code: 'stale_status_version', state: workerStatusState(latest) };
      }
      return result;
    },

    forceStatus: (id, status, attentionReason, now) => {
      const current = selectById(id);
      if (!current) return undefined;
      if (status === 'attention' && attentionReason === null) {
        throw new Error('attention 状态必须带原因');
      }
      const version = db
        .prepare(
          `UPDATE worker
              SET status = ?, wait_reason = NULL, wait_until = NULL, attention_reason = ?,
                  status_version = status_version + 1, last_activity_at = ?
            WHERE id = ? AND project_id = ? AND status_version = ?`,
        )
        .run(status, status === 'attention' ? attentionReason : null, now, id, projectId, current.statusVersion);
      if (Number(version.changes) !== 1) return undefined;
      return selectById(id);
    },

    startSession: (session) => {
      const existing = db
        .prepare(`SELECT * FROM worker_session WHERE session_id = ?`)
        .get(session.sessionId) as unknown as WorkerSessionRow | undefined;
      if (existing) {
        if (existing.worker_id !== session.workerId) {
          throw new WorkerSessionConflictError(session.sessionId, existing.worker_id);
        }
        return toSession(existing);
      }
      db.prepare(
        `INSERT INTO worker_session (session_id, worker_id, project_id, cwd, started_at, ended_at, exit_reason, last_log_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        session.sessionId,
        session.workerId,
        projectId,
        session.cwd,
        session.startedAt,
        session.endedAt,
        session.exitReason,
        session.lastLogRef,
      );
      return session;
    },

    findSession: (sessionId) => {
      const row = db.prepare(`SELECT * FROM worker_session WHERE session_id = ? AND project_id = ?`).get(
        sessionId,
        projectId,
      ) as unknown as WorkerSessionRow | undefined;
      return row ? toSession(row) : undefined;
    },

    listSessions: (workerId) =>
      (
        db
          .prepare(`SELECT * FROM worker_session WHERE worker_id = ? AND project_id = ? ORDER BY started_at DESC`)
          .all(workerId, projectId) as unknown as WorkerSessionRow[]
      ).map(toSession),

    endSession: (workerId, sessionId, input, now) => {
      const existing = db
        .prepare(`SELECT * FROM worker_session WHERE session_id = ? AND worker_id = ? AND project_id = ?`)
        .get(sessionId, workerId, projectId) as unknown as WorkerSessionRow | undefined;
      if (!existing) return undefined;
      if (existing.ended_at !== null) return toSession(existing);
      db.prepare(
        `UPDATE worker_session
            SET ended_at = ?, exit_reason = ?, last_log_ref = COALESCE(?, last_log_ref)
          WHERE session_id = ? AND worker_id = ? AND project_id = ?`,
      ).run(now, input.exitReason, input.lastLogRef ?? null, sessionId, workerId, projectId);
      const row = db
        .prepare(`SELECT * FROM worker_session WHERE session_id = ? AND worker_id = ? AND project_id = ?`)
        .get(sessionId, workerId, projectId) as unknown as WorkerSessionRow;
      return toSession(row);
    },
  };
}
