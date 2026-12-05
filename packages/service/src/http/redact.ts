/** P1 脱敏占位：日志里出现的 token/密码类查询参数与字段一律打码（完整规则在 P4）。 */
const SENSITIVE_QUERY = /([?&](?:token|password|secret|key)=)[^&]*/giu;
const SENSITIVE_FIELD = /("(?:token|password|secret|authorization)"\s*:\s*")[^"]*(")/giu;

/** 把 URL 里的敏感查询参数替换为 `***`。 */
export function redactUrl(raw: string): string {
  return raw.replace(SENSITIVE_QUERY, '$1***');
}

/** 把任意文本里的敏感 JSON 字段值替换为 `***`（只用于日志，不用于响应体）。 */
export function redactText(raw: string): string {
  return redactUrl(raw).replace(SENSITIVE_FIELD, '$1***$2');
}
