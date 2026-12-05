import { randomUUID } from 'node:crypto';
import {
  decodeDeferReason,
  isInWorkWindow,
  nextWorkWindowOpenAt,
  normalizeModelName,
  PriceWindowCreateSchema,
  PriceWindowPatchSchema,
  WorkWindowCreateSchema,
  WorkWindowPatchSchema,
  type PriceWindow,
  type PriceWindowCreateInput,
  type PriceWindowPatchInput,
  type Project,
  type WorkRequest,
  type WorkWindow,
  type WorkWindowCreateInput,
  type WorkWindowPatchInput,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import { DomainError } from './errors.js';
import {
  createPriceWindowRepository,
  createWorkWindowRepository,
  type PriceWindowRepository,
  type WorkWindowRepository,
} from '../store/schedule.js';
import { withTransaction } from '../store/transaction.js';

export interface WindowsServiceOptions {
  projects: ProjectService;
  logger: Logger;
  now?: () => number;
}

/**
 * 工作窗口（T4.10）：窗口外 `batch` 请求 deferred；`enforce=all` 连 `interactive` 也拦。
 *
 * 规则：
 * - 多个窗口取并集；任一命中即放行；
 * - 窗口外时，`enforce=all` 的窗口一旦存在就按 all 处理（更严格者优先）；
 * - 只拦 `batch` 时返回 `allowPriorities: ['interactive']`，让交互请求照常派工，
 *   被过滤掉的 batch 请求由调度器写 deferred 原因与下次窗口时间。
 */
export class WorkWindowService {
  private readonly now: () => number;

  constructor(private readonly options: WindowsServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  list(slug: string): WorkWindow[] {
    const project = this.project(slug);
    return this.repo(project).list(false);
  }

  get(slug: string, id: string): WorkWindow {
    const project = this.project(slug);
    const window = this.repo(project).find(id);
    if (!window) throw DomainError.notFound(`工作窗口不存在: ${id}`, { windowId: id });
    return window;
  }

  create(slug: string, raw: unknown): WorkWindow {
    const project = this.writableProject(slug);
    const input = parse<WorkWindowCreateInput>(WorkWindowCreateSchema, raw);
    const store = this.options.projects.projectStore(project);
    const id = randomUUID();
    const now = new Date(this.now()).toISOString();
    const window = withTransaction(store.db, () => {
      const created = this.repo(project).insert(
        id,
        {
          weekdays: input.weekdays,
          startMin: input.startMin,
          endMin: input.endMin,
          timezone: input.timezone ?? project.timezone,
          enforce: input.enforce ?? 'batch',
          enabled: input.enabled ?? true,
        },
        now,
      );
      store.appendEvent('window/created', { windowId: id, ...created });
      return created;
    });
    this.options.logger.info('work window created', { project: slug, windowId: id });
    return window;
  }

  update(slug: string, id: string, raw: unknown): WorkWindow {
    const project = this.writableProject(slug);
    const patch = parse<WorkWindowPatchInput>(WorkWindowPatchSchema, raw);
    const store = this.options.projects.projectStore(project);
    const repo = this.repo(project);
    if (!repo.find(id)) throw DomainError.notFound(`工作窗口不存在: ${id}`, { windowId: id });
    return withTransaction(store.db, () => {
      const updated = repo.update(id, patch);
      if (!updated) throw DomainError.notFound(`工作窗口不存在: ${id}`, { windowId: id });
      store.appendEvent('window/updated', { windowId: id, fields: Object.keys(patch) });
      return updated;
    });
  }

  delete(slug: string, id: string): { ok: true } {
    const project = this.writableProject(slug);
    const store = this.options.projects.projectStore(project);
    if (!this.repo(project).delete(id)) {
      throw DomainError.notFound(`工作窗口不存在: ${id}`, { windowId: id });
    }
    store.appendEvent('window/deleted', { windowId: id });
    return { ok: true };
  }

  /** 调度闸门端口实现（结构上满足 `DispatchWorkWindowPort`）。 */
  check(project: Project, requests: readonly WorkRequest[]): {
    passes: boolean;
    reason?: string;
    nextAt?: string;
    allowPriorities?: readonly WorkRequest['priority'][];
    allowRequestIds?: readonly string[];
  } {
    const windows = this.repo(project).list(true);
    if (windows.length === 0) return { passes: true };
    const nowMs = this.now();
    if (windows.some((window) => isInWorkWindow(nowMs, window, window.timezone))) return { passes: true };

    let nextAtMs: number | null = null;
    for (const window of windows) {
      const candidate = nextWorkWindowOpenAt(nowMs, [window], window.timezone);
      if (candidate !== null && (nextAtMs === null || candidate < nextAtMs)) nextAtMs = candidate;
    }
    const nextAt = nextAtMs === null ? undefined : new Date(nextAtMs).toISOString();
    const enforceAll = windows.some((window) => window.enforce === 'all');
    // 「立即执行一次」的请求带 `admin_release` 标记：人工已经越过窗口，只放行这一次。
    const bypass = requests.filter((request) => decodeDeferReason(request.deferReason)?.code === 'admin_release');
    const interactive = enforceAll ? [] : requests.filter((request) => request.priority === 'interactive');
    const allowed = [...bypass, ...interactive];
    if (allowed.length === 0) {
      return { passes: false, reason: 'work_window', ...(nextAt === undefined ? {} : { nextAt }) };
    }
    if (allowed.length === requests.length) return { passes: true };
    return {
      passes: true,
      reason: 'work_window',
      ...(nextAt === undefined ? {} : { nextAt }),
      allowRequestIds: [...new Set(allowed.map((request) => request.id))],
    };
  }

  private repo(project: Project): WorkWindowRepository {
    return createWorkWindowRepository(this.options.projects.projectStore(project).db, project.id);
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改时间窗: ${slug}`, { slug });
    }
    return project;
  }
}

/**
 * 谷时倍率（T4.11）：叠加在 `model_price` 上，按每条 usage 的发生时刻选窗口。
 *
 * - `model = null` 的行对所有模型生效；
 * - 多个窗口命中取**最大**倍率（对预算更保守），并在账本记录命中的 windowId；
 * - 首次访问某项目时若表为空，按 DeepSeek 2026 公告播种默认谷时段（高峰一半）。
 */
export class PriceWindowService {
  private readonly now: () => number;
  private readonly seeded = new Set<string>();

  constructor(private readonly options: WindowsServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  list(slug: string): PriceWindow[] {
    const project = this.project(slug);
    this.ensureDefaults(project);
    return this.repo(project).list(false);
  }

  create(slug: string, raw: unknown): PriceWindow {
    const project = this.writableProject(slug);
    const input = parse<PriceWindowCreateInput>(PriceWindowCreateSchema, raw);
    const store = this.options.projects.projectStore(project);
    const id = randomUUID();
    const now = new Date(this.now()).toISOString();
    const window = withTransaction(store.db, () => {
      const created = this.repo(project).insert(
        id,
        {
          ...input,
          model: input.model ?? null,
          timezone: input.timezone ?? project.timezone,
        },
        now,
      );
      store.appendEvent('price_window/created', { windowId: id, ...created });
      return created;
    });
    this.options.logger.info('price window created', { project: slug, windowId: id });
    return window;
  }

  update(slug: string, id: string, raw: unknown): PriceWindow {
    const project = this.writableProject(slug);
    const patch = parse<PriceWindowPatchInput>(PriceWindowPatchSchema, raw);
    const store = this.options.projects.projectStore(project);
    const repo = this.repo(project);
    if (!repo.find(id)) throw DomainError.notFound(`谷时窗口不存在: ${id}`, { windowId: id });
    return withTransaction(store.db, () => {
      const updated = repo.update(id, patch);
      if (!updated) throw DomainError.notFound(`谷时窗口不存在: ${id}`, { windowId: id });
      store.appendEvent('price_window/updated', { windowId: id, fields: Object.keys(patch) });
      return updated;
    });
  }

  delete(slug: string, id: string): { ok: true } {
    const project = this.writableProject(slug);
    const store = this.options.projects.projectStore(project);
    if (!this.repo(project).delete(id)) {
      throw DomainError.notFound(`谷时窗口不存在: ${id}`, { windowId: id });
    }
    store.appendEvent('price_window/deleted', { windowId: id });
    return { ok: true };
  }

  /** 计价回调：返回命中的倍率与窗口 id；无命中返回 undefined（视为 10000bp）。 */
  resolve(project: Project, model: string, atMs: number): { multiplierBp: number; windowId: string | null } | undefined {
    this.ensureDefaults(project);
    const normalized = normalizeModelName(model);
    let best: { multiplierBp: number; windowId: string } | undefined;
    for (const window of this.repo(project).list(true)) {
      const modelMatches =
        window.model === null || normalizeModelName(window.model) === normalized || window.model === model;
      if (!modelMatches) continue;
      if (!isInWorkWindow(atMs, window, window.timezone)) continue;
      if (best === undefined || window.multiplierBp > best.multiplierBp) {
        best = { multiplierBp: window.multiplierBp, windowId: window.id };
      }
    }
    return best;
  }

  /** 默认谷时（DeepSeek 2026：高峰=周一至周五 9–12/14–18 北京时间，其余为谷时）。 */
  ensureDefaults(project: Project): void {
    if (this.seeded.has(project.id)) return;
    const repo = this.repo(project);
    if (repo.count() > 0) {
      this.seeded.add(project.id);
      return;
    }
    const now = new Date(this.now()).toISOString();
    const defaults: Array<Omit<PriceWindowCreateInput, 'model'> & { id: string }> = [
      { id: 'pw-weekday-early', weekdays: [1, 2, 3, 4, 5], startMin: 0, endMin: 540, multiplierBp: 5_000 },
      { id: 'pw-weekday-mid', weekdays: [1, 2, 3, 4, 5], startMin: 720, endMin: 840, multiplierBp: 5_000 },
      { id: 'pw-weekday-late', weekdays: [1, 2, 3, 4, 5], startMin: 1_080, endMin: 1_440, multiplierBp: 5_000 },
      { id: 'pw-weekend', weekdays: [6, 7], startMin: 0, endMin: 1_440, multiplierBp: 5_000 },
    ];
    withTransaction(this.options.projects.projectStore(project).db, () => {
      for (const item of defaults) {
        repo.insert(item.id, { ...item, model: null, timezone: project.timezone, enabled: true }, now);
      }
    });
    this.seeded.add(project.id);
  }

  private repo(project: Project): PriceWindowRepository {
    return createPriceWindowRepository(this.options.projects.projectStore(project).db, project.id);
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改谷时窗口: ${slug}`, { slug });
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
