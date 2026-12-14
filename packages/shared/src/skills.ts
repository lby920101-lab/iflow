/**
 * DSH skill（技能）契约（P18）：技能目录 + 项目级技能库。
 *
 * 技能的本体是 `<dshHome>/skills/<name>/SKILL.md` 或
 * `<projectRoot>/.dsh/skills/<name>/SKILL.md`；服务不复制 DSH 的发现逻辑，
 * 只读写项目级技能（editable=true），并把全局技能作为只读候选返回。
 */
import { z } from 'zod';

/** DSH skill 名称：kebab-case（与 `dsh-skill` 的 `isSkillName` 一致）。 */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export const SkillNameSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(SKILL_NAME_PATTERN, '技能名必须是 kebab-case（小写字母/数字/连字符）');

export const SkillNameListSchema = z
  .array(SkillNameSchema)
  .max(100)
  .transform((items) => [...new Set(items)]);

export const SKILL_SOURCES = ['project', 'global'] as const;
export type SkillSource = (typeof SKILL_SOURCES)[number];
export const SkillSourceSchema = z.enum(SKILL_SOURCES);

export const SkillSummarySchema = z
  .object({
    name: SkillNameSchema,
    description: z.string().min(1).max(500),
    whenToUse: z.string().max(500).nullable(),
    source: SkillSourceSchema,
    /** 仅项目技能可经 UI 修改；全局技能只读。 */
    editable: z.boolean(),
  })
  .strict();

/** 技能明文正文（不含 frontmatter）；编辑表单使用。 */
export const SkillDetailSchema = SkillSummarySchema.extend({
  instructions: z.string().max(200_000),
}).strict();

export const SkillCreateSchema = z
  .object({
    name: SkillNameSchema,
    description: z.string().trim().min(1).max(500),
    whenToUse: z.string().trim().max(500).nullable().optional(),
    instructions: z.string().trim().min(1).max(200_000),
  })
  .strict();

export const SkillPatchSchema = z
  .object({
    description: z.string().trim().min(1).max(500).optional(),
    whenToUse: z.string().trim().max(500).nullable().optional(),
    instructions: z.string().trim().min(1).max(200_000).optional(),
  })
  .strict();

export const SkillRootsSchema = z
  .object({
    project: z.string().min(1),
    global: z.string().min(1),
  })
  .strict();

export const SkillListSchema = z
  .object({
    items: z.array(SkillSummarySchema),
    nextCursor: z.string().nullable(),
    roots: SkillRootsSchema,
  })
  .strict();

export type SkillSummary = z.infer<typeof SkillSummarySchema>;
export type SkillDetail = z.infer<typeof SkillDetailSchema>;
export type SkillCreateInput = z.infer<typeof SkillCreateSchema>;
export type SkillPatchInput = z.infer<typeof SkillPatchSchema>;
export type SkillRoots = z.infer<typeof SkillRootsSchema>;
export type SkillList = z.infer<typeof SkillListSchema>;
