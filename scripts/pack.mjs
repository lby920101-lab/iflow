/**
 * iflow pack —— 生成便携包（T7.3）。
 *
 * 用法:
 *   node scripts/pack.mjs [--out <dir>] [--no-build] [--no-smoke] [--json]
 *
 * 产物：dist-portable/iflow-<version>/（含 install.ps1、uninstall.ps1、服务、插件、SPA、依赖、文档、文件清单）。
 * 打包后默认做一次「在便携目录里拉起服务」的冒烟测试。
 */
import path from 'node:path';
import { packPortable, packSummary, smokeTestPortable } from './lib/p7/pack.mjs';
import { buildAll } from './build.mjs';
import { repoRoot } from './lib/repo.mjs';
import { parseArgs, printTable } from './lib/p7/util.mjs';

const { options, flags } = parseArgs(process.argv.slice(2), {
  valueOptions: ['out'],
  flags: ['no-build', 'no-smoke', 'json'],
});

try {
  if (!flags.has('no-build')) {
    process.stdout.write('▶ 构建（tsc -b + shared bundle）\n');
    await buildAll();
  }
  const pack = await packPortable({ root: repoRoot, ...(options.out ? { outDir: path.resolve(options.out) } : {}) });
  const summary = packSummary(pack);
  const portable = pack.check;
  const smoke = flags.has('no-smoke') ? undefined : await smokeTestPortable(pack.target);
  const ok = portable.ok && (smoke === undefined || smoke.ok);
  const evidence = { ...summary, portable, smoke, ok };
  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    process.stdout.write(`\n✓ 便携包: ${summary.target}\n`);
    printTable(
      [
        ['版本', summary.version],
        ['文件数', `${summary.files} 个 / ${summary.human}`],
        ['构建耗时', `${(summary.buildMs / 1000).toFixed(1)}s`],
        ['清单完整性', portable.ok ? '通过（缺文件 0）' : `缺失: ${[...portable.missing, ...portable.missingModules].join(', ')}`],
        ['冒烟测试', smoke === undefined ? '跳过' : smoke.ok ? `服务可启动（v${smoke.version}, schema v${smoke.schemaVersion}）` : '失败'],
      ],
      ['项', '值'],
    );
    process.stdout.write('\n体积分布:\n');
    printTable(summary.byTopLevel.map((item) => [item.name, item.human]), ['目录', '大小']);
    process.stdout.write('\n下一步：把整个目录拷到目标机（可含空格路径），运行 .\\install.ps1\n');
  }
  // 用 exitCode 而非 process.exit：此时仍连着冒烟测试刚关掉的端口，硬退出会触发 libuv 断言。
  process.exitCode = ok ? 0 : 1;
} catch (error) {
  process.stderr.write(`✗ 打包失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
}
