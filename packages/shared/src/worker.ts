/**
 * 工人状态模型（P2 T2.1）：5 态 + 原因字段 + 迁移表 + status_version CAS。
 *
 * 唯一真相在服务（overall.md §3.7 / D14）：
 * - `idle / running / waiting / attention / paused` 是工人状态；
 * - `queued` 是请求（work_request）状态，不是工人状态；
 * - 「等模型 / 等工具」属于 running 的子活动，靠事件流展示；
 * - 插件上报必须带它看到的 `statusVersion`，服务用 CAS 丢弃乱序上报。
 *
 * 本文件只放纯函数：无 IO、无时钟、浏览器与 Node 两侧可用；
 * 落库与 HTTP 映射在 `packages/service`（T2.3 起）。
 */
import { z } from 'zod';
import { CardStatusSchema } from './board.js';
import { SkillNameListSchema } from './skills.js';
import { BudgetPeriodSchema, UsageTurnCostSchema } from './usage.js';

export const WORKER_STATUSES = ['idle', 'running', 'waiting', 'attention', 'paused'] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];
export const WorkerStatusSchema = z.enum(WORKER_STATUSES);

/** `waiting` 的原因（T2.13：worker_message / user_decision / external_signal / window）。 */
export const WAIT_REASONS = ['worker_message', 'user_decision', 'external_signal', 'window'] as const;
export type WaitReason = (typeof WAIT_REASONS)[number];
export const WaitReasonSchema = z.enum(WAIT_REASONS);

/** `attention` 的原因（overall.md §3.7：超时、异常、预算耗尽、会话损坏、租约丢失）。 */
export const ATTENTION_REASONS = ['timeout', 'error', 'budget_exhausted', 'session_broken', 'lease_lost'] as const;
export type AttentionReason = (typeof ATTENTION_REASONS)[number];
export const AttentionReasonSchema = z.enum(ATTENTION_REASONS);

/** 频道监听级别（P3 消费；模板会携带该策略）。 */
export const LISTEN_LEVELS = ['full', 'mention', 'silent'] as const;
export type ListenLevel = (typeof LISTEN_LEVELS)[number];
export const ListenLevelSchema = z.enum(LISTEN_LEVELS);
export const ListenPolicySchema = z
  .object({
    level: z.enum(LISTEN_LEVELS).optional(),
    keywords: z.array(z.string().min(1).max(200)).max(100).optional(),
    channels: z.array(z.string().min(1).max(200)).max(100).optional(),
  })
  .passthrough();

/**
 * 状态迁移表（不含自迁移；自迁移视为幂等刷新，由 `canTransition` 特判）。
 *
 * 设计依据：
 * - 只有拿到租约 + 唤醒才进 `running`（idle → running）；
 * - `waiting` 由 turn 结束后的 wait 登记进入（running → waiting），
 *   信号到达先回 `idle` 重新排队（waiting → idle），不直接跳 running；
 * - `attention` / `paused` 都先回 `idle` 再重新派工，避免绕过闸门；
 * - `idle` 也可因异常直接进 `attention`（启动对账/会话损坏）。
 */
export const WORKER_STATUS_TRANSITIONS: Readonly<Record<WorkerStatus, readonly WorkerStatus[]>> = {
  idle: ['running', 'attention', 'paused'],
  running: ['idle', 'waiting', 'attention', 'paused'],
  waiting: ['idle', 'attention', 'paused'],
  attention: ['idle', 'paused'],
  paused: ['idle'],
};

/** 当前状态的合法目标（不含自身）。 */
export function allowedTransitions(from: WorkerStatus): readonly WorkerStatus[] {
  return WORKER_STATUS_TRANSITIONS[from];
}

/** 是否允许迁移；同状态视为幂等刷新。 */
export function canTransition(from: WorkerStatus, to: WorkerStatus): boolean {
  return from === to || WORKER_STATUS_TRANSITIONS[from].includes(to);
}

/** 工人的状态投影（服务侧持久化字段的纯数据形状）。 */
export interface WorkerStatusState {
  status: WorkerStatus;
  waitReason: WaitReason | null;
  /** ISO-8601；仅 waiting 时有意义。 */
  waitUntil: string | null;
  attentionReason: AttentionReason | null;
  /** 单调递增；每次被接受的状态变更 +1。 */
  statusVersion: number;
}

