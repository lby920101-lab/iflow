import type { ApiScope } from '@iflow/shared';
import type { DatabaseSync } from 'node:sqlite';

/** `api_token` 行（服务内部形状；`hash` 永不出仓储层以外的响应）。 */
export interface ApiTokenRecord {
  id: string;
  projectId: string;
  name: string;
  prefix: string;
  hash: string;
  scopes: ApiScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface ApiTokenRow {
  id: string;
  project_id: string;
  name: string;
  prefix: string;
  hash: string;
  scopes_json: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function parseScopes(raw: string): ApiScope[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is ApiScope => item === 'read' || item === 'write' || item === 'admin');
  } catch {
    return [];
  }
}

function toRecord(row: ApiTokenRow): ApiTokenRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    prefix: row.prefix,
    hash: row.hash,
    scopes: parseScopes(row.scopes_json),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

export interface ApiTokenRepository {
  insert(record: {
    id: string;
    projectId: string;
    name: string;
    prefix: string;
    hash: string;
    scopes: readonly ApiScope[];
    createdAt: string;
  }): ApiTokenRecord;
  list(): ApiTokenRecord[];
  find(id: string): ApiTokenRecord | undefined;
  findByPrefix(prefix: string): ApiTokenRecord | undefined;
  revoke(id: string, at: string): ApiTokenRecord | undefined;
  touch(id: string, at: string): void;
  count(): number;
}

/**
 * token 仓储：`project_id` 由闭包绑定（与其它仓储一致，R8 项目硬隔离）。
 * 任何查询都不返回明文——哈希比较在领域层完成。
 */
export function createApiTokenRepository(db: DatabaseSync, projectId: string): ApiTokenRepository {
  const selectById = (id: string): ApiTokenRecord | undefined => {
    const row = db.prepare(`SELECT * FROM api_token WHERE project_id = ? AND id = ?`).get(projectId, id) as unknown as
      | ApiTokenRow
      | undefined;
    return row ? toRecord(row) : undefined;
  };

  return {
    insert: (record) => {
      db.prepare(
        `INSERT INTO api_token (id, project_id, name, prefix, hash, scopes_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.id,
        projectId,
        record.name,
        record.prefix,
        record.hash,
        JSON.stringify(record.scopes),
        record.createdAt,
      );
      const created = selectById(record.id);
      if (!created) throw new Error(`api_token 写入后读不到: ${record.id}`);
      return created;
    },
    list: () => {
      const rows = db
        .prepare(`SELECT * FROM api_token WHERE project_id = ? ORDER BY created_at DESC, id DESC`)
        .all(projectId) as unknown as ApiTokenRow[];
      return rows.map(toRecord);
    },
    find: selectById,
    findByPrefix: (prefix) => {
      const row = db
        .prepare(`SELECT * FROM api_token WHERE project_id = ? AND prefix = ?`)
        .get(projectId, prefix) as unknown as ApiTokenRow | undefined;
      return row ? toRecord(row) : undefined;
    },
    revoke: (id, at) => {
      db.prepare(
        `UPDATE api_token SET revoked_at = COALESCE(revoked_at, ?) WHERE project_id = ? AND id = ?`,
      ).run(at, projectId, id);
      return selectById(id);
    },
    touch: (id, at) => {
      db.prepare(`UPDATE api_token SET last_used_at = ? WHERE project_id = ? AND id = ?`).run(at, projectId, id);
    },
    count: () => {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM api_token WHERE project_id = ?`).get(projectId) as unknown as {
        n: number;
      };
      return Number(row.n);
    },
  };
}
