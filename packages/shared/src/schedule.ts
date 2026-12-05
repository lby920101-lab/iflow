/**
 * P4 T4.9/T4.10/T4.11：定时、时间窗、谷时倍率契约。
 *
 * 时区一律取 `project.timezone`（默认 Asia/Shanghai）；`work_window.tz` /
 * `price_window.tz` 保留列是为了按行覆盖（默认写入项目时区）。
 * 分钟一律 0–1439，`[startMin, endMin)`，`startMin > endMin` 表示跨天。
 */
import { z } from 'zod';

const Minutes = z.number().int().min(0).max(1_439);
/** 结束分钟允许 1440（到午夜）；[startMin, endMin)。 */
const EndMinutes = z.number().int().min(0).max(1_440);
const Weekday = z.number().int().min(1).max(7); // 1=周一 .. 7=周日
const Iso = z.string().min(1);

export const SCHEDULE_KINDS = ['once', 'cron'] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];
export const ScheduleKindSchema = z.enum(SCHEDULE_KINDS);

export const SCHEDULE_CATCHUP = ['skip', 'once', 'all'] as const;
export type ScheduleCatchup = (typeof SCHEDULE_CATCHUP)[number];
export const ScheduleCatchupSchema = z.enum(SCHEDULE_CATCHUP);

export const ScheduleSchema = z
  .object({
    id: z.string().min(1),
    workerId: z.string().min(1),
    kind: ScheduleKindSchema,
    /** once：ISO 时刻或本地墙钟；cron：5 段表达式。 */
    expr: z.string().min(1).max(200),
    timezone: z.string().min(1).max(64),
    catchup: ScheduleCatchupSchema,
    payload: z.record(z.string(), z.unknown()),
    enabled: z.boolean(),
    nextRunAt: Iso.nullable(),
    lastRunAt: Iso.nullable(),
    createdAt: Iso,
    updatedAt: Iso,
  })
  .strict();

export type Schedule = z.infer<typeof ScheduleSchema>;

export const ScheduleCreateSchema = z
  .object({
    workerId: z.string().min(1),
    kind: ScheduleKindSchema,
    expr: z.string().trim().min(1).max(200),
    /** 缺省取项目时区。 */
    timezone: z.string().min(1).max(64).optional(),
    catchup: ScheduleCatchupSchema.optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type ScheduleCreateInput = z.infer<typeof ScheduleCreateSchema>;

export const SchedulePatchSchema = z
  .object({
    expr: z.string().trim().min(1).max(200).optional(),
    catchup: ScheduleCatchupSchema.optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type SchedulePatchInput = z.infer<typeof SchedulePatchSchema>;

export const ScheduleListSchema = z.object({
  items: z.array(ScheduleSchema),
  nextCursor: z.string().nullable(),
});

export const WORK_WINDOW_ENFORCE = ['batch', 'all'] as const;
export type WorkWindowEnforce = (typeof WORK_WINDOW_ENFORCE)[number];
export const WorkWindowEnforceSchema = z.enum(WORK_WINDOW_ENFORCE);

export const WorkWindowSchema = z
  .object({
    id: z.string().min(1),
    weekdays: z.array(Weekday).min(1).max(7),
    startMin: Minutes,
    endMin: EndMinutes,
    timezone: z.string().min(1).max(64),
    enforce: WorkWindowEnforceSchema,
    enabled: z.boolean(),
    createdAt: Iso,
  })
  .strict();

export type WorkWindow = z.infer<typeof WorkWindowSchema>;

export const WorkWindowCreateSchema = z
  .object({
    weekdays: z.array(Weekday).min(1).max(7),
    startMin: Minutes,
    endMin: EndMinutes,
    timezone: z.string().min(1).max(64).optional(),
    enforce: WorkWindowEnforceSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type WorkWindowCreateInput = z.infer<typeof WorkWindowCreateSchema>;

export const WorkWindowPatchSchema = z
  .object({
    weekdays: z.array(Weekday).min(1).max(7).optional(),
    startMin: Minutes.optional(),
    endMin: EndMinutes.optional(),
    enforce: WorkWindowEnforceSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type WorkWindowPatchInput = z.infer<typeof WorkWindowPatchSchema>;

export const WorkWindowListSchema = z.object({
  items: z.array(WorkWindowSchema),
  nextCursor: z.string().nullable(),
});

/** 倍率以 bp 表示（10000 = 1.0）；`model = null` 表示对所有模型生效。 */
export const PriceWindowSchema = z
  .object({
    id: z.string().min(1),
    model: z.string().nullable(),
    weekdays: z.array(Weekday).min(1).max(7),
    startMin: Minutes,
    endMin: EndMinutes,
    timezone: z.string().min(1).max(64),
    multiplierBp: z.number().int().min(1).max(100_000),
    enabled: z.boolean(),
    createdAt: Iso,
  })
  .strict();

export type PriceWindow = z.infer<typeof PriceWindowSchema>;

export const PriceWindowCreateSchema = z
  .object({
    model: z.string().trim().min(1).max(200).nullable().optional(),
    weekdays: z.array(Weekday).min(1).max(7),
    startMin: Minutes,
    endMin: EndMinutes,
    timezone: z.string().min(1).max(64).optional(),
    multiplierBp: z.number().int().min(1).max(100_000),
    enabled: z.boolean().optional(),
  })
  .strict();

export type PriceWindowCreateInput = z.infer<typeof PriceWindowCreateSchema>;

export const PriceWindowPatchSchema = z
  .object({
    model: z.string().trim().min(1).max(200).nullable().optional(),
    weekdays: z.array(Weekday).min(1).max(7).optional(),
    startMin: Minutes.optional(),
    endMin: EndMinutes.optional(),
    multiplierBp: z.number().int().min(1).max(100_000).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type PriceWindowPatchInput = z.infer<typeof PriceWindowPatchSchema>;

export const PriceWindowListSchema = z.object({
  items: z.array(PriceWindowSchema),
  nextCursor: z.string().nullable(),
});
