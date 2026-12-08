/**
 * 看板契约（P5 T5.1/T5.2）：board / board_column / card / card_activity。
 *
 * 两条硬规则（overall.md §5 / p5 §5 delta）：
 * - CAS：每次写入 `rev + 1`；客户端提交旧 `rev` 一律 409 并带回当前卡片，绝不静默覆盖；
 * - 稀疏 order：初始 1024、相邻取中点；只有间隙耗尽（右-左 ≤ 1）才重排整列。
 *
 * 本文件只放纯函数与 schema：无 IO、无时钟，服务端与 SPA 共用。
 */
import { z } from 'zod';

export const BOARD_STATUSES = ['active', 'archived'] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];
export const BoardStatusSchema = z.enum(BOARD_STATUSES);

export const CARD_STATUSES = ['open', 'done'] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];
export const CardStatusSchema = z.enum(CARD_STATUSES);

/** 稀疏序起点：第一张卡/列用 1024。 */
export const ORDER_INITIAL = 1024;
/** 重排与追加的步长；同时决定相邻两次头插的最大次数（log2）。 */
export const ORDER_STEP = 1024;

export const DEFAULT_BOARD_COLUMNS = ['待办', '进行中', '已完成'] as const;

export const MAX_BOARD_NAME_CHARS = 120;
export const MAX_COLUMN_NAME_CHARS = 60;
export const MAX_CARD_TITLE_CHARS = 300;
export const MAX_CARD_DETAIL_CHARS = 20_000;
export const MAX_CARD_DEPS = 50;
export const MAX_BOARD_COLUMNS = 50;
export const MAX_CARDS_PER_PAGE = 500;

const IsoDateSchema = z.string().datetime({ offset: true });

export const BoardSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1).max(MAX_BOARD_NAME_CHARS),
    description: z.string().nullable(),
    status: BoardStatusSchema,
    archivedAt: IsoDateSchema.nullable(),
    createdBy: z.string().min(1).max(120),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
  })
  .strict();

