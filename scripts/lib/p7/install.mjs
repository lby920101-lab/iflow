/**
 * 便携安装（T7.3 / 验收 3、6）。
 *
 * 幂等：重复执行不叠加 cordis.patch.yml 行、不重复建 junction；
 * 只动 profile 目录，desktop 四文件哈希前后一致；
 * profile 不存在时用 desktop 四文件作模板（干净设备没有 profile 也能装）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, writeJson } from './util.mjs';
import {
  dshHome,
  dumpConfigCheck,
  dshInstallCheck,
  ensurePatchEntry,
  ensureProfile,
  hashDesktopProfile,
  hasPatchEntry,
  isDesktopProfile,
  linkPlugin,
  patchBlock,
  portableCheck,
  profileDir,
  removePatchEntry,
  removePluginLink,
  runtimeCheck,
  fileSha256,
} from './profile.mjs';
import { runningService } from './backup.mjs';

const INSTALL_MANIFEST = 'iflow-install.json';
const FORMAT_VERSION = 1;

/** 安装自检 + 装配（不做业务写入）。 */
export async function installPortable(options = {}) {
  const root = path.resolve(options.root ?? repoRoot);
  const profile = options.profile ?? 'iflow-dev';
  const home = path.resolve(options.dshHome ?? dshHome());
  const iflowHome = options.iflowHome ? path.resolve(options.iflowHome) : undefined;
  const dryRun = options.dryRun === true;
  const result = {
    format: 'iflow-install-result',
    formatVersion: FORMAT_VERSION,
    at: new Date().toISOString(),
    root,
    profile,
    dshHome: home,
    iflowHome: iflowHome ?? null,
    dryRun,
    checks: [],
    steps: [],
    ok: false,
  };
  const check = (name, ok, detail = {}) => {
    result.checks.push({ name, ok, ...detail });
    return ok;
  };

  // 0) desktop 守卫：默认拒绝，避免“改了它再被自己的哈希检查判失败”。
  const desktopTarget = isDesktopProfile(profile);
  result.desktopTarget = desktopTarget;
  if (desktopTarget && options.allowDesktop !== true) {
    check('目标 profile 不是 desktop（默认拒绝）', false, {
      profile,
      hint: 'desktop 是日用/Electron 专用 profile，安装会改动它的 cordis.patch.yml。请改用 -Profile iflow-dev 另开实例；确实要装进 desktop 时显式加 --allow-desktop。',
    });
    result.error = '拒绝安装到 desktop：请用 -Profile iflow-dev 另开实例，或显式加 --allow-desktop';
    return result;
  }
  if (desktopTarget) {
    result.warnings = ['--allow-desktop：本次会改动 desktop 的 cordis.patch.yml，建议先备份该文件'];
  }

  // 1) 运行时与包完整性
  const runtime = runtimeCheck();
  check('Node 运行时 >= 22.5', runtime.nodeOk, { node: runtime.node, platform: runtime.platform, arch: runtime.arch });
  check('node:sqlite 可用', runtime.sqlite.ok, runtime.sqlite.ok ? {} : { error: runtime.sqlite.error });
  const portable = portableCheck(root);
  check('便携包构建产物完整', portable.ok, { missing: portable.missing, missingModules: portable.missingModules });
  const dsh = dshInstallCheck();
  check('找到 DeepSeek Harness 安装', dsh.ok, dsh.ok ? { installDir: dsh.installDir } : { error: dsh.error });
  if (!result.checks.every((item) => item.ok)) {
    result.error = '安装前自检失败';
    return result;
  }

  // 2) desktop 哈希（安装过程中不得变化）
  const desktopBefore = hashDesktopProfile(home);
  result.desktopBefore = desktopBefore;

  // 预演：只算计划，不写任何文件。
  if (dryRun) {
    const profileFile = path.join(profileDir(profile, home), 'package.json');
    const desktopTemplate = path.join(profileDir('desktop', home), 'package.json');
    const linkPath = path.join(profileDir(profile, home), 'node_modules', '@iflow', 'plugin');
    const patchInfo = hasPatchEntry({ profile, home });
    result.plan = {
      profileExists: fs.existsSync(profileFile),
      willCreateProfile: !fs.existsSync(profileFile),
      templateAvailable: fs.existsSync(desktopTemplate),
      profilePath: profileDir(profile, home),
      linkPath,
      linkExists: fs.existsSync(linkPath),
      patchExists: patchInfo.exists,
      iflowHome: iflowHome ?? null,
      pluginDir: path.join(root, 'packages', 'plugin'),
    };
    check('预演：profile 可创建或已存在', result.plan.profileExists || result.plan.templateAvailable, {
      profileExists: result.plan.profileExists,
      templateAvailable: result.plan.templateAvailable,
    });
    result.ok = result.checks.every((item) => item.ok);
    return result;
  }

  // 3) profile
  let ensured;
  try {
    ensured = ensureProfile({ profile, home });
  } catch (error) {
    check('profile 可创建（desktop 模板可用）', false, {
      error: error instanceof Error ? error.message : String(error),
    });
    result.error = error instanceof Error ? error.message : String(error);
    return result;
  }
  check('profile 存在（缺失时用 desktop 四文件创建）', true, {
    profilePath: ensured.profilePath,
    created: ensured.created,
    template: ensured.template,
  });
  result.steps.push({ step: 'profile', ...ensured });

  // 4) junction
  const pluginDir = path.join(root, 'packages', 'plugin');
  const linked = linkPlugin({ profile, home, pluginDir });
  check('插件 junction 就绪', linked.status !== 'skipped-directory', { status: linked.status, linkPath: linked.linkPath });
  result.steps.push({ step: 'link', ...linked });

  // 5) patch 行（幂等）
  const patch = ensurePatchEntry({ profile, home, iflowHome });
  check('cordis.patch.yml 已注册 iflow（幂等）', true, { status: patch.status, patchFile: patch.patchFile });
  result.steps.push({ step: 'patch', ...patch });

  // 6) --dump-config 复核
  const dump = await dumpConfigCheck({ profile, home, cwd: root });
  check('--dump-config 输出包含 @iflow/plugin', dump.ok, {
    code: dump.code,
    hasPlugin: dump.hasPlugin,
    ...(dump.ok ? {} : { stderr: dump.stderr.slice(0, 600) }),
  });
  result.steps.push({ step: 'dump-config', ok: dump.ok, code: dump.code });

  // 7) desktop 未被改动（--allow-desktop 时只允许 cordis.patch.yml 变化）
  const desktopAfter = hashDesktopProfile(home);
  const changed = Object.keys(desktopBefore).filter((key) => desktopBefore[key] !== desktopAfter[key]);
  if (desktopTarget) {
    const unexpected = changed.filter((key) => key !== 'cordis.patch.yml');
    check('desktop 仅 cordis.patch.yml 变化（--allow-desktop）', unexpected.length === 0, { changed, unexpected });
  } else {
    check('desktop profile 四文件哈希未变', changed.length === 0, { changed });
  }
  result.desktopAfter = desktopAfter;

  // 8) 安装清单（卸载用；dry-run 不落盘）
  const manifest = {
    format: 'iflow-install',
    formatVersion: FORMAT_VERSION,
    installedAt: new Date().toISOString(),
    portableRoot: root,
    profile,
    dshHome: home,
    iflowHome: iflowHome ?? null,
    profilePath: ensured.profilePath,
    patchFile: patch.patchFile,
    linkPath: linked.linkPath,
    pluginEntry: path.join(root, 'packages', 'plugin', 'dist', 'index.js'),
    serviceEntry: path.join(root, 'packages', 'service', 'dist', 'main.js'),
    node: process.version,
    dshInstallDir: dsh.installDir,
  };
  result.manifest = manifest;
  check(
    'IFLOW_HOME 不在便携包内（建议）',
    iflowHome === undefined || !iflowHome.startsWith(root),
    iflowHome === undefined ? { note: '未指定 -IflowHome，使用环境变量或 ~/.iflow' } : { iflowHome, root },
  );

  if (!dryRun) {
    writeJson(path.join(ensured.profilePath, INSTALL_MANIFEST), manifest);
    result.steps.push({ step: 'manifest', file: path.join(ensured.profilePath, INSTALL_MANIFEST) });
  }

  result.ok = result.checks.every((item) => item.ok);
  return result;
}

