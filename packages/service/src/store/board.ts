import type { DatabaseSync } from 'node:sqlite';
import type {
  Board,
  BoardColumn,
  Card,
  CardAction,
  CardActivity,
  CardStatus,
} from '@iflow/shared';
import { renumberedOrders } from '@iflow/shared';

interface BoardRow {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  status: string;
  archived_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface ColumnRow {
  id: string;
  board_id: string;
  project_id: string;
  name: string;
  order_key: number;
  created_at: string;
  updated_at: string;
}

interface CardRow {
  id: string;
  board_id: string;
  column_id: string;
  project_id: string;
  title: string;
  detail: string;
  assignee: string | null;
  deps_json: string;
  status: string;
  order_key: number;
  rev: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ActivityRow {
  id: string;
  project_id: string;
  board_id: string;
  card_id: string;
  rev: number;
  action: string;
  actor: string;
  detail_json: string;
  at: string;
}

/** node:sqlite 的 SQLInputValue 未导出；这里只用到这几种。 */
type SqlValue = null | number | bigint | string | Uint8Array;

function parseIdList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseDetail(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toBoard(row: BoardRow): Board {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    description: row.description,
    status: row.status === 'archived' ? 'archived' : 'active',
    archivedAt: row.archived_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toColumn(row: ColumnRow): BoardColumn {
  return {
    id: row.id,
    boardId: row.board_id,
    name: row.name,
    order: Number(row.order_key),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toCard(row: CardRow): Card {
  return {
    id: row.id,
    boardId: row.board_id,
    columnId: row.column_id,
    projectId: row.project_id,
    title: row.title,
    detail: row.detail,
    assignee: row.assignee,
    deps: parseIdList(row.deps_json),
    status: (row.status === 'done' ? 'done' : 'open') satisfies CardStatus,
    order: Number(row.order_key),
    rev: Number(row.rev),
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toActivity(row: ActivityRow): CardActivity {
  return {
    id: row.id,
    boardId: row.board_id,
    cardId: row.card_id,
    rev: Number(row.rev),
    action: row.action as CardAction,
    actor: row.actor,
    detail: parseDetail(row.detail_json),
    at: row.at,
  };
}

export interface NewBoard {
  id: string;
  name: string;
  description: string | null;
  createdBy: string;
  createdAt: string;
}

export interface NewColumn {
  id: string;
  boardId: string;
  name: string;
  order: number;
  createdAt: string;
}

export interface NewCard {
  id: string;
  boardId: string;
  columnId: string;
  title: string;
  detail: string;
  assignee: string | null;
  deps: string[];
  status: CardStatus;
  order: number;
  createdAt: string;
}

/** 卡片内容更新：只写调用方显式给出的字段（`undefined` = 不动）。 */
export interface CardPatch {
  title?: string;
  detail?: string;
  assignee?: string | null;
  deps?: string[];
  status?: CardStatus;
  columnId?: string;
  order?: number;
  archivedAt?: string | null;
}

export interface NewActivity {
  id: string;
  boardId: string;
  cardId: string;
  rev: number;
  action: CardAction;
  actor: string;
  detail: Record<string, unknown>;
  at: string;
}

export interface BoardRepository {
  insertBoard(board: NewBoard): Board;
  findBoard(id: string): Board | undefined;
  findBoardByName(name: string): Board | undefined;
  listBoards(includeArchived: boolean): Board[];
  updateBoard(
    id: string,
    patch: { name?: string; description?: string | null; status?: 'active' | 'archived'; archivedAt?: string | null; updatedAt: string },
  ): Board | undefined;
  countColumns(boardId: string): number;
  maxColumnOrder(boardId: string): number | null;
  insertColumn(column: NewColumn): BoardColumn;
  findColumn(id: string): BoardColumn | undefined;
  listColumns(boardId: string): BoardColumn[];
  updateColumn(id: string, patch: { name?: string; order?: number; updatedAt: string }): BoardColumn | undefined;
  /** 只改布局序：按当前 order 重新分配 1024/2048/…。 */
  reorderColumns(boardId: string): number;
  deleteColumn(id: string): boolean;
  /** 列内卡片数（**含归档**：归档卡仍引用列，删列会触发外键约束）。 */
  countCardsInColumn(columnId: string): number;

  insertCard(card: NewCard): Card;
  findCard(id: string): Card | undefined;
  /** 同板卡片快照（默认不含归档）；按 column/order 升序。 */
  listCards(boardId: string, includeArchived?: boolean): Card[];
  listCardsInColumn(columnId: string, includeArchived?: boolean): Card[];
  /** 内容更新：`rev` 自增 1 并返回新行；不做 CAS 判定（由领域层在事务内先读后写）。 */
  updateCard(id: string, patch: CardPatch, updatedAt: string): Card | undefined;
  /** 只改布局序（重排用）：按当前 order 重新分配 1024/2048/…，不动 rev、不动 updated_at。 */
  reorderCards(columnId: string): number;

  insertActivity(activity: NewActivity): CardActivity;
  listActivity(boardId: string, limit: number, cardId?: string): CardActivity[];
  /** 单卡最近一次活动（可按动作过滤）；没有返回 undefined。 */
  latestActivity(boardId: string, cardId: string, action?: CardAction): CardActivity | undefined;
  /**
   * 单卡最近一次「影响验收状态」的活动（按给定动作集合过滤）。
   * 用于区分实质状态变更与改派/编辑等元数据变更；没有返回 undefined。
   */
  latestActivityAmong(
    boardId: string,
    cardId: string,
    actions: readonly CardAction[],
  ): CardActivity | undefined;
  /** 单卡某类活动计数（验收 attempt 用）。 */
  countActivity(boardId: string, cardId: string, action: CardAction): number;
}

export function createBoardRepository(db: DatabaseSync, projectId: string): BoardRepository {
  const selectBoard = (id: string): Board | undefined => {
    const row = db
      .prepare(`SELECT * FROM board WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as BoardRow | undefined;
    return row ? toBoard(row) : undefined;
  };

  const selectColumn = (id: string): BoardColumn | undefined => {
    const row = db
      .prepare(`SELECT * FROM board_column WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as ColumnRow | undefined;
    return row ? toColumn(row) : undefined;
  };

  const selectCard = (id: string): Card | undefined => {
    const row = db
      .prepare(`SELECT * FROM card WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as CardRow | undefined;
    return row ? toCard(row) : undefined;
  };

  return {
    insertBoard: (board) => {
      const at = board.createdAt;
      db.prepare(
        `INSERT INTO board (id, project_id, name, description, status, archived_at, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', NULL, ?, ?, ?)`,
      ).run(board.id, projectId, board.name, board.description, board.createdBy, at, at);
      const created = selectBoard(board.id);
      if (!created) throw new Error(`board ${board.id} 插入后读不到`);
      return created;
    },
    findBoard: selectBoard,
    findBoardByName: (name) => {
      const row = db
        .prepare(`SELECT * FROM board WHERE project_id = ? AND name = ?`)
        .get(projectId, name) as unknown as BoardRow | undefined;
      return row ? toBoard(row) : undefined;
    },
    listBoards: (includeArchived) => {
      const rows = includeArchived
        ? (db
            .prepare(`SELECT * FROM board WHERE project_id = ? ORDER BY created_at, id`)
            .all(projectId) as unknown as BoardRow[])
        : (db
            .prepare(`SELECT * FROM board WHERE project_id = ? AND status = 'active' ORDER BY created_at, id`)
            .all(projectId) as unknown as BoardRow[]);
      return rows.map(toBoard);
    },
    updateBoard: (id, patch) => {
      const sets: string[] = ['updated_at = ?'];
      const values: SqlValue[] = [patch.updatedAt];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.description !== undefined) {
        sets.push('description = ?');
        values.push(patch.description);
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
      db.prepare(`UPDATE board SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values);
      return selectBoard(id);
    },
    countColumns: (boardId) => {
      const row = db
        .prepare(`SELECT COUNT(*) AS count FROM board_column WHERE board_id = ? AND project_id = ?`)
        .get(boardId, projectId) as unknown as { count: number };
      return Number(row.count);
    },
    maxColumnOrder: (boardId) => {
      const row = db
        .prepare(`SELECT MAX(order_key) AS value FROM board_column WHERE board_id = ? AND project_id = ?`)
        .get(boardId, projectId) as unknown as { value: number | null };
      return row.value === null ? null : Number(row.value);
    },
    insertColumn: (column) => {
      db.prepare(
        `INSERT INTO board_column (id, board_id, project_id, name, order_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(column.id, column.boardId, projectId, column.name, column.order, column.createdAt, column.createdAt);
      const created = selectColumn(column.id);
      if (!created) throw new Error(`board_column ${column.id} 插入后读不到`);
      return created;
    },
    findColumn: selectColumn,
    listColumns: (boardId) => {
      const rows = db
        .prepare(`SELECT * FROM board_column WHERE board_id = ? AND project_id = ? ORDER BY order_key, id`)
        .all(boardId, projectId) as unknown as ColumnRow[];
      return rows.map(toColumn);
    },
    updateColumn: (id, patch) => {
      const sets: string[] = ['updated_at = ?'];
      const values: SqlValue[] = [patch.updatedAt];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.order !== undefined) {
        sets.push('order_key = ?');
        values.push(patch.order);
      }
      values.push(id, projectId);
      db.prepare(`UPDATE board_column SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values);
      return selectColumn(id);
    },
    reorderColumns: (boardId) => {
      const columns = db
        .prepare(`SELECT id FROM board_column WHERE board_id = ? AND project_id = ? ORDER BY order_key, id`)
        .all(boardId, projectId) as unknown as Array<{ id: string }>;
      const targets = renumberedOrders(columns.length);
      const update = db.prepare(`UPDATE board_column SET order_key = ? WHERE id = ? AND project_id = ?`);
      let changed = 0;
      columns.forEach((row, index) => {
        const target = targets[index];
        if (target === undefined) return;
        update.run(target, row.id, projectId);
        changed += 1;
      });
      return changed;
    },
    deleteColumn: (id) => {
      const result = db
        .prepare(`DELETE FROM board_column WHERE id = ? AND project_id = ?`)
        .run(id, projectId);
      return Number(result.changes) > 0;
    },
    countCardsInColumn: (columnId) => {
      const row = db
        .prepare(`SELECT COUNT(*) AS count FROM card WHERE column_id = ? AND project_id = ?`)
        .get(columnId, projectId) as unknown as { count: number };
      return Number(row.count);
    },

    insertCard: (card) => {
      db.prepare(
        `INSERT INTO card (
           id, board_id, column_id, project_id, title, detail, assignee, deps_json, status,
           order_key, rev, archived_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`,
      ).run(
        card.id,
        card.boardId,
        card.columnId,
        projectId,
        card.title,
        card.detail,
        card.assignee,
        JSON.stringify(card.deps),
        card.status,
        card.order,
        card.createdAt,
        card.createdAt,
      );
      const created = selectCard(card.id);
      if (!created) throw new Error(`card ${card.id} 插入后读不到`);
      return created;
    },
    findCard: selectCard,
    listCards: (boardId, includeArchived = false) => {
      const rows = db
        .prepare(
          `SELECT * FROM card WHERE board_id = ? AND project_id = ?${
            includeArchived ? '' : ' AND archived_at IS NULL'
          } ORDER BY column_id, order_key, id`,
        )
        .all(boardId, projectId) as unknown as CardRow[];
      return rows.map(toCard);
    },
    listCardsInColumn: (columnId, includeArchived = false) => {
      const rows = db
        .prepare(
          `SELECT * FROM card WHERE column_id = ? AND project_id = ?${
            includeArchived ? '' : ' AND archived_at IS NULL'
          } ORDER BY order_key, id`,
        )
        .all(columnId, projectId) as unknown as CardRow[];
      return rows.map(toCard);
    },
    updateCard: (id, patch, updatedAt) => {
      const sets: string[] = ['rev = rev + 1', 'updated_at = ?'];
      const values: SqlValue[] = [updatedAt];
      if (patch.title !== undefined) {
        sets.push('title = ?');
        values.push(patch.title);
      }
      if (patch.detail !== undefined) {
        sets.push('detail = ?');
        values.push(patch.detail);
      }
      if (patch.assignee !== undefined) {
        sets.push('assignee = ?');
        values.push(patch.assignee);
      }
      if (patch.deps !== undefined) {
        sets.push('deps_json = ?');
        values.push(JSON.stringify(patch.deps));
      }
      if (patch.status !== undefined) {
        sets.push('status = ?');
        values.push(patch.status);
      }
      if (patch.columnId !== undefined) {
        sets.push('column_id = ?');
        values.push(patch.columnId);
      }
      if (patch.order !== undefined) {
        sets.push('order_key = ?');
        values.push(patch.order);
      }
      if (patch.archivedAt !== undefined) {
        sets.push('archived_at = ?');
        values.push(patch.archivedAt);
      }
      values.push(id, projectId);
      db.prepare(`UPDATE card SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values);
      return selectCard(id);
    },
    reorderCards: (columnId) => {
      const cards = db
        .prepare(
          `SELECT id FROM card WHERE column_id = ? AND project_id = ? AND archived_at IS NULL ORDER BY order_key, id`,
        )
        .all(columnId, projectId) as unknown as Array<{ id: string }>;
      const targets = renumberedOrders(cards.length);
      const update = db.prepare(`UPDATE card SET order_key = ? WHERE id = ? AND project_id = ?`);
      let changed = 0;
      cards.forEach((row, index) => {
        const target = targets[index];
        if (target === undefined) return;
        update.run(target, row.id, projectId);
        changed += 1;
      });
      return changed;
    },

    insertActivity: (activity) => {
      db.prepare(
        `INSERT INTO card_activity (
           id, project_id, board_id, card_id, rev, action, actor, detail_json, at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        activity.id,
        projectId,
        activity.boardId,
        activity.cardId,
        activity.rev,
        activity.action,
        activity.actor,
        JSON.stringify(activity.detail),
        activity.at,
      );
      const row = db
        .prepare(`SELECT * FROM card_activity WHERE id = ? AND project_id = ?`)
        .get(activity.id, projectId) as unknown as ActivityRow | undefined;
      if (!row) throw new Error(`card_activity ${activity.id} 插入后读不到`);
      return toActivity(row);
    },
    listActivity: (boardId, limit, cardId) => {
      const rows = cardId
        ? (db
            .prepare(
              `SELECT * FROM card_activity
                WHERE board_id = ? AND project_id = ? AND card_id = ?
                ORDER BY at DESC, rowid DESC LIMIT ?`,
            )
            .all(boardId, projectId, cardId, limit) as unknown as ActivityRow[])
        : (db
            .prepare(
              `SELECT * FROM card_activity
                WHERE board_id = ? AND project_id = ?
                ORDER BY at DESC, rowid DESC LIMIT ?`,
            )
            .all(boardId, projectId, limit) as unknown as ActivityRow[]);
      return rows.map(toActivity);
    },
    countActivity: (boardId, cardId, action) => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS count FROM card_activity
            WHERE board_id = ? AND project_id = ? AND card_id = ? AND action = ?`,
        )
        .get(boardId, projectId, cardId, action) as unknown as { count: number };
      return Number(row.count);
    },
    latestActivity: (boardId, cardId, action) => {
      const row =
        action === undefined
          ? (db
              .prepare(
                `SELECT * FROM card_activity
                  WHERE board_id = ? AND project_id = ? AND card_id = ?
                  ORDER BY at DESC, rowid DESC LIMIT 1`,
              )
              .get(boardId, projectId, cardId) as unknown as ActivityRow | undefined)
          : (db
              .prepare(
                `SELECT * FROM card_activity
                  WHERE board_id = ? AND project_id = ? AND card_id = ? AND action = ?
                  ORDER BY at DESC, rowid DESC LIMIT 1`,
              )
              .get(boardId, projectId, cardId, action) as unknown as ActivityRow | undefined);
      return row ? toActivity(row) : undefined;
    },
    latestActivityAmong: (boardId, cardId, actions) => {
      if (actions.length === 0) return undefined;
      const placeholders = actions.map(() => '?').join(', ');
      const row = db
        .prepare(
          `SELECT * FROM card_activity
            WHERE board_id = ? AND project_id = ? AND card_id = ? AND action IN (${placeholders})
            ORDER BY at DESC, rowid DESC LIMIT 1`,
        )
        .get(boardId, projectId, cardId, ...actions) as unknown as ActivityRow | undefined;
      return row ? toActivity(row) : undefined;
    },
  };
}
