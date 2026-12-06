/**
 * 服务绑定（T8.1）：**每次服务就绪**都重建 ServiceClient、三个同步端口与调度 runner。
 *
 * 为什么必须重建：服务每次启动都会换 token（端口也可能变），旧 client 的请求会 401；
 * 旧 runner 的长轮询还挂在旧进程上。顺序固定为「先停旧 runner，再建新 client」，
 * 避免双 runner 同时打两个端口（P8 §7 重启竞态）。
 */
import type { RuntimeFile } from '@iflow/shared';
import type { Config } from '../index.js';
import type { HostLogger } from '../host.js';
import { DispatchRunner } from '../dispatch/runner.js';
import type {
  WorkerSessionManager,
  WorkerSessionSync,
  WorkerStatusSync,
  WorkerUsageSync,
} from '../session/manager.js';
import { createWorkerSessionSync, createWorkerStatusSync, createWorkerUsageSync } from '../session/status-client.js';
import { createServiceClient, type ServiceClient } from './client.js';

export interface ServiceBindingOptions {
  logger: HostLogger;
  sessions: WorkerSessionManager;
  /** 插件的 dispatch 段；缺省全默认（开启自动 claim）。 */
  dispatch?: Config['dispatch'];
  /** 测试注入：替换 client 工厂。 */
  createClient?(runtime: RuntimeFile): ServiceClient;
  /** 测试注入：替换 runner 工厂。 */
  createRunner?(options: {
    client: ServiceClient;
    sessions: WorkerSessionManager;
    logger: HostLogger;
    dispatch: NonNullable<Config['dispatch']>;
  }): DispatchRunner;
}

/**
 * 服务就绪 → 插件侧绑定。
 *
 * 所有重建都串行排队：restart 期间可能先后收到「旧服务退出」与「新服务就绪」，
 * 并发重建会出现两个 runner 或 client 指向旧 runtime。
 */
export class ServiceBinding {
  private clientValue?: ServiceClient;
  private statusSyncValue?: WorkerStatusSync;
  private sessionSyncValue?: WorkerSessionSync;
  private usageSyncValue?: WorkerUsageSync;
  private runnerValue?: DispatchRunner;
  /** 已绑定过的 runtime 对象（同一对象重复 attach 直接跳过；新对象代表新进程）。 */
  private runtimeRef?: RuntimeFile;
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: ServiceBindingOptions) {}

  get client(): ServiceClient | undefined {
    return this.clientValue;
  }

  get runner(): DispatchRunner | undefined {
    return this.runnerValue;
  }

  get statusSync(): WorkerStatusSync | undefined {
    return this.statusSyncValue;
  }

  get sessionSync(): WorkerSessionSync | undefined {
    return this.sessionSyncValue;
  }

  get usageSync(): WorkerUsageSync | undefined {
    return this.usageSyncValue;
  }

  /**
   * 服务就绪时调用（supervisor 的 onReady）。幂等：同一个 runtime 对象重复调用只做一次；
   * 不同 runtime 对象（新进程 / 换端口 / 换 token）会停旧 runner、重建全部绑定。
   */
  attach(runtime: RuntimeFile): Promise<void> {
    return this.enqueue(async () => {
      if (this.disposed) return;
      if (this.runtimeRef === runtime && this.clientValue) return;
      await this.rebuild(runtime);
    });
  }

  /**
   * 确保有可用 client：服务已经就绪但 onReady 还没执行完（或曾创建失败）时补一次。
   * 返回 undefined 表示仍不可用（服务未就绪或 client 创建失败）。
   */
  async ensure(runtime: RuntimeFile | undefined): Promise<ServiceClient | undefined> {
    if (!runtime) return undefined;
    if (this.clientValue && this.runtimeRef === runtime) return this.clientValue;
    await this.attach(runtime);
    return this.clientValue;
  }

  /** 插件卸载：停止 runner，等排队中的重建结束。不写 `.stopped`（停止标记只由用户命令写）。 */
  async dispose(): Promise<void> {
    this.disposed = true;
    await this.chain.catch(() => undefined);
    const runner = this.runnerValue;
    this.runnerValue = undefined;
    await runner?.stop();
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.chain.then(task, task);
    // 单次失败不毒化后续重建：链本身永远 resolve，错误交给调用方。
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async rebuild(runtime: RuntimeFile): Promise<void> {
    // 1) 先停旧 runner：旧的长轮询持有旧 token/端口，必须先释放。
    const previous = this.runnerValue;
    this.runnerValue = undefined;
    if (previous) await previous.stop();

    // 2) 再建 client 与三个同步端口（会话管理器的回调闭包读的是这三个 getter）。
    const createClient = this.options.createClient ?? ((value: RuntimeFile) => createServiceClient({ runtime: value }));
    const client = createClient(runtime);
    this.clientValue = client;
    this.statusSyncValue = createWorkerStatusSync(client);
    this.sessionSyncValue = createWorkerSessionSync(client);
    this.usageSyncValue = createWorkerUsageSync(client);
    // 诊断用：证明「服务就绪 → client 重建」真的发生（不含 token）。
    this.options.logger.info(
      `[iflow] service client rebuilt (port=${runtime.port}, pid=${runtime.pid})`,
    );

    // 3) 最后起新 runner（dispatch.enabled=false 时不建）。
    const dispatch = this.options.dispatch;
    if (dispatch?.enabled !== false) {
      const createRunner = this.options.createRunner ?? defaultRunnerFactory();
      const runner = createRunner({ client, sessions: this.options.sessions, logger: this.options.logger, dispatch: dispatch ?? {} });
      runner.start();
      this.runnerValue = runner;
      this.options.logger.info(`[iflow] dispatch runner started (port=${runtime.port})`);
    }
    this.runtimeRef = runtime;
  }
}

function defaultRunnerFactory(): NonNullable<ServiceBindingOptions['createRunner']> {
  return ({ client, sessions, logger, dispatch }) =>
    new DispatchRunner({
      client,
      sessions,
      logger,
      ...(dispatch.projects ? { projects: dispatch.projects } : {}),
      ...(dispatch.refreshMs === undefined ? {} : { refreshMs: dispatch.refreshMs }),
      ...(dispatch.claimWaitMs === undefined ? {} : { claimWaitMs: dispatch.claimWaitMs }),
      ...(dispatch.commandWaitMs === undefined ? {} : { commandWaitMs: dispatch.commandWaitMs }),
      ...(dispatch.heartbeatMs === undefined ? {} : { heartbeatMs: dispatch.heartbeatMs }),
      ...(dispatch.retryDelaysMs === undefined ? {} : { retryDelaysMs: dispatch.retryDelaysMs }),
      ...(dispatch.defaultPresetId === undefined ? {} : { defaultPresetId: dispatch.defaultPresetId }),
      ...(dispatch.defaultModel === undefined ? {} : { defaultModel: dispatch.defaultModel }),
      ...(dispatch.defaultProvider === undefined ? {} : { defaultProvider: dispatch.defaultProvider }),
      ...(dispatch.contextResetTokens === undefined ? {} : { contextResetTokens: dispatch.contextResetTokens }),
      ...(dispatch.contextWarnTokens === undefined ? {} : { contextWarnTokens: dispatch.contextWarnTokens }),
    });
}
