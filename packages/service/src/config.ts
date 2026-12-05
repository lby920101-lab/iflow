import os from 'node:os';
import path from 'node:path';

/** 服务启动配置（全部来自环境变量，便于插件与 spike 以不同目录并行验证）。 */
export interface ServiceConfig {
  /** IFLOW_HOME；默认 %USERPROFILE%\.iflow（overall.md §3.6）。 */
  home: string;
  /** 监听端口；0 表示由 OS 分配（overall.md §3.4）。 */
  port: number;
  /** 固定 token；仅测试/调试用，正常由服务随机生成。 */
  token?: string;
  /** 是否打印 `IFLOW_READY` 行；默认 true。 */
  printReady: boolean;
  /**
   * 全局限流上限（次/分钟）；默认 1200（P1 基线）。
   * `IFLOW_RATE_LIMIT` 仅供压测/演练脚本把上限调高（默认行为不变），见 docs/performance-baseline.md。
   */
  rateLimit?: number;
}

export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.IFLOW_HOME?.trim();
  if (raw && raw.length > 0) return path.resolve(raw);
  return path.join(os.homedir(), '.iflow');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServiceConfig {
  const home = resolveHome(env);
  const portRaw = env.IFLOW_PORT?.trim();
  let port = 0;
  if (portRaw && portRaw.length > 0) {
    port = Number(portRaw);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`IFLOW_PORT 非法: ${portRaw}`);
    }
  }
  const token = env.IFLOW_TOKEN?.trim();
  const printReady = env.IFLOW_NO_READY !== '1';
  const rateLimitRaw = env.IFLOW_RATE_LIMIT?.trim();
  let rateLimit: number | undefined;
  if (rateLimitRaw && rateLimitRaw.length > 0) {
    rateLimit = Number(rateLimitRaw);
    if (!Number.isInteger(rateLimit) || rateLimit < 1) {
      throw new Error(`IFLOW_RATE_LIMIT 非法: ${rateLimitRaw}`);
    }
  }
  return {
    home,
    port,
    printReady,
    ...(token && token.length > 0 ? { token } : {}),
    ...(rateLimit === undefined ? {} : { rateLimit }),
  };
}

/** 数据目录布局（overall.md §3.6）。 */
export interface Paths {
  home: string;
  runtimeFile: string;
  controlDb: string;
  projectsDir: string;
}

export function pathsFor(home: string): Paths {
  return {
    home,
    runtimeFile: path.join(home, 'runtime.json'),
    controlDb: path.join(home, 'control.db'),
    projectsDir: path.join(home, 'projects'),
  };
}
