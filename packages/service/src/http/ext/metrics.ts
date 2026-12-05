/**
 * 对外 API 计数器（T6.5）：GET 不写事件，避免审计洪泛（p6 §7）。
 *
 * 只保留进程内聚合：按方法/状态/scope 计数、鉴权失败次数、限流次数。
 * 诊断包与 `/admin/diagnostics` 读取快照；进程重启归零是有意为之。
 */
export interface ExtMetricsSnapshot {
  totalRequests: number;
  reads: number;
  writes: number;
  byStatus: Record<string, number>;
  byScope: Record<string, number>;
  authFailures: number;
  rateLimited: number;
  startedAt: string;
}

export class ExtMetrics {
  private total = 0;
  private reads = 0;
  private writes = 0;
  private readonly byStatus = new Map<number, number>();
  private readonly byScope = new Map<string, number>();
  private failures = 0;
  private limited = 0;
  private readonly startedAt = new Date().toISOString();

  recordRequest(method: string, scope: string): void {
    this.total += 1;
    if (method === 'GET') this.reads += 1;
    else this.writes += 1;
    this.byScope.set(scope, (this.byScope.get(scope) ?? 0) + 1);
  }

  recordStatus(status: number): void {
    this.byStatus.set(status, (this.byStatus.get(status) ?? 0) + 1);
  }

  recordAuthFailure(): void {
    this.failures += 1;
  }

  recordRateLimited(): void {
    this.limited += 1;
  }

  snapshot(): ExtMetricsSnapshot {
    const byStatus: Record<string, number> = {};
    for (const [status, count] of [...this.byStatus.entries()].sort((a, b) => a[0] - b[0])) {
      byStatus[String(status)] = count;
    }
    return {
      totalRequests: this.total,
      reads: this.reads,
      writes: this.writes,
      byStatus,
      byScope: Object.fromEntries([...this.byScope.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
      authFailures: this.failures,
      rateLimited: this.limited,
      startedAt: this.startedAt,
    };
  }
}
