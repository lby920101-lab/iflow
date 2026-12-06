/**
 * P4 账本契约：usage 上报、账本记录、预算与汇总。
 *
 * 幂等键 = `sessionId + eventSeq`（ADR-1 §4）：同一 step 的 LLM 重试会换
 * attempt，`(turn, step)` 不唯一；`eventSeq` 来自 DSH 会话事件信封，恒唯一。
 *
 * 金额：
 * - `costMicros` 是精确值（1 微-分 = 1e-6 分），落库用于聚合，避免逐条取整
 *   把低于 1 分的 step 抹成 0；
 * - `costCents` 是整数「分」，由 `costMicros` 一次 half-up 得到（对外契约字段）。
 * - 调账记录（`kind=adjustment`）的金额可为负；其余金额非负。
 */
import { z } from 'zod';

const NonNegativeInt = z.number().int().nonnegative();
const SignedInt = z.number().int();
const NonNegativeSafeInt = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

/** DSH usage（与 `packages/plugin/src/session/usage.ts` 的 HostUsage 同形）。 */
export const UsageTokensSchema = z
  .object({
    inputTokens: NonNegativeSafeInt,
    outputTokens: NonNegativeSafeInt,
    cacheReadTokens: NonNegativeSafeInt.optional(),
    cacheWriteTokens: NonNegativeSafeInt.optional(),
    totalTokens: NonNegativeSafeInt.optional(),
  })
  .strict();

/** 插件采集到的一条 usage 样本；`seq` 是 DSH 会话事件 seq。 */
export const UsageSampleSchema = z
  .object({
    sessionId: z.string().min(1).max(200),
    seq: NonNegativeInt,
    turn: NonNegativeInt.nullable().optional(),
    step: NonNegativeInt.nullable().optional(),
    attempt: NonNegativeInt.nullable().optional(),
    model: z.string().min(1).max(200).nullable().optional(),
    /** usage 发生时刻（epoch ms，来自 `session/event.time`）。 */
    at: NonNegativeSafeInt,
    usage: UsageTokensSchema,
  })
  .strict();

/** `POST /workers/{id}/usage`：一批样本（插件在 turn 内增量上报）。 */
export const UsageIngestSchema = z
  .object({
    records: z.array(UsageSampleSchema).min(1).max(200),
  })
  .strict();

export const USAGE_RECORD_KINDS = ['usage', 'adjustment'] as const;
export type UsageRecordKind = (typeof USAGE_RECORD_KINDS)[number];
export const UsageRecordKindSchema = z.enum(USAGE_RECORD_KINDS);

/** 账本一行；`costCents` 与 `costMicros` 的关系见文件头注释。 */
export const UsageRecordSchema = z
  .object({
    id: z.string().min(1),
    workerId: z.string().min(1),
    kind: UsageRecordKindSchema,
    sessionId: z.string().nullable(),
    eventSeq: NonNegativeInt.nullable(),
    turn: NonNegativeInt.nullable(),
    step: NonNegativeInt.nullable(),
    attempt: NonNegativeInt.nullable(),
    model: z.string().nullable(),
    inputTokens: NonNegativeSafeInt,
    outputTokens: NonNegativeSafeInt,
    cacheReadTokens: NonNegativeSafeInt,
    cacheWriteTokens: NonNegativeSafeInt,
    totalTokens: NonNegativeSafeInt,
    inputPerMtokCents: NonNegativeSafeInt,
    outputPerMtokCents: NonNegativeSafeInt,
    cacheReadPerMtokCents: NonNegativeSafeInt,
    priceEffectiveFrom: z.string().nullable(),
    multiplierBp: NonNegativeSafeInt,
    priceWindowId: z.string().nullable(),
    baseCostMicros: NonNegativeSafeInt,
    /** 精确金额（1e-6 分）；调账可负。 */
    costMicros: SignedInt,
    /** 对外金额（分）；调账可负。 */
    costCents: SignedInt,
    note: z.string().nullable(),
    /** usage 发生时刻（ISO-8601）；调账记录为写入时刻。 */
    at: z.string().min(1),
    createdAt: z.string().min(1),
  })
  .strict();

export type UsageRecord = z.infer<typeof UsageRecordSchema>;

/** 每 turn 成本投影（P2-1）：按 worker/session/turn 聚合 usage_record。 */
export const USAGE_TURN_COST_REASONS = ['deep_context', 'cold_miss', 'many_steps', 'output_heavy', 'normal'] as const;
export type UsageTurnCostReason = (typeof USAGE_TURN_COST_REASONS)[number];
export const UsageTurnCostReasonSchema = z.enum(USAGE_TURN_COST_REASONS);

export const UsageTurnCostSchema = z
  .object({
    workerId: z.string().min(1),
    workerName: z.string().min(1),
    sessionId: z.string().min(1),
    turn: z.number().int().nonnegative(),
    costMicros: z.number().int(),
    costCents: z.number().int(),
    /** turn 内单步 input + cache_read 的峰值。 */
    contextTokens: z.number().int().nonnegative(),
    steps: z.number().int().positive(),
    /** cache_read=0 且 input>0 的步数。 */
    coldMiss: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    startedAt: z.string().min(1),
    endedAt: z.string().min(1),
    reason: UsageTurnCostReasonSchema,
  })
  .strict();

export const UsageTurnCostListSchema = z.object({
  items: z.array(UsageTurnCostSchema),
});

export type UsageTurnCost = z.infer<typeof UsageTurnCostSchema>;

