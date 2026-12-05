/**
 * P9：人工账号契约。
 *
 * 与 `account`（工人凭据、绑定工人）区分：人工是项目内的一等参与者身份。
 * - 没有密码/凭据、不绑工人；
 * - 可加入频道、发消息（`kind='human'`）、被 @ 提及；
 * - 项目间隔离，名字在项目内唯一。
 */
import { z } from 'zod';

export const HumanSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1).max(120),
    note: z.string().nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();

export type Human = z.infer<typeof HumanSchema>;

export const HumanCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    note: z.string().max(2_000).nullable().optional(),
  })
  .strict();

export type HumanCreateInput = z.infer<typeof HumanCreateSchema>;

export const HumanPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    note: z.string().max(2_000).nullable().optional(),
  })
  .strict();

export type HumanPatchInput = z.infer<typeof HumanPatchSchema>;

export const HumanListSchema = z.object({
  items: z.array(HumanSchema),
  nextCursor: z.string().nullable(),
});

/** 频道里的人工成员：只记加入时间，没有监听级别（不参与推送）。 */
export const ChannelHumanMemberSchema = z
  .object({
    channelId: z.string().min(1),
    humanId: z.string().min(1),
    humanName: z.string().min(1),
    joinedAt: z.string().min(1),
  })
  .strict();

export type ChannelHumanMember = z.infer<typeof ChannelHumanMemberSchema>;

export const ChannelHumanMemberAddSchema = z
  .object({
    humanId: z.string().min(1),
  })
  .strict();

export type ChannelHumanMemberAddInput = z.infer<typeof ChannelHumanMemberAddSchema>;

export const ChannelHumanMemberListSchema = z.object({
  items: z.array(ChannelHumanMemberSchema),
  nextCursor: z.string().nullable(),
});
