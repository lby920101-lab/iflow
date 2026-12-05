import type { DatabaseSync } from 'node:sqlite';
import type { DispatchCommand, DispatchCommandKind, DispatchCommandStatus } from '@iflow/shared';

interface DispatchCommandRow {
  id: string;
  project_id: string;
  worker_id: string;
  kind: string;
  reason: string | null;
  status: string;
  created_at: string;
  delivered_at: string | null;
  acked_at: string | null;
}

function toCommand(row: DispatchCommandRow): DispatchCommand {
  return {
    id: row.id,
    projectId: row.project_id,
    workerId: row.worker_id,
    kind: row.kind as DispatchCommandKind,
    reason: row.reason,
    status: row.status as DispatchCommandStatus,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at,
    ackedAt: row.acked_at,
  };
}

export interface NewDispatchCommand {
  id: string;
  workerId: string;
  kind: DispatchCommandKind;
  reason: string | null;
  createdAt: string;
}

export interface DispatchCommandRepository {
  insert(command: NewDispatchCommand): DispatchCommand;
  find(id: string): DispatchCommand | undefined;
  list(workerId?: string): DispatchCommand[];
  /**
   * 取该工人可投递的指令：`queued` 立即取；`delivered` 超过重投间隔再取。
   * 返回的是投递前的快照，调用方在同一事务里 `markDelivered`。
   */
  listDeliverable(workerId: string, redeliverBeforeIso: string, limit: number): DispatchCommand[];
  markDelivered(id: string, nowIso: string): DispatchCommand | undefined;
  ack(id: string, nowIso: string): DispatchCommand | undefined;
}

export function createDispatchCommandRepository(
  db: DatabaseSync,
  projectId: string,
): DispatchCommandRepository {
  const select = (id: string): DispatchCommand | undefined => {
    const row = db
      .prepare(`SELECT * FROM dispatch_command WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as DispatchCommandRow | undefined;
    return row ? toCommand(row) : undefined;
  };

  return {
    insert: (command) => {
      db.prepare(
        `INSERT INTO dispatch_command (
           id, project_id, worker_id, kind, reason, status, created_at, delivered_at, acked_at
         ) VALUES (?, ?, ?, ?, ?, 'queued', ?, NULL, NULL)`,
      ).run(command.id, projectId, command.workerId, command.kind, command.reason, command.createdAt);
      const created = select(command.id);
      if (!created) throw new Error(`dispatch_command ${command.id} 插入后读不到`);
      return created;
    },
    find: select,
    list: (workerId) => {
      const rows = workerId
        ? (db
            .prepare(
              `SELECT * FROM dispatch_command WHERE project_id = ? AND worker_id = ? ORDER BY created_at, id`,
            )
            .all(projectId, workerId) as unknown as DispatchCommandRow[])
        : (db
            .prepare(`SELECT * FROM dispatch_command WHERE project_id = ? ORDER BY created_at, id`)
            .all(projectId) as unknown as DispatchCommandRow[]);
      return rows.map(toCommand);
    },
    listDeliverable: (workerId, redeliverBeforeIso, limit) => {
      const rows = db
        .prepare(
          `SELECT * FROM dispatch_command
            WHERE project_id = ? AND worker_id = ?
              AND (status = 'queued' OR (status = 'delivered' AND delivered_at <= ?))
            ORDER BY created_at, id
            LIMIT ?`,
        )
        .all(projectId, workerId, redeliverBeforeIso, limit) as unknown as DispatchCommandRow[];
      return rows.map(toCommand);
    },
    markDelivered: (id, nowIso) => {
      db.prepare(
        `UPDATE dispatch_command SET status = 'delivered', delivered_at = ?
          WHERE id = ? AND project_id = ? AND status != 'acked'`,
      ).run(nowIso, id, projectId);
      return select(id);
    },
    ack: (id, nowIso) => {
      db.prepare(
        `UPDATE dispatch_command SET status = 'acked', acked_at = ?
          WHERE id = ? AND project_id = ? AND status != 'acked'`,
      ).run(nowIso, id, projectId);
      return select(id);
    },
  };
}
