import type { DatabaseSync } from 'node:sqlite';
import type { EventRecord } from '@iflow/shared';
import { openSqlite } from './connection.js';
import { runMigrations, type Migration } from './migrate.js';

/**
 * 数据面迁移：v1 = `_meta`，v2 = `event_log`，v3 = `worker` / `worker_session`，
 * v4 = `work_request` / `dispatch_lease`（overall.md §5；P2 T2.3 调度），
 * v5 = `worker_template` / `handoff`，v6 = `dispatch_command`（P3 T3.0），
 * v7 = `channel` / `channel_member` / `message` / `message_fts`（P3 T3.1），
 * v8 = `model_price` / `usage_record`（P4 T4.1/T4.2 账本与计价），
 * v9 = `worker_budget`（T4.3），v10 = `account`（T4.6），
 * v11 = `schedule` / `work_window` / `price_window`（T4.9–T4.11），
 * v12 = `board` / `board_column` / `card` / `card_activity`（P5 T5.1/T5.2），
 * v13 = `wiki_page` / `wiki_revision` / `wiki_fts`（P5 T5.4/T5.5），
 * v14 = `api_token`（P6 T6.1：对外 API token，只存 sha256、只回前缀）。
 * v20 = `worker.skills_json` / `worker_template.skills_json`（P18：可选技能）。
 *
 * P7：导出 `PROJECT_MIGRATIONS`，供升级/备份脚本用 `runMigrations(db, list, target)`
 * 构造真实旧库（禁止脚本手写 SQL 猜 schema）。
 */
