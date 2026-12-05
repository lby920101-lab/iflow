/**
 * dsh.mjs —— 用打包 CLI 启动一个 DSH profile（开发用薄封装）。
 *
 * 用法: node scripts/dsh.mjs --profile iflow-dev --port 6110 [其余参数透传给 app]
 * 说明: 与安装目录里的 resources/runtime/cli/bin/dsh.cmd 等价：
 *       ELECTRON_RUN_AS_NODE=1 "<install>/DeepSeek Harness.exe" --expose-internals <cli.js> <args...>
 */
import { dshCliCommand } from './lib/dsh.mjs';
import { run } from './lib/repo.mjs';

const args = process.argv.slice(2);
// 只透传，不解析：launcher 自己解析 --profile/--patch，其余交给 app。
const command = dshCliCommand(args);
try {
  await run(command.command, command.args, { env: command.env, cwd: command.cwd });
} catch (error) {
  if (typeof error.code === 'number') process.exit(error.code);
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
}
