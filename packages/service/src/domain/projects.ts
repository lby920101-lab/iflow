import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MAX_CONCURRENT_WORKERS,
  DEFAULT_PROJECT_TIMEZONE,
  ProjectCreateSchema,
  ProjectPatchSchema,
  type Project,
  type ProjectPatchInput,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ControlStore } from '../store/control.js';
import { openProjectStore, type ProjectStore } from '../store/project.js';
import { DomainError } from './errors.js';

export interface ProjectServiceOptions {
  home: string;
  control: ControlStore;
  logger: Logger;
}

/**
 * 项目域：控制面注册表 + 每项目独立库（overall.md §3.6 项目硬隔离）。
 * 所有项目库访问都经 `projectStore()`，`project_id` 由存储层闭包绑定（R8）。
 */
export class ProjectService {
  private readonly stores = new Map<string, ProjectStore>();

  constructor(private readonly options: ProjectServiceOptions) {}

  list(includeArchived = false): Project[] {
    return this.options.control.listProjects(includeArchived);
  }

  get(slug: string): Project {
    const project = this.options.control.findProjectBySlug(slug);
    if (!project) throw DomainError.notFound(`项目不存在: ${slug}`, { slug });
    return project;
  }

  create(raw: unknown): Project {
    const input = parse(ProjectCreateSchema, raw);
    if (this.options.control.findProjectBySlug(input.slug)) {
      throw DomainError.conflict(`项目 slug 已存在: ${input.slug}`, { slug: input.slug });
    }
    const rootPath = path.resolve(input.rootPath ?? path.join(this.options.home, 'projects', input.slug));
    const project: Project = {
      id: randomUUID(),
      slug: input.slug,
      name: input.name,
      rootPath,
      maxConcurrentWorkers: input.maxConcurrentWorkers ?? DEFAULT_MAX_CONCURRENT_WORKERS,
      timezone: input.timezone ?? DEFAULT_PROJECT_TIMEZONE,
      createdAt: new Date().toISOString(),
      archivedAt: null,
    };

    fs.mkdirSync(rootPath, { recursive: true });
    // 先建库并跑迁移，失败则整体不注册（避免“有登记没数据面”的半成品）。
    const store = openProjectStore(path.join(rootPath, 'iflow.db'), project.id);
    try {
      this.options.control.insertProject(project);
      store.appendEvent('project/created', { slug: project.slug, projectId: project.id, rootPath });
    } catch (error) {
      store.close();
      throw error;
    }
    this.stores.set(project.id, store);
    this.options.logger.info('project created', {
      slug: project.slug,
      projectId: project.id,
      rootPath,
      schemaVersion: store.schemaVersion,
    });
    return project;
  }

  update(slug: string, raw: unknown): Project {
    const current = this.get(slug);
    const patch: ProjectPatchInput = parse(ProjectPatchSchema, raw);
    const update: { name?: string; maxConcurrentWorkers?: number; timezone?: string; archivedAt?: string | null } = {};
    if (patch.name !== undefined) update.name = patch.name;
    if (patch.maxConcurrentWorkers !== undefined) update.maxConcurrentWorkers = patch.maxConcurrentWorkers;
    if (patch.timezone !== undefined) update.timezone = patch.timezone;
    if (patch.archived !== undefined) {
      update.archivedAt = patch.archived ? (current.archivedAt ?? new Date().toISOString()) : null;
    }
    const updated = this.options.control.updateProject(slug, update);
    if (!updated) throw DomainError.notFound(`项目不存在: ${slug}`, { slug });
    this.projectStore(updated).appendEvent('project/updated', {
      slug,
      fields: Object.keys(update),
      archivedAt: updated.archivedAt,
    });
    this.options.logger.info('project updated', { slug, fields: Object.keys(update) });
    return updated;
  }

  /** DELETE 语义 = 归档（保留数据，可恢复）；真删留给 P7 的备份/清理流程。 */
  archive(slug: string): Project {
    const current = this.get(slug);
    const updated =
      current.archivedAt === null
        ? this.options.control.updateProject(slug, { archivedAt: new Date().toISOString() })
        : current;
    if (!updated) throw DomainError.notFound(`项目不存在: ${slug}`, { slug });
    if (updated !== current) {
      this.projectStore(updated).appendEvent('project/archived', { slug, archivedAt: updated.archivedAt });
    }
    this.options.logger.info('project archived', { slug });
    return updated;
  }

  /** 项目库（懒打开）；归档项目仍可读，写入由调用方按业务决定。 */
  projectStore(project: Project): ProjectStore {
    const existing = this.stores.get(project.id);
    if (existing) return existing;
    const store = openProjectStore(path.join(project.rootPath, 'iflow.db'), project.id);
    this.stores.set(project.id, store);
    return store;
  }

  /** 关闭全部项目库（服务退出时调用）。 */
  close(): void {
    for (const store of this.stores.values()) store.close();
    this.stores.clear();
  }
}

/** zod 校验失败 → 统一领域错误（details 带上字段路径，便于 UI 定位）。 */
function parse<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown } }, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = (result.error as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues ?? [];
  throw DomainError.validation(
    '请求参数校验失败',
    issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}
