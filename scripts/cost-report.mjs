#!/usr/bin/env node
/**
 * 成本报告（P2-1）：直接读项目库 usage_record，按项目/工人/会话/turn 聚合，
 * 输出 wiki《成本治理方案》那张表；默认读兄弟目录 story-lab。
 *
 * 用法：
 *   node scripts/cost-report.mjs
 *   node scripts/cost-report.mjs --db D:\coding-is-fun\story-lab\.iflow\data\iflow.db
 *   node scripts/cost-report.mjs --from 2026-12-06T05:00:00.000Z --to 2026-12-06T09:05:00.000Z
 *   node scripts/cost-report.mjs --json
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { repoRoot } from './lib/repo.mjs';

const DEFAULT_DB = path.resolve(repoRoot, '..', 'story-lab', '.iflow', 'data', 'iflow.db');

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function tableCount(db, table, where = '') {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ''}`).get();
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

function pct(part, whole) {
  return whole === 0 ? 0 : (part / whole) * 100;
}

function money(centsValue) {
  return '¥' + (centsValue / 100).toFixed(2);
}

/**
 * 返回可直接 JSON 化的报告；测试/CI 可 import。
 * @param {string} dbPath
 * @param {{ from?: string, to?: string }} [options]
 */
export function buildCostReport(dbPath = DEFAULT_DB, options = {}) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const conditions = ["kind = 'usage'"];
    const values = [];
    if (options.from) {
      conditions.push('at >= ?');
      values.push(options.from);
    }
    if (options.to) {
      conditions.push('at < ?');
      values.push(options.to);
    }
    const where = conditions.join(' AND ');
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS records,
                COALESCE(SUM(cost_micros), 0) AS cost_micros,
                COALESCE(SUM(cost_cents), 0) AS ledger_cost_cents,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
                COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
                COALESCE(SUM(total_tokens), 0) AS total_tokens
           FROM usage_record WHERE ${where}`,
      )
      .get(...values);
    const totalCostMicros = Number(totals.cost_micros);
    const totalCostCents = totalCostMicros / 1_000_000;
    const records = Number(totals.records);
    const inputTokens = Number(totals.input_tokens);
    const outputTokens = Number(totals.output_tokens);
    const cacheReadTokens = Number(totals.cache_read_tokens);
    const totalTokens = Number(totals.total_tokens);

    // 分项用 token × 单价 × 实际折扣权重，再按 cost_micros 总额分配；折扣来源 usage_record.multiplier_bp（由 price_window 解析）。
    let priceWindows = [];
    try {
      priceWindows = db
        .prepare(`SELECT multiplier_bp, COUNT(*) AS n FROM price_window WHERE enabled = 1 GROUP BY multiplier_bp`)
        .all();
    } catch {
      // 旧库/最小 fixture 可能没有 price_window；按 usage_record.multiplier_bp 继续。
    }
    const discountBp = priceWindows.length === 1 ? Number(priceWindows[0].multiplier_bp) : null;
    const split = db
      .prepare(
        `SELECT
           COALESCE(SUM(input_tokens * input_per_mtok_cents * multiplier_bp / 10000.0), 0) AS input_micros,
           COALESCE(SUM(output_tokens * output_per_mtok_cents * multiplier_bp / 10000.0), 0) AS output_micros,
           COALESCE(SUM(cache_read_tokens * cache_read_per_mtok_cents * multiplier_bp / 10000.0), 0) AS cache_micros
         FROM usage_record WHERE ${where}`,
      )
      .get(...values);
    const rawInputMicros = Number(split.input_micros);
    const rawOutputMicros = Number(split.output_micros);
    const rawCacheMicros = Number(split.cache_micros);
    const inputCents = rawInputMicros / 1_000_000;
    const outputCents = rawOutputMicros / 1_000_000;
    const cacheCents = rawCacheMicros / 1_000_000;

    const steps = db
      .prepare(
        `SELECT cache_read_tokens AS cache_tokens,
                input_tokens + cache_read_tokens AS context_tokens,
                cost_micros
           FROM usage_record WHERE ${where}`,
      )
      .all(...values);
    const cacheValues = steps.map((row) => Number(row.cache_tokens)).sort((a, b) => a - b);
    const contexts = steps.map((row) => Number(row.context_tokens)).sort((a, b) => a - b);
    const median = (values) => (values.length === 0 ? 0 : values[Math.floor((values.length - 1) * 0.5)]);
    const cacheP50 = median(cacheValues);
    const cachePeak = cacheValues.length === 0 ? 0 : cacheValues[cacheValues.length - 1];
    const contextP50 = median(contexts);
    const contextPeak = contexts.length === 0 ? 0 : contexts[contexts.length - 1];
    const big = steps.filter((row) => Number(row.context_tokens) >= 500_000);
    const bigCostMicros = big.reduce((sum, row) => sum + Number(row.cost_micros), 0);

    const turnRows = db
      .prepare(
        `SELECT session_id, turn, COALESCE(SUM(cost_micros), 0) AS cost_micros,
                COUNT(*) AS steps,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(CASE WHEN cache_read_tokens = 0 AND input_tokens > 0 THEN 1 ELSE 0 END), 0) AS cold_miss
           FROM usage_record WHERE ${where} AND turn IS NOT NULL
           GROUP BY session_id, turn
           ORDER BY cost_micros DESC`,
      )
      .all(...values);
    const turnCostCents = turnRows.reduce((sum, row) => sum + Number(row.cost_micros), 0) / 1_000_000;
    const errorPct = totalCostCents === 0 ? 0 : Math.abs(turnCostCents - totalCostCents) / totalCostCents * 100;
    const ledgerCostCents = Number(totals.ledger_cost_cents);
    const ledgerVariancePct =
      totalCostCents === 0 ? 0 : Math.abs(ledgerCostCents - totalCostCents) / totalCostCents * 100;
    const coldMissTurns = turnRows.filter((row) => Number(row.cold_miss) > 0).length;
    const sessionRows = db
      .prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN ended_at IS NULL THEN 1 ELSE 0 END), 0) AS open FROM worker_session`)
      .get();
    const messages = tableCount(db, 'message');

    return {
      db: dbPath,
      from: options.from ?? null,
      to: options.to ?? null,
      generatedAt: new Date().toISOString(),
      workers: tableCount(db, 'worker'),
      cardsDone: tableCount(db, 'card', "status = 'done'"),
      wikiPages: tableCount(db, 'wiki_page'),
      messages,
      requests: tableCount(db, 'work_request'),
      turns: turnRows.length,
      steps: records,
      sessions: Number(sessionRows.total),
      openSessions: Number(sessionRows.open),
      handoffs: tableCount(db, 'handoff'),
      totalCostCents,
      totalCostMicros: Number(totals.cost_micros),
      ledgerCostCents,
      ledgerVariancePct: Number(ledgerVariancePct.toFixed(3)),
      discountBp,
      turnCostCents,
      turnCostErrorPct: Number(errorPct.toFixed(3)),
      inputTokens,
      outputTokens,
      cacheReadTokens,
      totalTokens,
      inputCostCents: Number(inputCents.toFixed(2)),
      outputCostCents: Number(outputCents.toFixed(2)),
      cacheCostCents: Number(cacheCents.toFixed(2)),
      cacheCostPct: Number(pct(cacheCents, totalCostCents).toFixed(1)),
      outputCostPct: Number(pct(outputCents, totalCostCents).toFixed(1)),
      inputCostPct: Number(pct(inputCents, totalCostCents).toFixed(1)),
      avgStepCents: records === 0 ? 0 : Number((totalCostCents / records).toFixed(3)),
      avgTurnCents: turnRows.length === 0 ? 0 : Number((totalCostCents / turnRows.length).toFixed(3)),
      avgMessageCents: messages === 0 ? 0 : Number((totalCostCents / messages).toFixed(3)),
      contextP50,
      contextPeak,
      cacheP50,
      cachePeak,
      bigContextSteps: big.length,
      bigContextCostCents: Number((bigCostMicros / 1_000_000).toFixed(2)),
      bigContextStepPct: Number(pct(big.length, records).toFixed(1)),
      bigContextCostPct: Number(pct(bigCostMicros, Number(totals.cost_micros)).toFixed(1)),
      coldMissTurns,
      topTurns: turnRows.slice(0, 10).map((row) => ({
        sessionId: row.session_id,
        turn: Number(row.turn),
        costCents: Number((Number(row.cost_micros) / 1_000_000).toFixed(2)),
        steps: Number(row.steps),
        outputTokens: Number(row.output_tokens),
        coldMiss: Number(row.cold_miss),
      })),
    };
  } finally {
    db.close();
  }
}

