import { randomUUID } from 'node:crypto';
import {
  HumanCreateSchema,
  HumanPatchSchema,
  type Human,
  type HumanCreateInput,
  type HumanPatchInput,
  type Project,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import { DomainError } from './errors.js';
import { createHumanRepository, type HumanRow } from '../store/human.js';
import { withTransaction } from '../store/transaction.js';

export interface HumanServiceOptions {
  projects: ProjectService;
  logger: Logger;
}

/**
 * 人工账号域（P9）。
 *
 * 与 `AccountService` 的区别：human 是项目内的参与者身份，没有密码、不绑工人；
 * 频道成员关系由 `ChannelService` 维护（channel_human_member）。
 */
export class HumanService {
  constructor(private readonly options: HumanServiceOptions) {}

  list(slug: string): Human[] {
    const project = this.project(slug);
    return createHumanRepository(this.store(project).db, project.id)
      .list()
      .map((row) => this.toView(project, row));
  }

  get(slug: string, humanId: string): Human {
    const project = this.project(slug);
    const row = createHumanRepository(this.store(project).db, project.id).find(humanId);
    if (!row) throw DomainError.notFound(`人工账号不存在: ${humanId}`, { humanId });
    return this.toView(project, row);
  }

  create(slug: string, raw: unknown): Human {
    const project = this.writableProject(slug);
    const input: HumanCreateInput = parse(HumanCreateSchema, raw);
    const store = this.store(project);
    const repo = createHumanRepository(store.db, project.id);
    if (repo.findByName(input.name)) {
      throw DomainError.conflict(`人工账号名已存在: ${input.name}`, { name: input.name });
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const created = withTransaction(store.db, () =>
      repo.insert({
        id,
        name: input.name,
        note: input.note ?? null,
        createdAt: now,
        updatedAt: now,
      }),
    );
    store.appendEvent('human/created', { humanId: id, name: created.name });
    this.options.logger.info('human created', { project: slug, humanId: id, name: created.name });
    return this.toView(project, created);
  }

  update(slug: string, humanId: string, raw: unknown): Human {
    const project = this.writableProject(slug);
    const input: HumanPatchInput = parse(HumanPatchSchema, raw);
    const store = this.store(project);
    const repo = createHumanRepository(store.db, project.id);
    const current = repo.find(humanId);
    if (!current) throw DomainError.notFound(`人工账号不存在: ${humanId}`, { humanId });
    if (Object.keys(input).length === 0) return this.toView(project, current);
    if (input.name !== undefined && input.name !== current.name && repo.findByName(input.name)) {
      throw DomainError.conflict(`人工账号名已存在: ${input.name}`, { name: input.name });
    }
    const updated = withTransaction(store.db, () => {
      const row = repo.update(humanId, input, new Date().toISOString());
      if (!row) throw DomainError.notFound(`人工账号不存在: ${humanId}`, { humanId });
      return row;
    });
    store.appendEvent('human/updated', { humanId, fields: Object.keys(input) });
    return this.toView(project, updated);
  }

  delete(slug: string, humanId: string): { ok: true } {
    const project = this.writableProject(slug);
    const store = this.store(project);
    const repo = createHumanRepository(store.db, project.id);
    const current = repo.find(humanId);
    if (!current) throw DomainError.notFound(`人工账号不存在: ${humanId}`, { humanId });
    const memberships = repo.countChannelMemberships(humanId);
    if (memberships > 0) {
      throw DomainError.conflict('人工账号仍在频道里，先退出频道再删除', { humanId, memberships });
    }
    withTransaction(store.db, () => {
      repo.delete(humanId);
      store.appendEvent('human/deleted', { humanId, name: current.name });
    });
    this.options.logger.info('human deleted', { project: slug, humanId });
    return { ok: true };
  }

  private toView(project: Project, row: HumanRow): Human {
    return {
      id: row.id,
      projectId: project.id,
      name: row.name,
      note: row.note,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private store(project: Project) {
    return this.options.projects.projectStore(project);
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改人工账号: ${slug}`, { slug });
    }
    return project;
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
