/**
 * 频道与消息契约（P3 T3.1）：channel / channel_member / message 的形状与规则。
 *
 * 设计约束（overall.md §5 / D3 / D6 / D8）：
 * - 三档监听是**投递策略**：silent 仍可检索，只是不推送；
 * - 监听级别由工人 skill 调工具决定，平台只审计；
 * - 超限 = 中断 + 写死系统警告 + 归档 的原子事务（文案只含频道号）。
 */
import { z } from 'zod';
import { ListenLevelSchema, type ListenLevel } from './worker.js';

export const DEFAULT_CHANNEL_MSG_LIMIT = 500;
export const MAX_CHANNEL_MSG_LIMIT = 100_000;
export const MAX_MESSAGE_BODY_CHARS = 20_000;
export const MAX_CHANNEL_MEMBERS = 100;

/**
 * 模板/skill 的保守默认监听级别（D8）：共享频道先 `mention`，
 * 只有明确需要全量跟进的协作核心才用 `full`；噪声大的频道用 `silent`。
 */
export const DEFAULT_LISTEN_LEVEL: ListenLevel = 'mention';

export const CHANNEL_STATUSES = ['active', 'archived'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];
export const ChannelStatusSchema = z.enum(CHANNEL_STATUSES);

export const MESSAGE_KINDS = ['user', 'worker', 'human', 'system'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export const MessageKindSchema = z.enum(MESSAGE_KINDS);

/**
 * 系统消息的发件人固定为 `system`。
 * `user` 是未登记身份的旧入口（HTTP 人工操作默认值）；登记后的人类消息用
 * `kind='human'`，sender 是 human.id（P9）。
 */
export const SYSTEM_SENDER = 'system';
export const USER_SENDER = 'user';

const IsoDateSchema = z.string().datetime({ offset: true });
const JsonIdListSchema = z.array(z.string().min(1).max(120)).max(100);

export const ChannelSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1).max(120),
    topic: z.string().nullable(),
    msgLimit: z.number().int().min(1).max(MAX_CHANNEL_MSG_LIMIT),
    msgCount: z.number().int().nonnegative(),
    status: ChannelStatusSchema,
    archivedAt: IsoDateSchema.nullable(),
    createdBy: z.string().min(1).max(120),
    createdAt: IsoDateSchema,
  })
  .strict();

export const ChannelCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    topic: z.string().trim().max(2_000).nullable().optional(),
    /** 由 AI 创建时给出；缺省 500。 */
    msgLimit: z.number().int().min(1).max(MAX_CHANNEL_MSG_LIMIT).optional(),
    /** 初始成员；创建者会以 full 自动加入。 */
    memberIds: z.array(z.string().min(1)).max(MAX_CHANNEL_MEMBERS).optional(),
    /** 工具调用时由插件注入工人 id；HTTP 人工创建默认 `user`。 */
    createdBy: z.string().min(1).max(120).optional(),
  })
  .strict();

export const ChannelPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    topic: z.string().trim().max(2_000).nullable().optional(),
    msgLimit: z.number().int().min(1).max(MAX_CHANNEL_MSG_LIMIT).optional(),
  })
  .strict();

export const ChannelListSchema = z.object({
  items: z.array(ChannelSchema),
  nextCursor: z.string().nullable(),
});

export const ChannelMemberSchema = z
  .object({
    channelId: z.string().min(1),
    workerId: z.string().min(1),
    workerName: z.string().min(1),
    listenLevel: ListenLevelSchema,
    joinedAt: IsoDateSchema,
    updatedBy: z.string().nullable(),
    updatedAt: IsoDateSchema.nullable(),
  })
  .strict();

export const ChannelMemberAddSchema = z
  .object({
    workerId: z.string().min(1),
    listenLevel: ListenLevelSchema.optional(),
  })
  .strict();

export const ChannelMemberPatchSchema = z
  .object({
    listenLevel: ListenLevelSchema,
    /** 审计用：操作者（工人 id 或 `user`）。 */
    updatedBy: z.string().min(1).max(120).optional(),
  })
  .strict();

export const ChannelMemberListSchema = z.object({
  items: z.array(ChannelMemberSchema),
  nextCursor: z.string().nullable(),
});

export const MessageSchema = z
  .object({
    id: z.string().min(1),
    channelId: z.string().min(1),
    /** 频道内单调递增；系统警告也占一个 seq。 */
    seq: z.number().int().positive(),
    sender: z.string().min(1),
    kind: MessageKindSchema,
    body: z.string(),
    mentions: z.array(z.string()),
    refs: z.array(z.string()),
    createdAt: IsoDateSchema,
  })
  .strict();

export const MessageSendSchema = z
  .object({
    body: z.string().min(1).max(MAX_MESSAGE_BODY_CHARS),
    /** 引用同频道消息 id；最多 20 条。 */
    refs: JsonIdListSchema.optional(),
    /** 显式发件人（工具注入 workerId / humanId）；HTTP 人工发送默认 `user`。 */
    sender: z.string().min(1).max(120).optional(),
    kind: z.enum(['user', 'worker', 'human']).optional(),
  })
  .strict();

export const MessageListSchema = z.object({
  items: z.array(MessageSchema),
  nextCursor: z.string().nullable(),
});

/** 检索命中：消息本体 + 高亮片段（`[命中]` 包裹，纯文本，不返回 HTML）。 */
export const MessageSearchHitSchema = z.object({
  message: MessageSchema,
  snippet: z.string(),
});