export const BoardColumnSchema = z
  .object({
    id: z.string().min(1),
    boardId: z.string().min(1),
    name: z.string().min(1).max(MAX_COLUMN_NAME_CHARS),
    /** 同板内稀疏序；升序展示。 */
    order: z.number().int(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
  })
  .strict();

export const CardSchema = z
  .object({
    id: z.string().min(1),
    boardId: z.string().min(1),
    columnId: z.string().min(1),
    projectId: z.string().min(1),
    title: z.string().min(1).max(MAX_CARD_TITLE_CHARS),
    detail: z.string(),
    /** 负责人 workerId；null = 未指派。 */
    assignee: z.string().nullable(),
    /** 依赖的卡片 id（同板）；被依赖卡未 done 时本卡不能置 done。 */
    deps: z.array(z.string()),
    status: CardStatusSchema,
    /** 同列内稀疏序；升序展示。 */
    order: z.number().int(),
    /** CAS 版本：每次内容写入 +1。 */
    rev: z.number().int().positive(),
    archivedAt: IsoDateSchema.nullable(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
  })
  .strict();

export const CARD_ACTIONS = [
  'created',
  'updated',
  'moved',
  'assigned',
  'status_changed',
  'deps_changed',
  'archived',
  /** 工人提交验收证据（提交 ≠ 完成，status 仍 open）。见 doc/plan/acceptance-handoff.md §3.1。 */
  'submitted',
  /** 验收人给出结论（accepted → done / rejected → 返工）。 */
  'reviewed',
] as const;
export type CardAction = (typeof CARD_ACTIONS)[number];
export const CardActionSchema = z.enum(CARD_ACTIONS);

/* ---------------- 提交 / 验收契约（C1） ---------------- */

/** 评审列名：优先复用「待评审」，其次「待验收」（acceptance-handoff §3.2 / §7）。 */
export const REVIEW_COLUMN_NAMES = ['待评审', '待验收'] as const;
/** 两个评审列都不存在时新建的列名。 */
export const REVIEW_COLUMN_FALLBACK_NAME = '待验收';
export const DONE_COLUMN_NAME = '已完成';
export const DOING_COLUMN_NAME = '进行中';
/** 卡 detail 里提交证据段的固定标题（§3.5）。 */
export const SUBMIT_EVIDENCE_HEADING = '## 提交证据';

/** 提交证据：commit 可缺省，文件/验证必填，未验证清单必须显式（可为空）。 */
export const CardEvidenceSchema = z
  .object({
    commit: z.string().trim().min(1).max(200).optional(),
    files: z.array(z.string().trim().min(1).max(500)).min(1).max(200),
    verification: z.array(z.string().trim().min(1).max(2_000)).min(1).max(100),
    unverified: z.array(z.string().trim().min(1).max(2_000)).max(100),
  })
  .strict();

export const CARD_REVIEW_VERDICTS = ['accepted', 'rejected'] as const;
export type CardReviewVerdict = (typeof CARD_REVIEW_VERDICTS)[number];
export const CardReviewVerdictSchema = z.enum(CARD_REVIEW_VERDICTS);

/** `POST .../cards/:cardId/submit`：证据必填；提交后进评审列，status 仍 open。 */
export const CardSubmitSchema = z
  .object({
    rev: z.number().int().positive(),
    evidence: CardEvidenceSchema,
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

/** `POST .../cards/:cardId/review`：author ≠ reviewer 由服务端校验；只接受最近一次活动为 submitted 的卡。 */
export const CardReviewSchema = z
  .object({
    rev: z.number().int().positive(),
    verdict: CardReviewVerdictSchema,
    note: z.string().trim().min(1).max(2_000),
    evidenceRefs: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export type CardEvidence = z.infer<typeof CardEvidenceSchema>;
export type CardSubmitInput = z.infer<typeof CardSubmitSchema>;
export type CardReviewInput = z.infer<typeof CardReviewSchema>;

/** 活动流水（T5.3）：一次写入一行，另镜像一条 `board/card_*` 事件。 */
export const CardActivitySchema = z
  .object({
    id: z.string().min(1),
    boardId: z.string().min(1),
    cardId: z.string().min(1),
    /** 写入后的卡片版本。 */
    rev: z.number().int().positive(),
    action: CardActionSchema,
    /** 操作者：workerId / `user`。 */
    actor: z.string().min(1).max(120),
    detail: z.record(z.string(), z.unknown()),
    at: IsoDateSchema,
  })
  .strict();

export const BoardCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_BOARD_NAME_CHARS),
    description: z.string().trim().max(2_000).nullable().optional(),
    /** 初始列名（按序）；缺省 待办/进行中/已完成。 */
    columns: z
      .array(z.string().trim().min(1).max(MAX_COLUMN_NAME_CHARS))
      .min(1)
      .max(MAX_BOARD_COLUMNS)
      .optional(),
    /** 工具调用时由插件注入；HTTP 人工创建默认 `user`。 */
    createdBy: z.string().min(1).max(120).optional(),
    /** 审计用操作者（workerId 或 `user`）；缺省同 createdBy / `user`。 */
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const BoardPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_BOARD_NAME_CHARS).optional(),
    description: z.string().trim().max(2_000).nullable().optional(),
    archived: z.boolean().optional(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const BoardColumnCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_COLUMN_NAME_CHARS),
    /** 插到该列之前/之后；都不给则追加到末尾。 */
    beforeColumnId: z.string().min(1).optional(),
    afterColumnId: z.string().min(1).optional(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const BoardColumnPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_COLUMN_NAME_CHARS).optional(),
    beforeColumnId: z.string().min(1).optional(),
    afterColumnId: z.string().min(1).optional(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const CardCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_CARD_TITLE_CHARS),
    detail: z.string().max(MAX_CARD_DETAIL_CHARS).optional(),
    assignee: z.string().min(1).max(120).nullable().optional(),
    deps: z.array(z.string().min(1)).max(MAX_CARD_DEPS).optional(),
    /** 目标列；缺省第一列。 */
    columnId: z.string().min(1).optional(),
    status: CardStatusSchema.optional(),
    /** 插到该卡之前/之后；都不给则追加到列尾。 */
    beforeCardId: z.string().min(1).optional(),
    afterCardId: z.string().min(1).optional(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const CardUpdateSchema = z
  .object({
    /** 客户端读到的版本；与当前 rev 不一致 → 409 + 当前卡片。 */
    rev: z.number().int().positive(),
    title: z.string().trim().min(1).max(MAX_CARD_TITLE_CHARS).optional(),
    detail: z.string().max(MAX_CARD_DETAIL_CHARS).optional(),
    assignee: z.string().min(1).max(120).nullable().optional(),
    deps: z.array(z.string().min(1)).max(MAX_CARD_DEPS).optional(),
    status: CardStatusSchema.optional(),
    /** 归档/恢复（恢复也走 CAS）。 */
    archived: z.boolean().optional(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const CardMoveSchema = z
  .object({
    rev: z.number().int().positive(),
    columnId: z.string().min(1),
    beforeCardId: z.string().min(1).optional(),
    afterCardId: z.string().min(1).optional(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const CardArchiveSchema = z
  .object({
    rev: z.number().int().positive(),
    actor: z.string().min(1).max(120).optional(),
  })
  .strict();

export const BoardListSchema = z.object({
  items: z.array(BoardSchema),
  nextCursor: z.string().nullable(),
});

/** 单板快照：列按 order 升序、卡按列分组由调用方过滤（前端一次拿到即可渲染）。 */
export const BoardDetailSchema = z.object({
  board: BoardSchema,
  columns: z.array(BoardColumnSchema),
  cards: z.array(CardSchema),
  activity: z.array(CardActivitySchema),
});

export const CardListSchema = z.object({
  items: z.array(CardSchema),
  nextCursor: z.string().nullable(),
});

export const CardActivityListSchema = z.object({
  items: z.array(CardActivitySchema),
  nextCursor: z.string().nullable(),
});

export type Board = z.infer<typeof BoardSchema>;
export type BoardColumn = z.infer<typeof BoardColumnSchema>;
export type Card = z.infer<typeof CardSchema>;
export type CardActivity = z.infer<typeof CardActivitySchema>;
export type BoardCreateInput = z.infer<typeof BoardCreateSchema>;
export type BoardPatchInput = z.infer<typeof BoardPatchSchema>;
export type BoardColumnCreateInput = z.infer<typeof BoardColumnCreateSchema>;
export type BoardColumnPatchInput = z.infer<typeof BoardColumnPatchSchema>;
export type CardCreateInput = z.infer<typeof CardCreateSchema>;
export type CardUpdateInput = z.infer<typeof CardUpdateSchema>;
export type CardMoveInput = z.infer<typeof CardMoveSchema>;
export type CardArchiveInput = z.infer<typeof CardArchiveSchema>;
export type BoardDetail = z.infer<typeof BoardDetailSchema>;

/** 追加到末尾：空列第一项是 ORDER_INITIAL，之后按 ORDER_STEP 递增（50 连插不重排）。 */
export function appendOrder(last: number | null): number {
  if (last === null) return ORDER_INITIAL;
  return last + ORDER_STEP;
}

/**
 * 两序之间取中点。
 * - 两侧都空 → ORDER_INITIAL；
 * - 只有右 → `floor(right / 2)`（右≤1 时无法再二分）；
 * - 只有左 → 追加；
 * - 都有但间隙 ≤1 → `null`，调用方必须重排整列后再算。
 */
export function midpointOrder(left: number | null, right: number | null): number | null {
  if (left === null && right === null) return ORDER_INITIAL;
  if (left === null) {
    const candidate = Math.floor((right as number) / 2);
    return candidate >= 1 && candidate < (right as number) ? candidate : null;
  }
  if (right === null) return appendOrder(left);
  const gap = right - left;
  if (gap <= 1) return null;
  return left + Math.floor(gap / 2);
}

/** 整列重排后的新序：1024、2048、…（与 ORDER_STEP 一致）。 */
export function renumberedOrders(count: number): number[] {
  const orders: number[] = [];
  for (let index = 0; index < count; index += 1) orders.push(ORDER_INITIAL * (index + 1));
  return orders;
}

/** 提交证据 → 卡 detail「## 提交证据」段的正文（不含标题本身）。 */
export function renderCardEvidence(evidence: CardEvidence): string {
  const bullet = (items: readonly string[]): string[] => items.map((item) => `  - ${item}`);
  const lines = [
    `- commit：${evidence.commit ?? '无'}`,
    '- 文件：',
    ...bullet(evidence.files),
    '- 验证：',
    ...bullet(evidence.verification),
  ];
  if (evidence.unverified.length === 0) {
    lines.push('- 未验证：无');
  } else {
    lines.push('- 未验证：', ...bullet(evidence.unverified));
  }
  return lines.join('\n');
}

/**
 * 在 Markdown detail 里插入/替换一个二级标题段（从 heading 到下一个 `## ` 之前）。
 *
 * 只替换该段、其余内容原样保留；重复提交同一段是幂等的（结果字符串相同）。
 * 纯函数，服务端与插件共用。
 */
export function upsertCardSection(detail: string, heading: string, body: string): string {
  const normalizedHeading = heading.trim();
  const sectionLines = [normalizedHeading, ...body.trim().split('\n')];
  const lines = detail.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => line.trim() === normalizedHeading);
  const trimTail = (value: string[]): string[] => {
    const copy = [...value];
    while (copy.length > 0 && (copy[copy.length - 1] ?? '').trim() === '') copy.pop();
    return copy;
  };
  if (start < 0) {
    const head = trimTail(lines);
    return [...head, ...(head.length > 0 ? [''] : []), ...sectionLines, ''].join('\n');
  }
  let end = start + 1;
  while (end < lines.length && !/^##\s+/.test(lines[end] ?? '')) end += 1;
  const head = trimTail(lines.slice(0, start));
  let tailStart = end;
  while (tailStart < lines.length && (lines[tailStart] ?? '').trim() === '') tailStart += 1;
  const tail = lines.slice(tailStart);
  return [
    ...head,
    ...(head.length > 0 ? [''] : []),
    ...sectionLines,
    ...(tail.length > 0 ? ['', ...tail] : []),
    '',
  ].join('\n');
}

/**
 * 依赖环检测（T5.2）：`graph` 是 cardId → 依赖的 cardId 列表。
 * 返回环路径（首尾同一节点，如 `[a, b, a]`）；无环返回 null。
 */
export function findDependencyCycle(graph: ReadonlyMap<string, readonly string[]>): string[] | null {
  const visiting = new Set<string>();
  const done = new Set<string>();
  const stack: string[] = [];

  const visit = (node: string): string[] | null => {
    if (done.has(node)) return null;
    if (visiting.has(node)) {
      const start = stack.indexOf(node);
      return [...stack.slice(start), node];
    }
    visiting.add(node);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(node);
    done.add(node);
    return null;
  };

  for (const node of graph.keys()) {
    const cycle = visit(node);
    if (cycle) return cycle;
  }
  return null;
}

/**
 * 单卡变更是否成环（T5.2）：从 `cardId` 出发沿**新** deps 走，能回到自己即成环。
 * 只看这张卡相关的子图，比每次重建全图便宜。
 */
export function wouldCreateCycle(
  cardId: string,
  deps: readonly string[],
  depsOf: (id: string) => readonly string[] | undefined,
): string[] | null {
  const path: string[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();

  const walk = (node: string): string[] | null => {
    if (node === cardId) return [...path, cardId];
    if (visiting.has(node) || done.has(node)) return null;
    visiting.add(node);
    path.push(node);
    for (const dep of depsOf(node) ?? []) {
      const cycle = walk(dep);
      if (cycle) return cycle;
    }
    path.pop();
    visiting.delete(node);
    done.add(node);
    return null;
  };

  for (const dep of deps) {
    const cycle = walk(dep);
    if (cycle) return [cardId, ...cycle];
  }
  return null;
}
