/**
 * dev.mjs —— 开发装配：构建 → 链接进 iflow-dev profile → 打印重启步骤。
 *
 * 用法:
 *   node scripts/dev.mjs [--profile iflow-dev] [--home <DSH_HOME>] [--no-build] [--no-link]
 *
 * 设计值：
 * - 只动 `$DSH_HOME/profiles/<profile>`，绝不碰 desktop（每次运行复核四文件哈希）。
 * - 链接与 patch 逻辑复用 `scripts/lib/p7/profile.mjs`（与安装脚本同一套，避免两套行为）。
 * - profile 不存在时用 desktop 四文件作模板创建（P7：干净设备也能一条命令跑起来）。
 */
import path from 'node:path';
import { repoRoot } from './lib/repo.mjs';
import { dshHome, hashDesktopProfile } from './lib/dsh.mjs';
import { buildAll } from './build.mjs';
import { dumpConfigCheck, ensurePatchEntry, ensureProfile, linkPlugin } from './lib/p7/profile.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const profile = option('--profile', 'iflow-dev');
if (profile.trim().toLowerCase() === 'desktop') {
  process.stderr.write(
    '✗ 拒绝在 desktop profile 上做开发装配：desktop 是日用/Electron 专用 profile。\n  请用 --profile iflow-dev（或你自建的其他开发 profile）。\n',
  );
  process.exit(1);
}
const home = path.resolve(option('--home', dshHome()));
const build = !args.includes('--no-build');
const link = !args.includes('--no-link');
const pluginDir = path.join(repoRoot, 'packages', 'plugin');
const failures = [];

function log(message) {
  process.stdout.write(`${message}\n`);
}

async function main() {
  const before = hashDesktopProfile(home);
  log(`\niflow · 开发装配`);
  log(`  DSH_HOME : ${home}`);
  log(`  profile  : ${profile}`);
  log(`  仓库     : ${repoRoot}\n`);

  const ensured = ensureProfile({ profile, home });
  if (ensured.created) log(`✓ 已用 desktop 模板创建 profile: ${ensured.profilePath}`);

  if (build) {
    log('▶ tsc -b + shared bundle');
    await buildAll();
  }

  if (link) {
    const linked = linkPlugin({ profile, home, pluginDir });
    if (linked.status === 'skipped-directory') {
      log(`⚠ ${linked.warning}`);
      failures.push('link');
    } else {
      log(`✓ ${linked.status === 'unchanged' ? '链接已存在' : '已链接'} @iflow/plugin -> ${linked.target}`);
    }
  } else {
    log('· 跳过链接（--no-link）');
  }

  const patch = ensurePatchEntry({ profile, home });
  log(
    patch.status === 'unchanged'
      ? '✓ cordis.patch.yml 已有 iflow 行（幂等）'
      : `✓ cordis.patch.yml ${patch.status === 'added' ? '已追加' : '已更新'} iflow 行`,
  );

  const dump = await dumpConfigCheck({ profile, home, cwd: repoRoot });
  if (!dump.ok) {
    log(`✗ --dump-config 未包含 @iflow/plugin（退出码 ${dump.code}）\n${dump.stderr.trim()}`);
    failures.push('dump-config');
  } else {
    log('✓ --dump-config 已包含 @iflow/plugin');
  }

  const after = hashDesktopProfile(home);
  const desktopChanged = Object.keys(before).filter((key) => before[key] !== after[key]);
  if (desktopChanged.length === 0) log('✓ desktop profile 四个文件哈希未变');
  else {
    log(`✗ desktop profile 被改动: ${desktopChanged.join(', ')}`);
    failures.push('desktop-unchanged');
  }

  log(`\n下一步（重启后才生效；HMR 不监视 profile 之外的源码）:`);
  log(`  node scripts/dsh.mjs --profile ${profile} --port 6110`);
  log('  然后浏览器打开日志里打印的地址；GUI 里输入 /iflow 触发入口。\n');

  if (failures.length > 0) process.exit(1);
}

await main();
