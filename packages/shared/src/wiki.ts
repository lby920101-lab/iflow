/**
 * 百科契约（P5 T5.4/T5.5）：page / revision / 全文检索。
 *
 * 版本语义：
 * - 每次保存都**新增**一行 `wiki_revision`，绝不更新历史行；
 * - 回滚 = 用旧内容生成一个**新** rev（历史仍完整保留）；
 * - `current_rev` 是页面指针；内容以 `wiki_revision` 为准。
 */
import { z } from 'zod';

export const WIKI_PAGE_STATUSES = ['active', 'archived'] as const;
export type WikiPageStatus = (typeof WIKI_PAGE_STATUSES)[number];
export const WikiPageStatusSchema = z.enum(WIKI_PAGE_STATUSES);

export const MAX_WIKI_TITLE_CHARS = 200;
export const MAX_WIKI_BODY_CHARS = 200_000;
export const MAX_WIKI_TAGS = 20;
export const MAX_WIKI_TAG_CHARS = 40;
export const MAX_WIKI_SLUG_CHARS = 120;
export const MAX_WIKI_HISTORY = 200;
/** C1：树深度上限，根为第 1 层。 */
export const MAX_WIKI_TREE_DEPTH = 8;

const IsoDateSchema = z.string().datetime({ offset: true });

export const WikiPageSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    title: z.string().min(1).max(MAX_WIKI_TITLE_CHARS),
    slug: z.string().min(1).max(MAX_WIKI_SLUG_CHARS),
    currentRev: z.number().int().positive(),
    tags: z.array(z.string()),
    /** 父页面 id；null = 根。C1 起旧页迁移为 null。 */
    parentId: z.string().min(1).max(120).nullable(),
    status: WikiPageStatusSchema,
    archivedAt: IsoDateSchema.nullable(),
    createdBy: z.string().min(1).max(120),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
  })
  .strict();

export const WikiRevisionSchema = z
  .object({
    id: z.string().min(1),
    pageId: z.string().min(1),
    rev: z.number().int().positive(),
    /** 该版本当时的标题（回滚/对比用）。 */
    title: z.string().min(1).max(MAX_WIKI_TITLE_CHARS),
    bodyMd: z.string(),
    tags: z.array(z.string()),
    author: z.string().min(1).max(120),
    note: z.string().nullable(),
    createdAt: IsoDateSchema,
  })
  .strict();

/** 历史列表不返回正文（1k 页时避免一次拉爆），只给大小。 */
export const WikiRevisionSummarySchema = z
  .object({
    id: z.string().min(1),
    pageId: z.string().min(1),
    rev: z.number().int().positive(),
    title: z.string().min(1).max(MAX_WIKI_TITLE_CHARS),
    author: z.string().min(1).max(120),
    note: z.string().nullable(),
    bodyChars: z.number().int().nonnegative(),
    createdAt: IsoDateSchema,
  })
  .strict();

export const WikiPageDetailSchema = z.object({
  page: WikiPageSchema,
  revision: WikiRevisionSchema,
  history: z.array(WikiRevisionSummarySchema),
});

