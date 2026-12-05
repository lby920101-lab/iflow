import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqlite } from '../src/store/connection.js';
import { openProjectStore } from '../src/store/project.js';
import { AsyncTransactionError, withTransaction } from '../src/store/transaction.js';

const opened: DatabaseSync[] = [];
const dirs: string[] = [];

function tempFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-tx-'));
  dirs.push(dir);
  return path.join(dir, 'test.db');
}

function db(file = tempFile()): DatabaseSync {
  const database = openSqlite(file);
  opened.push(database);
  return database;
}

afterEach(() => {
  while (opened.length > 0) opened.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe('withTransaction', () => {
  it('commits the callback result and persists writes', () => {
    const database = db();
    database.exec(`CREATE TABLE demo (id TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    const result = withTransaction(database, () => {
      database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('a', '1');
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(database.isTransaction).toBe(false);
    expect((database.prepare(`SELECT value FROM demo WHERE id = ?`).get('a') as { value: string }).value).toBe('1');
  });

  it('rolls back every write when the callback throws', () => {
    const database = db();
    database.exec(`CREATE TABLE demo (id TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    withTransaction(database, () => {
      database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('kept', '1');
    });
    expect(() =>
      withTransaction(database, () => {
        database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('dropped', '2');
        database.prepare(`DELETE FROM demo WHERE id = ?`).run('kept');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(database.isTransaction).toBe(false);
    expect(database.prepare(`SELECT id FROM demo ORDER BY id`).all()).toEqual([{ id: 'kept' }]);
  });

  it('uses savepoints for nesting so an inner failure does not roll back the outer scope', () => {
    const database = db();
    database.exec(`CREATE TABLE demo (id TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    withTransaction(database, () => {
      database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('outer', '1');
      try {
        withTransaction(database, () => {
          database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('inner', '2');
          throw new Error('inner boom');
        });
      } catch {
        // 内层失败被外层吞掉：只回滚 savepoint。
      }
      database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('outer-2', '3');
    });
    expect(database.prepare(`SELECT id FROM demo ORDER BY id`).all()).toEqual([{ id: 'outer' }, { id: 'outer-2' }]);
  });

  it('commits nested savepoints with the outer transaction', () => {
    const database = db();
    database.exec(`CREATE TABLE demo (id TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    withTransaction(database, () => {
      withTransaction(database, () => {
        database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('nested', '1');
      });
    });
    expect(database.prepare(`SELECT id FROM demo`).all()).toEqual([{ id: 'nested' }]);
  });

  it('rejects an async callback and rolls back instead of committing across await', () => {
    const database = db();
    database.exec(`CREATE TABLE demo (id TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    expect(() =>
      withTransaction(database, async () => {
        database.prepare(`INSERT INTO demo (id, value) VALUES (?, ?)`).run('async', '1');
      }),
    ).toThrow(AsyncTransactionError);
    expect(database.isTransaction).toBe(false);
    expect(database.prepare(`SELECT id FROM demo`).all()).toEqual([]);
  });

  it('takes BEGIN IMMEDIATE so a concurrent writer is rejected immediately', () => {
    const file = tempFile();
    const first = db(file);
    first.exec(`CREATE TABLE demo (id TEXT PRIMARY KEY)`);
    const second = db(file);
    second.exec('PRAGMA busy_timeout = 0');
    withTransaction(first, () => {
      expect(() => second.exec('BEGIN IMMEDIATE')).toThrow(/SQLITE_BUSY|database is locked/iu);
    });
  });

  it('wraps appendEvent so event rows participate in the caller transaction', () => {
    const file = tempFile();
    const store = openProjectStore(file, 'project-1');
    try {
      expect(() =>
        withTransaction(store.db, () => {
          store.appendEvent('demo/rolled-back', { ok: true });
          throw new Error('rollback');
        }),
      ).toThrow('rollback');
      expect(store.listEvents(0, 10)).toEqual([]);

      withTransaction(store.db, () => {
        store.appendEvent('demo/committed', { ok: true });
      });
      expect(store.listEvents(0, 10).map((event) => event.type)).toEqual(['demo/committed']);
    } finally {
      store.close();
    }
  });
});
