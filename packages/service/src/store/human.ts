import type { DatabaseSync } from 'node:sqlite';
import type { ChannelHumanMember } from '@iflow/shared';

export interface HumanRow {
  id: string;
  name: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

interface HumanDbRow {
  id: string;
  project_id: string;
  name: string;
  note: string | null;
  created_at: string;
  updated_at: string;
}

interface HumanMemberDbRow {
  channel_id: string;
  human_id: string;
  human_name: string;
  joined_at: string;
}

function toHuman(row: HumanDbRow): HumanRow {
  return {
    id: row.id,
    name: row.name,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMember(row: HumanMemberDbRow): ChannelHumanMember {
  return {
    channelId: row.channel_id,
    humanId: row.human_id,
    humanName: row.human_name,
    joinedAt: row.joined_at,
  };
}

export interface HumanRepository {
  list(): HumanRow[];
  find(id: string): HumanRow | undefined;
  findByName(name: string): HumanRow | undefined;
  insert(human: HumanRow): HumanRow;
  update(id: string, patch: { name?: string; note?: string | null }, now: string): HumanRow | undefined;
  delete(id: string): boolean;
  countChannelMemberships(id: string): number;
  listChannelHumans(channelId: string): ChannelHumanMember[];
  findChannelHuman(channelId: string, humanId: string): ChannelHumanMember | undefined;
  addChannelHuman(channelId: string, humanId: string, joinedAt: string): ChannelHumanMember;
  removeChannelHuman(channelId: string, humanId: string): boolean;
}

export function createHumanRepository(db: DatabaseSync, projectId: string): HumanRepository {
  const select = (id: string): HumanRow | undefined => {
    const row = db
      .prepare(`SELECT * FROM human WHERE id = ? AND project_id = ?`)
      .get(id, projectId) as unknown as HumanDbRow | undefined;
    return row ? toHuman(row) : undefined;
  };

  const selectMember = (channelId: string, humanId: string): ChannelHumanMember | undefined => {
    const row = db
      .prepare(
        `SELECT m.channel_id, m.human_id, h.name AS human_name, m.joined_at
           FROM channel_human_member m
           JOIN human h ON h.id = m.human_id AND h.project_id = ?
          WHERE m.channel_id = ? AND m.human_id = ?`,
      )
      .get(projectId, channelId, humanId) as unknown as HumanMemberDbRow | undefined;
    return row ? toMember(row) : undefined;
  };

  return {
    list: () =>
      (
        db
          .prepare(`SELECT * FROM human WHERE project_id = ? ORDER BY created_at, id`)
          .all(projectId) as unknown as HumanDbRow[]
      ).map(toHuman),
    find: select,
    findByName: (name) => {
      const row = db
        .prepare(`SELECT * FROM human WHERE project_id = ? AND name = ?`)
        .get(projectId, name) as unknown as HumanDbRow | undefined;
      return row ? toHuman(row) : undefined;
    },
    insert: (human) => {
      db.prepare(
        `INSERT INTO human (id, project_id, name, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(human.id, projectId, human.name, human.note, human.createdAt, human.updatedAt);
      const created = select(human.id);
      if (!created) throw new Error(`human ${human.id} 插入后读不到`);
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
      db.prepare(`UPDATE human SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...values, id, projectId);
      return select(id);
    },
    delete: (id) => {
      const result = db.prepare(`DELETE FROM human WHERE id = ? AND project_id = ?`).run(id, projectId);
      return Number(result.changes) === 1;
    },
    countChannelMemberships: (id) => {
      const row = db
        .prepare(`SELECT COUNT(*) AS count FROM channel_human_member WHERE human_id = ?`)
        .get(id) as unknown as { count: number };
      return Number(row.count);
    },
    listChannelHumans: (channelId) => {
      const rows = db
        .prepare(
          `SELECT m.channel_id, m.human_id, h.name AS human_name, m.joined_at
             FROM channel_human_member m
             JOIN human h ON h.id = m.human_id AND h.project_id = ?
            WHERE m.channel_id = ?
            ORDER BY m.joined_at, m.human_id`,
        )
        .all(projectId, channelId) as unknown as HumanMemberDbRow[];
      return rows.map(toMember);
    },
    findChannelHuman: selectMember,
    addChannelHuman: (channelId, humanId, joinedAt) => {
      db.prepare(
        `INSERT INTO channel_human_member (channel_id, human_id, joined_at)
         VALUES (?, ?, ?)
         ON CONFLICT(channel_id, human_id) DO NOTHING`,
      ).run(channelId, humanId, joinedAt);
      const created = selectMember(channelId, humanId);
      if (!created) throw new Error(`channel_human_member ${channelId}/${humanId} 插入后读不到`);
      return created;
    },
    removeChannelHuman: (channelId, humanId) => {
      const result = db
        .prepare(`DELETE FROM channel_human_member WHERE channel_id = ? AND human_id = ?`)
        .run(channelId, humanId);
      return Number(result.changes) > 0;
    },
  };
}
