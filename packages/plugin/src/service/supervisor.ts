/**
 * 服务生命周期监督器（T1.6）。
 *
 * 依赖全部注入，状态机与退避策略可单测；真实进程/HTTP 适配器在 adapters.ts。
 * 行为对齐 overall.md §3.4：探测 → 拉起 → 健康 → 指数退避（1s→30s，±20%）→ 连续失败 10 次停止。
 */
import type { RuntimeFile } from '@iflow/shared';
import { parseReadyLine } from '@iflow/shared';
import type { HostLogger } from '../host.js';

export type SupervisorState = 'idle' | 'starting' | 'running' | 'restarting' | 'failed' | 'stopped';

export interface ServiceStatus {
  state: SupervisorState;
  port?: number;
  pid?: number;
  version?: string;
  /** 已连续失败的次数（成功后清零）。 */
  attempts: number;
  lastError?: string;
  /** 运行中的工作台 URL（含一次性 token；只应在本地 UI 使用）。 */
  url?: string;
}

/** 子进程的最小面（真实实现见 adapters.ts，测试用假实现）。 */
export interface SpawnedProcess {
  onLine(listener: (line: string) => void): void;
  onExit(listener: (code: number | null) => void): void;
  kill(): void;
}

export interface SupervisorDeps {
  home: string;
  entry: string;
  logger: HostLogger;
  readRuntime(home: string): RuntimeFile | undefined;
  isHealthy(port: number, token: string): Promise<boolean>;
  /**
   * 拉起服务进程。`port` 是上次就绪的端口（重启时优先复用，保证工作台 URL 不变）；
   * 首次启动为 `undefined`，由服务自行分配。
   */
  spawnService(entry: string, home: string, port?: number): SpawnedProcess;
  requestShutdown(port: number, token: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** 0–1 随机数；用于抖动。 */
  random(): number;
  now(): number;
  /**
   * 每次就绪（新进程握手成功 / 复用已运行实例）后回调（T8.1）。
   *
   * 插件用它重建 ServiceClient 与三个同步端口：服务重启会换 token，
   * 不重建就会拿旧 token 打 401。回调抛错只记日志，不改变 supervisor 状态。
   */
  onReady?(runtime: RuntimeFile): void | Promise<void>;
  maxAttempts?: number;
  readyTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
}

export interface SupervisorOptions {
  /** 启动时先尝试复用已运行的实例（默认 true）。 */
  attachFirst?: boolean;
}

const DEFAULTS = {
  maxAttempts: 10,
  readyTimeoutMs: 15_000,
  shutdownTimeoutMs: 5_000,
  backoffBaseMs: 1_000,
  backoffCapMs: 30_000,
};

/** 指数退避：base * 2^(attempt-1)，上限 cap，再乘 ±20% 抖动。 */
export function backoffDelay(attempt: number, baseMs = DEFAULTS.backoffBaseMs, capMs = DEFAULTS.backoffCapMs, random = Math.random): number {
  const exponent = Math.min(Math.max(attempt - 1, 0), 20);
  const plain = Math.min(baseMs * 2 ** exponent, capMs);
  const jitter = 0.8 + random() * 0.4;
  return Math.round(plain * jitter);
}

export class ServiceSupervisor {
  private readonly deps: Required<Pick<SupervisorDeps, 'maxAttempts' | 'readyTimeoutMs' | 'shutdownTimeoutMs'>> & SupervisorDeps;
  private state: SupervisorState = 'idle';
  private runtime?: RuntimeFile;
  private child?: SpawnedProcess;
  private attempts = 0;
  private lastError?: string;
  /** 上次就绪端口：重启优先复用（工作台页面 URL 不跳），失败后退回随机端口。 */
  private preferredPort?: number;
  private stopping = false;
  private starting?: Promise<void>;
  private restartTimer?: ReturnType<typeof setTimeout>;
  private readonly options: SupervisorOptions;

  constructor(deps: SupervisorDeps, options: SupervisorOptions = {}) {
    this.deps = {
      ...deps,
      maxAttempts: deps.maxAttempts ?? DEFAULTS.maxAttempts,
      readyTimeoutMs: deps.readyTimeoutMs ?? DEFAULTS.readyTimeoutMs,
      shutdownTimeoutMs: deps.shutdownTimeoutMs ?? DEFAULTS.shutdownTimeoutMs,
    };
    this.options = { attachFirst: options.attachFirst ?? true };
  }

  status(): ServiceStatus {
    const base: ServiceStatus = { state: this.state, attempts: this.attempts };
    if (this.runtime) {
      base.port = this.runtime.port;
      base.pid = this.runtime.pid;
      base.version = this.runtime.version;
      base.url = `http://127.0.0.1:${this.runtime.port}/ui?token=${encodeURIComponent(this.runtime.token)}`;
    }
    if (this.lastError) base.lastError = this.lastError;
    return base;
  }

  /** 当前服务握手信息（已运行时）；T2.11 用来建 ServiceClient。 */
  runtimeFile(): RuntimeFile | undefined {
    return this.runtime;
  }

