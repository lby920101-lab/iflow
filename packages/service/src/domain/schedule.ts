import { randomUUID } from 'node:crypto';
import {
  nextCronOccurrence,
  parseCron,
  parseScheduleInstant,
  ScheduleCreateSchema,
  SchedulePatchSchema,
  type CronSpec,
  type Project,
  type Schedule,
  type ScheduleCreateInput,
  type SchedulePatchInput,
  type WorkRequestPriority,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { DispatchService } from './dispatch.js';
import { DomainError } from './errors.js';
import { createScheduleRepository, type ScheduleRepository } from '../store/schedule.js';
import { createWorkerRepository } from '../store/worker.js';
import { withTransaction } from '../store/transaction.js';

export interface ScheduleServiceOptions {
  projects: ProjectService;
  dispatch: DispatchService;
  logger: Logger;
  now?: () => number;
  /** 服务侧调度 tick 间隔（默认 30s）。 */
  tickEveryMs?: number;
  /** 一次 tick/补算最多触发多少次（防止错过后风暴）。 */
  maxCatchup?: number;
}

const DEFAULT_TICK_MS = 30_000;
const DEFAULT_MAX_CATCHUP = 100;

/**
 * 定时（T4.9）：once / cron，按项目时区求值，`catchup = skip | once | all`。
 *
 * 关键语义：
 * - `next_run_at` 持久化；触发点跨服务停机时，启动补算按 catchup 处理；
 * - 服务运行中的 tick 对「已到点」的每个 occurrence 各触发一次（运行中不丢）；
 * - 幂等键 `schedule:<id>:<occurrence ISO>`：crash 在「请求已入队、next_run_at 未推进」
 *   之间也不会重复派工；
 * - `once` 触发后自动 `enabled=false`。
 */
export class ScheduleService {
  private readonly now: () => number;
  private readonly tickEveryMs: number;
  private readonly maxCatchup: number;
  private lastTickAt = 0;

  constructor(private readonly options: ScheduleServiceOptions) {
    this.now = options.now ?? (() => Date.now());
    this.tickEveryMs = options.tickEveryMs ?? DEFAULT_TICK_MS;
    this.maxCatchup = options.maxCatchup ?? DEFAULT_MAX_CATCHUP;
  }

  list(slug: string): Schedule[] {
    const project = this.project(slug);
    return this.repo(project).list(false);
  }

  get(slug: string, id: string): Schedule {
    const project = this.project(slug);
    const schedule = this.repo(project).find(id);
    if (!schedule) throw DomainError.notFound(`定时任务不存在: ${id}`, { scheduleId: id });
    return schedule;
  }

  create(slug: string, raw: unknown): Schedule {
    const project = this.writableProject(slug);
    const input = parse<ScheduleCreateInput>(ScheduleCreateSchema, raw);
    const store = this.options.projects.projectStore(project);
    const workers = createWorkerRepository(store.db, project.id);
    if (!workers.find(input.workerId)) {
      throw DomainError.notFound(`工人不存在: ${input.workerId}`, { workerId: input.workerId });
    }
    const timezone = input.timezone ?? project.timezone;
    const nowMs = this.now();
    const id = randomUUID();
    const next = this.nextAfterInput(input.kind, input.expr, timezone, nowMs);
    const now = new Date(nowMs).toISOString();
    const schedule = withTransaction(store.db, () => {
      const created = this.repo(project).insert({
        id,
        workerId: input.workerId,
        kind: input.kind,
        expr: input.expr,
        timezone,
        catchup: input.catchup ?? 'skip',
        payload: input.payload ?? {},
        enabled: input.enabled ?? true,
        nextRunAt: input.enabled === false ? null : next,
        createdAt: now,
        updatedAt: now,
      });
      store.appendEvent('schedule/created', {
        scheduleId: id,
        workerId: input.workerId,
        kind: input.kind,
        expr: input.expr,
        nextRunAt: created.nextRunAt,
      });
      return created;
    });
    this.options.logger.info('schedule created', { project: slug, scheduleId: id, kind: input.kind });
    return schedule;
  }

  update(slug: string, id: string, raw: unknown): Schedule {
    const project = this.writableProject(slug);
    const patch = parse<SchedulePatchInput>(SchedulePatchSchema, raw);
    const store = this.options.projects.projectStore(project);
    const repo = this.repo(project);
    const current = repo.find(id);
    if (!current) throw DomainError.notFound(`定时任务不存在: ${id}`, { scheduleId: id });
    const expr = patch.expr ?? current.expr;
    const enabled = patch.enabled ?? current.enabled;
    const nextRunAt =
      patch.expr !== undefined || patch.enabled !== undefined
        ? enabled
          ? this.nextAfterInput(current.kind, expr, current.timezone, this.now())
          : null
        : current.nextRunAt;
    const now = new Date(this.now()).toISOString();
    const updated = withTransaction(store.db, () => {
      const next = repo.update(
        id,
        {
          ...(patch.expr === undefined ? {} : { expr: patch.expr }),
          ...(patch.catchup === undefined ? {} : { catchup: patch.catchup }),
          ...(patch.payload === undefined ? {} : { payload: patch.payload }),
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          nextRunAt,
        },
        now,
      );
      if (!next) throw DomainError.notFound(`定时任务不存在: ${id}`, { scheduleId: id });
      store.appendEvent('schedule/updated', { scheduleId: id, fields: Object.keys(patch), nextRunAt });
      return next;
    });
    return updated;
  }

  delete(slug: string, id: string): { ok: true } {
    const project = this.writableProject(slug);
    const store = this.options.projects.projectStore(project);
    if (!this.repo(project).delete(id)) {
      throw DomainError.notFound(`定时任务不存在: ${id}`, { scheduleId: id });
    }
    store.appendEvent('schedule/deleted', { scheduleId: id });
    return { ok: true };
  }

  /** 服务侧 tick（默认每 30s 真正跑一次；由 1s 的 dispatch tick 驱动）。 */
  tick(): void {
    const nowMs = this.now();
    if (nowMs - this.lastTickAt < this.tickEveryMs) return;
    this.lastTickAt = nowMs;
    const nowIso = new Date(nowMs).toISOString();
    for (const project of this.options.projects.list(false)) {
      try {
        const due = this.repo(project)
          .list(true)
          .filter((schedule) => schedule.nextRunAt !== null && schedule.nextRunAt <= nowIso);
        for (const schedule of due) this.fire(project, schedule, nowMs, 'tick');
      } catch (error) {
        this.options.logger.warn('schedule tick failed', {
          project: project.slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** 启动补算：停服务期间错过的触发点按 catchup 处理（skip/once/all）。 */
  startupCatchup(): void {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    for (const project of this.options.projects.list(false)) {
      try {
        const due = this.repo(project)
          .list(true)
          .filter((schedule) => schedule.nextRunAt !== null && schedule.nextRunAt <= nowIso);
        for (const schedule of due) this.fire(project, schedule, nowMs, 'catchup');
      } catch (error) {
        this.options.logger.warn('schedule catchup failed', {
          project: project.slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * 触发一个 schedule 的所有已到点 occurrence。
   * `mode='catchup'` 时按 catchup 策略减少触发次数；`tick` 时运行中每个 occurrence 都触发。
   */
  private fire(project: Project, schedule: Schedule, nowMs: number, mode: 'tick' | 'catchup'): void {
    const repo = this.repo(project);
    const store = this.options.projects.projectStore(project);
    const occurrences: number[] = [];
    let cursor = schedule.nextRunAt === null ? undefined : Date.parse(schedule.nextRunAt);
    if (cursor === undefined || Number.isNaN(cursor)) return;
    if (schedule.kind === 'once') {
      occurrences.push(cursor);
    } else {
      const cron = this.cronOf(schedule);
      while (cursor <= nowMs && occurrences.length < this.maxCatchup) {
        occurrences.push(cursor);
        const next = nextCronOccurrence(cron, cursor, schedule.timezone);
        if (next === null) break;
        cursor = next;
      }
    }
    if (occurrences.length === 0) return;

    const lastOccurrence = occurrences.at(-1) ?? cursor;
    let toFire = occurrences;
    let skipped = 0;
    if (mode === 'catchup') {
      if (schedule.catchup === 'skip') {
        toFire = [];
        skipped = occurrences.length;
      } else if (schedule.catchup === 'once') {
        toFire = occurrences.slice(0, 1);
        skipped = occurrences.length - 1;
      }
    }
    let fired = 0;
    const failures: string[] = [];
    for (const occurrence of toFire) {
      try {
        this.enqueueOccurrence(project, schedule, occurrence);
        fired += 1;
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        if (error instanceof DomainError && error.status === 404) break;
      }
    }
    const nextRunAt =
      schedule.kind === 'once' ? null : this.nextAfterCron(schedule, new Date(lastOccurrence).toISOString());
    const enabled = schedule.kind === 'once' ? false : schedule.enabled;
    const nowIso = new Date(this.now()).toISOString();
    withTransaction(store.db, () => {
      repo.update(
        schedule.id,
        { nextRunAt, lastRunAt: fired > 0 ? new Date(lastOccurrence).toISOString() : schedule.lastRunAt, enabled },
        nowIso,
      );
      store.appendEvent(mode === 'catchup' ? 'schedule/catchup' : 'schedule/fired', {
        scheduleId: schedule.id,
        workerId: schedule.workerId,
        mode,
        catchup: schedule.catchup,
        due: occurrences.length,
        fired,
        skipped,
        nextRunAt,
        failures: failures.slice(0, 5),
      });
    });
    this.options.logger.info('schedule fired', {
      project: project.slug,
      scheduleId: schedule.id,
      mode,
      due: occurrences.length,
      fired,
      skipped,
      nextRunAt,
    });
  }

  private enqueueOccurrence(project: Project, schedule: Schedule, occurrenceMs: number): void {
    const scheduledAt = new Date(occurrenceMs).toISOString();
    const priority = priorityOf(schedule.payload.priority);
    this.options.dispatch.enqueue(project.slug, {
      workerId: schedule.workerId,
      source: 'schedule',
      sourceRef: schedule.id,
      priority,
      dedupeKey: `schedule:${schedule.id}:${scheduledAt}`,
      payload: { ...schedule.payload, scheduleId: schedule.id, scheduledAt },
    });
  }

  private nextAfterInput(kind: Schedule['kind'], expr: string, timezone: string, afterMs: number): string | null {
    if (kind === 'once') {
      const instant = parseScheduleInstant(expr, timezone);
      if (instant === undefined) {
        throw DomainError.validation('once 的 expr 必须是 ISO 时刻或本地墙钟（YYYY-MM-DDTHH:mm）', { expr });
      }
      return new Date(instant).toISOString();
    }
    let cron: CronSpec;
    try {
      cron = parseCron(expr);
    } catch (error) {
      throw DomainError.validation(`cron 表达式非法: ${error instanceof Error ? error.message : String(error)}`, {
        expr,
      });
    }
    const next = nextCronOccurrence(cron, afterMs, timezone);
    if (next === null) throw DomainError.validation('cron 在未来 400 天内没有触发点', { expr });
    return new Date(next).toISOString();
  }

  private nextAfterCron(schedule: Schedule, afterIso: string): string | null {
    const afterMs = Date.parse(afterIso);
    if (Number.isNaN(afterMs)) return null;
    const next = nextCronOccurrence(this.cronOf(schedule), afterMs, schedule.timezone);
    return next === null ? null : new Date(next).toISOString();
  }

  private cronOf(schedule: Schedule): CronSpec {
    try {
      return parseCron(schedule.expr);
    } catch (error) {
      throw DomainError.validation(`定时任务表达式已失效: ${error instanceof Error ? error.message : String(error)}`, {
        scheduleId: schedule.id,
      });
    }
  }

  private repo(project: Project): ScheduleRepository {
    return createScheduleRepository(this.options.projects.projectStore(project).db, project.id);
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改定时任务: ${slug}`, { slug });
    }
    return project;
  }
}

function priorityOf(raw: unknown): WorkRequestPriority {
  return raw === 'interactive' ? 'interactive' : 'batch';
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
