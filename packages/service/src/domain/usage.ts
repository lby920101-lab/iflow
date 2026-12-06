import { createHash, randomUUID } from 'node:crypto';
import {
  applyMultiplierToMicros,
  computeBaseCostMicros,
  localDateTime,
  microsToCents,
  normalizeModelName,
  selectPrice,
  UsageAdjustmentSchema,
  UsageIngestSchema,
  UsageListQuerySchema,
  UsageSummaryQuerySchema,
  zonedWallToInstant,
  type BudgetPeriod,
  type ModelPrice,
  type Project,
  type UsageIngestResponse,
  type UsageListQuery,
  type UsageReconcileReport,
  type UsageRecord,
  type UsageSummary,
  type UsageTurnCost,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { SessionLogService } from './session-logs.js';
import { DomainError } from './errors.js';
import { createUsageRepository, type NewUsageRecord } from '../store/usage.js';
import { createWorkerRepository } from '../store/worker.js';
import { withTransaction } from '../store/transaction.js';

/** 时段倍率解析结果（T4.11 `price_window` 注入；batch 1 恒为 1.0）。 */
export interface PriceMultiplierResolution {
  multiplierBp: number;
  windowId: string | null;
}

export interface UsageServiceOptions {
  projects: ProjectService;
  logs: SessionLogService;
  logger: Logger;
  now?: () => number;
  /** 按 usage 发生时刻解析时段倍率；缺省不叠加（10000bp）。 */
  priceWindow?: (project: Project, model: string, atMs: number) => PriceMultiplierResolution | undefined;
  /** 入账后回调（预算阈值判定 T4.3）。必须在事务提交之后。 */
  onUsage?: (slug: string, workerId: string) => void;
}

interface SampleInput {
  sessionId: string;
  seq: number;
  turn?: number | null;
  step?: number | null;
  attempt?: number | null;
  model?: string | null;
  at: number;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    totalTokens?: number;
  };
}


/** 幂等键：`sessionId + event_seq`（ADR-1 §4）。 */
export function usageRecordId(sessionId: string, eventSeq: number): string {
  return createHash('sha256').update(`${sessionId}:${eventSeq}`).digest('hex').slice(0, 32);
}

