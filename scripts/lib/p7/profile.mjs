/**
 * DSH profile 装配（安装/卸载/开发共用）。
 *
 * 约束（p7 §5 / 验收 6）：
 * - 只动 `<DSH_HOME>/profiles/<profile>`，绝不碰 desktop（安装前后复核四文件哈希）；
 * - 插件用 junction（Windows 免管理员），卸载只 rmdir 链接，绝不递归删到 packages/；
 * - cordis.patch.yml 的 iflow 行幂等：重复安装不叠加；换 `IFLOW_HOME` 时原地更新。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { dshCliCommand, dshHome, findInstallDir, hashDesktopProfile, profileDir } from '../dsh.mjs';
import { runCapture } from '../repo.mjs';

const require = createRequire(import.meta.url);

const PROFILE_FILES = ['package.json', 'cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml'];

/** 日用 / Electron 专用 profile：默认禁止作为安装目标（安装会改动它的 patch）。 */
export const DESKTOP_PROFILE = 'desktop';

/** profile 名是否为 desktop（不区分大小写、忽略首尾空白）。 */
export function isDesktopProfile(profile) {
  return String(profile ?? '').trim().toLowerCase() === DESKTOP_PROFILE;
}

/** 生成 cordis.patch.yml 的 iflow 块；`iflowHome` 为空时不写 service.home（沿用环境变量/默认值）。 */
export function patchBlock(iflowHome) {
  const lines = [
    '# iflow：本地插件入口。由 install.ps1 / scripts/dev.mjs 生成，重复执行不会重复追加。',
    '- insert:',
    '    - id: iflow',
    '      name: "@iflow/plugin"',
    '      config:',
    '        logEntryTrigger: true',
    '        printStartupBanner: true',
  ];
  if (iflowHome && iflowHome.trim().length > 0) {
    lines.push('        service:', `          home: '${path.resolve(iflowHome)}'`);
  }
  return `${lines.join('\n')}\n`;
}

