import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openControlStore, type ControlStore } from '../src/store/control.js';

const stores: ControlStore[] = [];
const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-control-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe('control plane schema', () => {
  it('migrates a fresh database to v3 with the default timezone', () => {
    const home = tempDir();
    const store = openControlStore(home);
    stores.push(store);
    expect(store.schemaVersion).toBe(3);

    store.insertProject({
      id: 'p1',
      slug: 'legacy-free',
      name: 'P1',
      rootPath: path.join(home, 'projects', 'legacy-free'),
      maxConcurrentWorkers: 4,
      timezone: 'Asia/Shanghai',
      createdAt: '2026-12-05T00:00:00.000Z',
      archivedAt: null,
    });
    expect(store.findProjectBySlug('legacy-free')?.timezone).toBe('Asia/Shanghai');
  });

  it('upgrades a v2 database in place and backfills timezone without losing rows', () => {
    const home = tempDir();
    const file = path.join(home, 'control.db');
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    legacy.prepare(`INSERT INTO _meta (key, value) VALUES ('schema_version', '2')`).run();
    legacy.exec(`CREATE TABLE project (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL,
      max_concurrent_workers INTEGER NOT NULL DEFAULT 4,
      created_at TEXT NOT NULL,
      archived_at TEXT
    )`);
    legacy
      .prepare(
        `INSERT INTO project (id, slug, name, root_path, max_concurrent_workers, created_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('old', 'old-project', 'Old', path.join(home, 'projects', 'old-project'), 6, '2026-12-01T00:00:00.000Z', null);
    legacy.close();

    const store = openControlStore(home);
    stores.push(store);
    expect(store.schemaVersion).toBe(3);
    const project = store.findProjectBySlug('old-project');
    expect(project?.timezone).toBe('Asia/Shanghai');
    expect(project?.maxConcurrentWorkers).toBe(6);

    store.updateProject('old-project', { timezone: 'Europe/Berlin' });
    expect(store.findProjectBySlug('old-project')?.timezone).toBe('Europe/Berlin');
  });
});
