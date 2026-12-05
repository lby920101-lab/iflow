/** spike 共用的进程/HTTP 小工具（纯 Node，不依赖构建产物）。 */
import { spawn } from 'node:child_process';

/** 启动子进程并逐行收集 stdout/stderr。 */
export function spawnLines(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? process.cwd(),
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const lines = [];
  const waiters = new Set();
  let exitInfo = null;

  const onData = (stream, chunk) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (line.length === 0) continue;
      lines.push({ stream, line, at: Date.now() });
      for (const waiter of [...waiters]) {
        if (waiter.test(line)) {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
          waiter.resolve(line);
        }
      }
    }
  };
  child.stdout.on('data', (chunk) => onData('stdout', chunk));
  child.stderr.on('data', (chunk) => onData('stderr', chunk));
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal, at: Date.now() };
    for (const waiter of [...waiters]) {
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`进程已退出（code=${code}），未等到 /${waiter.source}/`));
    }
  });

  return {
    child,
    lines,
    get exit() {
      return exitInfo;
    },
    /** 等一行匹配正则；超时抛错。 */
    waitFor(source, timeoutMs = 60_000) {
      const regex = source instanceof RegExp ? source : new RegExp(source, 'u');
      const existing = lines.find((entry) => regex.test(entry.line));
      if (existing) return Promise.resolve(existing.line);
      if (exitInfo) return Promise.reject(new Error(`进程已退出（code=${exitInfo.code}），未等到 ${regex}`));
      return new Promise((resolve, reject) => {
        const waiter = {
          test: (line) => regex.test(line),
          resolve,
          reject,
          source: String(regex),
          timer: setTimeout(() => {
            waiters.delete(waiter);
            reject(new Error(`等待 ${regex} 超时（${timeoutMs}ms）`));
          }, timeoutMs),
        };
        waiters.add(waiter);
      });
    },
    /** 结束进程；Windows 下直接 kill。 */
    stop() {
      if (!exitInfo) child.kill();
      return new Promise((resolve) => {
        if (exitInfo) resolve(exitInfo);
        else child.once('exit', (code, signal) => resolve({ code, signal }));
      });
    },
    /** 等进程自行退出（不主动 kill）。 */
    waitExit(timeoutMs = 30_000) {
      if (exitInfo) return Promise.resolve(exitInfo);
      return Promise.race([
        new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`等待进程退出超时（${timeoutMs}ms）`)), timeoutMs)),
      ]);
    },
  };
}

/** 带本地 token 的 GET（返回 {status, headers, body, json}）。 */
export async function get(url, options = {}) {
  return request(url, { ...options, method: 'GET' });
}

/** 带本地 token 的 POST（JSON body）。 */
export async function post(url, body, options = {}) {
  return request(url, { ...options, method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    method: options.method ?? 'GET',
    ...(options.body !== undefined ? { body: options.body } : {}),
    redirect: options.redirect ?? 'follow',
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, text, json };
}

/** 轮询直到 predicate 返回真值。 */
export async function until(predicate, { timeoutMs = 30_000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`等待 ${label} 超时（${timeoutMs}ms）`);
}