export const WorkerStatusStateSchema = z
  .object({
    status: WorkerStatusSchema,
    waitReason: WaitReasonSchema.nullable(),
    waitUntil: z.string().datetime({ offset: true }).nullable(),
    attentionReason: AttentionReasonSchema.nullable(),
    statusVersion: z.number().int().positive(),
  })
  .strict();

/** 插件上报的状态变更（`statusVersion` = 上报方看到的服务版本）。 */
export interface WorkerStatusReport {
  status: WorkerStatus;
  statusVersion: number;
  waitReason?: WaitReason | null;
  waitUntil?: string | null;
  attentionReason?: AttentionReason | null;
}

export const WorkerStatusReportSchema = z
  .object({
    status: WorkerStatusSchema,
    statusVersion: z.number().int().positive(),
    waitReason: WaitReasonSchema.nullable().optional(),
    waitUntil: z.string().datetime({ offset: true }).nullable().optional(),
    attentionReason: AttentionReasonSchema.nullable().optional(),
  })
  .strict();

export const WORKER_STATUS_UPDATE_ERRORS = [
  'stale_status_version',
  'invalid_transition',
  'missing_reason',
  'unexpected_reason',
] as const;
export type WorkerStatusUpdateError = (typeof WORKER_STATUS_UPDATE_ERRORS)[number];

export type WorkerStatusUpdate =
  | { ok: true; changed: boolean; state: WorkerStatusState }
  | { ok: false; code: WorkerStatusUpdateError; state: WorkerStatusState };

/** 新建工人的初始状态：idle、无原因、version=1。 */
export function createInitialWorkerStatus(): WorkerStatusState {
  return { status: 'idle', waitReason: null, waitUntil: null, attentionReason: null, statusVersion: 1 };
}

function failed(code: WorkerStatusUpdateError, state: WorkerStatusState): WorkerStatusUpdate {
  return { ok: false, code, state };
}

function hasReason(report: WorkerStatusReport): boolean {
  return (
    (report.waitReason !== undefined && report.waitReason !== null) ||
    (report.waitUntil !== undefined && report.waitUntil !== null) ||
    (report.attentionReason !== undefined && report.attentionReason !== null)
  );
}

/**
 * 应用一次状态上报。
 *
 * 顺序：先 CAS（丢弃乱序）→ 再查迁移表 → 再查原因字段 → 最后处理幂等自迁移。
 * 失败时不修改 `current`，调用方可直接把返回的 `state` 当权威快照。
 */
