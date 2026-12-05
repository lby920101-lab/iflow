/**
 * SQLite 只读/快照工具。
 *
 * 关键约束（p7 §7）：备份一律 `VACUUM INTO`，不热拷 `.db`（会丢 WAL 尾部）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureDir } from './util.mjs';

/** 打开数据库（默认读写，busy_timeout 5s）。 */
export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

/** SQL 字符串字面量转义（仅用于 SQLite 不接受参数的位置，如 ATTACH 文件名）。 */
export function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * 一致性快照：`VACUUM INTO` 在一个读事务里重建目标库，
 * 已提交但未 checkpoint 的 WAL 内容也会包含进来（overall §3.6 / p7 §7）。
 */
export function vacuumInto(sourceFile, destFile) {
  if (fs.existsSync(destFile)) throw new Error(`快照目标已存在: ${destFile}`);
  ensureDir(path.dirname(destFile));
  const db = openDb(sourceFile);
  try {
    // VACUUM INTO 的目标是表达式；优先用参数绑定，失败再退回转义字面量。
    try {
      db.prepare('VACUUM INTO ?').run(destFile);
    } catch {
      db.exec(`VACUUM INTO ${sqlString(destFile)}`);
    }
  } finally {
    db.close();
  }
  return destFile;
}

/** `PRAGMA integrity_check`；返回 `{ ok, messages }`。 */
export function integrityCheck(file) {
  const db = openDb(file);
  try {
    const rows = db.prepare('PRAGMA integrity_check').all();
    const messages = rows.map((row) => String(Object.values(row)[0]));
    return { ok: messages.length === 1 && messages[0] === 'ok', messages };
  } catch (error) {
    return { ok: false, messages: [String(error)] };
  } finally {
    db.close();
  }
}

/** `_meta.schema_version`；没有 `_meta` 返回 0（与迁移器一致）。 */
export function schemaVersionOf(file) {
  const db = openDb(file);
  try {
    const row = db.prepare(`SELECT value FROM _meta WHERE key = 'schema_version'`).get();
    const parsed = Number(row?.value);
    return Number.isInteger(parsed) ? parsed : 0;
  } catch {
    return 0;
  } finally {
    db.close();
  }
}

/**
 * 业务表清单：排除 sqlite 内部表与 FTS 影子表（`*_fts_*`）。
 * 名称直接来自 `sqlite_master`，不维护硬编码列表。
 */
export function businessTables(db) {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%\\_fts\\_%' ESCAPE '\\'
       ORDER BY name`,
    )
    .all();
  return rows.map((row) => String(row.name));
}

/** 每张业务表的行数；表打不开时记 -1（便于发现损坏）。 */
export function tableCounts(file) {
  const db = openDb(file);
  const counts = {};
  try {
    for (const table of businessTables(db)) {
      try {
        const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replaceAll('"', '""')}"`).get();
        counts[table] = Number(row?.n ?? 0);
      } catch {
        counts[table] = -1;
      }
    }
  } finally {
    db.close();
  }
  return counts;
}

/** 读控制面项目注册表（只读，用当前 schema；旧库字段可能少，容错处理）。 */
export function readProjectRegistry(controlFile) {
  const db = openDb(controlFile);
  try {
    const columns = db
      .prepare(`PRAGMA table_info(project)`)
      .all()
      .map((row) => String(row.name));
    if (columns.length === 0) return [];
    const rows = db.prepare(`SELECT * FROM project ORDER BY created_at`).all();
    return rows.map((row) => ({
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      rootPath: String(row.root_path),
      createdAt: row.created_at === null || row.created_at === undefined ? null : String(row.created_at),
      archivedAt: row.archived_at === null || row.archived_at === undefined ? null : String(row.archived_at),
      timezone: columns.includes('timezone') ? String(row.timezone ?? '') : null,
    }));
  } finally {
    db.close();
  }
}

/** 把 restore 后的控制面 root_path 改到目标 home（便携迁移的关键一步）。 */
export function rewriteProjectRoots(controlFile, mapping) {
  const db = openDb(controlFile);
  try {
    const statement = db.prepare(`UPDATE project SET root_path = ? WHERE slug = ?`);
    for (const [slug, rootPath] of Object.entries(mapping)) statement.run(rootPath, slug);
  } finally {
    db.close();
  }
}

/** 读取某表主键数量（token/预算等关键表校验用）。 */
export function count(file, table, where = '1=1') {
  const db = openDb(file);
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`).get()?.n ?? 0);
  } catch {
    return -1;
  } finally {
    db.close();
  }
}

/** 逐表比较：返回 `{ table: {before, after, ok} }`；新增表算 ok（0 行）。 */
export function compareCounts(before, after) {
  const rows = {};
  for (const table of Object.keys(before)) {
    rows[table] = { before: before[table], after: after[table] ?? 0, ok: before[table] === (after[table] ?? 0) };
  }
  for (const table of Object.keys(after)) {
    if (!(table in before)) rows[table] = { before: null, after: after[table], ok: true, added: true };
  }
  return rows;
}
