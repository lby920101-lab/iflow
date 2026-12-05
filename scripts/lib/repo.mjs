/** 仓库内路径与子进程工具（脚本共用）。 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 在仓库根目录跑一个命令，继承 stdio；失败时抛出带退出码的错误。 */
export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: options.stdio ?? 'inherit',
      windowsHide: true,
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(Object.assign(new Error(`${path.basename(command)} 退出码 ${code ?? signal}`), { code, signal }));
    });
  });
}

/** 跑命令并收集输出（成功失败都返回）。 */
export function runCapture(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: `${stderr}${String(error)}` }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** 本地 npm bin 的 JS 入口（不依赖 PATH / shell shim）。 */
export function localBin(name) {
  const candidates = {
    tsc: path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
    eslint: path.join(repoRoot, 'node_modules', 'eslint', 'bin', 'eslint.js'),
    vitest: path.join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
  };
  const entry = candidates[name];
  if (!entry) throw new Error(`未知的本地 bin: ${name}`);
  return entry;
}
