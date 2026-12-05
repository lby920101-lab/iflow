import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MAX_CONCURRENT_WORKERS,
  DEFAULT_PROJECT_TIMEZONE,
  IFLOW_PROJECT_DATA_DIR,
  IFLOW_PROJECT_DIR,
  IFLOW_PROJECT_MANIFEST,
  PROJECT_MANIFEST_FORMAT,
  PROJECT_MANIFEST_VERSION,
  ProjectCreateSchema,
  ProjectImportSchema,
  ProjectManifestSchema,
  ProjectPatchSchema,
  type Project,
  type ProjectManifest,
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

export interface ProjectLayoutInfo {
  /** 项目数据目录：`<rootPath>/.iflow/data`。 */
  dataDir: string;
  /** 项目库文件：`<rootPath>/.iflow/data/iflow.db`。 */
  dbFile: string;
}

/**
 * 项目布局（P8）：库固定在 `<rootPath>/.iflow/data`，工作区在 `<rootPath>/.iflow/workspaces`。
 * 没有旧布局兼容——项目目录由 iflow 自己创建，不做「库在 rootPath」的兜底，
 * 避免出现两套位置后靠猜。
 */
export function projectLayout(rootPath: string): ProjectLayoutInfo {
  const dataDir = path.join(rootPath, IFLOW_PROJECT_DATA_DIR);
  return { dataDir, dbFile: path.join(dataDir, 'iflow.db') };
}

/** 在 `.iflow/` 里放一个自忽略文件：即使仓库根漏配忽略规则，数据也不会被误提交。 */
function ensureProjectGitignore(rootPath: string): void {
  const file = path.join(rootPath, IFLOW_PROJECT_DIR, '.gitignore');
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '*\n!.gitignore\n', 'utf8');
}

/** 原子写 `.iflow/project.json`（临时文件 + rename，读者不会看到半个文件）。 */
function writeManifest(rootPath: string, project: Project): string {
  const file = path.join(rootPath, IFLOW_PROJECT_MANIFEST);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const manifest: ProjectManifest = {
    format: PROJECT_MANIFEST_FORMAT,
    version: PROJECT_MANIFEST_VERSION,
    id: project.id,
    slug: project.slug,
    name: project.name,
    createdAt: project.createdAt,
  };
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, file);
  return file;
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

    // 目录里已有 iflow 数据时必须导入而不是重建（否则会生成第二个身份）。
    if (
      fs.existsSync(path.join(rootPath, IFLOW_PROJECT_MANIFEST)) ||
      fs.existsSync(path.join(rootPath, IFLOW_PROJECT_DATA_DIR, 'iflow.db'))
    ) {
      throw DomainError.conflict(`目录里已有 iflow 项目数据，请用 POST /v1/projects/import 导入: ${rootPath}`, {
        rootPath,
        hint: 'import 会按 .iflow/project.json 恢复登记，不会重建库',
      });
    }

    fs.mkdirSync(rootPath, { recursive: true });
    const dataDir = path.join(rootPath, IFLOW_PROJECT_DATA_DIR);
    fs.mkdirSync(dataDir, { recursive: true });
    ensureProjectGitignore(rootPath);
    // 清单先落盘：即使登记失败，目录也能被 import 找回；布局识别仍以库位置为准。
    writeManifest(rootPath, project);
    // 先建库并跑迁移，失败则整体不注册（避免“有登记没数据面”的半成品）。
    const store = openProjectStore(path.join(dataDir, 'iflow.db'), project.id);
    try {
      this.options.control.insertProject(project);
      store.appendEvent('project/created', {
        slug: project.slug,
        projectId: project.id,
        rootPath,
      });
    } catch (error) {
      store.close();
      throw error;
    }
    this.stores.set(project.id, store);
    this.options.logger.info('project created', {
      slug: project.slug,
      projectId: project.id,
      rootPath,
      dataDir,
      schemaVersion: store.schemaVersion,
    });
    return project;
  }

  /**
   * 从已有目录导入项目（P8）：读 `.iflow/project.json`，用清单里的 id/slug 恢复登记。
   * 不重建库、不改数据；库内 `project_id` 与清单不一致时拒绝。
   */
  importFrom(raw: unknown): Project {
    const input = parse(ProjectImportSchema, raw);
    const rootPath = path.resolve(input.rootPath);
    const manifestFile = path.join(rootPath, IFLOW_PROJECT_MANIFEST);
    if (!fs.existsSync(manifestFile)) {
      throw DomainError.validation(`目录下没有 ${IFLOW_PROJECT_MANIFEST}，不是可导入的 iflow 项目`, {
        rootPath,
      });
    }
    let manifest: ProjectManifest;
    try {
      manifest = parse(ProjectManifestSchema, JSON.parse(fs.readFileSync(manifestFile, 'utf8')));
    } catch (error) {
      throw DomainError.validation(`清单无效: ${error instanceof Error ? error.message : String(error)}`, {
        rootPath,
        file: manifestFile,
      });
    }
    if (this.options.control.findProjectBySlug(manifest.slug)) {
      throw DomainError.conflict(`slug 已被登记，先归档/清理旧登记再导入: ${manifest.slug}`, { slug: manifest.slug });
    }
    if (this.options.control.findProjectById(manifest.id)) {
      throw DomainError.conflict(`项目 id 已被登记: ${manifest.id}`, { id: manifest.id });
    }
    const info = projectLayout(rootPath);
    if (!fs.existsSync(info.dbFile)) {
      throw DomainError.validation(`找到清单但找不到项目库（${info.dbFile}）`, { rootPath });
    }
    const project: Project = {
      id: manifest.id,
      slug: manifest.slug,
      name: manifest.name,
      rootPath,
      maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
      timezone: DEFAULT_PROJECT_TIMEZONE,
      createdAt: manifest.createdAt,
      archivedAt: null,
    };
    const store = openProjectStore(info.dbFile, project.id);
    try {
      const row = store.db.prepare('SELECT project_id FROM event_log LIMIT 1').get() as { project_id?: string } | undefined;
      if (row?.project_id && row.project_id !== project.id) {
        throw DomainError.conflict('库内 project_id 与清单不一致，拒绝导入（避免串项目）', {
          manifestId: project.id,
          dbProjectId: row.project_id,
        });
      }
      this.options.control.insertProject(project);
      store.appendEvent('project/imported', {
        slug: project.slug,
        projectId: project.id,
        rootPath,
      });
    } catch (error) {
      store.close();
      throw error;
    }
    this.stores.set(project.id, store);
    this.options.logger.info('project imported', {
      slug: project.slug,
      projectId: project.id,
      rootPath,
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
    const store = openProjectStore(projectLayout(project.rootPath).dbFile, project.id);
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
