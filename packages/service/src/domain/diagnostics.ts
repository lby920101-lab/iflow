import type { Project } from '@iflow/shared';
import type { DatabaseSync } from 'node:sqlite';
import type { AdminService } from './admin.js';
import type { ApiTokenService } from './api-tokens.js';
import type { BudgetService } from './budget.js';
import type { DispatchService } from './dispatch.js';
import type { ProjectService } from './projects.js';
import type { UsageService } from './usage.js';
import type { WorkerService } from './workers.js';
import type { ExtMetrics } from '../http/ext/metrics.js';
import { redactValue } from '../http/redact.js';

export interface DiagnosticsServiceOptions {
  projects: ProjectService;
  workers: WorkerService;
  usage: UsageService;
  budget: BudgetService;
  dispatch: DispatchService;
  admin: AdminService;
  apiTokens: ApiTokenService;
  metrics: ExtMetrics;
  version: string;
  protocolVersion: number;
  schemaVersion: number;
  now?: () => number;
}

export interface DiagnosticsOptions {
  auditLimit?: number;
}

const DIAGNOSTICS_FORMAT_VERSION = 1;

/**
 * 诊断包（P6 T6.5）：单 JSON 或 NDJSON，**导出前统一 redact**。
 *
 * 内容只选排障需要的：服务/项目元数据、工人与预算摘要、调度计数、
 * token 前缀（绝不含哈希/明文）、最近审计、对外 API 计数。
 * 不导出账户密钥引用、工作区路径、事件正文——这些既无用又易泄露。
 */
export class DiagnosticsService {
  private readonly now: () => number;

  constructor(private readonly options: DiagnosticsServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  export(slug: string, options: DiagnosticsOptions = {}): Record<string, unknown> {
    const document = this.build(slug, options);
    return redactValue(document) as Record<string, unknown>;
  }

  /** NDJSON：按块输出，便于大项目流式落盘/上传；每行一个独立 JSON。 */
  exportNdjson(slug: string, options: DiagnosticsOptions = {}): string {
    const document = this.build(slug, options);
    const sections = [
      'meta',
      'service',
      'project',
      'workers',
      'dispatch',
      'tokens',
      'audit',
      'counts',
      'cost',
      'metrics',
    ] as const;
    return sections
      .map((section) => JSON.stringify(redactValue({ kind: section, data: document[section] })))
      .join('\n')
      .concat('\n');
  }

  private build(slug: string, options: DiagnosticsOptions): Record<string, unknown> {
    const project = this.options.projects.get(slug);
    const store = this.options.projects.projectStore(project);
    const auditLimit = Math.min(Math.max(1, options.auditLimit ?? 100), 500);
    const workers = this.options.workers.list(slug).map((worker) => {
      const budget = this.options.budget.view(slug, worker.id);
      return {
        id: worker.id,
        name: worker.name,
        kind: worker.kind,
        status: worker.status,
        waitReason: worker.waitReason,
        waitUntil: worker.waitUntil,
        attentionReason: worker.attentionReason,
        statusVersion: worker.statusVersion,
        model: worker.model,
        lastActivityAt: worker.lastActivityAt,
        budget: {
          currency: budget.currency,
          totalCents: budget.totalCents,
          perTaskCents: budget.perTaskCents,
          period: budget.period,
          warnRatioBp: budget.warnRatioBp,
          spentCents: budget.spentCents,
          periodSpentCents: budget.periodSpentCents,
          remainingCents: budget.remainingCents,
        },
      };
    });
    const queue = this.options.dispatch.queue(slug);
    const statusCounts: Record<string, number> = {};
    for (const request of queue.requests) {
      statusCounts[request.status] = (statusCounts[request.status] ?? 0) + 1;
    }
    const costSince = new Date(this.now() - 24 * 60 * 60_000).toISOString();
    const costTurns = this.options.usage.turns(project.slug, { since: costSince, limit: 500 });
    const cost = {
      windowHours: 24,
      turns: costTurns.length,
      costCents: costTurns.reduce((sum, turn) => sum + turn.costCents, 0),
      steps: costTurns.reduce((sum, turn) => sum + turn.steps, 0),
      contextPeak: costTurns.reduce((peak, turn) => Math.max(peak, turn.contextTokens), 0),
      coldMissTurns: costTurns.filter((turn) => turn.coldMiss > 0).length,
      topTurns: costTurns.slice(0, 10),
    };

    return {
      meta: {
        generatedAt: new Date(this.now()).toISOString(),
        format: 'iflow-diagnostics',
        formatVersion: DIAGNOSTICS_FORMAT_VERSION,
        redacted: true,
      },
      service: {
        version: this.options.version,
        protocolVersion: this.options.protocolVersion,
        schemaVersion: this.options.schemaVersion,
        node: process.version,
        pid: process.pid,
        uptimeMs: Math.max(0, this.now() - this.startedAt()),
      },
      project: this.projectSummary(project),
      workers,
      dispatch: {
        maxConcurrentWorkers: queue.maxConcurrentWorkers,
        activeLeaseCount: queue.activeLeaseCount,
        requestCount: queue.requests.length,
        leaseCount: queue.leases.length,
        statusCounts,
      },
      tokens: this.options.apiTokens.summaries(project).map((token) => ({
        id: token.id,
        name: token.name,
        prefix: token.prefix,
        scopes: token.scopes,
        createdAt: token.createdAt,
        lastUsedAt: token.lastUsedAt,
        revokedAt: token.revokedAt,
      })),
      audit: this.options.admin.audit(slug, { limit: auditLimit }),
      counts: tableCounts(store.db),
      cost,
      metrics: this.options.metrics.snapshot(),
    };
  }

  private projectSummary(project: Project): Record<string, unknown> {
    return {
      slug: project.slug,
      name: project.name,
      timezone: project.timezone,
      maxConcurrentWorkers: project.maxConcurrentWorkers,
      createdAt: project.createdAt,
      archivedAt: project.archivedAt,
    };
  }

  private startedAt(): number {
    // uptime 用进程启动时刻；测试注入时钟时也不至于出现负数。
    return Date.now() - Math.round(process.uptime() * 1000);
  }
}

/** 只读计数：固定表名，不接受外部输入。 */
function tableCounts(db: DatabaseSync): Record<string, number> {
  const tables = ['worker', 'channel', 'message', 'board', 'card', 'wiki_page', 'usage_record', 'event_log'];
  const counts: Record<string, number> = {};
  for (const table of tables) {
    try {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as { n: number } | undefined;
      counts[table] = Number(row?.n ?? 0);
    } catch {
      counts[table] = -1;
    }
  }
  return counts;
}
