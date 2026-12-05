/**
 * iflow soak —— 长稳重载（T7.7）。
 *
 * 用法:
 *   node scripts/soak.mjs [--minutes 60] [--home <dir>] [--evidence <file>] [--json]
 *
 * 说明：72h 不可行（单机日常使用会打断），P7 用 1–2h 重载 + 指标报告替代；
 * 完成记录必须写明「未跑满 72h」。
 */
import path from 'node:path';
import { printSoakSummary, runSoak } from './lib/p7/soak.mjs';
import { parseArgs, repoRoot } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['minutes', 'home', 'evidence'],
  flags: ['json'],
});
const minutes = options.minutes ? Number(options.minutes) : 60;
if (!Number.isFinite(minutes) || minutes <= 0) {
  process.stderr.write('✗ --minutes 必须是正数\n');
  process.exit(1);
}
const evidenceFile = path.resolve(options.evidence ?? path.join(repoRoot, 'doc', 'p7', 'evidence', 'soak.json'));

try {
  const evidence = await runSoak({
    minutes,
    evidenceFile,
    ...(options.home ? { home: path.resolve(options.home) } : {}),
  });
  if (flags.has('json')) process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  else {
    printSoakSummary(evidence);
    process.stdout.write(`  证据: ${evidenceFile}\n`);
  }
  process.exit(evidence.ok ? 0 : 1);
} catch (error) {
  process.stderr.write(`✗ 长稳执行失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
}
