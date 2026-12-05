/**
 * 消息检索策略（P3 T3.0 / T3.6）：FTS5 `trigram` + 少于 3 字时 LIKE 兜底。
 *
 * 实测（node:sqlite / SQLite 3.x）：`协作频`（3 字）在 trigram 下命中，
 * 而 2 字中文（如 `频道`）在 trigram 下 0 命中——3 字以下是 trigram 的盲区，
 * 必须回退到 `LIKE '%q%'`（overall.md §3.6 / P3 风险表）。
 *
 * 本文件只放纯函数：无 IO、无时钟，服务端与 SPA 共用。
 */

/** trigram 能命中所需的最少字符数（按 Unicode 码点计，emoji 也算 1 个）。 */
export const MIN_TRIGRAM_CHARS = 3;

export type MessageSearchMode = 'trigram' | 'like' | 'none';

/** 统一查询串：NFC、去首尾空白、内部空白折叠成单空格。 */
export function normalizeSearchQuery(raw: string): string {
  return raw.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

/** 按码点计数：`Array.from` 不会把代理对（emoji）拆成两个。 */
export function codePointLength(text: string): number {
  return Array.from(text).length;
}

/**
 * 选择检索模式：
 * - 空查询不检索；
 * - ≥3 码点走 FTS5 trigram；
 * - 1–2 码点走 LIKE 兜底（trigram 无 3 字窗口）。
 */
export function messageSearchMode(raw: string): MessageSearchMode {
  const query = normalizeSearchQuery(raw);
  if (query.length === 0) return 'none';
  return codePointLength(query) >= MIN_TRIGRAM_CHARS ? 'trigram' : 'like';
}

/** 转义 LIKE 通配符；`escapeChar` 由 SQL 的 `ESCAPE` 子句声明。 */
export function escapeLikePattern(query: string, escapeChar = '\\'): string {
  return query.replace(/[\\%_]/gu, (character) => `${escapeChar}${character}`);
}

/** LIKE 兜底模式：`%query%`，通配符已转义。 */
export function toLikePattern(raw: string, escapeChar = '\\'): string {
  return `%${escapeLikePattern(normalizeSearchQuery(raw), escapeChar)}%`;
}

/**
 * FTS5 MATCH 表达式：包成短语并转义内部双引号（FTS5 字符串字面量用 `""`）。
 * 这样 `AND`、`OR`、`NOT`、`NEAR`、`*`、`:` 等查询语法字符不会被当成运算符。
 */
export function toFtsMatchExpression(raw: string): string {
  const escaped = normalizeSearchQuery(raw).replace(/"/gu, '""');
  return `"${escaped}"`;
}

/**
 * LIKE 兜底路径的高亮片段（纯文本）：命中处用 `[` `]` 包裹，两端按需加省略号。
 * FTS5 路径由 SQLite `snippet()` 生成，形状保持一致（UI 不需要区分）。
 */
export function highlightSnippet(text: string, raw: string, radius = 40): string {
  const query = normalizeSearchQuery(raw);
  const flat = text.replace(/\s+/gu, ' ').trim();
  if (query.length === 0) return flat.slice(0, radius * 2);
  const index = flat.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, index - radius);
  const end = Math.min(flat.length, index + query.length + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${flat.slice(start, index)}[${flat.slice(index, index + query.length)}]${flat.slice(index + query.length, end)}${suffix}`;
}

