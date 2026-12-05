import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MigrationError, readSchemaVersion, runMigrations, type Migration } from '../src/store/migrate.js';

const opened: DatabaseSync[] = [];
const dirs: string[] = [];

function tempDb(): DatabaseSync {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-migrate-'));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, 'test.db'));
  opened.push(db);
  return db;
}

afterEach(() => {
  while (opened.length > 0) opened.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const plan: Migration[] = [
  { version: 1, statements: [] },
  { version: 2, statements: [`CREATE TABLE demo (id TEXT PRIMARY KEY)`] },
  { version: 3, statements: [`ALTER TABLE demo ADD COLUMN note TEXT`] },
];

describe('migrator', () => {
  it('migrates an empty database to the plan head', () => {
    const db = tempDb();
    expect(readSchemaVersion(db)).toBe(0);
    expect(runMigrations(db, plan)).toBe(3);
    expect(readSchemaVersion(db)).toBe(3);
    const columns = db.prepare(`PRAGMA table_info(demo)`).all() as unknown as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toEqual(['id', 'note']);
  });

  it('replays from an older schema without duplicating work', () => {
    const db = tempDb();
    expect(runMigrations(db, plan, 1)).toBe(1);
    expect(runMigrations(db, plan)).toBe(3);
    expect(runMigrations(db, plan)).toBe(3);
    expect(readSchemaVersion(db)).toBe(3);
  });

  it('rolls back a failing migration and keeps the previous version', () => {
    const db = tempDb();
    runMigrations(db, plan, 2);
    const broken: Migration[] = [
      ...plan.slice(0, 2),
      { version: 3, statements: [`CREATE TABLE ok (id TEXT)`, `THIS IS NOT SQL`] },
    ];
    expect(() => runMigrations(db, broken)).toThrow(MigrationError);
    expect(readSchemaVersion(db)).toBe(2);
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as unknown as Array<{
      name: string;
    }>;
    expect(tables.map((table) => table.name)).not.toContain('ok');
  });

  it('refuses a non-contiguous plan', () => {
    const db = tempDb();
    expect(() =>
      runMigrations(db, [
        { version: 1, statements: [] },
        { version: 3, statements: [] },
      ]),
    ).toThrow(/不连续/u);
  });
});
