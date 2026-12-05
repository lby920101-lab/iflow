/**
 * 构造「真实旧库」：用构建产物里的迁移计划跑到目标版本（v7/v10/v13），
 * 再按该版本已存在的表写入样例数据。脚本不手写任何 DDL。
 *
 * 每个 insert 前都用 `PRAGMA table_info` 校验列存在——schema 一旦漂移，立即报错而不是静默漏数据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDb } from './db.mjs';
import { ensureDir } from './util.mjs';
import { loadStoreModules } from './upgrade.mjs';
import { projectDb, projectWorkspaces, projectAccounts } from './paths.mjs';

/** 各版本应存在的表（用于自检：迁移计划若变化，这里会失败提醒更新夹具）。 */
export const LEGACY_TABLES = {
  7: ['worker', 'channel', 'channel_member', 'message', 'worker_session', 'work_request', 'dispatch_lease', 'worker_template', 'handoff', 'dispatch_command', 'event_log'],
  10: ['model_price', 'usage_record', 'worker_budget', 'account'],
  13: ['schedule', 'work_window', 'price_window', 'board', 'board_column', 'card', 'card_activity', 'wiki_page', 'wiki_revision'],
};

function columnsOf(db, table) {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => String(row.name));
}

function insertRow(db, table, row) {
  const columns = columnsOf(db, table);
  if (columns.length === 0) throw new Error(`旧库缺少表 ${table}（迁移计划与夹具不一致）`);
  for (const key of Object.keys(row)) {
    if (!columns.includes(key)) throw new Error(`表 ${table} 没有列 ${key}（schema 漂移）`);
  }
  const names = Object.keys(row);
  const placeholders = names.map(() => '?').join(', ');
  db.prepare(`INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')}) VALUES (${placeholders})`).run(
    ...names.map((name) => row[name]),
  );
}

/**
 * 创建一个旧版本 home。
 * @param {{home:string,version:number,slug?:string,label?:string}} options
 */
