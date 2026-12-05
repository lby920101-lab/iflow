/**
 * iflow restore —— 从备份恢复（T7.4）。
 *
 * 用法:
 *   node scripts/restore.mjs --from <备份目录> --home <目标 IFLOW_HOME> [--force] [--keep-paths] [--dry-run] [--json]
 *
 * 语义:
 * - 默认把项目 root_path 重写到目标 home（便携迁移）；同一台机器原地恢复用 `--keep-paths`；
 * - 目标 home 已有数据时必须 `--force`，旧目录改名保留（`<home>.pre-restore-<时间戳>`），不删除；
 * - 目标有服务在跑时拒绝（`--allow-running` 仅供排障，可能读到半恢复状态）。
 */
import path from 'node:path';
import { restoreBackup, verifyBackup } from './lib/p7/backup.mjs';
import { parseArgs, printTable, resolveHome, writeJson } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['from', 'home', 'report'],
  flags: ['force', 'keep-paths', 'dry-run', 'json', 'allow-running'],
});

function fail(message) {
  process.stderr.write(`✗ ${message}\n`);
  process.exit(1);
}

if (!options.from) fail('缺少 --from <备份目录>');
const from = path.resolve(options.from);
const home = resolveHome(options.home);

try {
  const verification = verifyBackup(from);
  if (!verification.ok) fail(`备份校验失败:\n- ${verification.problems.join('\n- ')}`);
  const report = await restoreBackup({
    from,
    home,
    ...(flags.has('force') ? { force: true } : {}),
    ...(flags.has('keep-paths') ? { keepPaths: true } : {}),
    ...(flags.has('dry-run') ? { dryRun: true } : {}),
    ...(flags.has('allow-running') ? { allowRunning: true } : {}),
  });
  if (options.report) writeJson(path.resolve(options.report), report);
  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (report.dryRun) {
    process.stdout.write('· 演练模式（未写任何文件）:\n');
    printTable(
      report.plan.projects.map((project) => [project.slug, project.targetRoot, `v${project.schemaVersion}`]),
      ['项目', '目标目录', 'schema'],
    );
    process.stdout.write(`  目标非空时需 --force（旧目录会改名为 <home>.pre-restore-<时间戳>）\n`);
  } else {
    process.stdout.write(`✓ 恢复完成: ${from} → ${home}\n`);
    printTable(
      report.projects.map((project) => [
        project.slug,
        `v${project.schemaVersion}`,
        project.tablesMatch ? '行数一致' : '行数不符',
        String(project.tokenRows),
        String(project.budgetRows),
        String(project.filesRestored),
      ]),
      ['项目', 'schema', '校验', 'token 行', '预算行', '文件'],
    );
    if (report.movedAside) process.stdout.write(`  旧目录已保留: ${report.movedAside}\n`);
    for (const warning of report.warnings) process.stdout.write(`  ⚠ ${warning}\n`);
    process.stdout.write('\n下一步：启动 DSH（或 /iflow）让服务打开恢复后的数据；随后在 UI 检查消息与预算。\n');
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (error?.restoreReport) {
    process.stderr.write(`${JSON.stringify(error.restoreReport, null, 2)}\n`);
  }
  fail(message);
}
