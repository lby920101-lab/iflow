/**
 * 便携包打包（T7.3）。
 *
 * 目录结构（契约，写进 docs/migration-guide.md）：
 *   iflow-<version>/
 *     install.ps1  uninstall.ps1  package.json  README.md
 *     packages/{shared,service,plugin}/{package.json,dist,...}   ← 服务 + 插件 + SPA（服务托管）
 *     node_modules/{@iflow/shared,zod}                            ← 运行期依赖
 *     scripts/                                                    ← 安装/备份/升级/混沌/压测入口
 *     docs/                                                       ← 手册
 *     PORTABLE.json                                               ← 文件清单与哈希
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ensureDir, formatBytes, listFiles, repoRoot, sha256File, sleep, tempDir, writeJson } from './util.mjs';
import { portableCheck, runtimeCheck } from './profile.mjs';
import { serviceEntry } from './service.mjs';

const require = createRequire(import.meta.url);
const FORMAT_VERSION = 1;

export async function portableVersion(root = repoRoot) {
  const module = await import(pathToFileURL(path.join(root, 'packages', 'shared', 'dist', 'index.js')).href);
  return String(module.IFLOW_VERSION ?? '0.0.0');
}

function copyInto(source, target) {
  if (!fs.existsSync(source)) throw new Error(`缺少打包源: ${source}`);
  fs.cpSync(source, target, { recursive: true, dereference: true });
}

/** 打包：只复制运行必需的文件；产物可重复生成。 */
export async function packPortable({ root = repoRoot, outDir, version } = {}) {
  const startedAt = Date.now();
  const resolvedVersion = version ?? (await portableVersion(root));
  const target = path.resolve(outDir ?? path.join(root, 'dist-portable', `iflow-${resolvedVersion}`));
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
  ensureDir(target);

  // 1) 三个包
  for (const name of ['shared', 'service', 'plugin']) {
    const source = path.join(root, 'packages', name);
    const dest = path.join(target, 'packages', name);
    ensureDir(dest);
    fs.cpSync(path.join(source, 'package.json'), path.join(dest, 'package.json'));
    copyInto(path.join(source, 'dist'), path.join(dest, 'dist'));
    if (name === 'plugin') {
      copyInto(path.join(source, 'client'), path.join(dest, 'client'));
      if (fs.existsSync(path.join(source, 'README.md'))) fs.cpSync(path.join(source, 'README.md'), path.join(dest, 'README.md'));
    }
  }

  // 2) 运行期依赖：@iflow/shared（包本体）+ zod（shared 的依赖）
  const sharedDest = path.join(target, 'node_modules', '@iflow', 'shared');
  ensureDir(sharedDest);
  fs.cpSync(path.join(root, 'packages', 'shared', 'package.json'), path.join(sharedDest, 'package.json'));
  copyInto(path.join(root, 'packages', 'shared', 'dist'), path.join(sharedDest, 'dist'));
  const zodEntry = require.resolve('zod/package.json', { paths: [path.join(root, 'packages', 'shared')] });
  copyInto(path.dirname(zodEntry), path.join(target, 'node_modules', 'zod'));

  // 3) 脚本、安装入口、文档
  copyInto(path.join(root, 'scripts'), path.join(target, 'scripts'));
  for (const file of ['install.ps1', 'uninstall.ps1', 'package.json', 'README.md']) {
    if (fs.existsSync(path.join(root, file))) fs.cpSync(path.join(root, file), path.join(target, file));
  }
  for (const file of ['LICENSE', 'LICENSE.md']) {
    if (fs.existsSync(path.join(root, file))) fs.cpSync(path.join(root, file), path.join(target, file));
  }
  copyInto(path.join(root, 'docs'), path.join(target, 'docs'));

  // 4) 清单（哈希用于校验「复制目录没有丢文件」）
  const files = listFiles(target);
  const entries = files.map((relative) => {
    const absolute = path.join(target, ...relative.split('/'));
    const stat = fs.statSync(absolute);
    return { path: relative, bytes: stat.size, sha256: sha256File(absolute) };
  });
  const manifest = {
    format: 'iflow-portable',
    formatVersion: FORMAT_VERSION,
    version: resolvedVersion,
    builtAt: new Date().toISOString(),
    builtOn: { platform: process.platform, arch: process.arch, node: process.version },
    entrypoints: {
      install: 'install.ps1',
      uninstall: 'uninstall.ps1',
      plugin: 'packages/plugin/dist/index.js',
      service: 'packages/service/dist/main.js',
      mcp: 'packages/service/dist/mcp/main.js',
    },
    files: entries,
    totals: { files: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) },
  };
  writeJson(path.join(target, 'PORTABLE.json'), manifest);
  const check = portableCheck(target);
  return { target, manifest, check, buildMs: Date.now() - startedAt };
}

/** 打包后快速自检：直接在便携目录里拉起服务，确认能解析 @iflow/shared / zod。 */
export async function smokeTestPortable(target) {
  const home = tempDir('iflow-p7-portable-smoke-');
  const entry = path.join(target, 'packages', 'service', 'dist', 'main.js');
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, IFLOW_HOME: home, IFLOW_PORT: '0', ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk) => (stderr += chunk.toString('utf8')));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  let ready;
  try {
    ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`便携包服务启动超时\n${stderr}`)), 20_000);
      const poll = setInterval(() => {
        const match = /IFLOW_READY (\{.*\})/u.exec(stdout);
        if (match) {
          clearInterval(poll);
          clearTimeout(timer);
          resolve(JSON.parse(match[1]));
        }
      }, 10);
      child.once('exit', (code) => {
        clearInterval(poll);
        clearTimeout(timer);
        reject(new Error(`便携包服务退出 code=${code}\n${stderr}`));
      });
    });
    const response = await fetch(`http://127.0.0.1:${ready.port}/v1/health`, {
      headers: { authorization: `Bearer ${ready.token}` },
      signal: AbortSignal.timeout(3_000),
    });
    const body = await response.json();
    return { ok: response.ok && body.ok === true, port: ready.port, version: ready.version, schemaVersion: ready.schemaVersion, node: runtimeCheck().node };
  } finally {
    if (ready) {
      await fetch(`http://127.0.0.1:${ready.port}/v1/shutdown`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ready.token}` },
        signal: AbortSignal.timeout(1_500),
      }).catch(() => undefined);
    }
    // 只在进程仍存活时发信号；已退出的子进程再 kill 会触发 libuv 断言（Node 24/Windows）。
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // 已退出。
      }
    }
    await Promise.race([exited, sleep(3_000)]);
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** 体积摘要（报告用）。 */
export function packSummary(pack) {
  const top = new Map();
  for (const entry of pack.manifest.files) {
    const key = entry.path.split('/')[0];
    top.set(key, (top.get(key) ?? 0) + entry.bytes);
  }
  return {
    target: pack.target,
    version: pack.manifest.version,
    files: pack.manifest.totals.files,
    bytes: pack.manifest.totals.bytes,
    human: formatBytes(pack.manifest.totals.bytes),
    byTopLevel: [...top.entries()].sort((a, b) => b[1] - a[1]).map(([name, bytes]) => ({ name, bytes, human: formatBytes(bytes) })),
    buildMs: pack.buildMs,
  };
}

export { serviceEntry };
