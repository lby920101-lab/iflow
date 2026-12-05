/**
 * iflow security —— 安全清单探针（T7.6 + T7.8）。
 *
 * 用法:
 *   node scripts/security.mjs [--evidence <file>] [--json]
 *
 * 逐条跑：凭据零明文、ext 提权、路径穿越、XSS、依赖审计、多实例共享 $DSH_HOME。
 * 无法在本机验证的（POSIX 600 / 大小写 / install.sh）标 unverified，不冒充通过。
 */
import path from 'node:path';
import { printSecuritySummary, runSecurityAudit } from './lib/p7/security.mjs';
import { parseArgs, repoRoot } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['evidence'],
  flags: ['json'],
});
const evidenceFile = path.resolve(options.evidence ?? path.join(repoRoot, 'doc', 'p7', 'evidence', 'security.json'));

try {
  const evidence = await runSecurityAudit({ evidenceFile });
  if (flags.has('json')) process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  else {
    printSecuritySummary(evidence);
    process.stdout.write(`  证据: ${evidenceFile}\n`);
  }
  process.exit(evidence.ok ? 0 : 1);
} catch (error) {
  process.stderr.write(`✗ 安全探针失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
}
