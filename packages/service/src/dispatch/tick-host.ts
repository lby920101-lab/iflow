import type { Logger } from '../logger.js';

/** 调度 tick 默认节奏；T2.3 接入调度器后仍由它驱动（overall.md §3.7）。 */
export const DEFAULT_DISPATCH_TICK_MS = 1_000;

export interface TickHostOptions {
  intervalMs?: number;
  /** 每次 tick 执行的同步/异步任务；同一时刻最多一个在途。 */
  run: () => void | Promise<void>;
  logger?: Logger;
}

/**
 * 服务侧 tick 宿主（T2.0 地基）。
 *
 * 生命周期约定（overall.md §3.4 退出顺序）：
 * 1. `stop()` 先清定时器，再等待在途 tick 结束；
 * 2. 之后才允许关库——顺序反了，tick 会碰已关闭的连接；
 * 3. 串行执行：上一次 tick 未结束不会叠加下一次，失败只记录不打断循环。
 */
export class TickHost {
  private timer: NodeJS.Timeout | undefined;
  private pending: Promise<void> | undefined;
  private started = false;
  private stopping = false;
  private stopPromise: Promise<void> | undefined;
  private readonly intervalMs: number;

  constructor(private readonly options: TickHostOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_DISPATCH_TICK_MS;
    if (!Number.isFinite(this.intervalMs) || this.intervalMs <= 0) {
      throw new Error(`tick 间隔必须是正数，收到 ${this.intervalMs}`);
    }
  }

  /** 是否已启动且未进入停止流程。 */
  get running(): boolean {
    return this.started && !this.stopping;
  }

  /** 是否有 tick 在执行。 */
  get inFlight(): boolean {
    return this.pending !== undefined;
  }

  start(): void {
    if (this.started || this.stopping) return;
    this.started = true;
    this.schedule(this.intervalMs);
  }

  /** 幂等停止：清定时器 → 等在途 tick → resolve。 */
  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.stopPromise = (async () => {
      while (this.pending) {
        const current = this.pending;
        await current;
        if (this.pending === current) this.pending = undefined;
      }
      this.options.logger?.debug?.('dispatch tick stopped');
    })();
    return this.stopPromise;
  }

  private schedule(delayMs: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.fire();
    }, delayMs);
  }

  private async fire(): Promise<void> {
    if (this.stopping) return;
    // 包一层 catch：pending 永远不会 reject，stop() 等待时不会因 tick 失败而炸掉关库流程。
    const tick = (async () => {
      try {
        await this.options.run();
      } catch (error) {
        this.options.logger?.error('dispatch tick failed', {
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
        });
      }
    })();
    this.pending = tick;
    await tick;
    if (this.pending === tick) this.pending = undefined;
    if (!this.stopping) this.schedule(this.intervalMs);
  }
}
