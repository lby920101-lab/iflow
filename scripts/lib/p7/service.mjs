/**
 * 服务进程控制（P7 备份/混沌/压测共用）。
 *
 * 只用公开握手：`runtime.json` + `/v1/health` + `/v1/shutdown`，
 * 与插件 supervisor 的行为一致（overall §3.4）。
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, sleep } from './util.mjs';

/** 服务入口：packages/service/dist/main.js（构建产物）。 */
export function serviceEntry() {
  return path.join(repoRoot, 'packages', 'service', 'dist', 'main.js');
}

export function readRuntime(home) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8'));
    if (typeof parsed.port === 'number' && typeof parsed.token === 'string' && typeof parsed.pid === 'number') {
      return parsed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export async function isHealthy(port, token, timeoutMs = 1_500) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * 拉起服务并等待就绪。
 * @returns {Promise<{home:string,port:number,token:string,pid:number,child:import('node:child_process').ChildProcess,url:string,logs:()=>string}>}
 */
export async function startService({ home, entry = serviceEntry(), port = 0, env = {}, timeoutMs = 20_000 } = {}) {
  if (!fs.existsSync(entry)) throw new Error(`服务入口不存在（先 npm run build）: ${entry}`);
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, IFLOW_HOME: home, IFLOW_PORT: String(port), ELECTRON_RUN_AS_NODE: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk) => (stderr += chunk.toString('utf8')));
  let exited = false;
  let exitCode = null;
  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`服务启动失败（exit=${exitCode}）\n${stderr || stdout}`);
    }
    const runtime = readRuntime(home);
    if (runtime && runtime.pid === child.pid && (await isHealthy(runtime.port, runtime.token))) {
      return {
        home,
        port: runtime.port,
        token: runtime.token,
        pid: runtime.pid,
        child,
        url: `http://127.0.0.1:${runtime.port}/ui?token=${encodeURIComponent(runtime.token)}`,
        logs: () => `${stdout}${stderr}`,
        exitCode: () => exitCode,
      };
    }
    await sleep(100);
  }
  try {
    child.kill();
  } catch {
    // 已退出。
  }
  throw new Error(`等待服务就绪超时（${timeoutMs}ms）\n${stderr || stdout}`);
}

/** 内部 API 调用：返回 `{status, headers, text, json}`，不抛 HTTP 错误。 */
export async function api(handle, method, pathname, body, { timeoutMs = 30_000 } = {}) {
  const init = {
    method,
    headers: { authorization: `Bearer ${handle.token}` },
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`http://127.0.0.1:${handle.port}${pathname}`, init);
  const text = await response.text();
  let json;
  if ((response.headers.get('content-type') ?? '').includes('application/json') && text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { status: response.status, headers: Object.fromEntries(response.headers), text, json };
}

/** 断言 2xx；失败时带响应正文，便于定位。 */
export async function apiOk(handle, method, pathname, body, options) {
  const result = await api(handle, method, pathname, body, options);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`${method} ${pathname} -> ${result.status}: ${result.text.slice(0, 500)}`);
  }
  return result;
}

/** 优雅停止（POST /v1/shutdown，等待进程退出）。 */
export async function stopService(handle, { timeoutMs = 8_000 } = {}) {
  try {
    await fetch(`http://127.0.0.1:${handle.port}/v1/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${handle.token}` },
      signal: AbortSignal.timeout(2_000),
    });
  } catch {
    // 服务可能已退出。
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(handle.pid)) return true;
    await sleep(50);
  }
  return !pidAlive(handle.pid);
}

/** 硬杀（等价 kill -9 / TerminateProcess）。 */
export async function killService(handle, { timeoutMs = 5_000 } = {}) {
  try {
    process.kill(handle.pid, 'SIGKILL');
  } catch {
    // 已退出。
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(handle.pid)) return true;
    await sleep(50);
  }
  return !pidAlive(handle.pid);
}

/** 等待进程退出（不主动杀）。 */
export async function waitExit(handle, { timeoutMs = 5_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(handle.pid)) return true;
    await sleep(50);
  }
  return !pidAlive(handle.pid);
}

/** 当前进程 RSS（MB）。 */
export function rssMb(pid) {
  if (process.platform === 'win32') {
    try {
      // CSV 行： "node.exe","160424","Console","1","52,336 K"
      const output = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const line = output
        .split(/\r?\n/u)
        .map((item) => item.trim())
        .find((item) => item.startsWith('"'));
      if (!line) return null;
      const fields = line.split('","').map((field) => field.replaceAll('"', '').trim());
      const memory = fields.at(-1);
      if (!memory) return null;
      const kb = Number(memory.replace(/\s*K$/iu, '').replaceAll(',', ''));
      return Number.isFinite(kb) ? kb / 1024 : null;
    } catch {
      return null;
    }
  }
  try {
    const text = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = text.match(/VmRSS:\s+(\d+)\s+kB/u);
    return match ? Number(match[1]) / 1024 : null;
  } catch {
    return null;
  }
}