export function applyWorkerStatusUpdate(current: WorkerStatusState, report: WorkerStatusReport): WorkerStatusUpdate {
  if (report.statusVersion !== current.statusVersion) {
    return failed('stale_status_version', current);
  }
  if (!canTransition(current.status, report.status)) {
    return failed('invalid_transition', current);
  }

  const waitReason = report.waitReason ?? null;
  const waitUntil = report.waitUntil ?? null;
  const attentionReason = report.attentionReason ?? null;

  if (report.status === 'waiting') {
    if (waitReason === null) return failed('missing_reason', current);
    if (attentionReason !== null) return failed('unexpected_reason', current);
  } else if (report.status === 'attention') {
    if (attentionReason === null) return failed('missing_reason', current);
    if (waitReason !== null || waitUntil !== null) return failed('unexpected_reason', current);
  } else if (hasReason(report)) {
    return failed('unexpected_reason', current);
  }

  // 自迁移只用于幂等刷新：不涨 version，也不改原因字段。
  if (report.status === current.status) {
    return { ok: true, changed: false, state: current };
  }

  return {
    ok: true,
    changed: true,
    state: {
      status: report.status,
      waitReason: report.status === 'waiting' ? waitReason : null,
      waitUntil: report.status === 'waiting' ? waitUntil : null,
      attentionReason: report.status === 'attention' ? attentionReason : null,
      statusVersion: current.statusVersion + 1,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 工人 CRUD 契约（P2 T2.2；落库在 packages/service/store/worker.ts）   */
/* ------------------------------------------------------------------ */

export const WORKER_KINDS = ['normal', 'hr'] as const;
export type WorkerKind = (typeof WORKER_KINDS)[number];
export const WorkerKindSchema = z.enum(WORKER_KINDS);
export const DEFAULT_WORKER_KIND: WorkerKind = 'normal';

/** `worker_session` 的退出原因（T2.6 重启 / 冷恢复会用到）。 */
export const WORKER_SESSION_EXIT_REASONS = [
  'turn_end',
  'interrupted',
  'disposed',
  'crashed',
  'restarted',
  /** 任务验收通过后主动收尾（`session_end` 指令），区别于普通 turn 结束。 */
  'phase_done',
] as const;
export type WorkerSessionExitReason = (typeof WORKER_SESSION_EXIT_REASONS)[number];
export const WorkerSessionExitReasonSchema = z.enum(WORKER_SESSION_EXIT_REASONS);

const JsonObjectSchema = z.record(z.string(), z.unknown());

/**
 * 实验性 roleplay 配置（P16 A3a）：默认关；只影响会话启动时注入的“表达风格”。
 * 工具/权限/监听/调度完全不受影响；关闭后需重启会话才移除已注入内容。
 */
export const RoleplaySchema = z
  .object({
    enabled: z.boolean().default(false),
    style: z.string().max(4_000).nullable().default(null),
  })
  .strict();

/** patch 语义：只覆盖显式给出的字段，未给字段保留当前值。 */
export const RoleplayPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    style: z.string().max(4_000).nullable().optional(),
  })
  .strict();

export type Roleplay = z.infer<typeof RoleplaySchema>;
export type RoleplayPatch = z.infer<typeof RoleplayPatchSchema>;
export const DEFAULT_ROLEPLAY: Roleplay = { enabled: false, style: null };

/** P0-1：会话策略；perTask=true 时按 sourceRef 切任务会话。 */
export const WorkerSessionPolicySchema = z
  .object({
    perTask: z.boolean().default(false),
  })
  .strict();
export const DEFAULT_WORKER_SESSION_POLICY: WorkerSessionPolicy = { perTask: false };
export type WorkerSessionPolicy = z.infer<typeof WorkerSessionPolicySchema>;
export function normalizeSessionPolicy(value: unknown): WorkerSessionPolicy {
  const parsed = WorkerSessionPolicySchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_WORKER_SESSION_POLICY };
}

/** 旧行 `{}` / 坏 JSON / null 一律回落默认关，避免迁移后读不出来。 */
export function normalizeRoleplay(value: unknown): Roleplay {
  const parsed = RoleplaySchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_ROLEPLAY };
}

/**
 * 工人（overall.md §5）。`status/wait/attention/statusVersion` 与状态机同形；
 * 其余为身份、模型与工具集策略。
 */
export const WorkerSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1).max(120),
    kind: WorkerKindSchema,
    persona: z.string().nullable(),
    presetId: z.string().nullable(),
    model: z.string().nullable(),
    params: JsonObjectSchema,
    tools: JsonObjectSchema,
    /** P18：模板/工人显式选择的技能（只做优先加载提示，不排除 DSH 目录中的其他技能）。 */
    skills: SkillNameListSchema,
    listenPolicy: JsonObjectSchema,
    roleplay: RoleplaySchema,
    sessionPolicy: WorkerSessionPolicySchema,
    status: WorkerStatusSchema,
    waitReason: WaitReasonSchema.nullable(),
    waitUntil: z.string().datetime({ offset: true }).nullable(),
    attentionReason: AttentionReasonSchema.nullable(),
    statusVersion: z.number().int().positive(),
    lastActivityAt: z.string().datetime({ offset: true }).nullable(),
    workspacePath: z.string().min(1),
    accountId: z.string().nullable(),
    createdAt: z.string().min(1),
  })
  .strict();

export const WorkerCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: WorkerKindSchema.optional(),
    persona: z.string().max(10_000).nullable().optional(),
    presetId: z.string().min(1).max(120).nullable().optional(),
    model: z.string().min(1).max(120).nullable().optional(),
    params: JsonObjectSchema.optional(),
    tools: JsonObjectSchema.optional(),
    skills: SkillNameListSchema.optional(),
    listenPolicy: JsonObjectSchema.optional(),
    roleplay: RoleplaySchema.optional(),
    sessionPolicy: WorkerSessionPolicySchema.optional(),
    /** 高级用法：覆盖工作区；默认 `<project.root>/files/workers/<workerId>`。 */
    workspacePath: z.string().min(1).optional(),
    accountId: z.string().min(1).nullable().optional(),
    /** 从模板创建：未显式给的字段取模板值。 */
    templateId: z.string().min(1).optional(),
  })
  .strict();

