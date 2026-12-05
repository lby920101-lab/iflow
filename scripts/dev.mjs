/**
 * dev.mjs —— P0 开发装配：构建 → 链接进 iflow-dev profile → 打印重启步骤。
 *
 * 用法:
 *   node scripts/dev.mjs [--profile iflow-dev] [--home <DSH_HOME>] [--no-build] [--no-link]
 *
 * 设计值：
 * - 只动 `$DSH_HOME/profiles/<profile>`，绝不碰 desktop（V1.4 收尾会复核哈希）。
 * - 链接用 junction（Windows 不需要管理员），插件按包名 `@iflow/plugin` 被 patch 引用。
 * - 每次运行都重新计算 desktop 四个文件的哈希，便于「开工前/收工后」对照。
 */
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './lib/repo.mjs';
import { dshCliCommand, dshHome, hashDesktopProfile, profileDir } from './lib/dsh.mjs';
import { run, runCapture, localBin } from './lib/repo.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const profile = option('--profile', 'iflow-dev');
const home = path.resolve(option('--home', dshHome()));
const build = !args.includes('--no-build');
const link = !args.includes('--no-link');

const pluginDir = path.join(repoRoot, 'packages', 'plugin');
const profilePath = profileDir(profile, home);
const patchFile = path.join(profilePath, 'cordis.patch.yml');
const failures = [];

function log(message) {
  process.stdout.write(`${message}\n`);
}

function ensureProfile() {
  if (!fs.existsSync(path.join(profilePath, 'package.json'))) {
    throw new Error(`profile 不存在或未初始化: ${profilePath}（先创建 dsh profile，或把 --profile 指向已有开发 profile）`);
  }
}

function linkPlugin() {
  const modulesDir = path.join(profilePath, 'node_modules', '@iflow');
  const linkPath = path.join(modulesDir, 'plugin');
  fs.mkdirSync(modulesDir, { recursive: true });
  let existing = undefined;
  try {
    existing = fs.lstatSync(linkPath);
  } catch {
    existing = undefined;
  }
  if (existing?.isSymbolicLink() || existing?.isDirectory()) {
    if (existing.isSymbolicLink()) fs.unlinkSync(linkPath);
    else {
      log(`⚠ 跳过链接：${linkPath} 是真实目录（不是 junction），请人工确认后删除`);
      failures.push('link');
      return;
    }
  }
  fs.symlinkSync(pluginDir, linkPath, 'junction');
  log(`✓ 链接 @iflow/plugin -> ${pluginDir}`);
}

const PATCH_BLOCK = `
# iflow（P0 起）：本地插件入口。由 scripts/dev.mjs 生成，重复运行不会重复追加。
- insert:
    - id: iflow
      name: "@iflow/plugin"
      config:
        logEntryTrigger: true
        printStartupBanner: true
`;

function ensurePatchEntry() {
  const current = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
  if (/^\s*-\s+id:\s*iflow\s*$/mu.test(current)) {
    log('✓ cordis.patch.yml 已有 iflow 行');
    return;
  }
  const next = `${current.replace(/\s*$/u, '')}\n${PATCH_BLOCK}`;
  fs.writeFileSync(patchFile, next);
  log(`✓ 已追加 iflow 行到 ${patchFile}`);
}

async function dumpConfigCheck() {
  const command = dshCliCommand(['--profile', profile, '--dump-config'], { home, cwd: repoRoot });
  const result = await runCapture(command.command, command.args, { env: command.env, cwd: command.cwd });
  if (result.code !== 0) {
    log(`✗ --dump-config 失败（退出码 ${result.code}）\n${result.stderr.trim()}`);
    failures.push('dump-config');
    return;
  }
  if (!result.stdout.includes('@iflow/plugin')) {
    log('✗ --dump-config 输出里没有 @iflow/plugin');
    failures.push('dump-config');
    return;
  }
  log('✓ --dump-config 已包含 @iflow/plugin');
}

async function main() {
  const before = hashDesktopProfile(home);
  log(`\niflow P0 · 开发装配`);
  log(`  DSH_HOME : ${home}`);
  log(`  profile  : ${profile}`);
  log(`  仓库     : ${repoRoot}\n`);

  ensureProfile();
  if (build) {
    log('▶ tsc -b');
    await run(process.execPath, [localBin('tsc'), '-b', '--pretty', 'false']);
    log('✓ 构建完成');
  }
  if (link) linkPlugin();
  else log('· 跳过链接（--no-link）');
  ensurePatchEntry();
  await dumpConfigCheck();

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
