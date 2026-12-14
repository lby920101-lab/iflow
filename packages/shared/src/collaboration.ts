/**
 * P2 协作契约：交接记录 + 工人模板（T2.7 / T2.8）。
 *
 * 交接字段是**固定字段**，缺字段直接拒绝（验收 3）；模板携带
 * preset/模型/工具策略/监听级别，供 HR 场景复用。
 */
import { z } from 'zod';
import { SkillNameListSchema } from './skills.js';
import { RoleplayPatchSchema, RoleplaySchema, WorkerKindSchema } from './worker.js';

const JsonObjectSchema = z.record(z.string(), z.unknown());
const StringArraySchema = z.array(z.string().min(1).max(2_000)).max(200);

export const HandoffSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    fromWorkerId: z.string().min(1),
    toWorkerId: z.string().min(1),
    task: z.string().min(1),
    contextRefs: z.array(z.string().min(1)),
    decisions: z.array(z.string().min(1)),
    openQuestions: z.array(z.string().min(1)),
    artifacts: z.array(z.string().min(1)),
    nextActions: z.array(z.string().min(1)),
    budgetSpentCents: z.number().int().nonnegative(),
    createdAt: z.string().min(1),
  })
  .strict();

/** 所有字段必填（数组可空），缺失即 400；`fromWorkerId` 由工具层填当前工人。 */
export const HandoffCreateSchema = z
  .object({
    fromWorkerId: z.string().min(1),
    toWorkerId: z.string().min(1),
    task: z.string().min(1).max(20_000),
    contextRefs: StringArraySchema,
    decisions: StringArraySchema,
    openQuestions: StringArraySchema,
    artifacts: StringArraySchema,
    nextActions: StringArraySchema,
    budgetSpentCents: z.number().int().nonnegative().optional(),
  })
  .strict();

export const HandoffListSchema = z.object({
  items: z.array(HandoffSchema),
  nextCursor: z.string().nullable(),
});

export const WorkerTemplateSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1).max(120),
    /** 从模板建工人时的默认 kind（P9：HR 模板才能建出 HR 工人）。 */
    kind: WorkerKindSchema,
    persona: z.string().nullable(),
    presetId: z.string().nullable(),
    model: z.string().nullable(),
    tools: JsonObjectSchema,
    /** P18：可选技能（工人入职时复制，派工前提示优先加载）。 */
    skills: SkillNameListSchema,
    listenPolicy: JsonObjectSchema,
    roleplay: RoleplaySchema,
    defaultBudget: JsonObjectSchema,
    createdAt: z.string().min(1),
  })
  .strict();

export const WorkerTemplateCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: WorkerKindSchema.optional(),
    persona: z.string().max(10_000).nullable().optional(),
    presetId: z.string().min(1).max(120).nullable().optional(),
    model: z.string().min(1).max(120).nullable().optional(),
    tools: JsonObjectSchema.optional(),
    skills: SkillNameListSchema.optional(),
    listenPolicy: JsonObjectSchema.optional(),
    roleplay: RoleplaySchema.optional(),
    defaultBudget: JsonObjectSchema.optional(),
  })
  .strict();

export const WorkerTemplatePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    kind: WorkerKindSchema.optional(),
    persona: z.string().max(10_000).nullable().optional(),
    presetId: z.string().min(1).max(120).nullable().optional(),
    model: z.string().min(1).max(120).nullable().optional(),
    tools: JsonObjectSchema.optional(),
    skills: SkillNameListSchema.optional(),
    listenPolicy: JsonObjectSchema.optional(),
    roleplay: RoleplayPatchSchema.optional(),
    defaultBudget: JsonObjectSchema.optional(),
  })
  .strict();

export const WorkerTemplateListSchema = z.object({
  items: z.array(WorkerTemplateSchema),
  nextCursor: z.string().nullable(),
});

export type Handoff = z.infer<typeof HandoffSchema>;
export type HandoffCreateInput = z.infer<typeof HandoffCreateSchema>;
export type WorkerTemplate = z.infer<typeof WorkerTemplateSchema>;
export type WorkerTemplateCreateInput = z.infer<typeof WorkerTemplateCreateSchema>;
export type WorkerTemplatePatchInput = z.infer<typeof WorkerTemplatePatchSchema>;
