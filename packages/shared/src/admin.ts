/**
 * P4 T4.5/T4.12：后台工人管理与调度可视化的契约。
 *
 * 管理操作默认以本机用户 `owner` 身份执行；权限位预留给将来的 agent 操作者
 * （见 `workerPermissions`）。所有操作都写 `admin/*` 审计事件。
 */
import { z } from 'zod';
import { WorkerSchema } from './worker.js';

export const AdminActionSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
    /** 操作者；缺省 `owner`（本机用户）。 */
    actor: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const AdminRestartSchema = AdminActionSchema.extend({
  /** soft：等当前 turn 结束（本实现等价于只发中断让插件自然收尾）；hard：立即中断。 */
  mode: z.enum(['soft', 'hard']).optional(),
}).strict();

/** 后台工人列表一行：状态 + 今日/累计花费 + 剩余 + 最近活动 + 队列摘要。 */
export const AdminWorkerViewSchema = z
  .object({
    workerId: z.string().min(1),
    name: z.string().min(1),
    kind: z.string().min(1),
    status: z.string().min(1),
    attentionReason: z.string().nullable(),
    waitReason: z.string().nullable(),
    model: z.string().nullable(),
    accountId: z.string().nullable(),
    accountName: z.string().nullable(),
    todayCostCents: z.number().int(),
    totalCostCents: z.number().int(),
    remainingCents: z.number().int().nullable(),
    budgetTotalCents: z.number().int().nullable(),
    budgetPeriod: z.string().min(1),
    lastActivityAt: z.string().nullable(),
    activeSessionId: z.string().nullable(),
    queuedRequests: z.number().int().nonnegative(),
    deferredRequests: z.number().int().nonnegative(),
    nextDeferredAt: z.string().nullable(),
    /** 最近一次 tick 回填的 defer 原因码（队列里第一条有原因的请求）。 */
    deferReason: z.string().nullable(),
  })
  .strict();

export type AdminWorkerView = z.infer<typeof AdminWorkerViewSchema>;

export const AdminWorkerListSchema = z.object({
  items: z.array(AdminWorkerViewSchema),
  nextCursor: z.string().nullable(),
});

/** 管理操作结果：中止/重启返回更新后的工人；放行返回放行条数。 */
export const AdminActionResultSchema = z
  .object({
    ok: z.boolean(),
    worker: WorkerSchema.optional(),
    released: z.number().int().nonnegative().optional(),
    commandId: z.string().min(1).optional(),
  })
  .strict();

export type AdminActionResult = z.infer<typeof AdminActionResultSchema>;

/** 审计流水（来自 event_log 的管理/预算事件）。 */
export const AdminAuditEntrySchema = z
  .object({
    seq: z.number().int().nonnegative(),
    type: z.string().min(1),
    at: z.string().min(1),
    payload: z.unknown(),
  })
  .strict();

export type AdminAuditEntry = z.infer<typeof AdminAuditEntrySchema>;
