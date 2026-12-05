/**
 * 调度契约（P2 T2.3 / T2.12）：work_request、租约、claim/settle 的形状。
 *
 * 三权分离（D11）：触发写 `work_request` → 服务决策/发租约 → 插件执行后 settle。
 * 本文件只放协议与常量；队列/租约逻辑在 `packages/service`，不依赖 IO。
 */
import { z } from 'zod';

export const WORK_REQUEST_SOURCES = ['channel', 'board', 'schedule', 'api', 'manual'] as const;
export type WorkRequestSource = (typeof WORK_REQUEST_SOURCES)[number];
export const WorkRequestSourceSchema = z.enum(WORK_REQUEST_SOURCES);

export const WORK_REQUEST_PRIORITIES = ['interactive', 'batch'] as const;
export type WorkRequestPriority = (typeof WORK_REQUEST_PRIORITIES)[number];
export const WorkRequestPrioritySchema = z.enum(WORK_REQUEST_PRIORITIES);

export const WORK_REQUEST_STATUSES = ['queued', 'leased', 'running', 'done', 'failed', 'deferred', 'dead'] as const;
export type WorkRequestStatus = (typeof WORK_REQUEST_STATUSES)[number];
export const WorkRequestStatusSchema = z.enum(WORK_REQUEST_STATUSES);

export const DISPATCH_LEASE_STATUSES = ['active', 'settled', 'expired'] as const;
export type DispatchLeaseStatus = (typeof DISPATCH_LEASE_STATUSES)[number];
export const DispatchLeaseStatusSchema = z.enum(DISPATCH_LEASE_STATUSES);

/** 合并窗：同工人的 batch 请求先攒 2s，再合并成一个 turn（overall.md §3.7）。 */
export const DEFAULT_MERGE_WINDOW_MS = 2_000;
/** 一个 turn 最多合并的请求数。 */
export const DEFAULT_MAX_MERGE_REQUESTS = 20;
/** 名额租约 TTL；到期未 settle 由 tick/启动扫描回收。 */
export const DEFAULT_LEASE_TTL_MS = 5 * 60_000;
/** 同一请求最多派工次数，超过进 dead letter。 */
export const DEFAULT_MAX_ATTEMPTS = 3;
/** claim 长轮询上限（overall.md §3.3：无活挂起 ≤25s）。 */
export const DEFAULT_CLAIM_LONG_POLL_MS = 25_000;

const IsoDateSchema = z.string().datetime({ offset: true });

export const WorkRequestSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    workerId: z.string().min(1),
    source: WorkRequestSourceSchema,
    sourceRef: z.string().nullable(),
    priority: WorkRequestPrioritySchema,
    status: WorkRequestStatusSchema,
    dedupeKey: z.string().min(1).max(200),
    payload: z.unknown(),
    attempts: z.number().int().nonnegative(),
    nextAttemptAt: IsoDateSchema.nullable(),
    deferReason: z.string().nullable(),
    createdAt: IsoDateSchema,
    settledAt: IsoDateSchema.nullable(),
  })
  .strict();

export const DispatchLeaseSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    workerId: z.string().min(1),
    requestIds: z.array(z.string().min(1)),
    acquiredAt: IsoDateSchema,
    heartbeatAt: IsoDateSchema,
    expiresAt: IsoDateSchema,
    status: DispatchLeaseStatusSchema,
  })
  .strict();

/** `POST /work`：统一触发入口（channel/board/schedule/api/manual）。 */
export const WorkEnqueueSchema = z
  .object({
    workerId: z.string().min(1),
    source: WorkRequestSourceSchema,
    sourceRef: z.string().max(500).nullable().optional(),
    priority: WorkRequestPrioritySchema.optional(),
    /** `(project_id, dedupe_key)` 唯一；重复触发返回同一 request。 */
    dedupeKey: z.string().min(1).max(200),
    payload: z.unknown().optional(),
  })
  .strict();

export const WorkEnqueueResponseSchema = z.object({
  request: WorkRequestSchema,
  deduped: z.boolean(),
});

/** `POST /dispatch/claim`：长轮询；`availableSlots` 是执行方视角的可用名额。 */
export const DispatchClaimSchema = z
  .object({
    workerId: z.string().min(1),
    availableSlots: z.number().int().min(0).max(32).optional(),
    waitMs: z.number().int().min(0).max(DEFAULT_CLAIM_LONG_POLL_MS).optional(),
  })
  .strict();

export const DispatchClaimResponseSchema = z.object({
  lease: DispatchLeaseSchema,
  requests: z.array(WorkRequestSchema).min(1),
});

/** `POST /dispatch/{leaseId}/settle`：done/failed 终结；retry 回队列或进 dead。 */
export const DISPATCH_SETTLE_OUTCOMES = ['done', 'failed', 'retry'] as const;
export type DispatchSettleOutcome = (typeof DISPATCH_SETTLE_OUTCOMES)[number];
export const DispatchSettleOutcomeSchema = z.enum(DISPATCH_SETTLE_OUTCOMES);

export const DispatchSettleSchema = z
  .object({
    outcome: DispatchSettleOutcomeSchema,
    error: z.string().max(2_000).optional(),
    /** retry 的退避；插件按失败分类给出（5s/30s/2m）。 */
    retryAfterMs: z.number().int().min(0).max(3_600_000).optional(),
  })
  .strict();

export const DISPATCH_SETTLE_REASONS = ['lease_settled', 'lease_expired'] as const;
export type DispatchSettleReason = (typeof DISPATCH_SETTLE_REASONS)[number];

export const DispatchSettleResponseSchema = z.object({
  accepted: z.boolean(),
  reason: z.enum(DISPATCH_SETTLE_REASONS).nullable(),
  lease: DispatchLeaseSchema,
  requests: z.array(WorkRequestSchema),
});

/** `GET /dispatch/queue`：UI 展示排队与活跃租约。 */
export const DispatchQueueSchema = z.object({
  requests: z.array(WorkRequestSchema),
  leases: z.array(DispatchLeaseSchema),
  maxConcurrentWorkers: z.number().int().positive(),
  activeLeaseCount: z.number().int().nonnegative(),
});

export type WorkRequest = z.infer<typeof WorkRequestSchema>;
export type WorkRequestSourceInput = z.infer<typeof WorkEnqueueSchema>;
export type WorkEnqueueResponse = z.infer<typeof WorkEnqueueResponseSchema>;
export type DispatchLease = z.infer<typeof DispatchLeaseSchema>;
export type DispatchClaimInput = z.infer<typeof DispatchClaimSchema>;
export type DispatchClaimResponse = z.infer<typeof DispatchClaimResponseSchema>;
export type DispatchSettleInput = z.infer<typeof DispatchSettleSchema>;
export type DispatchSettleResponse = z.infer<typeof DispatchSettleResponseSchema>;
export type DispatchQueue = z.infer<typeof DispatchQueueSchema>;
