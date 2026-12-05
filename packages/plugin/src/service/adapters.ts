/**
 * 真实环境适配器：把 supervisor 的依赖落到 Node 子进程 / HTTP / 文件。
 * 单独放一层，便于在测试里替换为假实现。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RuntimeFile } from '@iflow/shared';
import type { HostLogger } from '../host.js';
import type { SpawnedProcess, SupervisorDeps } from './supervisor.js';

/** 读取 `<home>/runtime.json`；损坏/缺失返回 undefined。 */
export function readRuntimeFile(home: string): RuntimeFile | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8')) as Partial<RuntimeFile>;
    if (
      typeof parsed.schemaVersion === 'number' &&
      Number.isInteger(parsed.schemaVersion) &&
      parsed.schemaVersion >= 1 &&
      typeof parsed.port === 'number' &&
      typeof parsed.token === 'string' &&
      typeof parsed.pid === 'number' &&
      typeof parsed.version === 'string'
    ) {
      return parsed as RuntimeFile;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function isHealthy(port: number, token: string): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1_500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function requestShutdown(port: number, token: string): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2_000),
    });
    return response.status === 202;
  } catch {
    return false;
  }
}

/** 用 Electron 自带 Node 拉起服务（ELECTRON_RUN_AS_NODE=1 + process.execPath）。 */
function spawnService(entry: string, home: string, port?: number): SpawnedProcess {
  const child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      IFLOW_HOME: home,
      // 重启时复用上次端口：工作台页面 URL 不变，状态页才能 3s 内恢复。
      ...(port === undefined ? {} : { IFLOW_PORT: String(port) }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const lineListeners: Array<(line: string) => void> = [];
  const exitListeners: Array<(code: number | null) => void> = [];
  let buffer = '';
  const consume = (chunk: Buffer): void => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.length > 0) for (const listener of lineListeners) listener(line);
      index = buffer.indexOf('\n');
    }
  };
  child.stdout?.on('data', consume);
  child.stderr?.on('data', consume);
  child.on('exit', (code) => {
    for (const listener of exitListeners) listener(code);
  });
  return {
    onLine: (listener) => lineListeners.push(listener),
    onExit: (listener) => exitListeners.push(listener),
    kill: () => {
      if (!child.killed) child.kill();
    },
  };
}

/** 服务入口默认位置：packages/plugin/dist/service/adapters.js → packages/service/dist/main.js。 */
export function defaultServiceEntry(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', 'service', 'dist', 'main.js');
}

export interface RealSupervisorOptions {
  home: string;
  entry: string;
  logger: HostLogger;
  maxAttempts?: number;
}

export function realSupervisorDeps(options: RealSupervisorOptions): SupervisorDeps {
  return {
    home: options.home,
    entry: options.entry,
    logger: options.logger,
    ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
    readRuntime: readRuntimeFile,
    isHealthy,
    spawnService,
    requestShutdown,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    now: Date.now,
  };
}

/** 默认 IFLOW_HOME（与 overall.md §3.6 一致）。 */
export function defaultHome(): string {
  const raw = process.env.IFLOW_HOME?.trim();
  return raw && raw.length > 0 ? path.resolve(raw) : path.join(os.homedir(), '.iflow');
}
