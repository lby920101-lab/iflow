import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error 纯 JS 脚本没有类型声明
import { buildCostReport, markdown } from '../../../scripts/cost-report.mjs';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixtureDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-cost-report-'));
  dirs.push(dir);
  const file = path.join(dir, 'project.db');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE usage_record (
      kind TEXT, at TEXT, cost_micros INTEGER, cost_cents INTEGER,
      input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
      total_tokens INTEGER, input_per_mtok_cents INTEGER, output_per_mtok_cents INTEGER,
      cache_read_per_mtok_cents INTEGER, multiplier_bp INTEGER, session_id TEXT, turn INTEGER
    );
    CREATE TABLE worker_session (session_id TEXT, ended_at TEXT);
  `);
  const insert = db.prepare(`INSERT INTO usage_record VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 200, 800, 4, 10000, ?, ?)`);
  insert.run('usage', '2026-12-06T01:00:00.000Z', 2_000_000, 2, 100, 50, 900, 1_050, 's1', 1);
  insert.run('usage', '2026-12-06T01:01:00.000Z', 1_000_000, 1, 20, 30, 980, 1_030, 's1', 1);
  insert.run('usage', '2026-12-06T01:02:00.000Z', 1_000_000, 1, 10, 5, 0, 15, 's1', 2);
  db.prepare(`INSERT INTO worker_session VALUES ('s1', NULL)`).run();
  db.close();
  return file;
}

describe('cost report (P2-1)', () => {
  it('aggregates turns and keeps the ledger error at zero', () => {
    const report = buildCostReport(fixtureDb());
    expect(report.totalCostCents).toBe(4);
    expect(report.turnCostCents).toBe(4);
    expect(report.turnCostErrorPct).toBe(0);
    expect(report.turns).toBe(2);
    expect(report.steps).toBe(3);
    expect(report.coldMissTurns).toBe(1);
    expect(report.openSessions).toBe(1);
    expect(report.contextPeak).toBe(1000);
    expect(report.topTurns[0]).toMatchObject({ turn: 1, steps: 2, costCents: 3 });
  });

  it('renders both the cents ledger total and the micros total', () => {
    const text = markdown({
      workers: 8,
      cardsDone: 13,
      wikiPages: 11,
      messages: 670,
      requests: 828,
      turns: 583,
      steps: 2182,
      totalCostCents: 3487.571124,
      ledgerCostCents: 3473,
      ledgerVariancePct: 0.418,
      totalTokens: 866504170,
      cacheReadTokens: 859315712,
      inputTokens: 3688145,
      outputTokens: 3500313,
      cacheCostCents: 1718.63,
      cacheCostPct: 49.3,
      outputCostCents: 1400.13,
      outputCostPct: 40.1,
      inputCostCents: 368.81,
      inputCostPct: 10.6,
      avgStepCents: 1.598,
      avgTurnCents: 5.982,
      avgMessageCents: 5.205,
      cacheP50: 407552,
      cachePeak: 726784,
      contextP50: 409400,
      contextPeak: 727800,
      bigContextStepPct: 34.6,
      bigContextCostPct: 40.4,
      openSessions: 8,
      sessions: 8,
      handoffs: 0,
    });
    expect(text).toContain('¥34.73');
    expect(text).toContain('¥34.88');
  });
});
