/**
 * iflow bench —— 性能基线（T7.2）。
 *
 * 用法:
 *   node scripts/bench.mjs [--evidence <file>] [--json]
 *
 * 对照 overall.md §7.3：并发 8 / 10k 消息分页与检索 P95 / 事件流 1k/min / 冷启动 800ms / 内存 150MB。
 * 不达标的指标原样输出，优化项记入 docs/performance-baseline.md，不调低目标。
 */
import path from 'node:path';
import { printBenchSummary, runBench } from './lib/p7/bench.mjs';
import { parseArgs, repoRoot } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['evidence'],
  flags: ['json'],
});
const evidenceFile = path.resolve(options.evidence ?? path.join(repoRoot, 'doc', 'p7', 'evidence', 'bench.json'));

try {
  const evidence = await runBench({ evidenceFile });
  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    printBenchSummary(evidence);
    process.stdout.write(`  证据: ${evidenceFile}\n`);
  }
  process.exit(evidence.ok ? 0 : 1);
} catch (error) {
  process.stderr.write(`✗ 性能基线执行失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
}
