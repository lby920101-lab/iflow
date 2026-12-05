/**
 * iflow uninstall —— 卸载（验收 6）。
 *
 * 用法:
 *   node scripts/uninstall.mjs [--profile iflow-dev] [--dsh-home <DSH_HOME>] [--iflow-home <IFLOW_HOME>]
 *                              [--purge --yes] [--dry-run] [--json]
 *
 * 默认只移除 profile 注册（cordis.patch.yml 的 iflow 行）与插件链接，IFLOW_HOME 数据保留；
 * `--purge --yes` 才删除数据目录。删链接用 rmdir 语义，绝不递归删到 packages/。
 */
import path from 'node:path';
import { uninstallPortable } from './lib/p7/install.mjs';
import { parseArgs, printTable } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['profile', 'dsh-home', 'iflow-home'],
  flags: ['purge', 'yes', 'dry-run', 'json', 'allow-desktop'],
});

try {
  const result = await uninstallPortable({
    profile: options.profile ?? 'iflow-dev',
    ...(options['dsh-home'] ? { dshHome: path.resolve(options['dsh-home']) } : {}),
    ...(options['iflow-home'] ? { iflowHome: path.resolve(options['iflow-home']) } : {}),
    purge: flags.has('purge'),
    yes: flags.has('yes'),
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
    process.stdout.write(`\n${result.ok ? '✅' : '❌'} 卸载${result.dryRun ? '预演' : ''}${result.ok ? '完成' : '失败'}\n`);
    process.stdout.write(
      result.purge
        ? `  数据目录：${result.dataHome}（${result.ok ? '已按 -Purge 处理' : '未删除'}）\n`
        : `  数据目录保留：${result.dataHome}\n  需要删除时显式：node scripts/uninstall.mjs --purge --yes\n`,
    );
  }
  process.exit(result.ok ? 0 : 1);
} catch (error) {
  process.stderr.write(`✗ 卸载失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
}

function shortDetail(item) {
  const clone = { ...item };
  delete clone.name;
  delete clone.ok;
  const text = JSON.stringify(clone);
  return text.length > 110 ? `${text.slice(0, 107)}...` : text;
}
