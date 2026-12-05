/**
 * 对外 API 的第三条限流通道（T6.2）：**按 token 计**的令牌桶。
 *
 * - 与全局 1200/min、`/dispatch` 600/min 完全分开记账：
 *   ext 流量不吃内部桶，内部流量也不占 ext 配额（p6 §7）；
 * - 429 必须带 `Retry-After`（秒），由路由层写出；
 * - 桶按 tokenId 隔离，避免一个第三方脚本拖垮其它 token。
 */
export interface ExtRateLimiterOptions {
  /** 桶容量（也是每窗口补充量）；默认 120。 */
  limit?: number;
  /** 补充周期；默认 60s。 */
  windowMs?: number;
  now?: () => number;
}

export interface ExtRateLimitDecision {
  ok: boolean;
  /** 被拒时距离下一个令牌的毫秒数（用于 Retry-After）。 */
  retryAfterMs?: number;
  limit: number;
  remaining: number;
}

export const DEFAULT_EXT_RATE_LIMIT = 120;
export const DEFAULT_EXT_RATE_WINDOW_MS = 60_000;

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export class ExtTokenBucketLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();
  private readonly refillPerMs: number;

  constructor(options: ExtRateLimiterOptions = {}) {
    this.limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_EXT_RATE_LIMIT));
    this.windowMs = Math.max(1, Math.trunc(options.windowMs ?? DEFAULT_EXT_RATE_WINDOW_MS));
    this.now = options.now ?? (() => Date.now());
    this.refillPerMs = this.limit / this.windowMs;
  }

  take(key: string): ExtRateLimitDecision {
    const at = this.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.limit, updatedAt: at };
    const elapsed = Math.max(0, at - bucket.updatedAt);
    const tokens = Math.min(this.limit, bucket.tokens + elapsed * this.refillPerMs);
    if (tokens >= 1) {
      this.buckets.set(key, { tokens: tokens - 1, updatedAt: at });
      this.sweep(at);
      return { ok: true, limit: this.limit, remaining: Math.floor(tokens - 1) };
    }
    this.buckets.set(key, { tokens, updatedAt: at });
    return {
      ok: false,
      retryAfterMs: Math.max(1, Math.ceil((1 - tokens) / this.refillPerMs)),
      limit: this.limit,
      remaining: 0,
    };
  }

  /** 空闲桶清理：超过一个窗口未使用且已回满的桶直接丢弃，防 map 无限增长。 */
  private sweep(at: number): void {
    if (this.buckets.size <= 64) return;
    for (const [key, bucket] of this.buckets) {
      if (at - bucket.updatedAt > this.windowMs && bucket.tokens >= this.limit) this.buckets.delete(key);
    }
  }
}
