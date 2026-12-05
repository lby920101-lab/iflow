/**
 * iflow backup —— 在线一致快照（T7.4）。
 *
 * 用法:
 *   node scripts/backup.mjs [--home <IFLOW_HOME>] [--out <dir>] [--label <text>] [--no-files] [--json]
 *   node scripts/backup.mjs --verify <backupDir>
 *   node scripts/backup.mjs --drill [--evidence <file>] [--keep]
 *
 * 默认备份到 `<IFLOW_HOME 同级>/<home>-backups/<时间戳>-<label>/`；
 * `--drill` 是自检演练（起服务造数据 → 在线备份 → 恢复到新 home → 校验），不用于日常备份。
 */
import path from 'node:path';
import { createBackup, verifyBackup } from './lib/p7/backup.mjs';
import { printDrillSummary, runBackupDrill } from './lib/p7/drill-backup.mjs';
import { printTable, parseArgs, resolveHome } from './lib/p7/util.mjs';
import { repoRoot } from './lib/p7/util.mjs';

const args = process.argv.slice(2);
const { options, flags } = parseArgs(args, {
  valueOptions: ['home', 'out', 'label', 'verify', 'evidence'],
  flags: ['drill', 'no-files', 'json', 'keep'],
});

function fail(message) {
  process.stderr.write(`✗ ${message}\n`);
  process.exit(1);
}

if (flags.has('drill')) {
  const evidenceFile = path.resolve(options.evidence ?? path.join(repoRoot, 'doc', 'p7', 'evidence', 'backup-restore.json'));
  try {
    const evidence = await runBackupDrill({ evidenceFile, keep: flags.has('keep') });
    printDrillSummary(evidence);
    process.stdout.write(`  证据: ${evidenceFile}\n`);
    if (!evidence.ok) process.exit(1);
  } catch (error) {
    fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
} else if (options.verify) {
  try {
    const result = verifyBackup(path.resolve(options.verify));
    if (flags.has('json')) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`${result.ok ? '✓' : '✗'} 备份校验 ${result.ok ? '通过' : '失败'}: ${options.verify}\n`);
      if (result.problems.length > 0) {
        printTable(result.problems.map((problem) => [problem]), ['问题']);
      }
      process.stdout.write(`  项目 ${result.manifest.totals?.projects ?? 0} 个，文件 ${result.manifest.totals?.fileCount ?? 0} 个\n`);
    }
    if (!result.ok) process.exit(1);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
} else {
  const home = resolveHome(options.home);
  try {
    const { outDir, manifest } = await createBackup({
      home,
      ...(options.out ? { outDir: path.resolve(options.out) } : {}),
      ...(options.label ? { label: options.label } : {}),
      includeFiles: !flags.has('no-files'),
    });
    if (flags.has('json')) {
      process.stdout.write(`${JSON.stringify({ outDir, manifest }, null, 2)}\n`);
    } else {
      process.stdout.write(`✓ 备份完成: ${outDir}\n`);
      printTable(
        [
          ['数据目录', home],
          ['服务运行中', manifest.serviceRunning ? '是（VACUUM INTO 在线快照）' : '否'],
          ['项目数', String(manifest.totals.projects)],
          ['数据库体积', `${(manifest.totals.dbBytes / 1024 / 1024).toFixed(2)} MiB`],
          ['文件数', String(manifest.totals.fileCount)],
          ['控制面 schema', `v${manifest.control.schemaVersion}`],
          ['完成后校验', 'integrity_check / 行数 / sha256 已通过'],
        ],
        ['项', '值'],
      );
      process.stdout.write('  恢复：node scripts/restore.mjs --from <备份目录> --home <目标 IFLOW_HOME>\n');
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
