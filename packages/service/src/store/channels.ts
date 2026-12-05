import type { DatabaseSync } from 'node:sqlite';
import {
  highlightSnippet,
  type Channel,
  type ChannelMember,
  type ChannelStatus,
  type ListenLevel,
  type Message,
  type MessageKind,
  type MessageSearchHit,
} from '@iflow/shared';

interface ChannelRow {
  id: string;
  project_id: string;
  name: string;
  topic: string | null;
  msg_limit: number;
  msg_count: number;
  next_seq: number;
  status: string;
  archived_at: string | null;
  created_by: string;
  created_at: string;
}

interface MemberRow {
  channel_id: string;
  worker_id: string;
  worker_name: string;
  listen_level: string;
  joined_at: string;
  updated_by: string | null;
  updated_at: string | null;
}

interface MessageRow {
  id: string;
  channel_id: string;
  seq: number;
  sender: string;
  kind: string;
  body: string;
  mentions_json: string;
  refs_json: string;
  created_at: string;
  snippet?: string | null;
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

function toChannel(row: ChannelRow): Channel {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    topic: row.topic,
    msgLimit: row.msg_limit,
    msgCount: row.msg_count,
    status: row.status as ChannelStatus,
    archivedAt: row.archived_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

function toMember(row: MemberRow): ChannelMember {
  return {
    channelId: row.channel_id,
    workerId: row.worker_id,
    workerName: row.worker_name,
    listenLevel: row.listen_level as ListenLevel,
    joinedAt: row.joined_at,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    channelId: row.channel_id,
    seq: row.seq,
    sender: row.sender,
    kind: row.kind as MessageKind,
    body: row.body,
    mentions: parseIdList(row.mentions_json),
    refs: parseIdList(row.refs_json),
    createdAt: row.created_at,
  };
}

export interface NewChannel {
  id: string;
  name: string;
  topic: string | null;
  msgLimit: number;
  createdBy: string;
  createdAt: string;
}

export interface NewChannelMember {
  workerId: string;
  listenLevel: ListenLevel;
  joinedAt: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface NewChannelMessage {
  id: string;
  channelId: string;
  seq: number;
  sender: string;
  kind: MessageKind;
  body: string;
  mentions: string[];
  refs: string[];
  createdAt: string;
}

export interface MessagePageQuery {
  beforeSeq?: number;
  afterSeq?: number;
  limit: number;
  sender?: string;
  /** ISO 时间下界/上界（含边界）。 */
  since?: string;
  until?: string;
}

export interface MessageSearchQuery extends MessagePageQuery {
  /** trigram 模式的 FTS5 MATCH 表达式；like 模式为空。 */
  match?: string;
  /** like 模式的 `%term%` 模式；trigram 模式为空。 */
  like?: string;
  mode: 'trigram' | 'like';
  /** 原始查询串，用于 LIKE 高亮。 */
  raw: string;
}

export interface ChannelRepository {
  insertChannel(channel: NewChannel): Channel;
  findChannel(id: string): Channel | undefined;
  findChannelByName(name: string): Channel | undefined;
  listChannels(includeArchived: boolean): Channel[];
  updateChannel(id: string, patch: { name?: string; topic?: string | null; msgLimit?: number }): Channel | undefined;
  /** 仅 active → archived 返回 true；重复归档返回 false（超限幂等依赖它）。 */
  archiveChannel(id: string, nowIso: string): boolean;
  /** 频道内下一个 seq（调用方必须处于写事务）。 */
  allocateSeq(channelId: string): number;
  incrementMsgCount(channelId: string, delta: number): void;
  insertMember(channelId: string, member: NewChannelMember): ChannelMember;
  findMember(channelId: string, workerId: string): ChannelMember | undefined;
  listMembers(channelId: string): ChannelMember[];
  updateMemberLevel(
    channelId: string,
    workerId: string,
    level: ListenLevel,
    updatedBy: string | null,
    updatedAt: string,
  ): ChannelMember | undefined;
  removeMember(channelId: string, workerId: string): boolean;
  insertMessage(message: NewChannelMessage): Message;
  listMessages(channelId: string, query: MessagePageQuery): Message[];
  searchMessages(channelId: string, query: MessageSearchQuery): MessageSearchHit[];
  findMessagesByIds(channelId: string, ids: string[]): Message[];
}

export function createChannelRepository(db: DatabaseSync, projectId: string): ChannelRepository {
  const selectChannel = (id: string): Channel | undefined => {
    const row = db
      .prepare(`SELECT * FROM channel WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as ChannelRow | undefined;
    return row ? toChannel(row) : undefined;
  };

  const selectMember = (channelId: string, workerId: string): ChannelMember | undefined => {
    const row = db
      .prepare(
        `SELECT cm.*, w.name AS worker_name
           FROM channel_member cm
           JOIN worker w ON w.id = cm.worker_id AND w.project_id = ?
          WHERE cm.channel_id = ? AND cm.worker_id = ?`,
      )
      .get(projectId, channelId, workerId) as unknown as MemberRow | undefined;
    return row ? toMember(row) : undefined;
  };

  const filters = (query: MessagePageQuery): { sql: string; values: SqlValue[] } => {
    const clauses: string[] = [];
    const values: SqlValue[] = [];
    if (query.sender !== undefined) {
      clauses.push('m.sender = ?');
      values.push(query.sender);
    }
    if (query.since !== undefined) {
      clauses.push('m.created_at >= ?');
      values.push(query.since);
    }
    if (query.until !== undefined) {
      clauses.push('m.created_at <= ?');
      values.push(query.until);
    }
    return { sql: clauses.length === 0 ? '' : ` AND ${clauses.join(' AND ')}`, values };
  };

  return {
    insertChannel: (channel) => {
      db.prepare(
        `INSERT INTO channel (
           id, project_id, name, topic, msg_limit, msg_count, next_seq, status, archived_at, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, 0, 1, 'active', NULL, ?, ?)`,
      ).run(channel.id, projectId, channel.name, channel.topic, channel.msgLimit, channel.createdBy, channel.createdAt);
      const created = selectChannel(channel.id);
      if (!created) throw new Error(`channel ${channel.id} 插入后读不到`);
      return created;
    },
    findChannel: selectChannel,
    findChannelByName: (name) => {
      const row = db
        .prepare(`SELECT * FROM channel WHERE project_id = ? AND name = ?`)
        .get(projectId, name) as unknown as ChannelRow | undefined;
      return row ? toChannel(row) : undefined;
    },
    listChannels: (includeArchived) => {
      const rows = includeArchived
        ? (db
            .prepare(`SELECT * FROM channel WHERE project_id = ? ORDER BY created_at DESC, id`)
            .all(projectId) as unknown as ChannelRow[])
        : (db
            .prepare(`SELECT * FROM channel WHERE project_id = ? AND status = 'active' ORDER BY created_at DESC, id`)
            .all(projectId) as unknown as ChannelRow[]);
      return rows.map(toChannel);
    },
    updateChannel: (id, patch) => {
      const sets: string[] = [];
      const values: SqlValue[] = [];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.topic !== undefined) {
        sets.push('topic = ?');
        values.push(patch.topic);
      }
      if (patch.msgLimit !== undefined) {
        sets.push('msg_limit = ?');
        values.push(patch.msgLimit);
      }
      if (sets.length === 0) return selectChannel(id);
      values.push(id, projectId);
      db.prepare(`UPDATE channel SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values);
      return selectChannel(id);
    },
    archiveChannel: (id, nowIso) => {
      const result = db
        .prepare(
          `UPDATE channel SET status = 'archived', archived_at = ?
            WHERE id = ? AND project_id = ? AND status = 'active'`,
        )
        .run(nowIso, id, projectId);
      return Number(result.changes) > 0;
    },
    allocateSeq: (channelId) => {
      const row = db
        .prepare(`SELECT next_seq FROM channel WHERE id = ? AND project_id = ?`)
        .get(channelId, projectId) as unknown as { next_seq: number } | undefined;
      if (!row) throw new Error(`channel ${channelId} 不存在，无法分配 seq`);
      const seq = Number(row.next_seq);
      db.prepare(`UPDATE channel SET next_seq = next_seq + 1 WHERE id = ? AND project_id = ?`).run(channelId, projectId);
      return seq;
    },
    incrementMsgCount: (channelId, delta) => {
      db.prepare(`UPDATE channel SET msg_count = msg_count + ? WHERE id = ? AND project_id = ?`).run(
        delta,
        channelId,
        projectId,
      );
    },
    insertMember: (channelId, member) => {
      db.prepare(
        `INSERT INTO channel_member (channel_id, worker_id, listen_level, joined_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(channel_id, worker_id) DO NOTHING`,
      ).run(
        channelId,
        member.workerId,
        member.listenLevel,
        member.joinedAt,
        member.updatedBy,
        member.updatedAt,
      );
      const created = selectMember(channelId, member.workerId);
      if (!created) throw new Error(`channel_member ${channelId}/${member.workerId} 插入后读不到`);
      return created;
    },
    findMember: selectMember,
    listMembers: (channelId) => {
      const rows = db
        .prepare(
          `SELECT cm.*, w.name AS worker_name
             FROM channel_member cm
             JOIN worker w ON w.id = cm.worker_id AND w.project_id = ?
            WHERE cm.channel_id = ?
            ORDER BY cm.joined_at, cm.worker_id`,
        )
        .all(projectId, channelId) as unknown as MemberRow[];
      return rows.map(toMember);
    },
    updateMemberLevel: (channelId, workerId, level, updatedBy, updatedAt) => {
      const result = db
        .prepare(
          `UPDATE channel_member SET listen_level = ?, updated_by = ?, updated_at = ?
            WHERE channel_id = ? AND worker_id = ?`,
        )
        .run(level, updatedBy, updatedAt, channelId, workerId);
      if (Number(result.changes) === 0) return undefined;
      return selectMember(channelId, workerId);
    },
    removeMember: (channelId, workerId) => {
      const result = db
        .prepare(`DELETE FROM channel_member WHERE channel_id = ? AND worker_id = ?`)
        .run(channelId, workerId);
      return Number(result.changes) > 0;
    },
    insertMessage: (message) => {
      db.prepare(
        `INSERT INTO message (
           id, channel_id, seq, sender, kind, body, mentions_json, refs_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        message.id,
        message.channelId,
        message.seq,
        message.sender,
        message.kind,
        message.body,
        JSON.stringify(message.mentions),
        JSON.stringify(message.refs),
        message.createdAt,
      );
      const row = db
        .prepare(`SELECT rowid FROM message WHERE id = ? AND channel_id = ?`)
        .get(message.id, message.channelId) as unknown as { rowid: number } | undefined;
      if (!row) throw new Error(`message ${message.id} 插入后读不到 rowid`);
      db.prepare(`INSERT INTO message_fts (rowid, body) VALUES (?, ?)`).run(row.rowid, message.body);
      return toMessage(
        db
          .prepare(`SELECT * FROM message WHERE id = ? AND channel_id = ?`)
          .get(message.id, message.channelId) as unknown as MessageRow,
      );
    },
    listMessages: (channelId, query) => {
      const { sql, values } = filters(query);
      const ascending = query.afterSeq !== undefined;
      const clauses = [`m.channel_id = ?`];
      const allValues: SqlValue[] = [channelId];
      if (query.afterSeq !== undefined) {
        clauses.push('m.seq > ?');
        allValues.push(query.afterSeq);
      } else if (query.beforeSeq !== undefined) {
        clauses.push('m.seq < ?');
        allValues.push(query.beforeSeq);
      }
      allValues.push(...values);
      const direction = ascending ? 'ASC' : 'DESC';
      const rows = db
        .prepare(
          `SELECT m.* FROM message m
            WHERE ${clauses.join(' AND ')}${sql}
            ORDER BY m.seq ${direction}
            LIMIT ?`,
        )
        .all(...allValues, query.limit + 1) as unknown as MessageRow[];
      return rows.map(toMessage);
    },
    searchMessages: (channelId, query) => {
      const { sql, values } = filters(query);
      const cursor = query.beforeSeq === undefined ? '' : ' AND m.seq < ?';
      const cursorValues = query.beforeSeq === undefined ? [] : [query.beforeSeq];
      if (query.mode === 'trigram' && query.match) {
        const rows = db
          .prepare(
            `SELECT m.*, snippet(message_fts, 0, '[', ']', '…', 12) AS snippet
               FROM message_fts
               JOIN message m ON m.rowid = message_fts.rowid
              WHERE message_fts MATCH ? AND m.channel_id = ?${cursor}${sql}
              ORDER BY m.seq DESC
              LIMIT ?`,
          )
          .all(query.match, channelId, ...cursorValues, ...values, query.limit + 1) as unknown as MessageRow[];
        return rows.map((row) => ({ message: toMessage(row), snippet: row.snippet ?? '' }));
      }
      const rows = db
        .prepare(
          `SELECT m.* FROM message m
            WHERE m.channel_id = ? AND m.body LIKE ? ESCAPE '\\'${cursor}${sql}
            ORDER BY m.seq DESC
            LIMIT ?`,
        )
        .all(channelId, query.like ?? `%${query.raw}%`, ...cursorValues, ...values, query.limit + 1) as unknown as MessageRow[];
      return rows.map((row) => ({
        message: toMessage(row),
        snippet: highlightSnippet(row.body, query.raw),
      }));
    },
    findMessagesByIds: (channelId, ids) => {
      if (ids.length === 0) return [];
      const placeholders = ids.map(() => '?').join(', ');
      const rows = db
        .prepare(`SELECT * FROM message WHERE channel_id = ? AND id IN (${placeholders})`)
        .all(channelId, ...ids) as unknown as MessageRow[];
      return rows.map(toMessage);
    },
  };
}