export function markdown(report) {
  const rows = [
    ['工人', report.workers],
    ['产出', `${report.cardsDone} 张卡 done / ${report.wikiPages} 个 wiki 页 / ${report.messages} 条频道消息`],
    ['调度', `${report.requests} 个 work_request → ${report.turns} 个 turn → ${report.steps} 次模型调用`],
    ['总花费', `${money(report.totalCostCents)}（${report.totalCostCents} 分，按 cost_micros）`],
    ['账本取整', `${money(report.ledgerCostCents)}（${report.ledgerCostCents} 分，逐行 cost_cents 相加）`],
    ['总 token', `${report.totalTokens} = cache read ${report.cacheReadTokens} + input ${report.inputTokens} + output ${report.outputTokens}`],
    ['成本拆分', `cache read ${money(report.cacheCostCents)}（${report.cacheCostPct}%）、output ${money(report.outputCostCents)}（${report.outputCostPct}%）、input ${money(report.inputCostCents)}（${report.inputCostPct}%）`],
    ['单步均价', `${report.avgStepCents} 分`],
    ['单 turn 均价', `${report.avgTurnCents} 分`],
    ['单条频道消息均价', `${report.avgMessageCents} 分`],
    ['上下文规模', `cache_read p50/峰值 = ${report.cacheP50}/${report.cachePeak}；context(input+cache_read) p50/峰值 = ${report.contextP50}/${report.contextPeak}`],
    ['大上下文步', `>50 万的步占 ${report.bigContextStepPct}%，吃掉 ${report.bigContextCostPct}% 花费`],
    ['会话', `${report.openSessions}/${report.sessions} 未结束；交接记录 ${report.handoffs} 条`],
    ['账本校验', `${money(report.ledgerCostCents)}（cost_cents） vs ${money(report.totalCostCents)}（cost_micros/1e6），偏差 ${report.ledgerVariancePct}%`],
  ];
  return ['| 指标 | 实测 |', '|---|---|', ...rows.map(([key, value]) => `| ${key} | ${value} |`)].join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const dbPath = arg('--db', DEFAULT_DB);
  const report = buildCostReport(dbPath, {
    ...(arg('--from') ? { from: arg('--from') } : {}),
    ...(arg('--to') ? { to: arg('--to') } : {}),
  });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(markdown(report));
    if (report.ledgerVariancePct > 0.5) {
      console.warn(`账本偏差 ${report.ledgerVariancePct}% 超过 0.5%`);
    }
  }
}
