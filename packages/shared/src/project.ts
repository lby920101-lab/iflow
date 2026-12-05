/**
 * 项目（project）协议：控制面的契约。
 *
 * 一切入参在服务端用同一份 zod schema 校验；插件与 SPA 直接用推导类型。
 * 契约变更必须同步 doc/plan/overall.md（唯一契约源）。
 */
import { z } from 'zod';

/** slug 只允许小写字母/数字/连字符，2–63 位，首字符必须是字母或数字。 */
export const PROJECT_SLUG_PATTERN = '^[a-z0-9][a-z0-9-]{1,62}$';

/** 项目级并发上限默认值（overall.md Q5）。 */
export const DEFAULT_MAX_CONCURRENT_WORKERS = 4;

/** 并发上限的硬边界（§7.3：可配到 8 不劣化，这里留余量）。 */
export const MAX_CONCURRENT_WORKERS_LIMIT = 32;

/** 项目时区默认值（overall.md §3.7 / §5：调度按项目时区求值）。 */
export const DEFAULT_PROJECT_TIMEZONE = 'Asia/Shanghai';

/**
 * 项目目录约定（ADR-7：项目数据跟着仓库走）。
 *
 * - `.iflow/project.json`：项目清单（身份信息，可提交/可忽略）；
 * - `.iflow/data/iflow.db`：项目库；
 * - `.iflow/workspaces/<workerId>`：工人默认工作区。
 *
 * 老项目（库直接在 `rootPath/iflow.db`）保持可用，按「嵌套库是否存在」识别布局。
 */
export const IFLOW_PROJECT_DIR = '.iflow';
export const IFLOW_PROJECT_DATA_DIR = '.iflow/data';
export const IFLOW_PROJECT_WORKSPACES = '.iflow/workspaces';
export const IFLOW_PROJECT_MANIFEST = '.iflow/project.json';
export const PROJECT_MANIFEST_FORMAT = 'iflow-project';
export const PROJECT_MANIFEST_VERSION = 1;

export const ProjectSlugSchema = z
  .string()
  .regex(new RegExp(PROJECT_SLUG_PATTERN, 'u'), 'slug 只能是小写字母/数字/连字符，2–63 位');

/** 项目清单：只放身份，不放机器相关路径（避免分享仓库时泄露本机信息）。 */
export const ProjectManifestSchema = z
  .object({
    format: z.literal(PROJECT_MANIFEST_FORMAT),
    version: z.literal(PROJECT_MANIFEST_VERSION),
    /** 项目 id：与库内 `project_id` 一致，导入时用它避免重建出第二个身份。 */
    id: z.string().min(1).max(64),
    slug: ProjectSlugSchema,
    name: z.string().trim().min(1).max(120),
    createdAt: z.string().min(1),
  })
  .strict();

/** `POST /v1/projects/import`：从已有目录恢复登记（读 `.iflow/project.json`）。 */
export const ProjectImportSchema = z.object({ rootPath: z.string().min(1) }).strict();

export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;
export type ProjectImportInput = z.infer<typeof ProjectImportSchema>;

/**
 * IANA 时区校验。
 *
 * 用 `Intl` 探测而不是维护白名单：既能在浏览器与 Node 两侧复用，
 * 又能跟随运行时 tzdata 更新（P4 的时间窗/定时依赖这一列）。
 */
export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone.length === 0 || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

export const ProjectTimeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, '必须是合法的 IANA 时区（如 Asia/Shanghai）');

export const ProjectCreateSchema = z
  .object({
    slug: ProjectSlugSchema,
    name: z.string().trim().min(1).max(120),
    maxConcurrentWorkers: z
      .number()
      .int()
      .min(1)
      .max(MAX_CONCURRENT_WORKERS_LIMIT)
      .optional(),
    /** 项目时区；缺省 `Asia/Shanghai`（调度/时间窗按它求值）。 */
    timezone: ProjectTimeZoneSchema.optional(),
    /** 高级用法：覆盖项目根目录；默认 IFLOW_HOME/projects/<slug>。 */
    rootPath: z.string().min(1).optional(),
  })
  .strict();

export const ProjectPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    maxConcurrentWorkers: z.number().int().min(1).max(MAX_CONCURRENT_WORKERS_LIMIT).optional(),
    timezone: ProjectTimeZoneSchema.optional(),
    archived: z.boolean().optional(),
  })
  .strict();

export const ProjectSchema = z.object({
  id: z.string().min(1),
  slug: ProjectSlugSchema,
  name: z.string().min(1),
  rootPath: z.string().min(1),
  maxConcurrentWorkers: z.number().int().min(1),
  /** IANA 时区（控制面 v3 起必有）。 */
  timezone: z.string().min(1),
  createdAt: z.string().min(1),
  archivedAt: z.string().nullable(),
});

export type Project = z.infer<typeof ProjectSchema>;
export type ProjectCreateInput = z.infer<typeof ProjectCreateSchema>;
export type ProjectPatchInput = z.infer<typeof ProjectPatchSchema>;

/** 事件流的一条记录（overall.md §5 event_log）。 */
export const EventSchema = z.object({
  seq: z.number().int().nonnegative(),
  type: z.string().min(1),
  payload: z.unknown(),
  at: z.string().min(1),
});

export type EventRecord = z.infer<typeof EventSchema>;

/** 分页响应的统一形状（overall.md §5 契约：`{items,next_cursor}`）。 */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const ProjectListSchema = z.object({
  items: z.array(ProjectSchema),
  nextCursor: z.string().nullable(),
});

export const EventListSchema = z.object({
  items: z.array(EventSchema),
  nextCursor: z.string().nullable(),
});

/**
 * 事件流里的心跳行（overall.md §3.5「带心跳与断线补发」）。
 * 与事件区分开：心跳没有 `seq`，客户端按 `seq` 入库、按 `heartbeat` 保活。
 */
export interface StreamHeartbeat {
  heartbeat: true;
  at: string;
}

export type EventStreamLine = EventRecord | StreamHeartbeat;

export function isStreamHeartbeat(line: unknown): line is StreamHeartbeat {
  return typeof line === 'object' && line !== null && (line as { heartbeat?: unknown }).heartbeat === true;
}

/** 事件流心跳间隔（服务端默认值；测试可覆盖）。 */
export const DEFAULT_HEARTBEAT_MS = 15_000;

/** 事件流增量轮询间隔。 */
export const DEFAULT_EVENT_POLL_MS = 300;

