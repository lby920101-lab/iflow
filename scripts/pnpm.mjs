/**
 * pnpm.mjs —— 用 DSH 自带的 pnpm 11 跑包管理命令（免去 corepack/PATH 依赖）。
 *
 * 用法: node scripts/pnpm.mjs install
 *      node scripts/pnpm.mjs install --no-frozen-lockfile
 */
import { dshLayout } from './lib/dsh.mjs';
import { repoRoot, run } from './lib/repo.mjs';

const layout = dshLayout();
try {
  await run(process.execPath, [layout.pnpmCli, ...process.argv.slice(2)], { cwd: repoRoot });
} catch (error) {
  process.exit(typeof error.code === 'number' ? error.code : 1);
}
