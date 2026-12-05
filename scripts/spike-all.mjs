/**
 * spike-all.mjs —— 按顺序跑 P0 的真机验证（V1/V2/V5/V6；V3/V4 就位后自动加入）。
 *
 * 用法: node scripts/spike-all.mjs [v1 v2 ...]
 * 每个 spike 自己拉起并关闭进程；本脚本只负责顺序与汇总。
 */
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, run } from './lib/repo.mjs';

const all = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'p1'];
const requested = process.argv.slice(2).filter((name) => name.startsWith('v'));
const candidates = requested.length > 0 ? requested : all;
const available = candidates.filter((name) => fs.existsSync(path.join(repoRoot, 'spike', name, 'run.mjs')));

if (available.length === 0) {
  process.stderr.write('没有可运行的 spike（spike/<v>/run.mjs）\n');
  process.exit(1);
}

const results = [];
for (const name of available) {
  process.stdout.write(`\n===== ${name} =====\n`);
  const started = Date.now();
  try {
    await run(process.execPath, [path.join(repoRoot, 'spike', name, 'run.mjs')]);
    results.push({ name, ok: true, ms: Date.now() - started });
  } catch {
    results.push({ name, ok: false, ms: Date.now() - started });
  }
}

process.stdout.write('\n===== 汇总 =====\n');
for (const result of results) {
  process.stdout.write(`${result.ok ? '✓' : '✗'} ${result.name} (${Math.round(result.ms / 1000)}s)\n`);
}
const failed = results.filter((result) => !result.ok);
process.exit(failed.length === 0 ? 0 : 1);
