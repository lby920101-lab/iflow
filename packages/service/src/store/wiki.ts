import type { DatabaseSync } from 'node:sqlite';
import {
  highlightSnippet,
  type WikiPage,
  type WikiRevision,
  type WikiRevisionSummary,
  type WikiSearchHit,
} from '@iflow/shared';

interface PageRow {
  id: string;
  project_id: string;
  title: string;
  slug: string;
  current_rev: number;
  tags_json: string;
  parent_id: string | null;
  status: string;
  archived_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface RevisionRow {
  id: string;
  project_id: string;
  page_id: string;
  rev: number;
  title: string;
  body_md: string;
  tags_json: string;
  author: string;
  note: string | null;
  created_at: string;
  body_chars?: number;
}

interface SearchRow extends PageRow {
  rev: number;
  title_snippet: string | null;
  body_snippet: string | null;
}

export interface NewWikiPage {
  id: string;
  title: string;
  slug: string;
  tags: string[];
  parentId: string | null;
  createdBy: string;
  createdAt: string;
}

export interface NewWikiRevision {
  id: string;
  pageId: string;
  rev: number;
  title: string;
  bodyMd: string;
  tags: string[];
  author: string;
  note: string | null;
  createdAt: string;
}

export interface WikiSearchOptions {
  limit: number;
  includeArchived: boolean;
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toPage(row: PageRow): WikiPage {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    slug: row.slug,
    currentRev: Number(row.current_rev),
    tags: parseTags(row.tags_json),
    parentId: row.parent_id ?? null,
    status: row.status === 'archived' ? 'archived' : 'active',
    archivedAt: row.archived_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRevision(row: RevisionRow): WikiRevision {
  return {
    id: row.id,
    pageId: row.page_id,
    rev: Number(row.rev),
    title: row.title,
    bodyMd: row.body_md,
    tags: parseTags(row.tags_json),
    author: row.author,
    note: row.note,
    createdAt: row.created_at,
  };
}

function toSummary(row: RevisionRow): WikiRevisionSummary {
  return {
    id: row.id,
    pageId: row.page_id,
    rev: Number(row.rev),
    title: row.title,
    author: row.author,
    note: row.note,
    bodyChars: Number(row.body_chars ?? row.body_md.length),
    createdAt: row.created_at,
  };
}

export interface WikiRepository {
  insertPage(page: NewWikiPage): WikiPage;
  findPage(id: string): WikiPage | undefined;
  findPageBySlug(slug: string): WikiPage | undefined;
  listPages(includeArchived: boolean): WikiPage[];
  updatePage(
    id: string,
    patch: {
      title?: string;
      slug?: string;
      tags?: string[];
      parentId?: string | null;
      currentRev?: number;
      status?: 'active' | 'archived';
      archivedAt?: string | null;
      updatedAt: string;
    },
  ): WikiPage | undefined;

  insertRevision(revision: NewWikiRevision): WikiRevision;
  findRevision(pageId: string, rev: number): WikiRevision | undefined;
  listRevisions(pageId: string, limit: number): WikiRevisionSummary[];

  /** FTS 增量同步：按页面 rowid 覆盖（删除旧行再插入）。 */
  indexPage(pageId: string, title: string, body: string): void;
  /** trigram 模式（≥3 码点）：标题与正文都参与匹配，返回 snippet() 高亮。 */
  searchTrigram(match: string, options: WikiSearchOptions): WikiSearchHit[];
  /** LIKE 兜底（1–2 码点）：扫当前版本的标题与正文。 */
  searchLike(pattern: string, raw: string, options: WikiSearchOptions): WikiSearchHit[];
}

export function createWikiRepository(db: DatabaseSync, projectId: string): WikiRepository {
  const selectPage = (id: string): WikiPage | undefined => {
    const row = db
      .prepare(`SELECT * FROM wiki_page WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as PageRow | undefined;
    return row ? toPage(row) : undefined;
  };

  return {
    insertPage: (page) => {
      db.prepare(
        `INSERT INTO wiki_page (
           id, project_id, title, slug, current_rev, tags_json, parent_id, status, archived_at, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 1, ?, ?, 'active', NULL, ?, ?, ?)`,
      ).run(
        page.id,
        projectId,
        page.title,
        page.slug,
        JSON.stringify(page.tags),
        page.parentId,
        page.createdBy,
        page.createdAt,
        page.createdAt,
      );
      const created = selectPage(page.id);
      if (!created) throw new Error(`wiki_page ${page.id} 插入后读不到`);
      return created;
    },
    findPage: selectPage,
    findPageBySlug: (slug) => {
      const row = db
        .prepare(`SELECT * FROM wiki_page WHERE project_id = ? AND slug = ?`)
        .get(projectId, slug) as unknown as PageRow | undefined;
      return row ? toPage(row) : undefined;
    },
    listPages: (includeArchived) => {
      const rows = includeArchived
        ? (db
            .prepare(`SELECT * FROM wiki_page WHERE project_id = ? ORDER BY updated_at DESC, id`)
            .all(projectId) as unknown as PageRow[])
        : (db
            .prepare(
              `SELECT * FROM wiki_page WHERE project_id = ? AND status = 'active' ORDER BY updated_at DESC, id`,
            )
            .all(projectId) as unknown as PageRow[]);
      return rows.map(toPage);
    },
    updatePage: (id, patch) => {
      const sets: string[] = ['updated_at = ?'];
      const values: Array<string | number | null> = [patch.updatedAt];
      if (patch.title !== undefined) {
        sets.push('title = ?');
        values.push(patch.title);
      }
      if (patch.slug !== undefined) {
        sets.push('slug = ?');
        values.push(patch.slug);
      }
      if (patch.tags !== undefined) {
        sets.push('tags_json = ?');
        values.push(JSON.stringify(patch.tags));
      }
      if (patch.parentId !== undefined) {
        sets.push('parent_id = ?');
        values.push(patch.parentId);
      }
      if (patch.currentRev !== undefined) {
        sets.push('current_rev = ?');
        values.push(patch.currentRev);
      }
      if (patch.status !== undefined) {
        sets.push('status = ?');
        values.push(patch.status);
      }
      if (patch.archivedAt !== undefined) {
        sets.push('archived_at = ?');
        values.push(patch.archivedAt);
      }
      values.push(id, projectId);
      db.prepare(`UPDATE wiki_page SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values);
      return selectPage(id);
    },

    insertRevision: (revision) => {
      db.prepare(
        `INSERT INTO wiki_revision (
           id, project_id, page_id, rev, title, body_md, tags_json, author, note, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        revision.id,
        projectId,
        revision.pageId,
        revision.rev,
        revision.title,
        revision.bodyMd,
        JSON.stringify(revision.tags),
        revision.author,
        revision.note,
        revision.createdAt,
      );
      const row = db
        .prepare(`SELECT * FROM wiki_revision WHERE id = ? AND project_id = ?`)
        .get(revision.id, projectId) as unknown as RevisionRow | undefined;
      if (!row) throw new Error(`wiki_revision ${revision.id} 插入后读不到`);
      return toRevision(row);
    },
    findRevision: (pageId, rev) => {
      const row = db
        .prepare(`SELECT * FROM wiki_revision WHERE page_id = ? AND project_id = ? AND rev = ?`)
        .get(pageId, projectId, rev) as unknown as RevisionRow | undefined;
      return row ? toRevision(row) : undefined;
    },
    listRevisions: (pageId, limit) => {
      const rows = db
        .prepare(
          `SELECT id, project_id, page_id, rev, title, author, note, created_at, length(body_md) AS body_chars
             FROM wiki_revision
            WHERE page_id = ? AND project_id = ?
            ORDER BY rev DESC LIMIT ?`,
        )
        .all(pageId, projectId, limit) as unknown as RevisionRow[];
      return rows.map(toSummary);
    },

    indexPage: (pageId, title, body) => {
      const row = db
        .prepare(`SELECT rowid FROM wiki_page WHERE id = ? AND project_id = ?`)
        .get(pageId, projectId) as unknown as { rowid: number } | undefined;
      if (!row) throw new Error(`wiki_page ${pageId} 不存在，无法建索引`);
      db.prepare(`DELETE FROM wiki_fts WHERE rowid = ?`).run(row.rowid);
      db.prepare(`INSERT INTO wiki_fts (rowid, title, body) VALUES (?, ?, ?)`).run(row.rowid, title, body);
    },
    searchTrigram: (match, options) => {
      const statusClause = options.includeArchived ? '' : ` AND p.status = 'active'`;
      const rows = db
        .prepare(
          `SELECT p.*, r.rev AS rev,
                  snippet(wiki_fts, 0, '[', ']', '…', 12) AS title_snippet,
                  snippet(wiki_fts, 1, '[', ']', '…', 12) AS body_snippet
             FROM wiki_fts
             JOIN wiki_page p ON p.rowid = wiki_fts.rowid
             JOIN wiki_revision r ON r.page_id = p.id AND r.rev = p.current_rev
            WHERE wiki_fts MATCH ? AND p.project_id = ?${statusClause}
            ORDER BY rank
            LIMIT ?`,
        )
        .all(match, projectId, options.limit) as unknown as SearchRow[];
      return rows.map((row) => ({
        page: toPage(row),
        rev: Number(row.rev),
        titleSnippet: row.title_snippet ?? row.title,
        snippet: row.body_snippet ?? '',
      }));
    },
    searchLike: (pattern, raw, options) => {
      const statusClause = options.includeArchived ? '' : ` AND p.status = 'active'`;
      const rows = db
        .prepare(
          `SELECT p.*, r.rev AS rev, r.body_md
             FROM wiki_page p
             JOIN wiki_revision r ON r.page_id = p.id AND r.rev = p.current_rev
            WHERE p.project_id = ?${statusClause}
              AND (p.title LIKE ? ESCAPE '\\' OR r.body_md LIKE ? ESCAPE '\\')
            ORDER BY p.updated_at DESC, p.id
            LIMIT ?`,
        )
        .all(projectId, pattern, pattern, options.limit) as unknown as Array<PageRow & { rev: number; body_md: string }>;
      return rows.map((row) => ({
        page: toPage(row),
        rev: Number(row.rev),
        titleSnippet: highlightSnippet(row.title, raw),
        snippet: highlightSnippet(row.body_md, raw),
      }));
    },
  };
}