export const WorkerPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    persona: z.string().max(10_000).nullable().optional(),
    presetId: z.string().min(1).max(120).nullable().optional(),
    model: z.string().min(1).max(120).nullable().optional(),
    params: JsonObjectSchema.optional(),
    tools: JsonObjectSchema.optional(),
    skills: SkillNameListSchema.optional(),
    listenPolicy: JsonObjectSchema.optional(),
    roleplay: RoleplayPatchSchema.optional(),
    sessionPolicy: WorkerSessionPolicySchema.optional(),
    accountId: z.string().min(1).nullable().optional(),
  })
  .strict();

/** 状态上报端点直接复用状态机的报告 schema。 */
export const WorkerStatusUpdateSchema = WorkerStatusReportSchema;

export const WorkerListSchema = z.object({
  items: z.array(WorkerSchema),
  nextCursor: z.string().nullable(),
});

/** 状态上报响应：`changed=false` 表示幂等自迁移（版本未变）。 */
export const WorkerStatusResponseSchema = z.object({
  worker: WorkerSchema,
  changed: z.boolean(),
});

/** 一次工人会话（overall.md §5 worker_session）；`sessionId` 是 DSH 会话 id。 */
export const WorkerSessionSchema = z
  .object({
    workerId: z.string().min(1),
    sessionId: z.string().min(1),
    cwd: z.string().min(1),
    startedAt: z.string().min(1),
    endedAt: z.string().nullable(),
    exitReason: WorkerSessionExitReasonSchema.nullable(),
    lastLogRef: z.string().nullable(),
  })
  .strict();

export const WorkerSessionCreateSchema = z
  .object({
    sessionId: z.string().min(1),
    cwd: z.string().min(1),
    /** DSH 会话日志目录/文件引用（T2.5 索引；服务不解析内容）。 */
    logRef: z.string().min(1).nullable().optional(),
  })
  .strict();

export const WorkerSessionEndSchema = z
  .object({
    exitReason: WorkerSessionExitReasonSchema,
    lastLogRef: z.string().min(1).nullable().optional(),
  })
  .strict();

export const WorkerSessionTaskSwitchSchema = z
  .object({
    from: z.string().nullable(),
    to: z.string().min(1),
    taskKey: z.string().min(1).max(500),
  })
  .strict();

export const WorkerSessionTaskSwitchFailedSchema = z
  .object({
    from: z.string().nullable(),
    to: z.string().min(1),
    taskKey: z.string().min(1).max(500),
    reason: z.string().min(1).max(2_000),
  })
  .strict();

/**
 * 删除工人（P16 A1）：第二确认名必须与 `worker.name` 完全一致。
 * 端点额外做工作区白名单校验；校验失败不产生任何删除副作用。
 */
