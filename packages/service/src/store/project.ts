import type { DatabaseSync } from 'node:sqlite';
import type { EventRecord } from '@iflow/shared';
import { openSqlite } from './connection.js';
import { runMigrations, type Migration } from './migrate.js';

/**
 * 数据面迁移：v1 = `_meta`，v2 = `event_log`，v3 = `worker` / `worker_session`，
 * v4 = `work_request` / `dispatch_lease`（overall.md §5；P2 T2.3 调度），
 * v5 = `worker_template` / `handoff`，v6 = `dispatch_command`（P3 T3.0），
 * v7 = `channel` / `channel_member` / `message` / `message_fts`（P3 T3.1）。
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
  {
    version: 4,
    statements: [
      `CREATE TABLE IF NOT EXISTS work_request (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         worker_id TEXT NOT NULL,
         source TEXT NOT NULL,
         source_ref TEXT,
         priority TEXT NOT NULL,
         status TEXT NOT NULL DEFAULT 'queued',
         dedupe_key TEXT NOT NULL,
         payload_json TEXT NOT NULL DEFAULT '{}',
         attempts INTEGER NOT NULL DEFAULT 0,
         next_attempt_at TEXT,
         defer_reason TEXT,
         created_at TEXT NOT NULL,
         settled_at TEXT,
         UNIQUE (project_id, dedupe_key),
         FOREIGN KEY (worker_id) REFERENCES worker (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_work_request_queue
         ON work_request (project_id, worker_id, status, priority, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_work_request_next
         ON work_request (project_id, status, next_attempt_at)`,
      `CREATE TABLE IF NOT EXISTS dispatch_lease (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         worker_id TEXT NOT NULL,
         request_ids_json TEXT NOT NULL,
         acquired_at TEXT NOT NULL,
         heartbeat_at TEXT NOT NULL,
         expires_at TEXT NOT NULL,
         status TEXT NOT NULL DEFAULT 'active',
         FOREIGN KEY (worker_id) REFERENCES worker (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_dispatch_lease_active
         ON dispatch_lease (project_id, status, expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_dispatch_lease_worker
         ON dispatch_lease (project_id, worker_id, status)`,
    ],
  },
  {
    version: 5,
    statements: [
      `CREATE TABLE IF NOT EXISTS worker_template (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         persona TEXT,
         preset_id TEXT,
         model TEXT,
         tools_json TEXT NOT NULL DEFAULT '{}',
         listen_policy_json TEXT NOT NULL DEFAULT '{}',
         default_budget_json TEXT NOT NULL DEFAULT '{}',
         created_at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_worker_template_project ON worker_template (project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS handoff (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         from_worker_id TEXT NOT NULL,
         to_worker_id TEXT NOT NULL,
         task TEXT NOT NULL,
         context_refs_json TEXT NOT NULL,
         decisions_json TEXT NOT NULL,
         open_questions_json TEXT NOT NULL,
         artifacts_json TEXT NOT NULL,
         next_actions_json TEXT NOT NULL,
         budget_spent_cents INTEGER NOT NULL DEFAULT 0,
         created_at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_handoff_from ON handoff (project_id, from_worker_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_handoff_to ON handoff (project_id, to_worker_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_handoff_time ON handoff (project_id, created_at)`,
    ],
  },
  {
    // T3.0：服务 → 插件指令通道（D15）。ack 前可重投，按 id 幂等。
    version: 6,
    statements: [
      `CREATE TABLE IF NOT EXISTS dispatch_command (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         worker_id TEXT NOT NULL,
         kind TEXT NOT NULL,
         reason TEXT,
         status TEXT NOT NULL DEFAULT 'queued',
         created_at TEXT NOT NULL,
         delivered_at TEXT,
         acked_at TEXT,
         FOREIGN KEY (worker_id) REFERENCES worker (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_dispatch_command_pending
         ON dispatch_command (project_id, worker_id, status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_dispatch_command_status
         ON dispatch_command (project_id, status, created_at)`,
    ],
  },
  {
    // T3.1：频道 / 成员 / 消息 + FTS5 trigram（<3 字走 LIKE 兜底，见 shared/search）。
    version: 7,
    statements: [
      `CREATE TABLE IF NOT EXISTS channel (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         topic TEXT,
         msg_limit INTEGER NOT NULL,
         msg_count INTEGER NOT NULL DEFAULT 0,
         next_seq INTEGER NOT NULL DEFAULT 1,
         status TEXT NOT NULL DEFAULT 'active',
         archived_at TEXT,
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL,
         UNIQUE (project_id, name)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_channel_project ON channel (project_id, status, created_at)`,
      `CREATE TABLE IF NOT EXISTS channel_member (
         channel_id TEXT NOT NULL,
         worker_id TEXT NOT NULL,
         listen_level TEXT NOT NULL DEFAULT 'full',
         joined_at TEXT NOT NULL,
         updated_by TEXT,
         updated_at TEXT,
         PRIMARY KEY (channel_id, worker_id),
         FOREIGN KEY (channel_id) REFERENCES channel (id),
         FOREIGN KEY (worker_id) REFERENCES worker (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_channel_member_worker ON channel_member (worker_id, channel_id)`,
      `CREATE TABLE IF NOT EXISTS message (
         id TEXT PRIMARY KEY,
         channel_id TEXT NOT NULL,
         seq INTEGER NOT NULL,
         sender TEXT NOT NULL,
         kind TEXT NOT NULL,
         body TEXT NOT NULL,
         mentions_json TEXT NOT NULL DEFAULT '[]',
         refs_json TEXT NOT NULL DEFAULT '[]',
         created_at TEXT NOT NULL,
         UNIQUE (channel_id, seq),
         FOREIGN KEY (channel_id) REFERENCES channel (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_message_channel_seq ON message (channel_id, seq)`,
      `CREATE INDEX IF NOT EXISTS idx_message_channel_sender ON message (channel_id, sender, seq)`,
      `CREATE INDEX IF NOT EXISTS idx_message_channel_time ON message (channel_id, created_at)`,
      // rowid 与 message 的隐式 rowid 对齐；检索时 JOIN message m ON m.rowid = f.rowid。
      `CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(body, tokenize='trigram')`,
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