/** 卸载：默认只移除注册与链接，保留 IFLOW_HOME；`purge` 才删数据。 */
export async function uninstallPortable(options = {}) {
  const profile = options.profile ?? 'iflow-dev';
  const home = path.resolve(options.dshHome ?? dshHome());
  const dryRun = options.dryRun === true;
  const purge = options.purge === true;
  const result = {
    format: 'iflow-uninstall-result',
    formatVersion: FORMAT_VERSION,
    at: new Date().toISOString(),
    profile,
    dshHome: home,
    dryRun,
    purge,
    checks: [],
    steps: [],
    ok: false,
  };
  const check = (name, ok, detail = {}) => {
    result.checks.push({ name, ok, ...detail });
    return ok;
  };

  const profilePath = profileDir(profile, home);
  const manifestFile = path.join(profilePath, INSTALL_MANIFEST);
  const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null;
  const iflowHome = options.iflowHome ? path.resolve(options.iflowHome) : (manifest?.iflowHome ?? undefined);
  result.iflowHome = iflowHome ?? null;
  const dataHome = iflowHome ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.iflow');
  result.dataHome = dataHome;

  // 0) desktop 守卫（与安装对称）：卸载同样会改它的 patch，默认拒绝。
  const desktopTarget = isDesktopProfile(profile);
  result.desktopTarget = desktopTarget;
  if (desktopTarget && options.allowDesktop !== true) {
    check('目标 profile 不是 desktop（默认拒绝）', false, {
      profile,
      hint: 'desktop 是日用/Electron 专用 profile。请改用 -Profile iflow-dev；确实要从 desktop 卸载时显式加 --allow-desktop。',
    });
    result.error = '拒绝从 desktop 卸载：请用 -Profile iflow-dev，或显式加 --allow-desktop';
    return result;
  }

  const desktopBefore = hashDesktopProfile(home);

  // 1) 服务在跑时拒绝（避免删到正在写的库）。
  const running = iflowHome ? await runningService(iflowHome) : undefined;
  check('目标 IFLOW_HOME 未在运行', running === undefined, running ? { pid: running.pid } : {});
  if (running !== undefined) {
    // 有服务在跑时不做任何修改，避免“卸载到一半”的半成品状态。
    result.error = `目标 IFLOW_HOME 有服务在运行（pid ${running.pid}），请先停止服务再卸载`;
    return result;
  }

  // 2) 移除 patch 行
  const patch = dryRun ? { status: hasPatchEntry({ profile, home }).exists ? 'would-remove' : 'absent' } : removePatchEntry({ profile, home });
  check('cordis.patch.yml 的 iflow 行已移除', ['removed', 'absent', 'would-remove'].includes(patch.status), { status: patch.status });
  result.steps.push({ step: 'patch', ...patch });

  // 3) 移除 junction（只删链接；目标必须完好）
  const link = dryRun
    ? { status: fs.existsSync(path.join(profileDir(profile, home), 'node_modules', '@iflow', 'plugin')) ? 'would-remove' : 'absent' }
    : removePluginLink({ profile, home });
  check(
    '插件链接已移除且 packages/ 未被递归删除',
    link.status === 'absent' || link.status === 'would-remove' || (link.status === 'removed' && link.targetIntact === true),
    link.status === 'removed' ? { linkPath: link.linkPath, target: link.target, targetIntact: link.targetIntact } : link,
  );
  result.steps.push({ step: 'link', ...link });

  // 4) 安装清单
  if (fs.existsSync(manifestFile) && !dryRun) {
    fs.rmSync(manifestFile, { force: true });
    result.steps.push({ step: 'manifest', removed: manifestFile });
  }

  // 5) 数据目录：默认保留；purge 才删。
  if (purge) {
    if (!options.yes) {
      check('--purge 需要同时给 --yes 确认', false, { hint: '数据删除不可恢复；确认后重跑 uninstall -Purge -Yes' });
    } else if (running !== undefined) {
      check('数据目录有服务在运行，拒绝删除', false, { pid: running.pid });
    } else if (fs.existsSync(dataHome)) {
      check('IFLOW_HOME 是安全可删目录', !isForbiddenTarget(dataHome), { dataHome });
      if (!options.dryRun) {
        fs.rmSync(dataHome, { recursive: true, force: true });
        result.steps.push({ step: 'purge', removed: dataHome, existed: true });
      }
    } else {
      result.steps.push({ step: 'purge', removed: dataHome, existed: false });
    }
  } else {
    result.steps.push({ step: 'purge', skipped: true, dataHome, note: '默认保留数据；显式 -Purge（并 -Yes）才删除' });
  }

  // 6) desktop 未被改动（--allow-desktop 时只允许 cordis.patch.yml 变化）
  const desktopAfter = hashDesktopProfile(home);
  const changed = Object.keys(desktopBefore).filter((key) => desktopBefore[key] !== desktopAfter[key]);
  if (desktopTarget) {
    const unexpected = changed.filter((key) => key !== 'cordis.patch.yml');
    check('desktop 仅 cordis.patch.yml 变化（--allow-desktop）', unexpected.length === 0, { changed, unexpected });
  } else {
    check('desktop profile 四文件哈希未变', changed.length === 0, { changed });
  }

  result.ok = result.checks.every((item) => item.ok);
  return result;
}

function isForbiddenTarget(target) {
  const resolved = path.resolve(target);
  const parsed = path.parse(resolved);
  const forbidden = new Set([parsed.root, path.resolve(process.env.USERPROFILE ?? process.env.HOME ?? ''), path.resolve(repoRoot)]);
  return forbidden.has(resolved) || resolved.length <= parsed.root.length + 3;
}

/** 安装后打印的启动步骤（文档与 CLI 共用）。 */
export function launchSteps({ profile, iflowHome }) {
  return [
    `1) 启动 DSH（profile=${profile}，Web UI）：node scripts\\dsh.mjs --profile ${profile} --port 6110`,
    '   注意：DeepSeek Harness.exe 固定启动 desktop profile，不解析 --profile；自定义 profile 必须用上面的 CLI 启动。',
    `2) 在 Web UI 输入 /iflow：插件会拉起服务并给出工作台地址（127.0.0.1 随机端口 + 一次性 token）`,
    `3) 数据目录：${iflowHome ?? '环境变量 IFLOW_HOME，未设置则 %USERPROFILE%\\.iflow'}`,
    '4) 工作台里建项目 → 建工人 → 建频道，即可让工人开始对话',
  ];
}

export { fileSha256, patchBlock };