export const PROJECT_MIGRATIONS: Migration[] = [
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
  {
    // P4 T4.1/T4.2：按 session+event_seq 幂等的 usage 账本；单价表带 effective_from。
    // cost_micros 是 1e-6 分的精确值，用于避免逐条取整把低价 step 抹成 0 分；
    // cost_cents 是契约字段（整数分，由 micros 一次 half-up 得到）。
    version: 8,
    statements: [
      `CREATE TABLE IF NOT EXISTS model_price (
         model TEXT NOT NULL,
         effective_from TEXT NOT NULL,
         input_per_mtok_cents INTEGER NOT NULL,
         output_per_mtok_cents INTEGER NOT NULL,
         cache_read_per_mtok_cents INTEGER NOT NULL,
         note TEXT,
         PRIMARY KEY (model, effective_from)
       )`,
      `CREATE TABLE IF NOT EXISTS usage_record (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         worker_id TEXT NOT NULL,
         kind TEXT NOT NULL DEFAULT 'usage',
         session_id TEXT,
         event_seq INTEGER,
         turn INTEGER,
         step INTEGER,
         attempt INTEGER,
         model TEXT,
         input_tokens INTEGER NOT NULL DEFAULT 0,
         output_tokens INTEGER NOT NULL DEFAULT 0,
         cache_read_tokens INTEGER NOT NULL DEFAULT 0,
         cache_write_tokens INTEGER NOT NULL DEFAULT 0,
         total_tokens INTEGER NOT NULL DEFAULT 0,
         input_per_mtok_cents INTEGER NOT NULL DEFAULT 0,
         output_per_mtok_cents INTEGER NOT NULL DEFAULT 0,
         cache_read_per_mtok_cents INTEGER NOT NULL DEFAULT 0,
         price_effective_from TEXT,
         multiplier_bp INTEGER NOT NULL DEFAULT 10000,
         price_window_id TEXT,
         base_cost_micros INTEGER NOT NULL DEFAULT 0,
         cost_micros INTEGER NOT NULL DEFAULT 0,
         cost_cents INTEGER NOT NULL DEFAULT 0,
         note TEXT,
         at TEXT NOT NULL,
         created_at TEXT NOT NULL,
         UNIQUE (session_id, event_seq)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_usage_record_worker_at ON usage_record (project_id, worker_id, at)`,
      `CREATE INDEX IF NOT EXISTS idx_usage_record_at ON usage_record (project_id, at)`,
      `CREATE INDEX IF NOT EXISTS idx_usage_record_session ON usage_record (project_id, session_id, event_seq)`,
      `CREATE INDEX IF NOT EXISTS idx_usage_record_model ON usage_record (project_id, model, at)`,
      // 内置默认价（分 / 百万 tokens；DeepSeek 2026 高峰价，谷时由 price_window 乘 5000bp）。
      `INSERT OR IGNORE INTO model_price
         (model, effective_from, input_per_mtok_cents, output_per_mtok_cents, cache_read_per_mtok_cents, note)
       VALUES
         ('deepseek-flash', '2026-01-01T00:00:00.000Z', 200, 800, 4,
          '别名 deepseek-v4-flash、deepseek-v4-flash-vision-exp 同价；高峰价（分/百万 tokens），谷时由 price_window 乘 5000bp'),
         ('deepseek-v4-pro', '2026-01-01T00:00:00.000Z', 900, 2700, 30,
          '高峰价（分/百万 tokens）；谷时由 price_window 乘 5000bp'),
         ('deepseek-chat', '2025-09-06T00:00:00.000Z', 200, 800, 4, '旧模型名，仅供历史账'),
         ('deepseek-reasoner', '2025-09-06T00:00:00.000Z', 200, 1600, 14, '旧模型名，仅供历史账')`,
    ],
  },
  {
    // P4 T4.3：工人预算（总额 / 单任务 / 周期 + 软阈值）。单行即全部配置，缺行按缺省值。
    version: 9,
    statements: [
      `CREATE TABLE IF NOT EXISTS worker_budget (
         worker_id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         currency TEXT NOT NULL DEFAULT 'CNY',
         total_cents INTEGER,
         per_task_cents INTEGER,
         period TEXT NOT NULL DEFAULT 'total',
         warn_ratio_bp INTEGER NOT NULL DEFAULT 8000,
         warned_at TEXT,
         updated_at TEXT NOT NULL,
         FOREIGN KEY (worker_id) REFERENCES worker (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_worker_budget_project ON worker_budget (project_id, worker_id)`,
    ],
  },
  {
    // P4 T4.6：账户只做身份区分；密码正文在 600/ACL 文件里，库里只存引用。
    version: 10,
    statements: [
      `CREATE TABLE IF NOT EXISTS account (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         note TEXT,
         secret_ref TEXT,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         UNIQUE (project_id, name)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_account_project ON account (project_id, created_at)`,
    ],
  },
  {
    // P4 T4.9–T4.11：定时、工作窗口、谷时倍率。
    version: 11,
    statements: [
      `CREATE TABLE IF NOT EXISTS schedule (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         worker_id TEXT NOT NULL,
         kind TEXT NOT NULL,
         expr TEXT NOT NULL,
         tz TEXT NOT NULL,
         catchup TEXT NOT NULL DEFAULT 'skip',
         payload_json TEXT NOT NULL DEFAULT '{}',
         enabled INTEGER NOT NULL DEFAULT 1,
         next_run_at TEXT,
         last_run_at TEXT,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         FOREIGN KEY (worker_id) REFERENCES worker (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_schedule_due ON schedule (project_id, enabled, next_run_at)`,
      `CREATE INDEX IF NOT EXISTS idx_schedule_worker ON schedule (project_id, worker_id)`,
      `CREATE TABLE IF NOT EXISTS work_window (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         weekdays_json TEXT NOT NULL,
         start_min INTEGER NOT NULL,
         end_min INTEGER NOT NULL,
         tz TEXT NOT NULL,
         enforce TEXT NOT NULL DEFAULT 'batch',
         enabled INTEGER NOT NULL DEFAULT 1,
         created_at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_work_window_project ON work_window (project_id, enabled)`,
      `CREATE TABLE IF NOT EXISTS price_window (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         model TEXT,
         weekdays_json TEXT NOT NULL,
         start_min INTEGER NOT NULL,
         end_min INTEGER NOT NULL,
         tz TEXT NOT NULL,
         multiplier_bp INTEGER NOT NULL,
         enabled INTEGER NOT NULL DEFAULT 1,
         created_at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_price_window_project ON price_window (project_id, enabled, model)`,
    ],
  },
  {
    // P5 T5.1/T5.2：看板 + 列 + 卡 + 活动流水。
    // `order_key` 是稀疏序（列内/板内升序），刻意不叫 order（SQLite 关键字）。
    version: 12,
    statements: [
      `CREATE TABLE IF NOT EXISTS board (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         description TEXT,
         status TEXT NOT NULL DEFAULT 'active',
         archived_at TEXT,
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         UNIQUE (project_id, name)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_board_project ON board (project_id, status, created_at)`,
      `CREATE TABLE IF NOT EXISTS board_column (
         id TEXT PRIMARY KEY,
         board_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         order_key INTEGER NOT NULL,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         FOREIGN KEY (board_id) REFERENCES board (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_board_column_board ON board_column (board_id, order_key)`,
      `CREATE TABLE IF NOT EXISTS card (
         id TEXT PRIMARY KEY,
         board_id TEXT NOT NULL,
         column_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         title TEXT NOT NULL,
         detail TEXT NOT NULL DEFAULT '',
         assignee TEXT,
         deps_json TEXT NOT NULL DEFAULT '[]',
         status TEXT NOT NULL DEFAULT 'open',
         order_key INTEGER NOT NULL,
         rev INTEGER NOT NULL DEFAULT 1,
         archived_at TEXT,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         FOREIGN KEY (board_id) REFERENCES board (id),
         FOREIGN KEY (column_id) REFERENCES board_column (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_card_column_order ON card (column_id, order_key, id)`,
      `CREATE INDEX IF NOT EXISTS idx_card_board ON card (board_id, status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_card_assignee ON card (project_id, assignee, status)`,
      `CREATE TABLE IF NOT EXISTS card_activity (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         card_id TEXT NOT NULL,
         rev INTEGER NOT NULL,
         action TEXT NOT NULL,
         actor TEXT NOT NULL,
         detail_json TEXT NOT NULL DEFAULT '{}',
         at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_card_activity_board ON card_activity (board_id, at)`,
      `CREATE INDEX IF NOT EXISTS idx_card_activity_card ON card_activity (card_id, at)`,
    ],
  },
  {
    // P5 T5.4/T5.5：百科页面 + 版本（每次保存新增一行，绝不改历史）+ FTS5 trigram。
    // wiki_fts 的 rowid 与 wiki_page 的隐式 rowid 对齐，检索时 JOIN p.rowid = wiki_fts.rowid。
    version: 13,
    statements: [
      `CREATE TABLE IF NOT EXISTS wiki_page (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         title TEXT NOT NULL,
         slug TEXT NOT NULL,
         current_rev INTEGER NOT NULL DEFAULT 1,
         tags_json TEXT NOT NULL DEFAULT '[]',
         status TEXT NOT NULL DEFAULT 'active',
         archived_at TEXT,
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         UNIQUE (project_id, slug)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_wiki_page_project ON wiki_page (project_id, status, updated_at)`,
      `CREATE TABLE IF NOT EXISTS wiki_revision (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         page_id TEXT NOT NULL,
         rev INTEGER NOT NULL,
         title TEXT NOT NULL,
         body_md TEXT NOT NULL,
         tags_json TEXT NOT NULL DEFAULT '[]',
         author TEXT NOT NULL,
         note TEXT,
         created_at TEXT NOT NULL,
         UNIQUE (page_id, rev),
         FOREIGN KEY (page_id) REFERENCES wiki_page (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_wiki_revision_page ON wiki_revision (page_id, rev)`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS wiki_fts USING fts5(title, body, tokenize='trigram')`,
    ],
  },
  {
    // P6 T6.1：对外 API token。只存 sha256，明文只在创建时返回一次；
    // prefix 单独一列用于列表展示与按前缀查找（secret 仍靠常量时间比较）。
    version: 14,
    statements: [
      `CREATE TABLE IF NOT EXISTS api_token (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         prefix TEXT NOT NULL,
         hash TEXT NOT NULL,
         scopes_json TEXT NOT NULL DEFAULT '[]',
         created_at TEXT NOT NULL,
         last_used_at TEXT,
         revoked_at TEXT,
         UNIQUE (project_id, prefix)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_api_token_project ON api_token (project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_api_token_hash ON api_token (hash)`,
    ],
  },
  {
    // P9：人工账号。与 worker 的 account 不同，human 是项目内的参与者身份：
    // 无密码、不绑工人；通过 channel_human_member 加入频道，消息 kind='human'。
    version: 15,
    statements: [
      `CREATE TABLE IF NOT EXISTS human (
         id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         name TEXT NOT NULL,
         note TEXT,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL,
         UNIQUE (project_id, name)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_human_project ON human (project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS channel_human_member (
         channel_id TEXT NOT NULL,
         human_id TEXT NOT NULL,
         joined_at TEXT NOT NULL,
         PRIMARY KEY (channel_id, human_id),
         FOREIGN KEY (channel_id) REFERENCES channel (id),
         FOREIGN KEY (human_id) REFERENCES human (id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_channel_human_member_human ON channel_human_member (human_id, channel_id)`,
    ],
  },
  {
    // P9：模板携带 kind，HR 模板从模板建工人时能建出 HR（P2 遗留项收口）。
    version: 16,
    statements: [`ALTER TABLE worker_template ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal'`],
  },
  {
    // P16 A3a：实验性 roleplay 配置；旧行补 '{}'，读取时归一为 {enabled:false,style:null}。
    // C1 的百科树顺延到 v18。
    version: 17,
    statements: [
      `ALTER TABLE worker ADD COLUMN roleplay_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE worker_template ADD COLUMN roleplay_json TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
  {
    // P16 C1：百科树。旧页保持 root（NULL）；不重建表，归档语义不变。
    version: 18,
    statements: [
      `ALTER TABLE wiki_page ADD COLUMN parent_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_wiki_page_parent ON wiki_page (project_id, parent_id)`,
    ],
  },
  {
    // P0-1：任务级会话策略；旧行默认 { perTask:false }。
    version: 19,
    statements: [`ALTER TABLE worker ADD COLUMN session_policy_json TEXT NOT NULL DEFAULT '{}'`],
  },
  {
    // P18：模板/工人显式选择的技能（只做优先加载提示；DSH 目录发现逻辑不变）。
    version: 20,
    statements: [
      `ALTER TABLE worker ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE worker_template ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
];

interface EventRow {
  seq: number;
  type: string;
  payload_json: string;
  at: string;
}

export interface AuditQuery {
  limit?: number;
  /** 精确类型；以 `*` 结尾表示前缀匹配（如 `admin/*`）。 */
  type?: string;
  since?: string;
  until?: string;
  /** 为 true 时不再限定默认审计类型（admin/budget/ext）。 */
  includeAllTypes?: boolean;
}

export interface ProjectStore {
  db: DatabaseSync;
  file: string;
  schemaVersion: number;
  /** 追加一条事件；`project_id` 由闭包绑定，调用方无法越权写入别的项目（R8）。 */
  appendEvent(type: string, payload: unknown): EventRecord;
  listEvents(since: number, limit: number): EventRecord[];
  /** 尾部事件（最新在前），按 `(project_id, seq)` 索引倒序取，避免顺序扫全表。 */
  recentEvents(limit: number): EventRecord[];
  /**
   * 审计流水（默认 admin/* + budget/* + ext/*），最新在前。
   * 数字参数等价于 `{ limit }`（兼容 P4 调用）。
   */
  listAudit(query?: number | AuditQuery): EventRecord[];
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
    recentEvents: (limit) => {
      const n = Math.min(Math.max(1, Math.trunc(limit)), 5_000);
      const rows = db
        .prepare(
          `SELECT seq, type, payload_json, at FROM event_log
           WHERE project_id = ?
           ORDER BY seq DESC LIMIT ?`,
        )
        .all(projectId, n) as unknown as EventRow[];
      return rows.map((row) => ({
        seq: row.seq,
        type: row.type,
        payload: JSON.parse(row.payload_json) as unknown,
        at: row.at,
      }));
    },
    listAudit: (query = {}) => {
      const options: AuditQuery = typeof query === 'number' ? { limit: query } : query;
      const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 100)), 500);
      const where: string[] = ['project_id = ?'];
      const params: Array<string | number> = [projectId];
      if (options.type !== undefined && options.type.length > 0) {
        if (options.type.endsWith('*')) {
          where.push(`type LIKE ?`);
          params.push(`${options.type.slice(0, -1)}%`);
        } else {
          where.push(`type = ?`);
          params.push(options.type);
        }
      } else if (options.includeAllTypes !== true) {
        where.push(`(type LIKE 'admin/%' OR type LIKE 'budget/%' OR type LIKE 'ext/%')`);
      }
      if (options.since !== undefined) {
        where.push(`at >= ?`);
        params.push(options.since);
      }
      if (options.until !== undefined) {
        where.push(`at <= ?`);
        params.push(options.until);
      }
      params.push(limit);
      const rows = db
        .prepare(
          `SELECT seq, type, payload_json, at FROM event_log
           WHERE ${where.join(' AND ')}
           ORDER BY seq DESC LIMIT ?`,
        )
        .all(...params) as unknown as EventRow[];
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
