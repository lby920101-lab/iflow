import type { DatabaseSync } from 'node:sqlite';
import type { EventRecord } from '@iflow/shared';
import { openSqlite } from './connection.js';
import { runMigrations, type Migration } from './migrate.js';

/**
 * 数据面迁移：v1 = `_meta`，v2 = `event_log`，v3 = `worker` / `worker_session`
 * （overall.md §5；P2 T2.2 起工人与会话落库）。
 */
const PROJECT_MIGRATIONS: Migration[] = [
  { version: 1, statements: [] },
  {
    version: 2,
    statements: [
      `CREATE TABLE IF NOT EXISTS event_log (
         seq INTEGER PRIMARY KEY AUTOINCREMENT,
         project_id TEXT NOT NULL,
         type TEXT NOT NULL,
         payload_json TEXT NOT NULL,
         at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_event_log_project_seq ON event_log (project_id, seq)`,
      `CREATE INDEX IF NOT EXISTS idx_event_log_type ON event_log (project_id, type)`,
    ],
  },
  {
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS worker (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         kind TEXT NOT NULL DEFAULT 'normal',
         persona TEXT,
         preset_id TEXT,
         model TEXT,
         params_json TEXT NOT NULL DEFAULT '{}',
         tools_json TEXT NOT NULL DEFAULT '{}',
         listen_policy_json TEXT NOT NULL DEFAULT '{}',
         status TEXT NOT NULL DEFAULT 'idle',
         wait_reason TEXT,
         wait_until TEXT,
         attention_reason TEXT,
         status_version INTEGER NOT NULL DEFAULT 1,
         last_activity_at TEXT,
         workspace_path TEXT NOT NULL,
         account_id TEXT,
         created_at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_worker_project ON worker (project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_worker_status ON worker (project_id, status)`,
      `CREATE TABLE IF NOT EXISTS worker_session (
         session_id TEXT PRIMARY KEY,
         worker_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         cwd TEXT NOT NULL,
         started_at TEXT NOT NULL,
         ended_at TEXT,
         exit_reason TEXT,
         last_log_ref TEXT,
         FOREIGN KEY (worker_id) REFERENCES worker (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_worker_session_worker ON worker_session (worker_id, started_at)`,
    ],
  },
];

interface EventRow {
  seq: number;
  type: string;
  payload_json: string;
  at: string;
}

export interface ProjectStore {
  db: DatabaseSync;
  file: string;
  schemaVersion: number;
  /** 追加一条事件；`project_id` 由闭包绑定，调用方无法越权写入别的项目（R8）。 */
  appendEvent(type: string, payload: unknown): EventRecord;
  listEvents(since: number, limit: number): EventRecord[];
  close(): void;
}

export function openProjectStore(file: string, projectId: string): ProjectStore {
  const db = openSqlite(file);
  const schemaVersion = runMigrations(db, PROJECT_MIGRATIONS);
  let closed = false;

  return {
    db,
    file,
    schemaVersion,
    appendEvent: (type, payload) => {
      const at = new Date().toISOString();
      const result = db
        .prepare(`INSERT INTO event_log (project_id, type, payload_json, at) VALUES (?, ?, ?, ?)`)
        .run(projectId, type, JSON.stringify(payload ?? null), at);
      return { seq: Number(result.lastInsertRowid), type, payload: payload ?? null, at };
    },
    listEvents: (since, limit) => {
      const rows = db
        .prepare(
          `SELECT seq, type, payload_json, at FROM event_log
           WHERE project_id = ? AND seq > ?
           ORDER BY seq ASC LIMIT ?`,
        )
        .all(projectId, since, limit) as unknown as EventRow[];
      return rows.map((row) => ({
        seq: row.seq,
        type: row.type,
        payload: JSON.parse(row.payload_json) as unknown,
        at: row.at,
      }));
    },
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
