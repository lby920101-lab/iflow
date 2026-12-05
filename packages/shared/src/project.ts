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

export const ProjectSlugSchema = z
  .string()
  .regex(new RegExp(PROJECT_SLUG_PATTERN, 'u'), 'slug 只能是小写字母/数字/连字符，2–63 位');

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
    /** 高级用法：覆盖项目根目录；默认 IFLOW_HOME/projects/<slug>。 */
    rootPath: z.string().min(1).optional(),
  })
  .strict();

export const ProjectPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    maxConcurrentWorkers: z.number().int().min(1).max(MAX_CONCURRENT_WORKERS_LIMIT).optional(),
    archived: z.boolean().optional(),
  })
  .strict();

export const ProjectSchema = z.object({
  id: z.string().min(1),
  slug: ProjectSlugSchema,
  name: z.string().min(1),
  rootPath: z.string().min(1),
  maxConcurrentWorkers: z.number().int().min(1),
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