export const MessageSearchSchema = z.object({
  items: z.array(MessageSearchHitSchema),
  nextCursor: z.string().nullable(),
  /** 实际使用的检索策略：trigram / like；空查询为 none。 */
  mode: z.enum(['trigram', 'like', 'none']),
});

export const ChannelInterruptSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
    /** 审计用：操作者（工人 id 或 `user`）。 */
    actorId: z.string().min(1).max(120).optional(),
  })
  .strict();

export const ChannelInterruptResponseSchema = z.object({
  channelId: z.string().min(1),
  interrupted: z.array(z.string()),
  commandIds: z.array(z.string()),
});

export const ChannelArchiveResponseSchema = ChannelSchema;

export type Channel = z.infer<typeof ChannelSchema>;
export type ChannelCreateInput = z.infer<typeof ChannelCreateSchema>;
export type ChannelPatchInput = z.infer<typeof ChannelPatchSchema>;
export type ChannelMember = z.infer<typeof ChannelMemberSchema>;
export type ChannelMemberAddInput = z.infer<typeof ChannelMemberAddSchema>;
export type ChannelMemberPatchInput = z.infer<typeof ChannelMemberPatchSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type MessageSendInput = z.infer<typeof MessageSendSchema>;
export type MessageSearchHit = z.infer<typeof MessageSearchHitSchema>;
export type MessageSearchResponse = z.infer<typeof MessageSearchSchema>;
export type ChannelInterruptInput = z.infer<typeof ChannelInterruptSchema>;
export type ChannelInterruptResponse = z.infer<typeof ChannelInterruptResponseSchema>;

/**
 * 超限系统警告文案（写死，只含频道号；D6）。
 * 不包含条数/成员/时间等其他信息，避免把策略细节写进频道历史。
 */
export function channelOverflowWarning(channelId: string): string {
  return `频道 ${channelId} 已达到消息上限，频道已归档。`;
}

/** 监听级别是否把消息投递给该成员；silent 永不推送（仍可检索）。 */
export function shouldDeliver(level: ListenLevel, mentioned: boolean): boolean {
  if (level === 'full') return true;
  if (level === 'mention') return mentioned;
  return false;
}

export interface MentionCandidate {
  id: string;
  name: string;
}

/**
 * 是否包含频道广播提及：`@all` / `@所有人`（大小写不敏感）。
 *
 * 只认词边界，避免把邮箱或 `@alliance` 当广播；`@所有人` 后接标点/空白才算，
 * 与单成员提及的边界规则保持一致。
 */
export function hasMentionAll(body: string): boolean {
  return /(^|[^\p{L}\p{N}_])@(all|所有人)(?![\p{L}\p{N}_])/iu.test(body);
}

interface MentionCandidateIndex {
  byId: Map<string, MentionCandidate>;
  byName: Map<string, MentionCandidate[]>;
  sortedByNameLength: MentionCandidate[];
}

function indexCandidates(candidates: readonly MentionCandidate[]): MentionCandidateIndex {
  const byId = new Map<string, MentionCandidate>();
  const byName = new Map<string, MentionCandidate[]>();
  for (const candidate of candidates) {
    byId.set(candidate.id, candidate);
    const list = byName.get(candidate.name) ?? [];
    list.push(candidate);
    byName.set(candidate.name, list);
  }
  return {
    byId,
    byName,
    sortedByNameLength: [...candidates].sort((a, b) => b.name.length - a.name.length),
  };
}

/**
 * 解析 @提及（T3.3）：@工人名 / @工人ID；重名以 ID 优先。
 *
 * - ID 精确匹配优先（避免“名字恰好等于别人的 ID”时歧义）；
 * - 名字按最长前缀匹配，支持含空格的名字，并要求后缀是词边界；
 * - 同名多人视为歧义，不解析（调用方应改用 ID）；
 * - 返回去重后的 workerId，保持正文出现顺序。
 */
export function resolveMentions(body: string, candidates: readonly MentionCandidate[]): string[] {
  const index = indexCandidates(candidates);
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (let position = 0; position < body.length; position += 1) {
    if (body[position] !== '@') continue;
    const before = position === 0 ? '' : (body[position - 1] ?? '');
    // 避免把邮箱（a@b.com）当提及：@ 前一个字符不能是字母/数字/下划线。
    if (/[\p{L}\p{N}_]/u.test(before)) continue;
    const rest = body.slice(position + 1);

    // 1) ID 精确匹配（最多 64 个 id 字符）。
    const idToken = /^([\p{L}\p{N}_-]{1,64})/u.exec(rest)?.[1];
    const byId = idToken ? index.byId.get(idToken) : undefined;
    if (byId) {
      if (!seen.has(byId.id)) {
        seen.add(byId.id);
        resolved.push(byId.id);
      }
      position += byId.id.length;
      continue;
    }

    // 2) 名字最长前缀匹配；同长度的不同候选视为歧义。
    let matched: MentionCandidate | undefined;
    let matchedLength = 0;
    let ambiguous = false;
    for (const candidate of index.sortedByNameLength) {
      if (!rest.startsWith(candidate.name)) continue;
      const after = rest.charAt(candidate.name.length);
      if (/[\p{L}\p{N}_]/u.test(after)) continue;
      if (candidate.name.length > matchedLength) {
        matched = candidate;
        matchedLength = candidate.name.length;
        ambiguous = (index.byName.get(candidate.name)?.length ?? 0) !== 1;
      }
    }
    if (!matched || ambiguous) continue;
    if (!seen.has(matched.id)) {
      seen.add(matched.id);
      resolved.push(matched.id);
    }
    position += matchedLength;
  }
  return resolved;
}
