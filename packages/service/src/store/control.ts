import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_PROJECT_TIMEZONE, type Project } from '@iflow/shared';
import { openSqlite } from './connection.js';
import { runMigrations, type Migration } from './migrate.js';

/**
 * 控制面迁移：v1 = `_meta`（由迁移器建立），v2 = `project` 注册表，
 * v3 = `project.timezone`（调度/时间窗按项目时区求值，overall.md §5）。
 *
 * P7：导出 `CONTROL_MIGRATIONS`，升级脚本用 `runMigrations(db, list, target)` 造旧控制面。
 */
export const CONTROL_MIGRATIONS: Migration[] = [
  { version: 1, statements: [] },
  {
    version: 2,
    statements: [
      `CREATE TABLE IF NOT EXISTS project (
         id TEXT PRIMARY KEY,
         slug TEXT NOT NULL UNIQUE,
         name TEXT NOT NULL,
         root_path TEXT NOT NULL,
         max_concurrent_workers INTEGER NOT NULL DEFAULT 4,
         created_at TEXT NOT NULL,
         archived_at TEXT
       )`,
      `CREATE INDEX IF NOT EXISTS idx_project_archived ON project (archived_at)`,
    ],
  },
  {
    version: 3,
    statements: [`ALTER TABLE project ADD COLUMN timezone TEXT NOT NULL DEFAULT '${DEFAULT_PROJECT_TIMEZONE}'`],
  },
];

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  root_path: string;
  max_concurrent_workers: number;
  timezone: string;
  created_at: string;
  archived_at: string | null;
}

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    rootPath: row.root_path,
    maxConcurrentWorkers: row.max_concurrent_workers,
    timezone: row.timezone,
    createdAt: row.created_at,
    archivedAt: row.archived_at,
  };
}

export interface ProjectUpdate {
  name?: string;
  maxConcurrentWorkers?: number;
  timezone?: string;
  /** `undefined` = 不改；`null` = 取消归档；字符串 = 归档时间。 */
  archivedAt?: string | null;
}

export interface ControlStore {
  db: DatabaseSync;
  file: string;
  schemaVersion: number;
  listProjects(includeArchived: boolean): Project[];
  findProjectBySlug(slug: string): Project | undefined;
  findProjectById(id: string): Project | undefined;
  insertProject(project: Project): void;
  updateProject(slug: string, patch: ProjectUpdate): Project | undefined;
  close(): void;
}

export function openControlStore(home: string): ControlStore {
  const file = path.join(home, 'control.db');
  const db = openSqlite(file);
  const schemaVersion = runMigrations(db, CONTROL_MIGRATIONS);
  let closed = false;
  const selectBySlug = (slug: string): Project | undefined => {
    const row = db.prepare(`SELECT * FROM project WHERE slug = ?`).get(slug) as unknown as ProjectRow | undefined;
    return row ? toProject(row) : undefined;
  };

  return {
    db,
    file,
    schemaVersion,
    listProjects: (includeArchived) => {
      const sql = includeArchived
        ? `SELECT * FROM project ORDER BY created_at`
        : `SELECT * FROM project WHERE archived_at IS NULL ORDER BY created_at`;
      return (db.prepare(sql).all() as unknown as ProjectRow[]).map(toProject);
    },
    findProjectBySlug: (slug) => selectBySlug(slug),
    findProjectById: (id) => {
      const row = db.prepare(`SELECT * FROM project WHERE id = ?`).get(id) as unknown as ProjectRow | undefined;
      return row ? toProject(row) : undefined;
    },
    insertProject: (project) => {
      db.prepare(
        `INSERT INTO project (id, slug, name, root_path, max_concurrent_workers, timezone, created_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        project.id,
        project.slug,
        project.name,
        project.rootPath,
        project.maxConcurrentWorkers,
        project.timezone,
        project.createdAt,
        project.archivedAt,
      );
    },
    updateProject: (slug, patch) => {
      const sets: string[] = [];
      const values: Array<string | number | null> = [];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.maxConcurrentWorkers !== undefined) {
        sets.push('max_concurrent_workers = ?');
        values.push(patch.maxConcurrentWorkers);
      }
      if (patch.timezone !== undefined) {
        sets.push('timezone = ?');
        values.push(patch.timezone);
      }
      if (patch.archivedAt !== undefined) {
        sets.push('archived_at = ?');
        values.push(patch.archivedAt);
      }
      if (sets.length === 0) return selectBySlug(slug);
      values.push(slug);
      db.prepare(`UPDATE project SET ${sets.join(', ')} WHERE slug = ?`).run(...values);
      return selectBySlug(slug);
    },
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