/** 某天 00:00 的项目时区瞬时；处理 DST 下「午夜不存在」的极端时区。 */
export function startOfLocalDay(instantMs: number, timeZone: string, dayOffset = 0): number {
  const local = localDateTime(instantMs, timeZone);
  const shifted = new Date(Date.UTC(local.year, local.month - 1, local.day + dayOffset));
  const date = {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
  for (let hour = 0; hour < 4; hour += 1) {
    const resolved = zonedWallToInstant({ ...date, hour, minute: 0, second: 0 }, timeZone);
    if (resolved !== undefined) return resolved;
  }
  // 极端时区（连续 4 小时都不存在）退回 UTC 近似，避免抛错打断 tick。
  return Date.UTC(date.year, date.month - 1, date.day, 0, 0, 0);
}

/** 预算周期的起点（`total` 返回 null）。 */
export function startOfBudgetPeriod(
  period: BudgetPeriod,
  instantMs: number,
  timeZone: string,
): number | null {
  if (period === 'total') return null;
  if (period === 'day') return startOfLocalDay(instantMs, timeZone);
  if (period === 'month') {
    const local = localDateTime(instantMs, timeZone);
    const resolved = zonedWallToInstant(
      { year: local.year, month: local.month, day: 1, hour: 0, minute: 0, second: 0 },
      timeZone,
    );
    return resolved ?? startOfLocalDay(instantMs, timeZone);
  }
  // 周：ISO 周一开始。
  const local = localDateTime(instantMs, timeZone);
  const start = startOfLocalDay(instantMs, timeZone, 1 - local.weekday);
  return start;
}

/**
 * 账本域（T4.1/T4.2）：幂等写入、按发生时刻选价、金额折算、汇总、对账、调账。
 *
 * 写入顺序固定：先算价（`effective_from`）→ 再算 base 微-分 → 再叠倍率 →
 * 最后一次取整到分。旧账永远保留当时的单价与倍率快照，改价不改写历史。
 */
export class UsageService {
  private readonly now: () => number;

  constructor(private readonly options: UsageServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** `POST /workers/{id}/usage`：插件增量上报；重复样本按幂等键忽略。 */
  ingest(slug: string, workerId: string, raw: unknown): UsageIngestResponse {
    const project = this.writableProject(slug);
    const store = this.options.projects.projectStore(project);
    const workers = createWorkerRepository(store.db, project.id);
    if (!workers.find(workerId)) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    const input = parse(UsageIngestSchema, raw);
    const repo = createUsageRepository(store.db, project.id);
    const prices = repo.listPrices();
    const nowIso = new Date(this.now()).toISOString();
    const pending: NewUsageRecord[] = [];
    const missingPriceModels = new Set<string>();
    let duplicates = 0;

    for (const sample of input.records as SampleInput[]) {
      const existing = repo.findBySessionSeq(sample.sessionId, sample.seq);
      if (existing) {
        duplicates += 1;
        continue;
      }
      const atIso = new Date(sample.at).toISOString();
      const model = normalizeModelName(sample.model ?? '');
      const price = model.length === 0 ? undefined : selectPrice(prices, model, atIso);
      if (price === undefined) missingPriceModels.add(model.length === 0 ? '(unknown)' : model);
      const inputTokens = sample.usage.inputTokens;
      const outputTokens = sample.usage.outputTokens;
      const cacheReadTokens = sample.usage.cacheReadTokens ?? 0;
      const cacheWriteTokens = sample.usage.cacheWriteTokens ?? 0;
      const totalTokens =
        sample.usage.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
      const baseCostMicros =
        price === undefined
          ? 0
          : computeBaseCostMicros(
              { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens },
              price,
            );
      const resolved = this.options.priceWindow?.(project, model, sample.at);
      const multiplierBp = resolved?.multiplierBp ?? 10_000;
      const costMicros = applyMultiplierToMicros(baseCostMicros, multiplierBp);
      pending.push({
        id: usageRecordId(sample.sessionId, sample.seq),
        workerId,
        kind: 'usage',
        sessionId: sample.sessionId,
        eventSeq: sample.seq,
        turn: sample.turn ?? null,
        step: sample.step ?? null,
        attempt: sample.attempt ?? null,
        model: model.length === 0 ? null : model,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalTokens,
        inputPerMtokCents: price?.inputPerMtokCents ?? 0,
        outputPerMtokCents: price?.outputPerMtokCents ?? 0,
        cacheReadPerMtokCents: price?.cacheReadPerMtokCents ?? 0,
        priceEffectiveFrom: price?.effectiveFrom ?? null,
        multiplierBp,
        priceWindowId: resolved?.windowId ?? null,
        baseCostMicros,
        costMicros,
        costCents: microsToCents(costMicros),
        note: price === undefined ? `price_missing:${model.length === 0 ? 'unknown' : model}` : null,
        at: atIso,
        createdAt: nowIso,
      });
    }

    const inserted = withTransaction(store.db, () => {
      const count = repo.insertRecords(pending);
      const newCostMicros = pending.reduce((sum, record) => sum + record.costMicros, 0);
      store.appendEvent('usage/recorded', {
        workerId,
        inserted: count,
        duplicates,
        costMicros: newCostMicros,
        costCents: microsToCents(newCostMicros),
        missingPriceModels: [...missingPriceModels],
      });
      return count;
    });

    if (missingPriceModels.size > 0) {
      this.options.logger.warn('usage recorded without a price', {
        project: slug,
        workerId,
        models: [...missingPriceModels],
      });
    }
    const totalMicros = repo.sumCostMicros(workerId);
    const newCostMicros = pending.reduce((sum, record) => sum + record.costMicros, 0);
    this.options.logger.info('usage ingested', {
      project: slug,
      workerId,
      inserted,
      duplicates,
      costCents: microsToCents(newCostMicros),
    });
    if (inserted > 0) this.options.onUsage?.(slug, workerId);
    return {
      workerId,
      inserted,
      duplicates,
      costMicros: newCostMicros,
      costCents: microsToCents(newCostMicros),
      workerCostMicros: totalMicros,
      workerCostCents: microsToCents(totalMicros),
      missingPriceModels: [...missingPriceModels],
    };
  }

  /** `GET /workers/{id}/usage`：账本明细（最新在前）。 */
  list(slug: string, workerId: string, rawQuery: unknown): UsageRecord[] {
    const project = this.project(slug);
    const store = this.options.projects.projectStore(project);
    if (!createWorkerRepository(store.db, project.id).find(workerId)) {
      throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    }
    const query: UsageListQuery = parse(UsageListQuerySchema, rawQuery);
    return createUsageRepository(store.db, project.id).listByWorker(workerId, {
      ...(query.from === undefined ? {} : { from: query.from }),
      ...(query.to === undefined ? {} : { to: query.to }),
      ...(query.before === undefined ? {} : { before: query.before }),
      limit: query.limit ?? 100,
    });
  }

  /** `GET /usage/summary`：按工人/日/模型聚合。 */
  summary(slug: string, rawQuery: unknown): UsageSummary {
    const project = this.project(slug);
    const query = parse(UsageSummaryQuerySchema, rawQuery);
    const nowMs = this.now();
    const fromMs = query.from === undefined
      ? startOfLocalDay(nowMs, project.timezone)
      : Date.parse(query.from);
    const toMs = query.to === undefined ? nowMs : Date.parse(query.to);
    if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
      throw DomainError.validation('from/to 必须是合法的 ISO 时刻');
    }
    if (fromMs >= toMs) throw DomainError.validation('from 必须早于 to');
    const store = this.options.projects.projectStore(project);
    const repo = createUsageRepository(store.db, project.id);
    const from = new Date(fromMs).toISOString();
    const to = new Date(toMs).toISOString();
    const mapBucket = (row: {
      key: string;
      cost_micros: number;
      records: number;
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cache_write_tokens: number;
    }) => ({
      key: row.key,
      costMicros: row.cost_micros,
      costCents: microsToCents(row.cost_micros),
      records: row.records,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheReadTokens: row.cache_read_tokens,
      cacheWriteTokens: row.cache_write_tokens,
    });
    const byDay = new Map<string, { costMicros: number; records: number; input: number; output: number; read: number; write: number }>();
    for (const record of repo.listByRange(from, to, query.workerId)) {
      const day = localDateTime(Date.parse(record.at), project.timezone);
      const key = `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`;
      const bucket = byDay.get(key) ?? { costMicros: 0, records: 0, input: 0, output: 0, read: 0, write: 0 };
      bucket.costMicros += record.costMicros;
      bucket.records += 1;
      bucket.input += record.inputTokens;
      bucket.output += record.outputTokens;
      bucket.read += record.cacheReadTokens;
      bucket.write += record.cacheWriteTokens;
      byDay.set(key, bucket);
    }
    const byDayBuckets = [...byDay.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => ({
        key,
        costMicros: value.costMicros,
        costCents: microsToCents(value.costMicros),
        records: value.records,
        inputTokens: value.input,
        outputTokens: value.output,
        cacheReadTokens: value.read,
        cacheWriteTokens: value.write,
      }));
    const totalMicros = byDayBuckets.reduce((sum, bucket) => sum + bucket.costMicros, 0);
    const records = byDayBuckets.reduce((sum, bucket) => sum + bucket.records, 0);
    return {
      from,
      to,
      timezone: project.timezone,
      costMicros: totalMicros,
      costCents: microsToCents(totalMicros),
      records,
      byWorker: repo.aggregate('worker', from, to, query.workerId).map(mapBucket),
      byDay: byDayBuckets,
      byModel: repo.aggregate('model', from, to, query.workerId).map(mapBucket),
    };
  }

  /** `POST /usage/adjust`：调账（带审计事件；允许负数修正）。 */
  adjust(slug: string, raw: unknown): UsageRecord {
    const project = this.writableProject(slug);
    const store = this.options.projects.projectStore(project);
    const input = parse(UsageAdjustmentSchema, raw);
    if (!createWorkerRepository(store.db, project.id).find(input.workerId)) {
      throw DomainError.notFound(`工人不存在: ${input.workerId}`, { workerId: input.workerId });
    }
    const repo = createUsageRepository(store.db, project.id);
    const nowIso = new Date(this.now()).toISOString();
    const record: NewUsageRecord = {
      id: `adj_${randomUUID()}`,
      workerId: input.workerId,
      kind: 'adjustment',
      sessionId: null,
      eventSeq: null,
      turn: null,
      step: null,
      attempt: null,
      model: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      inputPerMtokCents: 0,
      outputPerMtokCents: 0,
      cacheReadPerMtokCents: 0,
      priceEffectiveFrom: null,
      multiplierBp: 10_000,
      priceWindowId: null,
      baseCostMicros: 0,
      costMicros: input.deltaCents * 1_000_000,
      costCents: input.deltaCents,
      note: input.reason,
      at: nowIso,
      createdAt: nowIso,
    };
    withTransaction(store.db, () => {
      repo.insertRecords([record]);
      store.appendEvent('usage/adjusted', {
        workerId: input.workerId,
        deltaCents: input.deltaCents,
        reason: input.reason,
        operator: input.operator ?? 'owner',
      });
    });
    this.options.logger.info('usage adjusted', {
      project: slug,
      workerId: input.workerId,
      deltaCents: input.deltaCents,
      operator: input.operator ?? 'owner',
    });
    const created = repo.listByWorker(input.workerId, { limit: 1 })[0];
    if (!created) throw new Error('调账记录写入后读不到');
    return created;
  }

  /** `GET /prices`：当前单价表（含 effective_from 版本；只读）。 */
  listPrices(slug: string): ModelPrice[] {
    const project = this.project(slug);
    const store = this.options.projects.projectStore(project);
    return createUsageRepository(store.db, project.id).listPrices();
  }

  /** 项目级累计（微-分/分）；预算判定与后台列表用。 */
  totalForWorker(slug: string, workerId: string): { costMicros: number; costCents: number } {
    const project = this.project(slug);
    const store = this.options.projects.projectStore(project);
    const micros = createUsageRepository(store.db, project.id).sumCostMicros(workerId);
    return { costMicros: micros, costCents: microsToCents(micros) };
  }

  /** 某时刻之后的累计金额（后台「今日花费」用；按项目时区切日）。 */
  costSince(slug: string, workerId: string, sinceIso: string): { costMicros: number; costCents: number } {
    const project = this.project(slug);
    const store = this.options.projects.projectStore(project);
    const micros = createUsageRepository(store.db, project.id).sumCostMicrosSince(workerId, sinceIso);
    return { costMicros: micros, costCents: microsToCents(micros) };
  }

  /** P2-1：每 turn 成本投影（cost/context/steps/coldMiss/reason）。 */
  turns(
    slug: string,
    query: { workerId?: string; since?: string; limit?: number } = {},
  ): UsageTurnCost[] {
    const project = this.project(slug);
    const store = this.options.projects.projectStore(project);
    const rows = createUsageRepository(store.db, project.id).listTurns({
      ...(query.workerId === undefined ? {} : { workerId: query.workerId }),
      ...(query.since === undefined ? {} : { since: query.since }),
      limit: Math.min(Math.max(1, query.limit ?? 20), 500),
    });
    return rows.map((row) => ({
      workerId: row.worker_id,
      workerName: row.worker_name,
      sessionId: row.session_id,
      turn: row.turn,
      costMicros: row.cost_micros,
      costCents: row.cost_cents,
      contextTokens: row.context_tokens,
      steps: row.steps,
      coldMiss: row.cold_miss,
      outputTokens: row.output_tokens,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      reason: turnCostReason(row.context_tokens, row.cold_miss, row.steps, row.output_tokens),
    }));
  }

  /**
   * 对账（T4.1）：账本 vs 会话日志里的 usage（同 `sessionId+seq`）。
   * 差异只报告不自动改账——账本是事实，日志是证据。
   */
  reconcile(
    slug: string,
    range: { from: string; to: string; workerId?: string },
  ): UsageReconcileReport {
    const project = this.project(slug);
    const fromMs = Date.parse(range.from);
    const toMs = Date.parse(range.to);
    if (Number.isNaN(fromMs) || Number.isNaN(toMs) || fromMs >= toMs) {
      throw DomainError.validation('对账区间不合法');
    }
    const store = this.options.projects.projectStore(project);
    const repo = createUsageRepository(store.db, project.id);
    const workers = createWorkerRepository(store.db, project.id);
    const ledger = repo
      .listByRange(range.from, range.to, range.workerId)
      .filter((record) => record.kind === 'usage' && record.sessionId !== null && record.eventSeq !== null);
    const ledgerMap = new Map<string, UsageRecord>();
    for (const record of ledger) {
      ledgerMap.set(`${record.sessionId ?? ''}:${record.eventSeq ?? -1}`, record);
    }
    const seen = new Set<string>();
    const missingInLedger: Array<{ sessionId: string; seq: number }> = [];
    const tokenMismatches: Array<{ sessionId: string; seq: number; field: string; ledger: number; log: number }> = [];
    let sessions = 0;
    let logSamples = 0;

    const workerList = range.workerId === undefined ? workers.list() : [workers.find(range.workerId)].filter(
      (worker): worker is NonNullable<typeof worker> => worker !== undefined,
    );
    for (const worker of workerList) {
      for (const session of workers.listSessions(worker.id)) {
        if (session.startedAt >= range.to) continue;
        if (session.endedAt !== null && session.endedAt < range.from) continue;
        let samples;
        try {
          samples = this.options.logs.usageSamples(slug, worker.id, session.sessionId);
        } catch (error) {
          this.options.logger.warn('usage reconcile: 读取会话日志失败', {
            project: slug,
            workerId: worker.id,
            sessionId: session.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        sessions += 1;
        for (const sample of samples) {
          if (sample.at > 0 && (sample.at < fromMs || sample.at >= toMs)) continue;
          logSamples += 1;
          const key = `${session.sessionId}:${sample.seq}`;
          seen.add(key);
          const record = ledgerMap.get(key);
          if (!record) {
            missingInLedger.push({ sessionId: session.sessionId, seq: sample.seq });
            continue;
          }
          const fields: Array<[string, number, number]> = [
            ['inputTokens', record.inputTokens, sample.inputTokens],
            ['outputTokens', record.outputTokens, sample.outputTokens],
            ['cacheReadTokens', record.cacheReadTokens, sample.cacheReadTokens],
            ['cacheWriteTokens', record.cacheWriteTokens, sample.cacheWriteTokens],
          ];
          for (const [field, ledgerValue, logValue] of fields) {
            if (ledgerValue !== logValue) {
              tokenMismatches.push({ sessionId: session.sessionId, seq: sample.seq, field, ledger: ledgerValue, log: logValue });
            }
          }
        }
      }
    }
    const missingInLog = [...ledgerMap.keys()]
      .filter((key) => !seen.has(key))
      .map((key) => {
        const [sessionId = '', seq = '-1'] = key.split(':');
        return { sessionId, seq: Number(seq) };
      });
    return {
      from: range.from,
      to: range.to,
      sessions,
      ledgerRecords: ledger.length,
      logSamples,
      missingInLedger: missingInLedger.slice(0, 500),
      missingInLog: missingInLog.slice(0, 500),
      tokenMismatches: tokenMismatches.slice(0, 500),
      ok:
        missingInLedger.length === 0 &&
        missingInLog.length === 0 &&
        tokenMismatches.length === 0,
    };
  }

  /** 启动日终对账：对每个未归档项目核对「昨天」；差异写事件并告警。 */
  async startupReconcile(): Promise<void> {
    const nowMs = this.now();
    for (const project of this.options.projects.list(false)) {
      try {
        const from = new Date(startOfLocalDay(nowMs, project.timezone, -1)).toISOString();
        const to = new Date(startOfLocalDay(nowMs, project.timezone)).toISOString();
        const report = this.reconcile(project.slug, { from, to });
        if (report.ok) continue;
        const store = this.options.projects.projectStore(project);
        store.appendEvent('usage/reconcile_diff', {
          from,
          to,
          missingInLedger: report.missingInLedger.length,
          missingInLog: report.missingInLog.length,
          tokenMismatches: report.tokenMismatches.length,
        });
        this.options.logger.warn('usage reconcile diff', {
          project: project.slug,
          from,
          to,
          missingInLedger: report.missingInLedger.length,
          missingInLog: report.missingInLog.length,
          tokenMismatches: report.tokenMismatches.length,
        });
      } catch (error) {
        this.options.logger.warn('usage startup reconcile failed', {
          project: project.slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能写入账本: ${slug}`, { slug });
    }
    return project;
  }
}

function turnCostReason(
  contextTokens: number,
  coldMiss: number,
  steps: number,
  outputTokens: number,
): UsageTurnCost['reason'] {
  if (contextTokens >= 500_000) return 'deep_context';
  if (coldMiss > 0) return 'cold_miss';
  if (steps >= 5) return 'many_steps';
  if (outputTokens >= 20_000) return 'output_heavy';
  return 'normal';
}

function parse<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown } },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = (result.error as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues ?? [];
  throw DomainError.validation(
    '请求参数校验失败',
    issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}

