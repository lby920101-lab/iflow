/**
 * P4 T4.6：账户契约。
 *
 * Q3 结论：密码只用于**区分身份**，不登录外部平台、不轮换、不做使用审计。
 * - 密码可选；`password: ""` 表示「已设置一个空密码文件」（V6 实测 0 字节可读）。
 * - 正文只落 600/ACL 文件；API 只返回 `hasPassword`，永不回传正文或文件路径。
 * - `password` 字段缺省 = 不改；`password: null` = 清除文件。
 */
import { z } from 'zod';

export const AccountSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).max(120),
    note: z.string().nullable(),
    hasPassword: z.boolean(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();

export type Account = z.infer<typeof AccountSchema>;

const PasswordInputSchema = z.string().max(4_096);

export const AccountCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    note: z.string().max(2_000).nullable().optional(),
    /** 缺省不建密码文件；空串建 0 字节文件（可留空）。 */
    password: PasswordInputSchema.optional(),
  })
  .strict();

export type AccountCreateInput = z.infer<typeof AccountCreateSchema>;

export const AccountPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    note: z.string().max(2_000).nullable().optional(),
    /** 缺省不改；null 清除；空串写 0 字节文件。 */
    password: PasswordInputSchema.nullable().optional(),
  })
  .strict();

export type AccountPatchInput = z.infer<typeof AccountPatchSchema>;

/** `POST /accounts/{id}/bind`：把账户绑定到同项目工人。 */
export const AccountBindSchema = z
  .object({
    workerId: z.string().min(1),
  })
  .strict();

export type AccountBindInput = z.infer<typeof AccountBindSchema>;

export const AccountListSchema = z.object({
  items: z.array(AccountSchema),
  nextCursor: z.string().nullable(),
});
