/**
 * 对外 API token 契约（P6 T6.1）。
 *
 * 硬约束（overall.md §5 / p6 §5 delta）：
 * - 格式 `iflow_<prefix>_<secret>`；明文只在创建时返回一次；
 * - 服务端只存 sha256（不存明文），列表只显示前缀；
 * - scope 三档 `read / write / admin`；写操作必须显式授权；
 * - `admin` 不是「token 管理」——token 管理只属于本地通道。
 *
 * 本文件只放纯数据与纯函数：不做哈希（Node crypto 在服务侧），不依赖 Node API。
 */
import { z } from 'zod';

/** token 固定前缀；用于区分本地 runtime token 与外部 token。 */
export const API_TOKEN_PREFIX = 'iflow_';

/** 前缀（`iflow_` 之后）的十六进制长度；够区分、又便于列表展示。 */
export const API_TOKEN_ID_LENGTH = 8;

/** secret 的 base64url 字符长度（32 字节 → 43 字符，无填充）。 */
export const API_TOKEN_SECRET_LENGTH = 43;

/** 匹配 `iflow_<8 位小写十六进制>_<base64url>`；本地 runtime token 不会匹配。 */
export const API_TOKEN_PATTERN = /^iflow_([0-9a-f]{8})_([A-Za-z0-9_-]{40,80})$/u;

export const API_SCOPES = ['read', 'write', 'admin'] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const ApiScopeSchema = z.enum(API_SCOPES);

/**
 * scope 强弱序：read < write < admin。
 * 授权判定用「不低于所需」——`write` token 可读，`admin` token 可写；
 * 但任何 ext token 都不能管理 token（那条路只认本地通道）。
 */
export const API_SCOPE_RANK: Readonly<Record<ApiScope, number>> = {
  read: 1,
  write: 2,
  admin: 3,
};

/** 创建 token 的请求体（仅本地通道可用）。 */
export const ApiTokenCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    scopes: z.array(ApiScopeSchema).min(1).max(API_SCOPES.length),
  })
  .strict();

/** 列表/详情投影：**绝不包含** token 明文或哈希。 */
export const ApiTokenSummarySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    /** `iflow_` 之后的 8 位前缀（列表可展示的部分）。 */
    prefix: z.string().min(1),
    scopes: z.array(ApiScopeSchema),
    createdAt: z.string().min(1),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .strict();

/** 创建响应：明文 token 只在此处出现一次。 */
export const ApiTokenCreatedSchema = ApiTokenSummarySchema.extend({
  token: z.string().min(1),
}).strict();

export type ApiTokenCreateInput = z.infer<typeof ApiTokenCreateSchema>;
export type ApiTokenSummary = z.infer<typeof ApiTokenSummarySchema>;
export type ApiTokenCreated = z.infer<typeof ApiTokenCreatedSchema>;

/** 解析 token；格式不符返回 undefined（不消耗常量时间，不含敏感信息）。 */
export function parseApiToken(raw: string): { prefix: string; secret: string } | undefined {
  const match = API_TOKEN_PATTERN.exec(raw);
  if (!match) return undefined;
  const prefix = match[1];
  const secret = match[2];
  if (!prefix || !secret) return undefined;
  return { prefix, secret };
}

/** 是否形如对外 token（仅格式判断，不代表有效）。 */
export function isApiTokenFormat(raw: string): boolean {
  return API_TOKEN_PATTERN.test(raw);
}

/** 展示用前缀：`iflow_<prefix>`（不含 secret）。 */
export function apiTokenDisplayPrefix(prefix: string): string {
  return `${API_TOKEN_PREFIX}${prefix}`;
}

/** 去重并按 read/write/admin 排序，便于展示与稳定比较。 */
export function normalizeScopes(scopes: readonly ApiScope[]): ApiScope[] {
  const unique = [...new Set(scopes)];
  return unique.sort((a, b) => API_SCOPE_RANK[a] - API_SCOPE_RANK[b]);
}

/** 已授予的 scope 是否覆盖所需 scope（read < write < admin）。 */
export function grantsScope(granted: readonly ApiScope[], required: ApiScope): boolean {
  const need = API_SCOPE_RANK[required];
  return granted.some((scope) => API_SCOPE_RANK[scope] >= need);
}

/** 对外 API 路径前缀：ext token 只能访问它。 */
export const EXT_API_PREFIX = '/v1/ext';

/** 对外 API 内省端点：MCP/脚本据此判断 scope 与项目。 */
export const EXT_WHOAMI_PATH = '/v1/ext/whoami';

/** OpenAPI 文档端点（由路由注册表生成）。 */
export const EXT_OPENAPI_PATH = '/v1/ext/openapi.json';

/** 判断路径是否落在对外 API 命名空间（含无尾斜杠的 `/v1/ext`）。 */
export function isExtApiPath(pathname: string): boolean {
  return pathname === EXT_API_PREFIX || pathname.startsWith(`${EXT_API_PREFIX}/`);
}
