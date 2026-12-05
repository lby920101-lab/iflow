import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_VERSION } from '@iflow/shared';

/** 一条按版本顺序执行的迁移；失败即回滚（overall.md §3.6）。 */
interface Migration {
  version: number;
  statements: string[];
}

/**
 * P0 只验证迁移链路：`_meta` 表记录 schema_version。
 * 控制面真实表（project / schema_version ...）在 P1 落 T1.1。
 */
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
      `INSERT INTO _meta (key, value) VALUES ('schema_version', '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ],
  },
];

export interface ControlDb {
  db: DatabaseSync;
  file: string;
  schemaVersion: number;
  close(): void;
}

export class MigrationError extends Error {
  constructor(
    readonly version: number,
    cause: unknown,
  ) {
    super(`数据库迁移到 v${version} 失败`, { cause });
    this.name = 'MigrationError';
  }
}

function readSchemaVersion(db: DatabaseSync): number {
  try {
    const row = db.prepare(`SELECT value FROM _meta WHERE key = 'schema_version'`).get() as
      | { value?: unknown }
      | undefined;
    const parsed = Number(row?.value);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    // _meta 还不存在：全新库。
    return 0;
  }
}

/** 顺序迁移到 SCHEMA_VERSION；每个版本一个事务。 */
export function migrate(db: DatabaseSync, target: number = SCHEMA_VERSION): number {
  let current = readSchemaVersion(db);
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    if (migration.version > target) break;
    db.exec('BEGIN');
    try {
      for (const statement of migration.statements) db.exec(statement);
      db.exec('COMMIT');
      current = migration.version;
    } catch (error) {
      db.exec('ROLLBACK');
      throw new MigrationError(migration.version, error);
    }
  }
  return current;
}

export function openControlDb(home: string): ControlDb {
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'control.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  const schemaVersion = migrate(db);
  let closed = false;
  return {
    db,
    file,
    schemaVersion,
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

/** 健康检查用：库能读且 schema_version 已达预期。 */
export function checkDb(db: DatabaseSync): boolean {
  try {
    db.prepare('SELECT 1 AS ok').get();
    return true;
  } catch {
    return false;
  }
}