export const WorkerDeleteSchema = z
  .object({
    confirmName: z.string().min(1).max(120),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const WorkerDeleteCountsSchema = z
  .object({
    sessionsEnded: z.number().int().nonnegative(),
    sessionsDeleted: z.number().int().nonnegative(),
    leasesSettled: z.number().int().nonnegative(),
    leasesDeleted: z.number().int().nonnegative(),
    requestsCancelled: z.number().int().nonnegative(),
    requestsDeleted: z.number().int().nonnegative(),
    commandsDeleted: z.number().int().nonnegative(),
    schedulesDeleted: z.number().int().nonnegative(),
    cardsUnassigned: z.number().int().nonnegative(),
    channelMembersRemoved: z.number().int().nonnegative(),
    budgetsDeleted: z.number().int().nonnegative(),
  })
  .strict();

export const WorkerDeleteResultSchema = z
  .object({
    ok: z.literal(true),
    workerId: z.string().min(1),
    name: z.string().min(1),
    workspacePath: z.string().min(1),
    workspaceRemoved: z.boolean(),
    counts: WorkerDeleteCountsSchema,
  })
  .strict();

export type WorkerDeleteInput = z.infer<typeof WorkerDeleteSchema>;
export type WorkerDeleteCounts = z.infer<typeof WorkerDeleteCountsSchema>;
export type WorkerDeleteResult = z.infer<typeof WorkerDeleteResultSchema>;

export type Worker = z.infer<typeof WorkerSchema>;
export type WorkerCreateInput = z.infer<typeof WorkerCreateSchema>;
export type WorkerPatchInput = z.infer<typeof WorkerPatchSchema>;
export type WorkerStatusResponse = z.infer<typeof WorkerStatusResponseSchema>;
export type WorkerSession = z.infer<typeof WorkerSessionSchema>;
export type WorkerSessionCreateInput = z.infer<typeof WorkerSessionCreateSchema>;
export type WorkerSessionEndInput = z.infer<typeof WorkerSessionEndSchema>;

export function workerStatusState(worker: Worker): WorkerStatusState {
  return {
    status: worker.status,
    waitReason: worker.waitReason,
    waitUntil: worker.waitUntil,
    attentionReason: worker.attentionReason,
    statusVersion: worker.statusVersion,
  };
}

/* ------------------------------------------------------------------ */
/* 工具集策略与权限位（T2.4；工具执行前统一校验）                        */
/* ------------------------------------------------------------------ */

export interface WorkerPermissions {
  createWorker: boolean;
  interruptOthers: boolean;
  manageTemplates: boolean;
  manageHandoffs: boolean;
  /** 频道归档（P3 T3.7）：创建者或 HR；普通工人默认不可。 */
  archiveChannel: boolean;
  /** 频道级强制中断（P3 T3.5/T3.7）：HR 默认可用。 */
  interruptChannel: boolean;
}

export const WorkerPermissionsSchema = z
  .object({
    createWorker: z.boolean(),
    interruptOthers: z.boolean(),
    manageTemplates: z.boolean(),
    manageHandoffs: z.boolean(),
    archiveChannel: z.boolean(),
    interruptChannel: z.boolean(),
  })
  .strict();

function toolObject(worker: Pick<Worker, 'tools'>): Record<string, unknown> {
  return typeof worker.tools === 'object' && worker.tools !== null ? (worker.tools as Record<string, unknown>) : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export interface WorkerToolPolicy {
  allow: string[];
  deny: string[];
}

/** 抽出 worker.tools 的 allow/deny；overview 与执行层共用同一份解析。 */
export function workerToolPolicy(worker: Pick<Worker, 'tools'>): WorkerToolPolicy {
  const tools = toolObject(worker);
  return { allow: stringList(tools.allow), deny: stringList(tools.deny) };
}

/**
 * 工具可见性/可执行性：`tools.deny` 优先，`tools.allow` 非空时只允许列表内。
 * 这是执行层裁剪；DSH 的 schema 可见性仍由 preset 决定（P2 已知边界）。
 */
export function isWorkerToolAllowed(worker: Pick<Worker, 'tools'>, toolName: string): boolean {
  const { allow, deny } = workerToolPolicy(worker);
  if (deny.includes(toolName)) return false;
  return allow.length === 0 || allow.includes(toolName);
}

/** 权限位：HR 默认能创建工人/中断他人/管模板；普通工人只能管自己的交接。 */
export function workerPermissions(worker: Pick<Worker, 'kind' | 'tools'>): WorkerPermissions {
  const overrides =
    typeof toolObject(worker).permissions === 'object' && toolObject(worker).permissions !== null
      ? (toolObject(worker).permissions as Record<string, unknown>)
      : {};
  const isHr = worker.kind === 'hr';
  const bit = (name: keyof WorkerPermissions, fallback: boolean): boolean =>
    typeof overrides[name] === 'boolean' ? (overrides[name] as boolean) : fallback;
  return {
    createWorker: bit('createWorker', isHr),
    interruptOthers: bit('interruptOthers', isHr),
    manageTemplates: bit('manageTemplates', isHr),
    manageHandoffs: bit('manageHandoffs', true),
    archiveChannel: bit('archiveChannel', isHr),
    interruptChannel: bit('interruptChannel', isHr),
  };
}

/* ------------------------------------------------------------------ */
/* 工人详情聚合（P16 A2a）：只读 worker overview                        */
/* ------------------------------------------------------------------ */

export const WORKER_TOOL_SOURCES = ['worker', 'template', 'none'] as const;
export type WorkerToolSource = (typeof WORKER_TOOL_SOURCES)[number];
export const WorkerToolSourceSchema = z.enum(WORKER_TOOL_SOURCES);

export const WORKER_SKILL_DERIVATIONS = ['persona+skills-dir', 'persona', 'skills-dir', 'none'] as const;
export type WorkerSkillDerivation = (typeof WORKER_SKILL_DERIVATIONS)[number];
export const WorkerSkillDerivationSchema = z.enum(WORKER_SKILL_DERIVATIONS);

export const WorkerOverviewToolsSchema = z
  .object({
    allow: z.array(z.string()),
    deny: z.array(z.string()),
    source: WorkerToolSourceSchema,
  })
  .strict();

export const WorkerOverviewSkillsSchema = z
  .object({
    /** P18：模板/工人显式选择、派工时提示优先加载的技能。 */
    selected: z.array(z.string()),
    /** 旧工人兼容：persona 文本里启发式声明的技能。 */
    declared: z.array(z.string()),
    /** 旧工人兼容：<projectRoot>/skills 目录名。 */
    available: z.array(z.string()),
    derivation: WorkerSkillDerivationSchema,
  })
  .strict();

export const WorkerOverviewBudgetSchema = z
  .object({
    totalCents: z.number().int().nullable(),
    perTaskCents: z.number().int().nullable(),
    period: BudgetPeriodSchema,
    spentCents: z.number().int(),
    remainingCents: z.number().int().nullable(),
  })
  .strict();

export const WorkerOverviewUsageSchema = z
  .object({
    totalCents: z.number().int(),
    todayCents: z.number().int(),
    weekCents: z.number().int(),
  })
  .strict();

export const WorkerOverviewSessionSchema = z
  .object({
    sessionId: z.string().min(1),
    startedAt: z.string().min(1),
    endedAt: z.string().nullable(),
    exitReason: WorkerSessionExitReasonSchema.nullable(),
  })
  .strict();

export const WorkerOverviewCardSchema = z
  .object({
    boardId: z.string().min(1),
    boardName: z.string().min(1),
    columnId: z.string().min(1),
    columnName: z.string().min(1),
    cardId: z.string().min(1),
    title: z.string(),
    status: CardStatusSchema,
  })
  .strict();

export const WorkerOverviewChannelSchema = z
  .object({
    channelId: z.string().min(1),
    name: z.string().min(1),
    listenLevel: ListenLevelSchema,
    archivedAt: z.string().nullable(),
  })
  .strict();

export const WorkerOverviewSchema = z
  .object({
    worker: WorkerSchema,
    permissions: WorkerPermissionsSchema,
    tools: WorkerOverviewToolsSchema,
    skills: WorkerOverviewSkillsSchema,
    /** 无 worker_budget 行时为 null（不返回伪造的默认值）。 */
    budget: WorkerOverviewBudgetSchema.nullable(),
    usage: WorkerOverviewUsageSchema,
    /** P2-1：最近 24h 最贵 10 个 turn。 */
    costTurns: z.array(UsageTurnCostSchema).max(10),
    sessions: z.array(WorkerOverviewSessionSchema).max(10),
    cards: z.array(WorkerOverviewCardSchema),
    channels: z.array(WorkerOverviewChannelSchema),
    /** A3a：真实配置；旧工人/未配置为 { enabled:false, style:null }。 */
    roleplay: RoleplaySchema,
  })
  .strict();

export type WorkerOverviewTools = z.infer<typeof WorkerOverviewToolsSchema>;
export type WorkerOverviewSkills = z.infer<typeof WorkerOverviewSkillsSchema>;
export type WorkerOverviewBudget = z.infer<typeof WorkerOverviewBudgetSchema>;
export type WorkerOverviewUsage = z.infer<typeof WorkerOverviewUsageSchema>;
export type WorkerOverviewSession = z.infer<typeof WorkerOverviewSessionSchema>;
export type WorkerOverviewCard = z.infer<typeof WorkerOverviewCardSchema>;
export type WorkerOverviewChannel = z.infer<typeof WorkerOverviewChannelSchema>;
export type WorkerOverview = z.infer<typeof WorkerOverviewSchema>;
