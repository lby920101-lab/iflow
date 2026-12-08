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
/**
 * 超时类重试的独立上限（settle 带 `reason: 'timeout'` 时用它）。
 *
 * turn 超时 ≠ 任务失败：一次 15 分钟的 turn 被中断，往往已经做了大半工作，
 * 用 3 次预算把它判死会让人以为"任务没人管"。给更宽的重试预算，dead 原因也单独记。
 */
export const DEFAULT_MAX_TIMEOUT_ATTEMPTS = 6;
/** claim 长轮询上限（overall.md §3.3：无活挂起 ≤25s）。 */
export const DEFAULT_CLAIM_LONG_POLL_MS = 25_000;

/** 服务→插件指令长轮询上限（D15：专用通道，不复用事件流）。 */
export const DEFAULT_COMMAND_LONG_POLL_MS = 25_000;
/** 指令投递后未 ack 的重投间隔；插件按 id 幂等，重复投递不重复执行。 */
export const DEFAULT_COMMAND_REDELIVERY_MS = 10_000;
/** 租约心跳间隔；长 turn 靠它续期，避免 TTL 回收后重复派工（T3.0）。 */
export const DEFAULT_LEASE_HEARTBEAT_MS = 60_000;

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
    /**
     * retry 的失败类别（缺省 `error`）。
     * - `timeout`：turn 超时被中断，进度大概率还在，按更宽的 `maxTimeoutAttempts` 计；
     * - `error`：网络/5xx/服务异常，按 `maxAttempts` 计。
     */
    reason: z.enum(['timeout', 'error']).optional(),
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

/**
 * `work_request.defer_reason` 的结构（T4.10 / R11）。
 *
 * 契约里 `deferReason` 是字符串；为了同时表达「为什么没派工」与「下次何时放行」，
 * 统一存 JSON：`{"code":"work_window","nextAt":"2026-12-06T01:00:00.000Z"}`。
 * 旧值/非 JSON 文本按纯 reason 处理，不抛错（历史数据可读）。
 */
export interface WorkRequestDefer {
  code: string;
  nextAt?: string;
}

export function encodeDeferReason(reason: WorkRequestDefer): string {
  return JSON.stringify(reason);
}

export function decodeDeferReason(raw: string | null): WorkRequestDefer | undefined {
  if (raw === null || raw.length === 0) return undefined;
  const text = raw.trim();
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { code?: unknown; nextAt?: unknown };
      if (typeof parsed.code === 'string' && parsed.code.length > 0) {
        return {
          code: parsed.code,
          ...(typeof parsed.nextAt === 'string' && parsed.nextAt.length > 0 ? { nextAt: parsed.nextAt } : {}),
        };
      }
    } catch {
      // 落到纯文本分支。
    }
  }
  return { code: text };
}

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

/* ------------------------------------------------------------------ */
/* 服务 → 插件指令通道（T3.0 / D15）                                     */
/* ------------------------------------------------------------------ */

/**
 * 服务 → 插件指令类型。
 *
 * - `interrupt` / `pause`：中断当前 turn / 暂停工人；
 * - `session_end`：任务验收通过后结束该任务会话（reason=`card:<id>`），
 *   只结束 taskRef 匹配的会话，且不打断正在跑的 turn（见 runner `executeCommand`）。
 */
export const DISPATCH_COMMAND_KINDS = ['interrupt', 'pause', 'session_end'] as const;
export type DispatchCommandKind = (typeof DISPATCH_COMMAND_KINDS)[number];
export const DispatchCommandKindSchema = z.enum(DISPATCH_COMMAND_KINDS);

export const DISPATCH_COMMAND_STATUSES = ['queued', 'delivered', 'acked'] as const;
export type DispatchCommandStatus = (typeof DISPATCH_COMMAND_STATUSES)[number];
export const DispatchCommandStatusSchema = z.enum(DISPATCH_COMMAND_STATUSES);

/**
 * 一条定向指令（总体 §5 `dispatch_command`）。
 *
 * 生命周期：`queued` →（长轮询取走）`delivered` →（插件执行后）`acked`。
 * 未 ack 的 `delivered` 指令超过重投间隔会再次投递；插件按 `id` 幂等，
 * 重复投递只补 ack，不重复执行（D15）。
 */
export const DispatchCommandSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    workerId: z.string().min(1),
    kind: DispatchCommandKindSchema,
    reason: z.string().nullable(),
    status: DispatchCommandStatusSchema,
    createdAt: IsoDateSchema,
    deliveredAt: IsoDateSchema.nullable(),
    ackedAt: IsoDateSchema.nullable(),
  })
  .strict();

/** `GET /v1/projects/{slug}/commands?workerId=...` 的响应；无指令时 204。 */
export const DispatchCommandListSchema = z.object({
  items: z.array(DispatchCommandSchema),
});

/** `POST /v1/projects/{slug}/commands/{id}/ack`：重复 ack 幂等（changed=false）。 */
export const DispatchCommandAckResponseSchema = z.object({
  command: DispatchCommandSchema,
  changed: z.boolean(),
});

/** `POST /dispatch/{leaseId}/heartbeat`：续期结果；过期/已结算不复活租约。 */
export const DispatchHeartbeatResponseSchema = z.object({
  accepted: z.boolean(),
  reason: z.enum(DISPATCH_SETTLE_REASONS).nullable(),
  lease: DispatchLeaseSchema,
});

export type DispatchCommand = z.infer<typeof DispatchCommandSchema>;
export type DispatchCommandList = z.infer<typeof DispatchCommandListSchema>;
export type DispatchCommandAckResponse = z.infer<typeof DispatchCommandAckResponseSchema>;
export type DispatchHeartbeatResponse = z.infer<typeof DispatchHeartbeatResponseSchema>;
