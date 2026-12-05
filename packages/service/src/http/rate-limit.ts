/** 固定窗口限流（P1 占位实现；真实配额留给 P6 对外 API）。 */
export interface RateLimiter {
  /** 记一次请求；返回 false 表示超限。 */
  hit(): boolean;
}

export interface RateLimiterOptions {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

/** 全局限额默认值（P1 基线）。 */
export const DEFAULT_RATE_LIMIT = 1200;
export const DEFAULT_RATE_WINDOW_MS = 60_000;

/**
 * `/dispatch/*` 独立配额：长轮询 claim 单独记账，不吃全局 1200/min
 * （overall.md §3.3；否则每秒轮询会把 UI 挤成 429）。
 */
export const DEFAULT_DISPATCH_RATE_LIMIT = 600;

export function createRateLimiter(options: RateLimiterOptions = {}): RateLimiter {
  const limit = options.limit ?? DEFAULT_RATE_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_RATE_WINDOW_MS;
  const now = options.now ?? (() => Date.now());
  let windowStart = 0;
  let count = 0;
  return {
    hit() {
      const current = now();
      if (current - windowStart >= windowMs) {
        windowStart = current;
        count = 0;
      }
      count += 1;
      return count <= limit;
    },
  };
}

/**
 * 是否走独立配额。只匹配项目下的 `/dispatch/*`（claim/settle/queue），
 * `/v1/projects/{slug}/work` 等普通端点仍走全局桶。
 */
export function isDispatchPath(pathname: string): boolean {
  return /^\/v1\/projects\/[^/]+\/dispatch(?:\/|$)/u.test(pathname);
}