export async function createLegacyHome(options) {
  const home = path.resolve(options.home);
  const version = options.version;
  const slug = options.slug ?? 'demo';
  const modules = await loadStoreModules();
  const projectId = randomUUID();
  const rootPath = path.join(home, 'projects', slug);
  ensureDir(projectAccounts(rootPath));
  ensureDir(path.join(projectWorkspaces(rootPath), 'legacy-worker'));

  const control = modules.openControlStore(home);
  control.insertProject({
    id: projectId,
    slug,
    name: options.label ?? `Legacy v${version}`,
    rootPath,
    maxConcurrentWorkers: 4,
    timezone: 'Asia/Shanghai',
    createdAt: '2026-11-01T00:00:00.000Z',
    archivedAt: null,
  });
  control.close();

  const db = modules.openSqlite(projectDb(rootPath));
  let applied;
  try {
    applied = modules.runMigrations(db, modules.PROJECT_MIGRATIONS, version);
    if (applied !== version) throw new Error(`构造旧库失败：期望 v${version}，实际 v${applied}`);
    seedLegacyProject(db, { projectId, version, rootPath });
  } finally {
    db.close();
  }

  // 凭据文件（升级/备份要保证它不丢）。
  const secretFile = path.join(projectAccounts(rootPath), 'acct-legacy.secret');
  fs.writeFileSync(secretFile, 'legacy-password-仅身份区分', { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(path.join(projectWorkspaces(rootPath), 'legacy-worker', 'notes.md'), '# legacy workspace\n', 'utf8');

  return { home, slug, projectId, rootPath, version, secretFile };
}

/** 写入与版本匹配的样例数据。 */
export function seedLegacyProject(db, { projectId, version, rootPath }) {
  const at = '2026-11-02T03:04:05.000Z';
  const workerOne = 'worker-alice';
  const workerTwo = 'worker-hr';
  insertRow(db, 'worker', {
    id: workerOne,
    project_id: projectId,
    name: 'Alice',
    kind: 'normal',
    persona: '旧库工人',
    preset_id: 'standard',
    model: 'deepseek-flash',
    params_json: '{}',
    tools_json: '{"bash":true}',
    listen_policy_json: '{}',
    status: 'idle',
    wait_reason: null,
    wait_until: null,
    attention_reason: null,
    status_version: 3,
    last_activity_at: at,
    workspace_path: path.join(projectWorkspaces(rootPath), workerOne),
    account_id: null,
    created_at: at,
  });
  insertRow(db, 'worker', {
    id: workerTwo,
    project_id: projectId,
    name: 'HR',
    kind: 'hr',
    persona: '旧库 HR',
    preset_id: 'standard',
    model: 'deepseek-flash',
    params_json: '{}',
    tools_json: '{}',
    listen_policy_json: '{}',
    status: 'idle',
    wait_reason: null,
    wait_until: null,
    attention_reason: null,
    status_version: 1,
    last_activity_at: at,
    workspace_path: path.join(projectWorkspaces(rootPath), workerTwo),
    account_id: null,
    created_at: at,
  });
  insertRow(db, 'worker_session', {
    session_id: 'session-legacy-1',
    worker_id: workerOne,
    project_id: projectId,
    cwd: path.join(projectWorkspaces(rootPath), workerOne),
    started_at: at,
    ended_at: at,
    exit_reason: 'turn_end',
    last_log_ref: null,
  });
  insertRow(db, 'worker_template', {
    id: 'tpl-legacy',
    project_id: projectId,
    name: '旧模板',
    persona: '模板',
    preset_id: 'standard',
    model: 'deepseek-flash',
    tools_json: '{}',
    listen_policy_json: '{}',
    default_budget_json: '{}',
    created_at: at,
  });
  insertRow(db, 'handoff', {
    id: 'handoff-legacy',
    project_id: projectId,
    from_worker_id: workerOne,
    to_worker_id: workerTwo,
    task: '旧库交接任务',
    context_refs_json: '[]',
    decisions_json: '[]',
    open_questions_json: '[]',
    artifacts_json: '[]',
    next_actions_json: '[]',
    budget_spent_cents: 0,
    created_at: at,
  });

  // 频道 + 成员 + 消息（含 FTS 行：检索在升级后仍应命中旧消息）
  insertRow(db, 'channel', {
    id: 'channel-general',
    project_id: projectId,
    name: 'general',
    topic: '旧库频道',
    msg_limit: 100,
    msg_count: 3,
    next_seq: 4,
    status: 'active',
    archived_at: null,
    created_by: workerOne,
    created_at: at,
  });
  insertRow(db, 'channel_member', {
    channel_id: 'channel-general',
    worker_id: workerOne,
    listen_level: 'full',
    joined_at: at,
    updated_by: workerOne,
    updated_at: at,
  });
  insertRow(db, 'channel_member', {
    channel_id: 'channel-general',
    worker_id: workerTwo,
    listen_level: 'mention',
    joined_at: at,
    updated_by: workerOne,
    updated_at: at,
  });
  const messages = [
    { id: 'msg-legacy-1', body: '旧库消息 协作频道' },
    { id: 'msg-legacy-2', body: 'hello from legacy' },
    { id: 'msg-legacy-3', body: '预算 42 分' },
  ];
  messages.forEach((message, index) => {
    insertRow(db, 'message', {
      id: message.id,
      channel_id: 'channel-general',
      seq: index + 1,
      sender: workerOne,
      kind: 'worker',
      body: message.body,
      mentions_json: '[]',
      refs_json: '[]',
      created_at: at,
    });
    const row = db.prepare('SELECT rowid AS rowid FROM message WHERE id = ?').get(message.id);
    db.prepare('INSERT INTO message_fts (rowid, body) VALUES (?, ?)').run(row.rowid, message.body);
  });

  insertRow(db, 'work_request', {
    id: 'work-legacy',
    project_id: projectId,
    worker_id: workerOne,
    source: 'manual',
    source_ref: null,
    priority: 'batch',
    status: 'queued',
    dedupe_key: 'legacy-work',
    payload_json: '{"task":"旧库任务"}',
    attempts: 0,
    next_attempt_at: null,
    defer_reason: null,
    created_at: at,
    settled_at: null,
  });
  insertRow(db, 'dispatch_lease', {
    id: 'lease-legacy',
    project_id: projectId,
    worker_id: workerOne,
    request_ids_json: '["work-legacy"]',
    acquired_at: at,
    heartbeat_at: at,
    expires_at: '2026-11-02T03:09:05.000Z',
    status: 'active',
  });
  insertRow(db, 'dispatch_command', {
    id: 'cmd-legacy',
    project_id: projectId,
    worker_id: workerOne,
    kind: 'pause',
    reason: '旧库指令',
    status: 'queued',
    created_at: at,
    delivered_at: null,
    acked_at: null,
  });
  insertRow(db, 'event_log', { project_id: projectId, type: 'project/created', payload_json: '{"slug":"demo"}', at });
  insertRow(db, 'event_log', { project_id: projectId, type: 'admin/legacy', payload_json: '{"action":"seed"}', at });

  if (version >= 10) {
    insertRow(db, 'usage_record', {
      id: 'usage-legacy-1',
      project_id: projectId,
      worker_id: workerOne,
      kind: 'usage',
      session_id: 'session-legacy-1',
      event_seq: 1,
      turn: 1,
      step: 1,
      attempt: 1,
      model: 'deepseek-flash',
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      total_tokens: 1200,
      input_per_mtok_cents: 200,
      output_per_mtok_cents: 800,
      cache_read_per_mtok_cents: 4,
      price_effective_from: '2026-01-01T00:00:00.000Z',
      multiplier_bp: 10000,
      price_window_id: null,
      base_cost_micros: 7_000_000,
      cost_micros: 7_000_000,
      cost_cents: 7,
      note: null,
      at,
      created_at: at,
    });
    insertRow(db, 'usage_record', {
      id: 'usage-legacy-2',
      project_id: projectId,
      worker_id: workerOne,
      kind: 'usage',
      session_id: 'session-legacy-1',
      event_seq: 2,
      turn: 1,
      step: 2,
      attempt: 1,
      model: 'deepseek-flash',
      input_tokens: 500,
      output_tokens: 100,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      total_tokens: 600,
      input_per_mtok_cents: 200,
      output_per_mtok_cents: 800,
      cache_read_per_mtok_cents: 4,
      price_effective_from: '2026-01-01T00:00:00.000Z',
      multiplier_bp: 10000,
      price_window_id: null,
      base_cost_micros: 5_000_000,
      cost_micros: 5_000_000,
      cost_cents: 5,
      note: null,
      at,
      created_at: at,
    });
    insertRow(db, 'worker_budget', {
      worker_id: workerOne,
      project_id: projectId,
      currency: 'CNY',
      total_cents: 5000,
      per_task_cents: 500,
      period: 'total',
      warn_ratio_bp: 8000,
      warned_at: null,
      updated_at: at,
    });
    insertRow(db, 'account', {
      id: 'acct-legacy',
      project_id: projectId,
      name: 'ops',
      note: '旧库账户',
      secret_ref: path.join(projectAccounts(rootPath), 'acct-legacy.secret'),
      created_at: at,
      updated_at: at,
    });
  }

  if (version >= 13) {
    insertRow(db, 'schedule', {
      id: 'schedule-legacy',
      project_id: projectId,
      worker_id: workerOne,
      kind: 'once',
      expr: '2026-11-03T00:00:00.000Z',
      tz: 'Asia/Shanghai',
      catchup: 'skip',
      payload_json: '{}',
      enabled: 1,
      next_run_at: '2026-11-03T00:00:00.000Z',
      last_run_at: null,
      created_at: at,
      updated_at: at,
    });
    insertRow(db, 'work_window', {
      id: 'window-legacy',
      project_id: projectId,
      weekdays_json: '[1,2,3,4,5]',
      start_min: 540,
      end_min: 720,
      tz: 'Asia/Shanghai',
      enforce: 'batch',
      enabled: 1,
      created_at: at,
    });
    insertRow(db, 'price_window', {
      id: 'price-legacy',
      project_id: projectId,
      model: 'deepseek-flash',
      weekdays_json: '[1,2,3,4,5]',
      start_min: 540,
      end_min: 720,
      tz: 'Asia/Shanghai',
      multiplier_bp: 12000,
      enabled: 1,
      created_at: at,
    });
    insertRow(db, 'board', {
      id: 'board-legacy',
      project_id: projectId,
      name: '旧看板',
      description: 'v13 看板',
      status: 'active',
      archived_at: null,
      created_by: workerOne,
      created_at: at,
      updated_at: at,
    });
    insertRow(db, 'board_column', {
      id: 'column-todo',
      board_id: 'board-legacy',
      project_id: projectId,
      name: 'Todo',
      order_key: 1000,
      created_at: at,
      updated_at: at,
    });
    insertRow(db, 'card', {
      id: 'card-legacy',
      board_id: 'board-legacy',
      column_id: 'column-todo',
      project_id: projectId,
      title: '旧卡片',
      detail: '来自 v13',
      assignee: workerOne,
      deps_json: '[]',
      status: 'open',
      order_key: 1000,
      rev: 1,
      archived_at: null,
      created_at: at,
      updated_at: at,
    });
    insertRow(db, 'card_activity', {
      id: 'activity-legacy',
      project_id: projectId,
      board_id: 'board-legacy',
      card_id: 'card-legacy',
      rev: 1,
      action: 'create',
      actor: workerOne,
      detail_json: '{}',
      at,
    });
    insertRow(db, 'wiki_page', {
      id: 'wiki-legacy',
      project_id: projectId,
      title: '旧百科页',
      slug: 'legacy-wiki',
      current_rev: 2,
      tags_json: '["legacy"]',
      status: 'active',
      archived_at: null,
      created_by: workerOne,
      created_at: at,
      updated_at: at,
    });
    insertRow(db, 'wiki_revision', {
      id: 'wiki-rev-1',
      project_id: projectId,
      page_id: 'wiki-legacy',
      rev: 1,
      title: '旧百科页',
      body_md: '# 旧百科页\n\n第一版。',
      tags_json: '[]',
      author: workerOne,
      note: null,
      created_at: at,
    });
    insertRow(db, 'wiki_revision', {
      id: 'wiki-rev-2',
      project_id: projectId,
      page_id: 'wiki-legacy',
      rev: 2,
      title: '旧百科页',
      body_md: '# 旧百科页\n\n第二版：协作说明。',
      tags_json: '["legacy"]',
      author: workerOne,
      note: 'second',
      created_at: at,
    });
    const page = db.prepare('SELECT rowid AS rowid FROM wiki_page WHERE id = ?').get('wiki-legacy');
    db.prepare('INSERT INTO wiki_fts (rowid, title, body) VALUES (?, ?, ?)').run(page.rowid, '旧百科页', '第二版：协作说明。');
  }

  return { projectId };
}

/** 只读检查：旧库是否包含某版本应有的表。 */
export function assertLegacyShape(file, version) {
  const db = openDb(file);
  try {
    const names = new Set(
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
        .all()
        .map((row) => String(row.name)),
    );
    const missing = [];
    for (const [target, tables] of Object.entries(LEGACY_TABLES)) {
      if (Number(target) > version) continue;
      for (const table of tables) if (!names.has(table)) missing.push(table);
    }
    return { ok: missing.length === 0, missing };
  } finally {
    db.close();
  }
}
