import { z } from 'zod';

/** 首页聚合接口 `GET /v1/overview` 的响应契约（P16 B2a）。 */

export const OVERVIEW_ALERT_CODES = [
  'worker_attention',
  'budget_exhausted',
  'channel_overflow',
] as const;
export type OverviewAlertCode = (typeof OVERVIEW_ALERT_CODES)[number];
export const OverviewAlertCodeSchema = z.enum(OVERVIEW_ALERT_CODES);

export const OverviewStatsSchema = z
  .object({
    projects: z.number().int().nonnegative(),
    archivedProjects: z.number().int().nonnegative(),
    workers: z.number().int().nonnegative(),
    openCards: z.number().int().nonnegative(),
    messagesToday: z.number().int().nonnegative(),
  })
  .strict();

export const OverviewWorkerCountsSchema = z
  .object({
    total: z.number().int().nonnegative(),
    idle: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    waiting: z.number().int().nonnegative(),
    attention: z.number().int().nonnegative(),
    paused: z.number().int().nonnegative(),
  })
  .strict();

export const OverviewCardCountsSchema = z
  .object({
    open: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
  })
  .strict();

export const OverviewMessageCountsSchema = z
  .object({
    today: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .strict();

export const OverviewLastMessageSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    senderName: z.string().min(1),
    at: z.string().min(1),
    /** 纯文本、去 Markdown/换行/HTML，最多 80 个 Unicode 码点（最坏 160 个 UTF-16 单元）。 */
    preview: z.string().max(160),
  })
  .strict();

export const OverviewProjectSchema = z
  .object({
    id: z.string().min(1),
    slug: z.string().min(1),
    name: z.string().min(1),
    archivedAt: z.string().nullable(),
    timezone: z.string().min(1),
    workers: OverviewWorkerCountsSchema,
    cards: OverviewCardCountsSchema,
    messages: OverviewMessageCountsSchema,
    lastActivityAt: z.string().min(1),
    lastMessage: OverviewLastMessageSchema.nullable(),
    alerts: z.array(OverviewAlertCodeSchema),
  })
  .strict();

export const OverviewActivitySchema = z
  .object({
    at: z.string().min(1),
    projectSlug: z.string().min(1),
    projectName: z.string().min(1),
    type: z.string().min(1),
    kind: z.enum(['message', 'card', 'channel', 'worker', 'board', 'wiki']),
    title: z.string().min(1),
    ref: z.record(z.string(), z.unknown()),
  })
  .strict();

export const OverviewAlertSchema = z
  .object({
    id: z.string().min(1),
    projectSlug: z.string().min(1),
    level: z.literal('warning'),
    code: OverviewAlertCodeSchema,
    text: z.string().min(1),
    ref: z.record(z.string(), z.unknown()),
  })
  .strict();

export const OverviewSchema = z
  .object({
    generatedAt: z.string().min(1),
    stats: OverviewStatsSchema,
    projects: z.array(OverviewProjectSchema),
    activity: z.array(OverviewActivitySchema),
    alerts: z.array(OverviewAlertSchema),
    truncated: z.boolean(),
  })
  .strict();

export type OverviewStats = z.infer<typeof OverviewStatsSchema>;
export type OverviewWorkerCounts = z.infer<typeof OverviewWorkerCountsSchema>;
export type OverviewCardCounts = z.infer<typeof OverviewCardCountsSchema>;
export type OverviewMessageCounts = z.infer<typeof OverviewMessageCountsSchema>;
export type OverviewLastMessage = z.infer<typeof OverviewLastMessageSchema>;
export type OverviewProject = z.infer<typeof OverviewProjectSchema>;
export type OverviewActivity = z.infer<typeof OverviewActivitySchema>;
export type OverviewAlert = z.infer<typeof OverviewAlertSchema>;
export type Overview = z.infer<typeof OverviewSchema>;
