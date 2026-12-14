import type { DatabaseSync } from 'node:sqlite';
import { normalizeRoleplay, type Handoff, type WorkerTemplate, type WorkerTemplatePatchInput } from '@iflow/shared';

interface TemplateRow {
  id: string;
  project_id: string;
  name: string;
  kind: string;
  persona: string | null;
  preset_id: string | null;
  model: string | null;
  tools_json: string;
  skills_json: string;
  listen_policy_json: string;
  roleplay_json: string;
  default_budget_json: string;
  created_at: string;
}

interface HandoffRow {
  id: string;
  project_id: string;
  from_worker_id: string;
  to_worker_id: string;
  task: string;
  context_refs_json: string;
  decisions_json: string;
  open_questions_json: string;
  artifacts_json: string;
  next_actions_json: string;
  budget_spent_cents: number;
  created_at: string;
}

function jsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function jsonStrings(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toTemplate(row: TemplateRow): WorkerTemplate {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    kind: row.kind === 'hr' ? 'hr' : 'normal',
    persona: row.persona,
    presetId: row.preset_id,
    model: row.model,
    tools: jsonObject(row.tools_json),
    skills: jsonStrings(row.skills_json),
    listenPolicy: jsonObject(row.listen_policy_json),
    roleplay: normalizeRoleplay(jsonObject(row.roleplay_json)),
    defaultBudget: jsonObject(row.default_budget_json),
    createdAt: row.created_at,
  };
}

function toHandoff(row: HandoffRow): Handoff {
  return {
    id: row.id,
    projectId: row.project_id,
    fromWorkerId: row.from_worker_id,
    toWorkerId: row.to_worker_id,
    task: row.task,
    contextRefs: jsonStrings(row.context_refs_json),
    decisions: jsonStrings(row.decisions_json),
    openQuestions: jsonStrings(row.open_questions_json),
    artifacts: jsonStrings(row.artifacts_json),
    nextActions: jsonStrings(row.next_actions_json),
    budgetSpentCents: row.budget_spent_cents,
    createdAt: row.created_at,
  };
}

export interface TemplateRepository {
  list(): WorkerTemplate[];
  find(id: string): WorkerTemplate | undefined;
  insert(template: WorkerTemplate): void;
  update(id: string, patch: WorkerTemplatePatchInput): WorkerTemplate | undefined;
  delete(id: string): boolean;
}

export interface HandoffFilters {
  workerId?: string;
  fromWorkerId?: string;
  toWorkerId?: string;
  since?: string;
  until?: string;
}

export interface HandoffRepository {
  insert(handoff: Handoff): void;
  list(filters: HandoffFilters): Handoff[];
  find(id: string): Handoff | undefined;
}

export function createTemplateRepository(db: DatabaseSync, projectId: string): TemplateRepository {
  const select = (id: string): WorkerTemplate | undefined => {
    const row = db.prepare(`SELECT * FROM worker_template WHERE id = ? AND project_id = ?`).get(id, projectId) as unknown as
      | TemplateRow
      | undefined;
    return row ? toTemplate(row) : undefined;
  };
  return {
    list: () =>
      (
        db
          .prepare(`SELECT * FROM worker_template WHERE project_id = ? ORDER BY created_at, id`)
          .all(projectId) as unknown as TemplateRow[]
      ).map(toTemplate),
    find: select,
    insert: (template) => {
      db.prepare(
        `INSERT INTO worker_template (
           id, project_id, name, kind, persona, preset_id, model,
           tools_json, skills_json, listen_policy_json, roleplay_json, default_budget_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        template.id,
        projectId,
        template.name,
        template.kind,
        template.persona,
        template.presetId,
        template.model,
        JSON.stringify(template.tools),
        JSON.stringify(template.skills),
        JSON.stringify(template.listenPolicy),
        JSON.stringify(template.roleplay),
        JSON.stringify(template.defaultBudget),
        template.createdAt,
      );
    },
    update: (id, patch) => {
      const sets: string[] = [];
      const values: Array<string | null> = [];
      if (patch.name !== undefined) {
        sets.push('name = ?');
        values.push(patch.name);
      }
      if (patch.kind !== undefined) {
        sets.push('kind = ?');
        values.push(patch.kind);
      }
      if (patch.persona !== undefined) {
        sets.push('persona = ?');
        values.push(patch.persona);
      }
      if (patch.presetId !== undefined) {
        sets.push('preset_id = ?');
        values.push(patch.presetId);
      }
      if (patch.model !== undefined) {
        sets.push('model = ?');
        values.push(patch.model);
      }
      if (patch.tools !== undefined) {
        sets.push('tools_json = ?');
        values.push(JSON.stringify(patch.tools));
      }
      if (patch.skills !== undefined) {
        sets.push('skills_json = ?');
        values.push(JSON.stringify(patch.skills));
      }
      if (patch.listenPolicy !== undefined) {
        sets.push('listen_policy_json = ?');
        values.push(JSON.stringify(patch.listenPolicy));
      }
      if (patch.roleplay !== undefined) {
        sets.push('roleplay_json = ?');
        values.push(JSON.stringify(patch.roleplay));
      }
      if (patch.defaultBudget !== undefined) {
        sets.push('default_budget_json = ?');
        values.push(JSON.stringify(patch.defaultBudget));
      }
      if (sets.length > 0) {
        db.prepare(`UPDATE worker_template SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(
          ...values,
          id,
          projectId,
        );
      }
      return select(id);
    },
    delete: (id) => {
      const result = db.prepare(`DELETE FROM worker_template WHERE id = ? AND project_id = ?`).run(id, projectId);
      return Number(result.changes) > 0;
    },
  };
}

export function createHandoffRepository(db: DatabaseSync, projectId: string): HandoffRepository {
  const select = (id: string): Handoff | undefined => {
    const row = db.prepare(`SELECT * FROM handoff WHERE id = ? AND project_id = ?`).get(id, projectId) as unknown as
      | HandoffRow
      | undefined;
    return row ? toHandoff(row) : undefined;
  };
  return {
    insert: (handoff) => {
      db.prepare(
        `INSERT INTO handoff (
           id, project_id, from_worker_id, to_worker_id, task,
           context_refs_json, decisions_json, open_questions_json, artifacts_json, next_actions_json,
           budget_spent_cents, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        handoff.id,
        projectId,
        handoff.fromWorkerId,
        handoff.toWorkerId,
        handoff.task,
        JSON.stringify(handoff.contextRefs),
        JSON.stringify(handoff.decisions),
        JSON.stringify(handoff.openQuestions),
        JSON.stringify(handoff.artifacts),
        JSON.stringify(handoff.nextActions),
        handoff.budgetSpentCents,
        handoff.createdAt,
      );
    },
    list: (filters) => {
      const where = ['project_id = ?'];
      const values: string[] = [projectId];
      if (filters.workerId) {
        where.push('(from_worker_id = ? OR to_worker_id = ?)');
        values.push(filters.workerId, filters.workerId);
      }
      if (filters.fromWorkerId) {
        where.push('from_worker_id = ?');
        values.push(filters.fromWorkerId);
      }
      if (filters.toWorkerId) {
        where.push('to_worker_id = ?');
        values.push(filters.toWorkerId);
      }
      if (filters.since) {
        where.push('created_at >= ?');
        values.push(filters.since);
      }
      if (filters.until) {
        where.push('created_at <= ?');
        values.push(filters.until);
      }
      const rows = db
        .prepare(`SELECT * FROM handoff WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id`)
        .all(...values) as unknown as HandoffRow[];
      return rows.map(toHandoff);
    },
    find: select,
  };
}
