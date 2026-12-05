/**
 * 脱敏层（P4 T4.7）。
 *
 * 目标：日志、事件、API 错误细节、导出快照里**零明文**密码/凭据。
 * - URL 查询参数：`token/password/secret/key/api_key` → `***`；
 * - JSON / 文本字段：`"password": "..."` → `"***"`；
 * - 认证头与 Bearer/JWT：整体替换；
 * - 结构化日志再走一层 `redactValue`：敏感 key 的值直接替换，其余字符串做文本脱敏。
 *
 * 注意：这里只用于**日志与错误细节**；API 响应体本身不包含密码（账户接口只回
 * `hasPassword`），不靠脱敏层兜底。
 */

const SENSITIVE_QUERY = /([?&](?:token|password|passwd|secret|key|api_key|apiKey|access_token)=)[^&#]*/giu;
/** 非 URL 文本里的 `token=...` / `password=...`（如异常消息、命令行片段）。 */
const SENSITIVE_PAIR = /\b((?:token|password|passwd|secret|api_key|access_token)=)[^\s&,;]+/giu;
const SENSITIVE_FIELD =
  /("(?:token|password|passwd|secret|authorization|cookie|set-cookie|x-api-key|api[_-]?key|private[_-]?key)"\s*:\s*")[^"]*(")/giu;
const BEARER = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/giu;
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/gu;
/** 对外 API token 明文（P6）：即使误入日志/诊断包也必须抹掉。 */
const IFLOW_TOKEN = /\biflow_[0-9a-f]{8}_[A-Za-z0-9_-]{20,}\b/gu;
/** token 哈希（sha256 hex）：诊断包里不需要，出现即抹掉。 */
const SHA256_HEX = /\b[0-9a-f]{64}\b/gu;

/** 这些字段名在结构化日志里出现时，值一律替换（不打印任何前缀）。 */
const SENSITIVE_KEY =
  /^(?:password|passwd|secret|token|token[_-]?hash|hash|authorization|cookie|set-cookie|api[_-]?key|private[_-]?key|credentials?)$/iu;

/** 把 URL 里的敏感查询参数替换为 `***`。 */
export function redactUrl(raw: string): string {
  return raw.replace(SENSITIVE_QUERY, '$1***');
}

/** 把任意文本里的敏感字段值/凭据替换为 `***`（只用于日志，不用于响应体）。 */
export function redactText(raw: string): string {
  return redactUrl(raw)
    .replace(SENSITIVE_FIELD, '$1***$2')
    .replace(BEARER, '$1***')
    .replace(JWT, '***')
    .replace(IFLOW_TOKEN, '***')
    .replace(SHA256_HEX, '***')
    .replace(SENSITIVE_PAIR, '$1***');
}

/**
 * 深度脱敏：敏感 key 直接替换；字符串走 `redactText`；其余原样（数组/对象递归）。
 * 循环引用按 `[circular]` 处理，避免日志自身抛错。
 */
export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, seen));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? '***' : redactValue(item, seen);
  }
  return out;
}
