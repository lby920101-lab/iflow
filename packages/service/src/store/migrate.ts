import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from './transaction.js';

/** 一条按版本顺序执行的迁移；失败即回滚（overall.md §3.6）。 */
export interface Migration {
  version: number;
  statements: string[];
}

const META_TABLE = `CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
const META_KEY = 'schema_version';

/** 迁移失败，携带失败的版本与原始错误（错误码未变）。 */
export class MigrationError extends Error {
  constructor(
    readonly version: number,
    cause: unknown,
  ) {
    super(`数据库迁移到 v${version} 失败`, { cause });
    this.name = 'MigrationError';
  }
}

/** 当前 schema 版本；`_meta` 不存在或损坏时视为 0（全新库）。 */
export function readSchemaVersion(db: DatabaseSync): number {
  try {
    const row = db.prepare(`SELECT value FROM _meta WHERE key = ?`).get(META_KEY) as { value?: unknown } | undefined;
    const parsed = Number(row?.value);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

/** 迁移列表必须是连续且升序的版本号，避免“跳版本”造成不可重放。 */
export function assertMigrationPlan(migrations: readonly Migration[]): void {
  let expected = 1;
  for (const migration of migrations) {
    if (migration.version !== expected) {
      throw new Error(`迁移计划不连续：期望 v${expected}，实际 v${migration.version}`);
    }
    expected += 1;
  }
}

/**
 * 顺序迁移到目标版本（缺省为计划里的最高版本）。
 * 每个版本一个事务；`_meta.schema_version` 在同一事务里更新，失败回滚。
 */
export function runMigrations(db: DatabaseSync, migrations: readonly Migration[], target?: number): number {
  assertMigrationPlan(migrations);
  db.exec(META_TABLE);
  let current = readSchemaVersion(db);
  const goal = target ?? migrations.at(-1)?.version ?? 0;
  if (goal > (migrations.at(-1)?.version ?? 0)) {
    throw new Error(`目标版本 v${goal} 超出迁移计划`);
  }
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    if (migration.version > goal) break;
    try {
      withTransaction(db, () => {
        for (const statement of migration.statements) db.exec(statement);
        db.prepare(
          `INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        ).run(META_KEY, String(migration.version));
      });
      current = migration.version;
    } catch (error) {
      throw new MigrationError(migration.version, error);
    }
  }
  return current;
}