export const WikiPageCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_WIKI_TITLE_CHARS),
    bodyMd: z.string().max(MAX_WIKI_BODY_CHARS).optional(),
    slug: z.string().trim().min(1).max(MAX_WIKI_SLUG_CHARS).optional(),
    tags: z.array(z.string().trim().min(1).max(MAX_WIKI_TAG_CHARS)).max(MAX_WIKI_TAGS).optional(),
    /** 父页面 id；缺省/null = 根。 */
    parentId: z.string().min(1).max(120).nullable().optional(),
    /** 工具调用时由插件注入；HTTP 人工创建默认 `user`。 */
    author: z.string().min(1).max(120).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const WikiPagePatchSchema = z
  .object({
    /** 期望的 current_rev；给了且不匹配 → 409 + 当前内容（可选 CAS）。 */
    rev: z.number().int().positive().optional(),
    title: z.string().trim().min(1).max(MAX_WIKI_TITLE_CHARS).optional(),
    bodyMd: z.string().max(MAX_WIKI_BODY_CHARS).optional(),
    slug: z.string().trim().min(1).max(MAX_WIKI_SLUG_CHARS).optional(),
    tags: z.array(z.string().trim().min(1).max(MAX_WIKI_TAG_CHARS)).max(MAX_WIKI_TAGS).optional(),
    /** 移动父级：null = 根；undefined = 不改。 */
    parentId: z.string().min(1).max(120).nullable().optional(),
    archived: z.boolean().optional(),
    author: z.string().min(1).max(120).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const WikiRollbackSchema = z
  .object({
    rev: z.number().int().positive(),
    author: z.string().min(1).max(120).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const WikiArchiveSchema = z
  .object({
    author: z.string().min(1).max(120).optional(),
  })
  .strict();

export const WikiPageListSchema = z.object({
  items: z.array(WikiPageSchema),
  nextCursor: z.string().nullable(),
});

/** C1 百科树：嵌套 page + children，根数组。 */
export interface WikiTreeNode {
  page: WikiPage;
  children: WikiTreeNode[];
}
export const WikiTreeNodeSchema: z.ZodType<WikiTreeNode> = z.lazy(() =>
  z
    .object({
      page: WikiPageSchema,
      children: z.array(WikiTreeNodeSchema),
    })
    .strict(),
) as z.ZodType<WikiTreeNode>;

export const WikiTreeSchema = z
  .object({
    items: z.array(WikiTreeNodeSchema),
  })
  .strict();

export const WikiHistorySchema = z.object({
  items: z.array(WikiRevisionSummarySchema),
  nextCursor: z.string().nullable(),
});

/** 检索命中：标题高亮 + 正文高亮均为纯文本（`[命中]` 包裹），由 UI 决定怎么显示。 */
export const WikiSearchHitSchema = z.object({
  page: WikiPageSchema,
  rev: z.number().int().positive(),
  titleSnippet: z.string(),
  snippet: z.string(),
});

export const WikiSearchSchema = z.object({
  items: z.array(WikiSearchHitSchema),
  nextCursor: z.string().nullable(),
  /** 实际使用的检索策略：trigram / like；空查询为 none。 */
  mode: z.enum(['trigram', 'like', 'none']),
});

export type WikiPage = z.infer<typeof WikiPageSchema>;
export type WikiRevision = z.infer<typeof WikiRevisionSchema>;
export type WikiRevisionSummary = z.infer<typeof WikiRevisionSummarySchema>;
export type WikiPageDetail = z.infer<typeof WikiPageDetailSchema>;
export type WikiTree = z.infer<typeof WikiTreeSchema>;
export type WikiPageCreateInput = z.infer<typeof WikiPageCreateSchema>;
export type WikiPagePatchInput = z.infer<typeof WikiPagePatchSchema>;
export type WikiRollbackInput = z.infer<typeof WikiRollbackSchema>;
export type WikiSearchHit = z.infer<typeof WikiSearchHitSchema>;
export type WikiSearchResponse = z.infer<typeof WikiSearchSchema>;

/**
 * 标题 → slug：保留字母/数字（含中文），其余折叠成 `-`。
 * 中文标题照样可读（`频道-预算`），只用于唯一性与可分享链接。
 */
export function slugifyTitle(title: string, fallback = 'page'): string {
  const normalized = title
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, MAX_WIKI_SLUG_CHARS)
    .replace(/-+$/gu, '');
  return normalized.length > 0 ? normalized : fallback;
}

/** 反向链接（可选，T5.4）：从 Markdown 里抽 `[[页面标题]]` 形式的链接目标。 */
export function extractWikiLinks(bodyMd: string): string[] {
  const links: string[] = [];
  const pattern = /\[\[([^\]\n]{1,200})\]\]/gu;
  let match = pattern.exec(bodyMd);
  while (match !== null) {
    const target = match[1]?.trim();
    if (target && !links.includes(target)) links.push(target);
    match = pattern.exec(bodyMd);
  }
  return links;
}