  /** 幂等启动：并发调用共享同一个启动 promise。 */
  start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.startOnce().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async startOnce(): Promise<void> {
    if (this.state === 'running' && this.runtime) {
      // 已标记运行：先复核健康，避免 UI 显示“运行中”但进程其实已死。
      if (await this.deps.isHealthy(this.runtime.port, this.runtime.token)) return;
      this.state = 'idle';
      this.runtime = undefined;
      this.attempts = 0;
    }
    this.stopping = false;
    this.state = 'starting';

    if (this.options.attachFirst) {
      const attached = await this.tryAttach();
      if (attached) return;
    }

    while (this.attempts < this.deps.maxAttempts && !this.stopping) {
      this.attempts += 1;
      try {
        const runtime = await this.spawnAndWait();
        this.runtime = runtime;
        this.state = 'running';
        this.attempts = 0;
        this.lastError = undefined;
        this.deps.logger.info(`服务就绪 port=${runtime.port} pid=${runtime.pid}`, { home: this.deps.home });
        this.watchChild();
        await this.notifyReady(runtime);
        return;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        // 上一次的端口可能已被别的进程占用：下一轮退回随机端口，避免无谓地重试同一个端口。
        this.preferredPort = undefined;
        this.deps.logger.warn(`服务启动失败（第 ${this.attempts}/${this.deps.maxAttempts} 次）: ${this.lastError}`);
        this.state = 'restarting';
        if (this.attempts >= this.deps.maxAttempts || this.stopping) break;
        await this.deps.sleep(backoffDelay(this.attempts, undefined, undefined, this.deps.random));
      }
    }
    if (!this.stopping) {
      this.state = 'failed';
      this.deps.logger.error(`服务连续启动失败 ${this.attempts} 次，已停止重试`);
    }
  }

  /** 复用已运行实例：runtime 文件 + 健康检查。 */
  private async tryAttach(): Promise<boolean> {
    const existing = this.deps.readRuntime(this.deps.home);
    if (!existing) return false;
    if (!(await this.deps.isHealthy(existing.port, existing.token))) return false;
    this.runtime = existing;
    this.state = 'running';
    this.attempts = 0;
    this.deps.logger.info(`复用已运行的服务实例 port=${existing.port} pid=${existing.pid}`);
    await this.notifyReady(existing);
    return true;
  }

  /**
   * 就绪通知（T8.1）：先记住端口用于重启复用，再把新 runtime 交给插件重建 client。
   * 插件侧失败不影响服务可用性，只记日志。
   */
  private async notifyReady(runtime: RuntimeFile): Promise<void> {
    this.preferredPort = runtime.port;
    if (!this.deps.onReady) return;
    try {
      await this.deps.onReady(runtime);
    } catch (error) {
      this.deps.logger.error(`服务就绪回调失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private spawnAndWait(): Promise<RuntimeFile> {
    return new Promise<RuntimeFile>((resolve, reject) => {
      const child = this.deps.spawnService(this.deps.entry, this.deps.home, this.preferredPort);
      this.child = child;
      let settled = false;
      const timer = setTimeout(() => fail(new Error(`等待 IFLOW_READY 超时（${this.deps.readyTimeoutMs}ms）`)), this.deps.readyTimeoutMs);

      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.child = undefined;
        try {
          child.kill();
        } catch {
          // 子进程可能已退出。
        }
        reject(error);
      };

      child.onExit((code) => fail(new Error(`服务进程退出（code=${code}）`)));
      child.onLine((line) => {
        if (settled) return;
        const ready = parseReadyLine(line);
        if (!ready) return;
        // 握手行到达后再做一次健康检查，避免“端口已开但库没就绪”。
        this.deps
          .isHealthy(ready.port, ready.token)
          .then((healthy) => {
            if (settled) return;
            if (!healthy) {
              fail(new Error('握手成功但健康检查失败'));
              return;
            }
            settled = true;
            clearTimeout(timer);
            const runtime: RuntimeFile = {
              schemaVersion: ready.schemaVersion ?? 1,
              protocolVersion: ready.protocolVersion,
              port: ready.port,
              token: ready.token,
              pid: ready.pid,
              version: ready.version,
              startedAt: new Date(this.deps.now()).toISOString(),
              home: this.deps.home,
            };
            resolve(runtime);
          })
          .catch((error: unknown) => fail(error instanceof Error ? error : new Error(String(error))));
      });
    });
  }

  /** 运行中崩溃 → 走退避重启。 */
  private watchChild(): void {
    this.child?.onExit((code) => {
      if (this.stopping || this.state !== 'running') return;
      this.lastError = `服务进程退出（code=${code}）`;
      this.state = 'restarting';
      this.deps.logger.warn(`服务进程退出（code=${code}），准备重启`);
      this.scheduleRestart();
    });
  }

  private scheduleRestart(): void {
    if (this.restartTimer) return;
    const delay = backoffDelay(Math.max(this.attempts, 1), undefined, undefined, this.deps.random);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      void this.start();
    }, delay);
  }

  /** 手动触发一次启动（UI 的「一键重启」）。 */
  async restart(): Promise<void> {
    await this.stop();
    this.state = 'idle';
    await this.start();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
    const runtime = this.runtime;
    const child = this.child;
    if (runtime) {
      // 先挂退出监听再请求关闭：优雅关闭后要等进程真的退出，否则立刻用同一端口重启会 EADDRINUSE。
      const exited = new Promise<void>((resolve) => {
        child?.onExit(() => resolve());
      });
      const ok = await withTimeout(this.deps.requestShutdown(runtime.port, runtime.token), this.deps.shutdownTimeoutMs, false);
      if (!ok) {
        try {
          child?.kill();
        } catch {
          // 已退出。
        }
      }
      if (child) await withTimeout(exited, this.deps.shutdownTimeoutMs, undefined);
      this.deps.logger.info(`服务已停止 port=${runtime.port}`);
    }
    this.child = undefined;
    this.runtime = undefined;
    this.state = 'stopped';
  }
}

/** 给 promise 加超时；超时返回 fallback（用于优雅退出等待）。 */
export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
