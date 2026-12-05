/**
 * service.mjs —— 手动拉起 iflow 服务（开发/排障用；插件在 P1 接管生命周期）。
 *
 * 用法: node scripts/service.mjs [--home <IFLOW_HOME>] [--port 0]
 */
import path from 'node:path';
import { repoRoot, run } from './lib/repo.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const home = path.resolve(option('--home', process.env.IFLOW_HOME ?? path.join(repoRoot, '.iflow-data')));
const port = option('--port', '0');
const entry = path.join(repoRoot, 'packages', 'service', 'dist', 'main.js');

try {
  await run(process.execPath, [entry], { env: { IFLOW_HOME: home, IFLOW_PORT: port } });
} catch (error) {
  process.exit(typeof error.code === 'number' ? error.code : 1);
}
