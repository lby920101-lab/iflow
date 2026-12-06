import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { Project, WikiPage, WikiPageDetail, WikiTree } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';
import { readSchemaVersion, runMigrations } from '../src/store/migrate.js';
import { PROJECT_MIGRATIONS } from '../src/store/project.js';

const running: StartedService[] = [];
const homes: string[] = [];
const dirs: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

async function start(): Promise<StartedService> {
  const service = await startService({
    home: tempDir('iflow-wiki-tree-home-'),
    dshHome: tempDir('iflow-wiki-tree-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    tick: { intervalMs: 60_000 },
  });
  running.push(service);
  return service;
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

async function createProject(service: StartedService, slug = 'tree'): Promise<Project> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, timezone: 'Asia/Shanghai' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

async function createPage(
  service: StartedService,
  slug: string,
  title: string,
  parentId?: string | null,
): Promise<WikiPage> {
  const response = await api(service, `/v1/projects/${slug}/wiki/pages`, {
    method: 'POST',
    body: JSON.stringify({ title, ...(parentId === undefined ? {} : { parentId }) }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as WikiPageDetail).page;
}

async function tree(service: StartedService, slug: string, includeArchived = false): Promise<WikiTree> {
  const response = await api(
    service,
    `/v1/projects/${slug}/wiki/tree${includeArchived ? '?includeArchived=1' : ''}`,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as WikiTree;
}

function titles(nodes: WikiTree['items']): string[] {
  return nodes.map((node) => node.page.title);
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('wiki tree (P16 C1)', () => {
  it('migrates a v17 wiki_page to v18 with parent_id null', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-wiki-tree-migrate-'));
    dirs.push(dir);
    const db = new DatabaseSync(path.join(dir, 'project.db'));
    try {
      expect(runMigrations(db, PROJECT_MIGRATIONS, 17)).toBe(17);
      db.prepare(
        `INSERT INTO wiki_page (id, project_id, title, slug, current_rev, tags_json, status, archived_at, created_by, created_at, updated_at)
         VALUES ('old-page', 'p1', '旧页', 'old', 1, '[]', 'active', NULL, 'user', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      ).run();
      expect(readSchemaVersion(db)).toBe(17);
      expect(runMigrations(db, PROJECT_MIGRATIONS, 18)).toBe(18);
      expect(readSchemaVersion(db)).toBe(18);
      const columns = db.prepare(`PRAGMA table_info(wiki_page)`).all() as unknown as Array<{ name: string }>;
      expect(columns.map((column) => column.name)).toContain('parent_id');
      expect(db.prepare(`SELECT parent_id FROM wiki_page WHERE id = 'old-page'`).get()).toMatchObject({
        parent_id: null,
      });
      const indexes = db.prepare(`PRAGMA index_list(wiki_page)`).all() as unknown as Array<{ name: string }>;
      expect(indexes.map((index) => index.name)).toContain('idx_wiki_page_parent');
    } finally {
      db.close();
    }
  });

  it('creates, moves, guards cycles/depth and returns a nested tree', async () => {
    const service = await start();
    await createProject(service, 'tree');
    const root = await createPage(service, 'tree', 'Root');
    expect(root.parentId).toBeNull();
    const child = await createPage(service, 'tree', 'Child', root.id);
    const grandchild = await createPage(service, 'tree', 'Grandchild', child.id);
    expect(child.parentId).toBe(root.id);

    const initial = await tree(service, 'tree');
    expect(titles(initial.items)).toEqual(['Root']);
    expect(initial.items[0]?.children[0]?.page.title).toBe('Child');
    expect(initial.items[0]?.children[0]?.children[0]?.page.title).toBe('Grandchild');

    const listed = (await (await api(service, '/v1/projects/tree/wiki/pages?includeArchived=1')).json()) as {
      items: WikiPage[];
    };
    expect(listed.items.find((page) => page.id === child.id)?.parentId).toBe(root.id);

    // 移动到根
    const moved = await api(service, `/v1/projects/tree/wiki/pages/${child.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: null }),
    });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as WikiPageDetail).page.parentId).toBeNull();
    const roots = await tree(service, 'tree');
    expect(titles(roots.items).sort()).toEqual(['Child', 'Root']);
    expect(roots.items.find((node) => node.page.id === child.id)?.children[0]?.page.id).toBe(grandchild.id);

    // 自己的后代下 → 400 cycle（child 仍是 grandchild 的祖先）
    const cycle = await api(service, `/v1/projects/tree/wiki/pages/${child.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: grandchild.id }),
    });
    expect(cycle.status).toBe(400);
    expect(((await cycle.json()) as { error: { details: { code: string } } }).error.details.code).toBe('wiki_tree_cycle');
    const self = await api(service, `/v1/projects/tree/wiki/pages/${child.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: child.id }),
    });
    expect(self.status).toBe(400);
    expect(((await self.json()) as { error: { details: { code: string } } }).error.details.code).toBe('wiki_tree_cycle');

    // 父级不存在
    const missing = await api(service, `/v1/projects/tree/wiki/pages/${root.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: 'missing-parent' }),
    });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'wiki_parent_not_found',
    );

    // 深度 8：Root(1) + 7 层子；第 9 层拒绝
    let parent = root;
    for (let depth = 2; depth <= 8; depth += 1) {
      parent = await createPage(service, 'tree', `Level ${depth}`, parent.id);
    }
    const tooDeep = await api(service, '/v1/projects/tree/wiki/pages', {
      method: 'POST',
      body: JSON.stringify({ title: 'Level 9', parentId: parent.id }),
    });
    expect(tooDeep.status).toBe(400);
    expect(((await tooDeep.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'wiki_tree_depth_exceeded',
    );

    // 移动一棵子树到第 8 层下同样超限
    const side = await createPage(service, 'tree', 'Side');
    const sideChild = await createPage(service, 'tree', 'Side child', side.id);
    const moveDeep = await api(service, `/v1/projects/tree/wiki/pages/${side.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: parent.id }),
    });
    expect(moveDeep.status).toBe(400);
    expect(((await moveDeep.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'wiki_tree_depth_exceeded',
    );
    // 子树本身仍完整
    expect((await tree(service, 'tree')).items.find((node) => node.page.id === side.id)?.children[0]?.page.id).toBe(
      sideChild.id,
    );

    // 跨项目 parent 视为不存在
    await createProject(service, 'other');
    const otherPage = await createPage(service, 'other', 'Other');
    const cross = await api(service, `/v1/projects/tree/wiki/pages/${root.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: otherPage.id }),
    });
    expect(cross.status).toBe(400);
    expect(((await cross.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'wiki_parent_not_found',
    );

    const empty = await start();
    await createProject(empty, 'empty');
    expect(await tree(empty, 'empty')).toEqual({ items: [] });
  });

  it('filters archived nodes, promotes active children, and keeps archived pages readable', async () => {
    const service = await start();
    await createProject(service, 'archive');
    const root = await createPage(service, 'archive', 'Root');
    const child = await createPage(service, 'archive', 'Child', root.id);
    const grandchild = await createPage(service, 'archive', 'Grandchild', child.id);
    const archived = await api(service, `/v1/projects/archive/wiki/pages/${child.id}/archive`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(archived.status).toBe(200);

    // 归档页不能作为新页/移动父级
    const createUnderArchived = await api(service, '/v1/projects/archive/wiki/pages', {
      method: 'POST',
      body: JSON.stringify({ title: 'Under archived', parentId: child.id }),
    });
    expect(createUnderArchived.status).toBe(400);
    expect(((await createUnderArchived.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'wiki_parent_archived',
    );
    const moveUnderArchived = await api(service, `/v1/projects/archive/wiki/pages/${root.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: child.id }),
    });
    expect(moveUnderArchived.status).toBe(400);
    expect(((await moveUnderArchived.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'wiki_parent_archived',
    );

    const tooLong = await api(service, '/v1/projects/archive/wiki/pages', {
      method: 'POST',
      body: JSON.stringify({ title: 'Long parent', parentId: 'x'.repeat(121) }),
    });
    expect(tooLong.status).toBe(400);

    const activeTree = await tree(service, 'archive');
    expect(titles(activeTree.items).sort()).toEqual(['Grandchild', 'Root']);
    const activeRoot = activeTree.items.find((node) => node.page.id === root.id);
    expect(activeRoot?.children).toEqual([]);
    // 归档父级的 active 子页提升为根，不丢页
    expect(activeTree.items.find((node) => node.page.id === grandchild.id)).toBeDefined();

    const allTree = await tree(service, 'archive', true);
    expect(titles(allTree.items)).toEqual(['Root']);
    expect(allTree.items[0]?.children[0]?.page.id).toBe(child.id);
    expect(allTree.items[0]?.children[0]?.children[0]?.page.id).toBe(grandchild.id);

    const read = await api(service, `/v1/projects/archive/wiki/pages/${child.id}`);
    expect(read.status).toBe(200);
    expect(((await read.json()) as WikiPageDetail).page.status).toBe('archived');
    const search = await api(service, '/v1/projects/archive/wiki/search?q=Child&includeArchived=1');
    expect(search.status).toBe(200);
  });
});
