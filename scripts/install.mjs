/**
 * iflow install —— 便携安装（T7.3）。
 *
 * 用法:
 *   node scripts/install.mjs [--profile iflow-dev] [--dsh-home <DSH_HOME>] [--iflow-home <IFLOW_HOME>]
 *                            [--dry-run] [--json]
 *   node scripts/install.mjs --drill [--evidence <file>]   # 安装/卸载/数据保留全流程演练（自检）
 *
 * 幂等：重复执行不叠加 cordis.patch.yml；只动 `<DSH_HOME>/profiles/<profile>`；
 * 卸载默认保留 IFLOW_HOME（见 uninstall.mjs）。
 */
import path from 'node:path';
import { installPortable, launchSteps } from './lib/p7/install.mjs';
import { printPortableSummary, runPortableDrill } from './lib/p7/drill-portable.mjs';
import { parseArgs, printTable, repoRoot } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['profile', 'dsh-home', 'iflow-home', 'root', 'evidence'],
  flags: ['dry-run', 'json', 'drill', 'allow-desktop'],
});

if (flags.has('drill')) {
  const evidenceFile = path.resolve(options.evidence ?? path.join(repoRoot, 'doc', 'p7', 'evidence', 'portable-install.json'));
  try {
    const evidence = await runPortableDrill({ evidenceFile });
    printPortableSummary(evidence);
    process.stdout.write(`  证据: ${evidenceFile}\n`);
    process.exit(evidence.ok ? 0 : 1);
  } catch (error) {
    process.stderr.write(`✗ 便携演练失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exit(1);
  }
}

try {
  const result = await installPortable({
    root: options.root ? path.resolve(options.root) : repoRoot,
    profile: options.profile ?? 'iflow-dev',
    ...(options['dsh-home'] ? { dshHome: path.resolve(options['dsh-home']) } : {}),
    ...(options['iflow-home'] ? { iflowHome: path.resolve(options['iflow-home']) } : {}),
    dryRun: flags.has('dry-run'),
    allowDesktop: flags.has('allow-desktop'),
  });
  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    printTable(
      result.checks.map((item) => [item.ok ? '✓' : '✗', item.name, shortDetail(item)]),
      ['', '检查项', '数据'],
    );
    process.stdout.write(`\n${result.ok ? '✅' : '❌'} 安装${result.dryRun ? '预演' : ''}${result.ok ? '通过' : '失败'}\n`);
    if (result.ok && !result.dryRun) {
      process.stdout.write(`\n下一步：\n${launchSteps({ profile: result.profile, iflowHome: result.iflowHome ?? undefined }).map((line) => `  ${line}`).join('\n')}\n`);
    }
    if (result.error) process.stderr.write(`  ${result.error}\n`);
  }
  process.exit(result.ok ? 0 : 1);
} catch (error) {
  process.stderr.write(`✗ 安装失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
}

function shortDetail(item) {
  const clone = { ...item };
  delete clone.name;
  delete clone.ok;
  delete clone.stderr;
  const text = JSON.stringify(clone);
  return text.length > 110 ? `${text.slice(0, 107)}...` : text;
}
