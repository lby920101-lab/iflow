/**
 * iflow chaos —— 混沌矩阵（T7.1）。
 *
 * 用法:
 *   node scripts/chaos.mjs [--case power-loss,kill-host] [--evidence <file>] [--json]
 *
 * 每项记录注入方式 / 预期 / 恢复步骤 / 数据校验；做不到真机注入的明确标「模拟」。
 */
import path from 'node:path';
import { printChaosSummary, runChaosMatrix } from './lib/p7/chaos.mjs';
import { parseArgs, repoRoot } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['case', 'evidence'],
  flags: ['json'],
});
const only = options.case ? options.case.split(',').map((item) => item.trim()).filter(Boolean) : [];
const evidenceFile = path.resolve(options.evidence ?? path.join(repoRoot, 'doc', 'p7', 'evidence', 'chaos.json'));

try {
  const evidence = await runChaosMatrix({ only, evidenceFile });
  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    printChaosSummary(evidence);
    process.stdout.write(`  证据: ${evidenceFile}\n`);
  }
  process.exit(evidence.ok ? 0 : 1);
} catch (error) {
  process.stderr.write(`✗ 混沌矩阵执行失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
}
