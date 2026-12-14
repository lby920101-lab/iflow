import { randomUUID } from 'node:crypto';
import {
  DEFAULT_LISTEN_LEVEL,
  DEFAULT_ROLEPLAY,
  HandoffCreateSchema,
  normalizeRoleplay,
  WorkerTemplateCreateSchema,
  WorkerTemplatePatchSchema,
  type Handoff,
  type Project,
  type WorkerTemplate,
  type WorkerTemplatePatchInput,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { ProjectStore } from '../store/project.js';
import {
  createHandoffRepository,
  createTemplateRepository,
  type HandoffFilters,
  type HandoffRepository,
  type TemplateRepository,
} from '../store/collaboration.js';
import { createWorkerRepository } from '../store/worker.js';
import { withTransaction } from '../store/transaction.js';
import { DomainError } from './errors.js';

export interface CollaborationServiceOptions {
  projects: ProjectService;
  logger: Logger;
}

function context(
  projects: ProjectService,
  slug: string,
): { project: Project; store: ProjectStore; templates: TemplateRepository; handoffs: HandoffRepository } {
  const project = projects.get(slug);
  const store = projects.projectStore(project);
  return {
    project,
    store,
    templates: createTemplateRepository(store.db, project.id),
    handoffs: createHandoffRepository(store.db, project.id),
  };
}

/** 工人模板（T2.8）：CRUD + 事件；创建工人时由 WorkerService 读取合并。 */
export class TemplateService {
  constructor(private readonly options: CollaborationServiceOptions) {}

  list(slug: string): WorkerTemplate[] {
    return context(this.options.projects, slug).templates.list();
  }

  get(slug: string, id: string): WorkerTemplate {
    const template = context(this.options.projects, slug).templates.find(id);
    if (!template) throw DomainError.notFound(`模板不存在: ${id}`, { templateId: id });
    return template;
  }

  create(slug: string, raw: unknown): WorkerTemplate {
    const ctx = context(this.options.projects, slug);
    ensureWritable(ctx.project);
    const input = parse(WorkerTemplateCreateSchema, raw);
    const template: WorkerTemplate = {
      id: randomUUID(),
      projectId: ctx.project.id,
      name: input.name,
      kind: input.kind ?? 'normal',
      persona: input.persona ?? null,
      presetId: input.presetId ?? null,
      model: input.model ?? null,
      tools: input.tools ?? {},
      skills: input.skills ?? [],
      // P3：模板携带保守默认监听级别（skill 可在运行时用工具调整并留审计）。
      listenPolicy: input.listenPolicy ?? { level: DEFAULT_LISTEN_LEVEL },
      roleplay: normalizeRoleplay(input.roleplay ?? DEFAULT_ROLEPLAY),
      defaultBudget: input.defaultBudget ?? {},
      createdAt: new Date().toISOString(),
    };
    withTransaction(ctx.store.db, () => {
      ctx.templates.insert(template);
      ctx.store.appendEvent('worker_template/created', { templateId: template.id, name: template.name });
    });
    this.options.logger.info('worker template created', { project: slug, templateId: template.id });
    return template;
  }

  update(slug: string, id: string, raw: unknown): WorkerTemplate {
    const ctx = context(this.options.projects, slug);
    ensureWritable(ctx.project);
    if (!ctx.templates.find(id)) throw DomainError.notFound(`模板不存在: ${id}`, { templateId: id });
    const patch: WorkerTemplatePatchInput = parse(WorkerTemplatePatchSchema, raw);
    const fields = Object.keys(patch);
    if (fields.length === 0) return this.get(slug, id);
    const current = this.get(slug, id);
    const effectivePatch: WorkerTemplatePatchInput =
      patch.roleplay === undefined
        ? patch
        : { ...patch, roleplay: normalizeRoleplay({ ...current.roleplay, ...patch.roleplay }) };
    const updated = withTransaction(ctx.store.db, () => {
      const next = ctx.templates.update(id, effectivePatch);
      if (!next) throw DomainError.notFound(`模板不存在: ${id}`, { templateId: id });
      ctx.store.appendEvent('worker_template/updated', { templateId: id, fields });
      return next;
    });
    return updated;
  }

  delete(slug: string, id: string): void {
    const ctx = context(this.options.projects, slug);
    ensureWritable(ctx.project);
    withTransaction(ctx.store.db, () => {
      if (!ctx.templates.delete(id)) throw DomainError.notFound(`模板不存在: ${id}`, { templateId: id });
      ctx.store.appendEvent('worker_template/deleted', { templateId: id });
    });
  }
}

/** 交接记录（T2.7）：固定字段、缺字段 400；可按工人/时间筛选。 */
export class HandoffService {
  constructor(private readonly options: CollaborationServiceOptions) {}

  create(slug: string, raw: unknown): Handoff {
    const ctx = context(this.options.projects, slug);
    ensureWritable(ctx.project);
    const input = parse(HandoffCreateSchema, raw);
    const workers = createWorkerRepository(ctx.store.db, ctx.project.id);
    for (const workerId of [input.fromWorkerId, input.toWorkerId]) {
      if (!workers.find(workerId)) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    }
    const handoff: Handoff = {
      id: randomUUID(),
      projectId: ctx.project.id,
      fromWorkerId: input.fromWorkerId,
      toWorkerId: input.toWorkerId,
      task: input.task,
      contextRefs: input.contextRefs,
      decisions: input.decisions,
      openQuestions: input.openQuestions,
      artifacts: input.artifacts,
      nextActions: input.nextActions,
      budgetSpentCents: input.budgetSpentCents ?? 0,
      createdAt: new Date().toISOString(),
    };
    withTransaction(ctx.store.db, () => {
      ctx.handoffs.insert(handoff);
      ctx.store.appendEvent('handoff/created', {
        handoffId: handoff.id,
        fromWorkerId: handoff.fromWorkerId,
        toWorkerId: handoff.toWorkerId,
        task: handoff.task,
      });
    });
    this.options.logger.info('handoff created', {
      project: slug,
      handoffId: handoff.id,
      from: handoff.fromWorkerId,
      to: handoff.toWorkerId,
    });
    return handoff;
  }

  list(slug: string, filters: HandoffFilters): Handoff[] {
    for (const value of [filters.since, filters.until]) {
      if (value !== undefined && Number.isNaN(Date.parse(value))) {
        throw DomainError.validation('时间筛选必须是 ISO-8601', { value });
      }
    }
    return context(this.options.projects, slug).handoffs.list(filters);
  }

  get(slug: string, id: string): Handoff {
    const handoff = context(this.options.projects, slug).handoffs.find(id);
    if (!handoff) throw DomainError.notFound(`交接记录不存在: ${id}`, { handoffId: id });
    return handoff;
  }
}

function ensureWritable(project: Project): void {
  if (project.archivedAt !== null) {
    throw DomainError.archived(`项目已归档，不能修改: ${project.slug}`, { slug: project.slug });
  }
}

function parse<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown } },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = (result.error as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues ?? [];
  throw DomainError.validation(
    '请求参数校验失败',
    issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}
