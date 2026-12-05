/**
 * iflow upgrade —— 数据面升级（T7.4 / 验收 5）。
 *
 * 用法:
 *   node scripts/upgrade.mjs [--home <IFLOW_HOME>] [--backup-dir <dir>] [--dry-run] [--json]
 *   node scripts/upgrade.mjs --drill [--evidence <file>]
 *
 * 行为:
 * - 升级前强制备份（不可跳过），失败自动用该备份回滚；
 * - 支持窗口 v7 → 当前；低于 v7 或高于当前版本一律拒绝；
 * - `--drill` 跑 v7/v10/v13 升级 + 失败回滚 + 修复重试（自检用）。
 */
import path from 'node:path';
import { printUpgradeSummary, runUpgradeDrill } from './lib/p7/drill-upgrade.mjs';
import { upgradeHome } from './lib/p7/upgrade.mjs';
import { parseArgs, printTable, repoRoot, resolveHome, writeJson } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['home', 'backup-dir', 'evidence', 'report'],
  flags: ['drill', 'dry-run', 'json'],
});

function fail(message) {
  process.stderr.write(`✗ ${message}\n`);
  process.exit(1);
}

if (flags.has('drill')) {
  const evidenceFile = path.resolve(options.evidence ?? path.join(repoRoot, 'doc', 'p7', 'evidence', 'upgrade.json'));
  try {
    const evidence = await runUpgradeDrill({ evidenceFile });
    printUpgradeSummary(evidence);
    process.stdout.write(`  证据: ${evidenceFile}\n`);
    if (!evidence.ok) process.exit(1);
  } catch (error) {
    fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
} else {
  const home = resolveHome(options.home);
  try {
    const report = await upgradeHome({
      home,
      ...(options['backup-dir'] ? { backupDir: path.resolve(options['backup-dir']) } : {}),
      ...(flags.has('dry-run') ? { dryRun: true } : {}),
    });
    if (options.report) writeJson(path.resolve(options.report), report);
    if (flags.has('json')) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (report.dryRun) {
      process.stdout.write('· 演练模式（未备份、未改库）:\n');
      printTable(
        (report.plan ?? []).map((item) => [item.kind, item.slug ?? '-', `v${item.from}`, `v${item.to}`]),
        ['类型', '项目', '当前', '目标'],
      );
    } else if (report.needsUpgrade === false) {
      process.stdout.write(`✓ 已是当前版本（控制面 v${report.latest.control} / 数据面 v${report.latest.project}），无需升级\n`);
    } else if (report.ok) {
      process.stdout.write(`✓ 升级完成，升级前备份: ${report.backupDir}\n`);
      printTable(
        report.dbs.map((database) => [
          database.kind === 'control' ? 'control' : database.slug,
          `v${database.from}`,
          `v${database.to}`,
          database.integrity ? '完整' : '异常',
          database.tablesPreserved ? '行数一致' : '行数不符',
        ]),
        ['库', '从', '到', '完整性', '数据'],
      );
    } else {
      process.stderr.write(`✗ 升级失败: ${report.error}\n`);
      if (report.rollback) {
        process.stderr.write(
          `  自动回滚: ${report.rollback.ok ? '成功' : '失败'}${
            report.rollback.movedAside ? `（旧目录: ${report.rollback.movedAside}）` : ''
          }\n`,
        );
        if (report.rollback.error) process.stderr.write(`  ${report.rollback.error}\n`);
      }
      process.exit(1);
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