/** 确保 profile 存在：不存在则用 desktop 四文件作模板（不复制 desktop 的 node_modules）。 */
export function ensureProfile({ profile, home = dshHome(), template = 'desktop' }) {
  const target = profileDir(profile, home);
  const packageFile = path.join(target, 'package.json');
  if (fs.existsSync(packageFile)) {
    return { profilePath: target, created: false, template: null };
  }
  const source = profileDir(template, home);
  const missing = PROFILE_FILES.filter((file) => !fs.existsSync(path.join(source, file)));
  if (missing.length > 0) {
    throw new Error(
      `profile "${profile}" 不存在，且 desktop 模板缺少文件（${missing.join(', ')}）：${source}\n` +
        '请先启动一次 DeepSeek Harness 生成 desktop profile，或用 -Profile 指向已有 profile。',
    );
  }
  fs.mkdirSync(target, { recursive: true });
  for (const file of PROFILE_FILES) {
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
  // profile 名字与 desktop 区分开（DSH 用 package.json 的 name 标识 profile）。
  const packageJson = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  packageJson.name = `dsh-profile-${profile}`;
  fs.writeFileSync(packageFile, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8');
  return { profilePath: target, created: true, template: source };
}

export function linkPlugin({ profile, home = dshHome(), pluginDir }) {
  const profilePath = profileDir(profile, home);
  const modulesDir = path.join(profilePath, 'node_modules', '@iflow');
  const linkPath = path.join(modulesDir, 'plugin');
  const target = path.resolve(pluginDir);
  fs.mkdirSync(modulesDir, { recursive: true });
  let existing;
  try {
    existing = fs.lstatSync(linkPath);
  } catch {
    existing = undefined;
  }
  if (existing?.isSymbolicLink()) {
    const current = path.resolve(fs.realpathSync(linkPath));
    if (current === target) return { status: 'unchanged', linkPath, target };
    removePluginLink({ profile, home });
    fs.symlinkSync(target, linkPath, 'junction');
    return { status: 'updated', linkPath, target, previous: current };
  }
  if (existing?.isDirectory()) {
    return { status: 'skipped-directory', linkPath, target, warning: `${linkPath} 是真实目录，未替换（请人工确认）` };
  }
  fs.symlinkSync(target, linkPath, 'junction');
  return { status: 'created', linkPath, target };
}

/** 删除 junction/符号链接：只删链接本身，绝不递归；删除后校验目标仍在。 */
export function removePluginLink({ profile, home = dshHome() }) {
  const linkPath = path.join(profileDir(profile, home), 'node_modules', '@iflow', 'plugin');
  let existing;
  try {
    existing = fs.lstatSync(linkPath);
  } catch {
    return { status: 'absent', linkPath };
  }
  if (!existing.isSymbolicLink()) {
    return { status: 'refused-not-link', linkPath };
  }
  const target = path.resolve(fs.realpathSync(linkPath));
  try {
    fs.unlinkSync(linkPath);
  } catch {
    // Windows 上目录 junction 有时只能 rmdir（语义仍是「删链接」）。
    fs.rmdirSync(linkPath);
  }
  const targetIntact = fs.existsSync(target);
  return { status: 'removed', linkPath, target, targetIntact };
}

/** 定位 cordis.patch.yml 中的 iflow insert 块边界（含紧邻的 iflow 注释）。 */
function findIflowBlock(lines) {
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^-\s*insert\s*:\s*$/u.test(lines[index])) continue;
    let end = index + 1;
    while (end < lines.length && !/^-\s/u.test(lines[end])) end += 1;
    const block = lines.slice(index, end);
    if (block.some((line) => /^\s+-\s+id:\s*iflow\s*$/u.test(line))) {
      let start = index;
      if (start > 0 && /^#\s*iflow/u.test(lines[start - 1].trim())) start -= 1;
      return { start, end, block: lines.slice(start, end) };
    }
    index = end - 1;
  }
  return undefined;
}

/** 幂等写入 iflow 行；`iflowHome` 变化时更新块，不追加第二块。 */
export function ensurePatchEntry({ profile, home = dshHome(), iflowHome }) {
  const patchFile = path.join(profileDir(profile, home), 'cordis.patch.yml');
  const current = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
  const lines = current.split('\n');
  const block = patchBlock(iflowHome).trimEnd();
  const found = findIflowBlock(lines);
  if (found) {
    const normalized = found.block.join('\n').trimEnd();
    if (normalized === block) {
      return { status: 'unchanged', patchFile };
    }
    lines.splice(found.start, found.end - found.start, ...block.split('\n'));
    fs.writeFileSync(patchFile, `${lines.join('\n').replace(/\s*$/u, '')}\n`, 'utf8');
    return { status: 'updated', patchFile };
  }
  const next = `${current.replace(/\s*$/u, '')}\n${block}\n`;
  fs.writeFileSync(patchFile, next, 'utf8');
  return { status: 'added', patchFile };
}

/** 是否已有 iflow 行（不修改文件）。 */
export function hasPatchEntry({ profile, home = dshHome() }) {
  const patchFile = path.join(profileDir(profile, home), 'cordis.patch.yml');
  if (!fs.existsSync(patchFile)) return { exists: false, patchFile };
  const lines = fs.readFileSync(patchFile, 'utf8').split('\n');
  return { exists: findIflowBlock(lines) !== undefined, patchFile };
}

/** 移除 iflow 行（以及紧邻的 iflow 注释），保留其它 patch。 */
export function removePatchEntry({ profile, home = dshHome() }) {
  const patchFile = path.join(profileDir(profile, home), 'cordis.patch.yml');
  if (!fs.existsSync(patchFile)) return { status: 'absent', patchFile };
  const lines = fs.readFileSync(patchFile, 'utf8').split('\n');
  const found = findIflowBlock(lines);
  if (!found) return { status: 'absent', patchFile };
  lines.splice(found.start, found.end - found.start);
  const next = `${lines.join('\n').replace(/\n{3,}/gu, '\n\n').replace(/\s*$/u, '')}\n`;
  fs.writeFileSync(patchFile, next, 'utf8');
  return { status: 'removed', patchFile };
}

/** 复核 `--dump-config` 里确实有 @iflow/plugin。 */
export async function dumpConfigCheck({ profile, home = dshHome(), cwd }) {
  const command = dshCliCommand(['--profile', profile, '--dump-config'], { home, cwd: cwd ?? process.cwd() });
  const result = await runCapture(command.command, command.args, { env: command.env, cwd: command.cwd });
  const output = `${result.stdout}\n${result.stderr}`;
  return {
    ok: result.code === 0 && output.includes('@iflow/plugin'),
    code: result.code,
    hasPlugin: output.includes('@iflow/plugin'),
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/** 运行时可执行文件信息（安装自检用）。 */
export function runtimeCheck() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const sqlite = (() => {
    try {
      // 只做能力探测：能建内存库即可（不依赖任何业务代码）。
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(':memory:');
      db.exec('CREATE TABLE probe (id INTEGER)');
      db.close();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  })();
  return {
    node: process.version,
    nodeOk: major > 22 || (major === 22 && minor >= 5),
    platform: process.platform,
    arch: process.arch,
    sqlite,
    ok: (major > 22 || (major === 22 && minor >= 5)) && sqlite.ok,
  };
}

// ESM 里 require 不可用：用 createRequire 包一层（已移到文件顶部）。

/** 便携包自检：服务/插件/共享库的构建产物都在（仓库内开发时按 workspace 链接检查依赖）。 */
export function portableCheck(root) {
  const required = [
    'packages/shared/dist/index.js',
    'packages/shared/package.json',
    'packages/service/dist/main.js',
    'packages/service/package.json',
    'packages/plugin/dist/index.js',
    'packages/plugin/package.json',
    'packages/plugin/client/client.js',
    'scripts/lib/p7/node.ps1',
    'install.ps1',
  ];
  const missing = required.filter((relative) => !fs.existsSync(path.join(root, ...relative.split('/'))));
  const workspace = fs.existsSync(path.join(root, 'pnpm-workspace.yaml'));
  // 便携包：依赖被平铺复制到根 node_modules；仓库：依赖在各包的 node_modules（pnpm 链接）。
  const nodeModules = workspace
    ? [
        'packages/service/node_modules/@iflow/shared/package.json',
        'packages/plugin/node_modules/@iflow/shared/package.json',
        'packages/shared/node_modules/zod/package.json',
      ]
    : ['node_modules/@iflow/shared/package.json', 'node_modules/zod/package.json'];
  const missingModules = nodeModules.filter((relative) => !fs.existsSync(path.join(root, ...relative.split('/'))));
  return {
    ok: missing.length === 0 && missingModules.length === 0,
    missing,
    missingModules,
    mode: workspace ? 'workspace' : 'portable',
    root,
  };
}

export function dshInstallCheck() {
  try {
    const installDir = findInstallDir();
    return { ok: true, installDir };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function fileSha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export { hashDesktopProfile, dshHome, profileDir };