/** 一次 ingest 的结果：新增/幂等命中/本次折算金额。 */
export const UsageIngestResponseSchema = z
  .object({
    workerId: z.string().min(1),
    inserted: NonNegativeInt,
    duplicates: NonNegativeInt,
    /** 本次新增记录的金额合计（微-分与分）。 */
    costMicros: NonNegativeSafeInt,
    costCents: NonNegativeSafeInt,
    /** 账本里该工人的累计金额（微-分与分），预算判定用；调账后可负。 */
    workerCostMicros: SignedInt,
    workerCostCents: SignedInt,
    /** 未知单价的样本（已按 0 记账，需补单价后调账）。 */
    missingPriceModels: z.array(z.string()),
  })
  .strict();

export type UsageIngestResponse = z.infer<typeof UsageIngestResponseSchema>;

/** 预算周期（`total` = 不按周期重置）。 */
export const BUDGET_PERIODS = ['total', 'day', 'week', 'month'] as const;
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];
export const BudgetPeriodSchema = z.enum(BUDGET_PERIODS);

export const WORKER_BUDGET_CURRENCY = 'CNY';

/**
 * 工人预算视图。
 *
 * - `totalCents = null` 表示不限总额；
 * - `perTaskCents = null` 表示不限单任务；
 * - `spentMicros/spentCents` 是累计（全量账本聚合）；
 * - `periodSpentMicros/periodSpentCents` 是按 `period` 切出的当前周期花费；
 * - `warnRatioBp` 默认 8000（80%）。
 */
export const WorkerBudgetSchema = z
  .object({
    workerId: z.string().min(1),
    currency: z.literal(WORKER_BUDGET_CURRENCY),
    totalCents: NonNegativeSafeInt.nullable(),
    perTaskCents: NonNegativeSafeInt.nullable(),
    period: BudgetPeriodSchema,
    warnRatioBp: z.number().int().min(1).max(10_000),
    spentMicros: SignedInt,
    spentCents: SignedInt,
    periodSpentMicros: SignedInt,
    periodSpentCents: SignedInt,
    remainingCents: NonNegativeSafeInt.nullable(),
    periodStartedAt: z.string().nullable(),
    updatedAt: z.string().min(1),
  })
  .strict();

export type WorkerBudget = z.infer<typeof WorkerBudgetSchema>;

export const BudgetPatchSchema = z
  .object({
    totalCents: NonNegativeSafeInt.nullable().optional(),
    perTaskCents: NonNegativeSafeInt.nullable().optional(),
    period: BudgetPeriodSchema.optional(),
    warnRatioBp: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();

export type BudgetPatchInput = z.infer<typeof BudgetPatchSchema>;

/** 汇总查询（项目级 / 工人级共用）。 */
export const UsageSummaryQuerySchema = z
  .object({
    workerId: z.string().min(1).optional(),
    /** ISO 时刻，含；缺省按项目时区的今天 00:00。 */
    from: z.string().min(1).optional(),
    /** ISO 时刻，不含；缺省为 now。 */
    to: z.string().min(1).optional(),
  })
  .strict();

export const UsageSummaryBucketSchema = z
  .object({
    key: z.string().min(1),
    costMicros: SignedInt,
    costCents: SignedInt,
    records: NonNegativeInt,
    inputTokens: NonNegativeSafeInt,
    outputTokens: NonNegativeSafeInt,
    cacheReadTokens: NonNegativeSafeInt,
    cacheWriteTokens: NonNegativeSafeInt,
  })
  .strict();

export const UsageSummarySchema = z
  .object({
    from: z.string().min(1),
    to: z.string().min(1),
    timezone: z.string().min(1),
    costMicros: SignedInt,
    costCents: SignedInt,
    records: NonNegativeInt,
    byWorker: z.array(UsageSummaryBucketSchema),
    byDay: z.array(UsageSummaryBucketSchema),
    byModel: z.array(UsageSummaryBucketSchema),
  })
  .strict();

export type UsageSummary = z.infer<typeof UsageSummarySchema>;
export type UsageSummaryBucket = z.infer<typeof UsageSummaryBucketSchema>;

/** 调账：带审计的金额修正；`deltaCents` 可为负，`reason` 必填。 */
export const UsageAdjustmentSchema = z
  .object({
    workerId: z.string().min(1),
    deltaCents: z.number().int().min(-100_000_000).max(100_000_000),
    reason: z.string().trim().min(1).max(500),
    /** 操作者；缺省 `owner`（本机用户）。 */
    operator: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type UsageAdjustmentInput = z.infer<typeof UsageAdjustmentSchema>;

export const UsageListQuerySchema = z
  .object({
    from: z.string().min(1).optional(),
    to: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    before: z.string().min(1).optional(),
  })
  .strict();

export type UsageListQuery = z.infer<typeof UsageListQuerySchema>;

/** 对账报告：账本 vs 会话日志（同 session+seq 的 usage）。 */
export const UsageReconcileReportSchema = z
  .object({
    from: z.string().min(1),
    to: z.string().min(1),
    sessions: z.number().int().nonnegative(),
    ledgerRecords: z.number().int().nonnegative(),
    logSamples: z.number().int().nonnegative(),
    missingInLedger: z.array(z.object({ sessionId: z.string(), seq: z.number().int() })),
    missingInLog: z.array(z.object({ sessionId: z.string(), seq: z.number().int() })),
    tokenMismatches: z.array(
      z.object({
        sessionId: z.string(),
        seq: z.number().int(),
        field: z.string(),
        ledger: z.number().int(),
        log: z.number().int(),
      }),
    ),
    ok: z.boolean(),
  })
  .strict();

export type UsageReconcileReport = z.infer<typeof UsageReconcileReportSchema>;
