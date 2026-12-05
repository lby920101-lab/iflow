/**
 * 构建：tsc -b（类型 + 逐模块 JS）→ esbuild 把 `@iflow/shared` 与它的依赖打成一个 ESM 文件。
 *
 * 为什么要打包：zod v4 有 100+ 个小模块，服务冷启动要逐个解析（Windows 上实测 ~400–800ms）。
 * 打包成单文件后运行时只需读一个模块，冷启动回到 800ms 以内（见 docs/performance-baseline.md）。
 * 类型声明仍由 tsc 生成（dist/*.d.ts），运行入口是 dist/index.node.js。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { build } from 'esbuild';
import { repoRoot } from './lib/repo.mjs';

const sharedDir = path.join(repoRoot, 'packages', 'shared');

/** 只跑 tsc（类型 + 声明 + 逐模块 js；测试/调试仍可用）。 */
export function typecheck() {
  const result = spawnSync(process.execPath, [path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '-b', '--pretty', 'false'], {
    cwd: repoRoot,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`tsc -b 失败（退出码 ${result.status}）`);
}

/** 把 shared 的入口和依赖（zod）打成单一 ESM 文件。 */
export async function bundleShared() {
  const outfile = path.join(sharedDir, 'dist', 'index.node.js');
  await build({
    entryPoints: [path.join(sharedDir, 'dist', 'index.js')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    minify: false,
    legalComments: 'none',
    logLevel: 'warning',
  });
  return outfile;
}

/** 完整构建（脚本/CI 用）。 */
export async function buildAll() {
  typecheck();
  const bundle = await bundleShared();
  process.stdout.write(`✓ 构建完成（shared bundle: ${path.relative(repoRoot, bundle)}）\n`);
  return { bundle };
}

const invokedDirectly = process.argv[1] && path.basename(process.argv[1]).toLowerCase() === 'build.mjs';
if (invokedDirectly) await buildAll();
