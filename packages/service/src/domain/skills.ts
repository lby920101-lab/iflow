import {
  SkillCreateSchema,
  SkillNameSchema,
  SkillPatchSchema,
  type Project,
  type SkillDetail,
  type SkillList,
  type SkillSummary,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import { DomainError } from './errors.js';
import { createWorkerRepository } from '../store/worker.js';
import { resolveDshHome } from '../logs/session-log.js';
import {
  findSkillEntry,
  listSkillEntries,
  projectSkillsRoot,
  removeSkillEntry,
  syncProjectSkillsToWorkspace,
  userSkillsRoot,
  writeSkillFile,
  type SkillFileEntry,
} from './skill-files.js';

export interface SkillServiceOptions {
  projects: ProjectService;
  logger: Logger;
  /** 测试/多实例覆盖 DSH_HOME。 */
  dshHome?: string;
}

function toSummary(entry: SkillFileEntry): SkillSummary {
  return {
    name: entry.name,
    description: entry.description,
    whenToUse: entry.whenToUse,
    source: entry.source,
    editable: entry.editable,
  };
}

function toDetail(entry: SkillFileEntry): SkillDetail {
  return { ...toSummary(entry), instructions: entry.instructions };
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

function ensureWritable(project: Project): void {
  if (project.archivedAt !== null) {
    throw DomainError.archived(`项目已归档，不能修改: ${project.slug}`, { slug: project.slug });
  }
}

function parseName(raw: string): string {
  return parse(SkillNameSchema, raw);
}

/**
 * 项目级技能库（P18）。
 *
 * - 技能本体直接写 `<projectRoot>/.dsh/skills/<name>/SKILL.md`，DSH watcher 可发现；
 * - 全局 `<dshHome>/skills` 只读展示，不能经 UI 修改（避免影响其他项目）；
 * - 写入/更新/删除后把项目技能同步到各工人工作区，覆盖无 .git 项目的发现路径。
 */
export class SkillService {
  constructor(private readonly options: SkillServiceOptions) {}

  list(slug: string): SkillList {
    const project = this.options.projects.get(slug);
    const projectRoot = projectSkillsRoot(project.rootPath);
    const globalRoot = userSkillsRoot(resolveDshHome(this.options.dshHome));
    const items: SkillSummary[] = [
      ...listSkillEntries(projectRoot, 'project', true).map(toSummary),
      ...listSkillEntries(globalRoot, 'global', false).map(toSummary),
    ];
    return { items, nextCursor: null, roots: { project: projectRoot, global: globalRoot } };
  }

  get(slug: string, name: string): SkillDetail {
    const project = this.options.projects.get(slug);
    const skillName = parseName(name);
    const projectEntry = findSkillEntry(projectSkillsRoot(project.rootPath), skillName);
    if (projectEntry) return toDetail(projectEntry);
    const globalEntry = listSkillEntries(
      userSkillsRoot(resolveDshHome(this.options.dshHome)),
      'global',
      false,
    ).find((entry) => entry.name === skillName);
    if (globalEntry) return toDetail(globalEntry);
    throw DomainError.notFound(`技能不存在: ${skillName}`, { name: skillName });
  }

  create(slug: string, raw: unknown): SkillDetail {
    const project = this.options.projects.get(slug);
    ensureWritable(project);
    const input = parse(SkillCreateSchema, raw);
    const projectRoot = projectSkillsRoot(project.rootPath);
    const globalRoot = userSkillsRoot(resolveDshHome(this.options.dshHome));
    if (findSkillEntry(projectRoot, input.name)) {
      throw DomainError.conflict(`项目技能已存在: ${input.name}`, { name: input.name, source: 'project' });
    }
    const globalEntry = listSkillEntries(globalRoot, 'global', false).find((entry) => entry.name === input.name);
    if (globalEntry) {
      throw DomainError.conflict(`全局技能已存在同名项: ${input.name}`, {
        name: input.name,
        source: 'global',
        hint: '请换一个技能名；项目 UI 不允许隐式覆盖全局技能',
      });
    }
    writeSkillFile(projectRoot, {
      name: input.name,
      description: input.description,
      whenToUse: input.whenToUse ?? null,
      instructions: input.instructions,
    });
    const store = this.options.projects.projectStore(project);
    store.appendEvent('skill/created', { name: input.name, source: 'project' });
    this.syncWorkers(project);
    this.options.logger.info('project skill created', { project: slug, name: input.name });
    return this.get(slug, input.name);
  }

  update(slug: string, name: string, raw: unknown): SkillDetail {
    const project = this.options.projects.get(slug);
    ensureWritable(project);
    const skillName = parseName(name);
    const patch = parse(SkillPatchSchema, raw);
    const projectRoot = projectSkillsRoot(project.rootPath);
    const current = findSkillEntry(projectRoot, skillName);
    if (!current) {
      const global = listSkillEntries(
        userSkillsRoot(resolveDshHome(this.options.dshHome)),
        'global',
        false,
      ).some((entry) => entry.name === skillName);
      if (global) {
        throw DomainError.forbidden(`全局技能只读，不能在项目 UI 中修改: ${skillName}`, {
          name: skillName,
          source: 'global',
        });
      }
      throw DomainError.notFound(`项目技能不存在: ${skillName}`, { name: skillName });
    }
    if (Object.keys(patch).length === 0) return toDetail(current);
    writeSkillFile(
      projectRoot,
      {
        name: skillName,
        description: patch.description ?? current.description,
        whenToUse: patch.whenToUse !== undefined ? patch.whenToUse : current.whenToUse,
        instructions: patch.instructions ?? current.instructions,
      },
      current,
    );
    const store = this.options.projects.projectStore(project);
    store.appendEvent('skill/updated', { name: skillName, fields: Object.keys(patch) });
    this.syncWorkers(project);
    this.options.logger.info('project skill updated', { project: slug, name: skillName });
    return this.get(slug, skillName);
  }

  delete(slug: string, name: string): void {
    const project = this.options.projects.get(slug);
    ensureWritable(project);
    const skillName = parseName(name);
    const projectRoot = projectSkillsRoot(project.rootPath);
    const current = findSkillEntry(projectRoot, skillName);
    if (!current) {
      const global = listSkillEntries(
        userSkillsRoot(resolveDshHome(this.options.dshHome)),
        'global',
        false,
      ).some((entry) => entry.name === skillName);
      if (global) {
        throw DomainError.forbidden(`全局技能只读，不能在项目 UI 中删除: ${skillName}`, {
          name: skillName,
          source: 'global',
        });
      }
      throw DomainError.notFound(`项目技能不存在: ${skillName}`, { name: skillName });
    }
    removeSkillEntry(current);
    const store = this.options.projects.projectStore(project);
    store.appendEvent('skill/deleted', { name: skillName });
    this.syncWorkers(project);
    this.options.logger.info('project skill deleted', { project: slug, name: skillName });
  }

  /** 同步是 best-effort：项目根文件已写入；单个工人工作区失败只告警，不掩盖成功。 */
  private syncWorkers(project: Project): void {
    try {
      const store = this.options.projects.projectStore(project);
      const workers = createWorkerRepository(store.db, project.id).list();
      for (const worker of workers) {
        try {
          syncProjectSkillsToWorkspace(project.rootPath, worker.workspacePath);
        } catch (error) {
          this.options.logger.warn('project skill sync failed', {
            project: project.slug,
            workerId: worker.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      this.options.logger.warn('project skill sync discovery failed', {
        project: project.slug,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
