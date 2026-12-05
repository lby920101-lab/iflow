/**
 * DSH 安装/运行时发现（P0 工具，纯 Node，不依赖构建）。
 *
 * 依据：spike/notes/dsh-layout.md 与本机实测。候选路径按顺序探测，
 * 找不到时给出可操作的报错，而不是猜一个路径继续跑。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_INSTALL_CANDIDATES = [
  'D:\\dsh',
  'C:\\Program Files\\DeepSeek Harness',
  'C:\\Program Files (x86)\\DeepSeek Harness',
  path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'DeepSeek Harness'),
];

function looksLikeInstall(dir) {
  return fs.existsSync(path.join(dir, 'resources', 'app.asar'));
}

/**
 * 定位 DSH 安装目录；优先 DSH_INSTALL_DIR / DSH_EXE，再试常见安装位置。
 *
 * P7 起：显式环境变量无效时不再直接失败，而是记下原因继续探测候选路径
 * （某些宿主会把 DSH_INSTALL_DIR 指到 SDK/检出目录，装在不同盘的开发机就会踩到）；
 * 全部失败才抛错，并列出每个候选的失败原因。
 */
export function findInstallDir() {
  const attempts = [];
  const explicit = process.env.DSH_INSTALL_DIR;
  if (explicit) {
    const dir = path.resolve(explicit);
    if (looksLikeInstall(dir)) return dir;
    attempts.push(`${dir}（DSH_INSTALL_DIR，缺 resources/app.asar）`);
  }
  const exe = process.env.DSH_EXE;
  if (exe) {
    const dir = path.dirname(path.resolve(exe));
    if (looksLikeInstall(dir)) return dir;
    attempts.push(`${dir}（DSH_EXE 所在目录，缺 resources/app.asar）`);
  }
  for (const candidate of DEFAULT_INSTALL_CANDIDATES) {
    if (looksLikeInstall(candidate)) return candidate;
    attempts.push(candidate);
  }
  throw new Error(
    `找不到 DSH 安装目录（应含 resources/app.asar）。请设置 DSH_INSTALL_DIR，或 DSH_EXE。已尝试:\n${attempts.join('\n')}`,
  );
}

/** DSH 安装的各个可执行入口。 */
export function dshLayout() {
  const installDir = findInstallDir();
  const exe = path.join(installDir, 'DeepSeek Harness.exe');
  const cli = path.join(
    installDir,
    'resources',
    'app.asar',
    'dsh',
    'node_modules',
    '@deepseek-ai',
    'dsh-desktop-host',
    'lib',
    'cli.js',
  );
  const nodeExe = path.join(installDir, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe');
  const pnpmCli = path.join(
    installDir,
    'resources',
    'runtime',
    'primary-runtime',
    'dependencies',
    'pnpm',
    'bin',
    'pnpm.cjs',
  );
  return { installDir, exe, cli, nodeExe, pnpmCli };
}

/** DSH home（$DSH_HOME 或 ~/.dsh）。 */
export function dshHome(env = process.env) {
  const raw = env.DSH_HOME?.trim();
  return raw && raw.length > 0 ? path.resolve(raw) : path.join(os.homedir(), '.dsh');
}

/** 启动 DSH profile 的命令行（ELECTRON_RUN_AS_NODE + 打包 CLI）。 */
export function dshCliCommand(args, options = {}) {
  const layout = dshLayout();
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    ...(options.home ? { DSH_HOME: options.home } : {}),
    ...(options.env ?? {}),
  };
  return { command: layout.exe, args: ['--expose-internals', layout.cli, ...args], env, cwd: options.cwd ?? process.cwd() };
}

/** 计算 desktop profile 四个文件的 sha256（V1.4：桌面 profile 零改动）。 */
export function hashDesktopProfile(home = dshHome()) {
  const dir = path.join(home, 'profiles', 'desktop');
  const files = ['package.json', 'cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml'];
  const result = {};
  for (const name of files) {
    const file = path.join(dir, name);
    result[name] = fs.existsSync(file)
      ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      : 'missing';
  }
  return result;
}

/** profile 目录。 */
export function profileDir(name, home = dshHome()) {
  return path.join(home, 'profiles', name);
}
