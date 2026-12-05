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

export function createRateLimiter(options: RateLimiterOptions = {}): RateLimiter {
  const limit = options.limit ?? 1200;
  const windowMs = options.windowMs ?? 60_000;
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
