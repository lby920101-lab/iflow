import type { DatabaseSync } from 'node:sqlite';

export interface AccountRow {
  id: string;
  name: string;
  note: string | null;
  secretRef: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AccountDbRow {
  id: string;
  project_id: string;
  name: string;
  note: string | null;
  secret_ref: string | null;
  created_at: string;
  updated_at: string;
}

function toAccount(row: AccountDbRow): AccountRow {
  return {
    id: row.id,
    name: row.name,
    note: row.note,
    secretRef: row.secret_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface AccountRepository {
  list(): AccountRow[];
  find(id: string): AccountRow | undefined;
  findByName(name: string): AccountRow | undefined;
  insert(account: AccountRow): AccountRow;
  update(id: string, patch: { name?: string; note?: string | null; secretRef?: string | null }, now: string): AccountRow | undefined;
  delete(id: string): boolean;
  countBindings(id: string): number;
}

export function createAccountRepository(db: DatabaseSync, projectId: string): AccountRepository {
  const select = (id: string): AccountRow | undefined => {
    const row = db
      .prepare(`SELECT * FROM account WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as AccountDbRow | undefined;
    return row ? toAccount(row) : undefined;
  };

  return {
    list: () =>
      (
        db.prepare(`SELECT * FROM account WHERE project_id = ? ORDER BY created_at, id`).all(projectId) as unknown as AccountDbRow[]
      ).map(toAccount),
    find: select,
    findByName: (name) => {
      const row = db
        .prepare(`SELECT * FROM account WHERE project_id = ? AND name = ?`)
        .get(projectId, name) as unknown as AccountDbRow | undefined;
      return row ? toAccount(row) : undefined;
    },
    insert: (account) => {
      db.prepare(
        `INSERT INTO account (id, project_id, name, note, secret_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(account.id, projectId, account.name, account.note, account.secretRef, account.createdAt, account.updatedAt);
      const created = select(account.id);
      if (!created) throw new Error(`account ${account.id} 插入后读不到`);
      return created;
    },
    update: (id, patch, now) => {
      const sets: string[] = ['updated_at = ?'];
      const values: Array<string | null> = [now];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.note !== undefined) {
        sets.push('note = ?');
        values.push(patch.note);
      }
      if (patch.secretRef !== undefined) {
        sets.push('secret_ref = ?');
        values.push(patch.secretRef);
      }
      db.prepare(`UPDATE account SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(
        ...values,
        id,
        projectId,
      );
      return select(id);
    },
    delete: (id) => {
      const result = db.prepare(`DELETE FROM account WHERE id = ? AND project_id = ?`).run(id, projectId);
      return Number(result.changes) === 1;
    },
    countBindings: (id) => {
      const row = db
        .prepare(`SELECT COUNT(*) AS count FROM worker WHERE project_id = ? AND account_id = ?`)
        .get(projectId, id) as unknown as { count: number };
      return Number(row.count);
    },
  };
}
