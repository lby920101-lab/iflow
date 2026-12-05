/**
 * @iflow/plugin —— dsh 侧 cordis 插件。
 *
 * P1：GUI 入口（`/iflow` 命令）+ 服务生命周期（探测/拉起/退避/优雅退出）。
 * P2：工人在宿主进程内跑（session manager）、`worker_wait` 工具、调度执行闭环。
 */
import fs from 'node:fs';
import { IFLOW_VERSION, UI_PATH } from '@iflow/shared';
import type { HostCommandDefinition, HostCommandResult, HostContext, HostLogger } from './host.js';
import { defaultHome, defaultServiceEntry, realSupervisorDeps } from './service/adapters.js';
import { createServiceClient, type ServiceClient } from './service/client.js';
import { ServiceSupervisor, type ServiceStatus } from './service/supervisor.js';
import { DispatchRunner } from './dispatch/runner.js';
import {
  WorkerSessionManager,
  type WorkerSessionSync,
  type WorkerStatusSync,
  type WorkerUsageSync,
} from './session/manager.js';
import { createWorkerSessionSync, createWorkerStatusSync, createWorkerUsageSync } from './session/status-client.js';
import { createWorkerWaitTool } from './tools/worker-wait.js';
import { createWorkerTools } from './tools/worker-tools.js';
import { createHandoffTools } from './tools/handoff-tools.js';
import { createChannelTools } from './tools/channel-tools.js';
import { createBoardTools } from './tools/board-tools.js';
import { createWikiTools } from './tools/wiki-tools.js';
import { createTemplateTools } from './tools/template-tools.js';

/** cordis 插件名（出现在加载日志与 fiber 名称里）。 */
export const name = 'iflow';

/** 依赖的宿主服务：命令面 + agents 会话面 + tools（worker_wait）。 */
export const inject = ['commands', 'agents', 'tools'] as const;

export interface ServiceConfig {
  /** 是否管理服务进程；默认 true。 */
  enabled?: boolean;
  /** 服务入口；默认 packages/service/dist/main.js（相对本包）。 */
  entry?: string;
  /** IFLOW_HOME；默认环境变量或 ~/.iflow。 */
  home?: string;
  /** 连续失败上限；默认 10。 */
  maxAttempts?: number;
}

/** 调度执行闭环配置（T2.11）。 */
export interface DispatchConfig {
  /** 是否启动自动 claim 循环；默认 true。 */
  enabled?: boolean;
  /** 只跑这些项目；缺省所有未归档项目。 */
  projects?: string[];
  /** 项目/工人发现间隔；默认 5s。 */
  refreshMs?: number;
  /** claim 长轮询；默认 25s（服务上限）。 */
  claimWaitMs?: number;
  /** 指令长轮询；默认同 claimWaitMs。 */
  commandWaitMs?: number;
  /** 租约心跳间隔；默认 60s。 */
  heartbeatMs?: number;
  /** 单 turn 等待上限；默认 5 分钟。 */
  turnTimeoutMs?: number;
  /** 可重试失败的退避。 */
  retryDelaysMs?: number[];
  /** 工人未配 preset 时的兜底；默认 standard。 */
  defaultPresetId?: string;
  /** 工人未配 model 时的兜底；默认 deepseek-flash。 */
  defaultModel?: string;
  /** DSH 要求 provider+model 成对；默认 deepseek-account。 */
  defaultProvider?: string;
}

/** 插件配置。 */
export interface Config {
  /** 每次命令触发时写一行可识别日志（默认 true）。 */
  logEntryTrigger?: boolean;
  /** 加载时向宿主 stderr 打启动横幅（P0 观测手段，默认 true，P1 后期可关）。 */
  printStartupBanner?: boolean;
  service?: ServiceConfig;
  dispatch?: DispatchConfig;
}

export interface PluginRuntime {
  supervisor?: ServiceSupervisor;
  /** 是否由本插件管理服务进程（入口存在且未被配置关闭）。 */
  managed: boolean;
  status(): ServiceStatus | undefined;
  sessions?: WorkerSessionManager;
  runner?: DispatchRunner;
}

export function statusText(status: ServiceStatus | undefined, managed: boolean): string {
  if (!managed) return 'iflow 服务管理未启用（config.service.enabled=false 或服务入口缺失）。';
  if (!status) return 'iflow 服务尚未初始化。';
  const lines = [`iflow ${IFLOW_VERSION} · 服务状态：${status.state}`];
  if (status.port) lines.push(`端口：127.0.0.1:${status.port}`);
  if (status.pid) lines.push(`pid：${status.pid}`);
  if (status.attempts > 0) lines.push(`连续失败：${status.attempts} 次`);
  if (status.lastError) lines.push(`最近错误：${status.lastError}`);
  if (status.url) {
    lines.push('', '工作台（含一次性 token，仅本机使用）：', status.url);
  } else {
    lines.push('', '工作台在服务就绪后可用；再次执行 /iflow 可重试启动。');
  }
  return lines.join('\n');
}

/**
 * 注册 GUI 入口：`/iflow` 斜杠命令。
 * 该命令同时承担「确保服务在跑 + 展示状态」两件事，失败时返回 error 结果。
 */
export function registerEntry(
  ctx: HostContext,
  logger: HostLogger,
  config: Required<Pick<Config, 'logEntryTrigger'>>,
  runtime: PluginRuntime,
): HostCommandDefinition {
  const definition: HostCommandDefinition = {
    name: 'iflow',
    description: '启动/查看 iflow 服务，并给出工作台入口',
    handler: async (): Promise<HostCommandResult> => {
      if (config.logEntryTrigger) {
        logger.info(`[iflow] command /iflow triggered (pid=${process.pid}, version=${IFLOW_VERSION})`);
      }
      const supervisor = runtime.supervisor;
      if (supervisor && supervisor.status().state !== 'running') {
        await supervisor.start().catch(() => undefined);
      }
      const status = runtime.status();
      return {
        kind: status?.state === 'failed' ? 'error' : 'success',
        text: statusText(status, runtime.managed),
      };
    },
  };
  ctx.commands.register(definition);
  return definition;
}

function createRuntime(
  ctx: HostContext,
  logger: HostLogger,
  config: Config,
  registered: string[],
  onReady: (supervisor: ServiceSupervisor) => void,
): PluginRuntime {
  const serviceConfig = config.service ?? {};
  const enabled = serviceConfig.enabled ?? true;
  if (!enabled) return { managed: false, status: () => undefined };

  const entry = serviceConfig.entry ?? defaultServiceEntry();
  const home = serviceConfig.home ?? defaultHome();
  if (!fs.existsSync(entry)) {
    logger.warn(`[iflow] 服务入口不存在，跳过生命周期管理: ${entry}`);
    return { managed: false, status: () => undefined };
  }

  const deps = realSupervisorDeps({
    home,
    entry,
    logger,
    ...(serviceConfig.maxAttempts === undefined ? {} : { maxAttempts: serviceConfig.maxAttempts }),
  });
  const supervisor = new ServiceSupervisor(deps);
  registered.push('service');
  // 启动失败不阻塞插件加载；状态由 /iflow 命令与日志反映。
  void supervisor
    .start()
    .then(() => onReady(supervisor))
    .catch((error: unknown) => {
      logger.error(`[iflow] 服务启动异常: ${error instanceof Error ? error.message : String(error)}`);
    });
  ctx.effect(() => () => {
    void supervisor.stop();
  }, 'iflow: service lifecycle');
  return { supervisor, managed: true, status: () => supervisor.status() };
}

/** cordis 插件入口。 */
export function apply(ctx: HostContext, config: Config = {}): void {
  const resolved = {
    logEntryTrigger: config.logEntryTrigger ?? true,
    printStartupBanner: config.printStartupBanner ?? true,
  };
  const logger = ctx.logger('iflow');
  const registered: string[] = [];

  // 会话管理器先创建（worker_wait 工具需要）；同步端口在服务就绪后绑定。
  let client: ServiceClient | undefined;
  let statusSync: WorkerStatusSync | undefined;
  let sessionSync: WorkerSessionSync | undefined;
  let usageSync: WorkerUsageSync | undefined;
  const sessions = new WorkerSessionManager({
    agents: ctx.agents,
    logger,
    ...(config.dispatch?.turnTimeoutMs === undefined ? {} : { timeoutMs: config.dispatch.turnTimeoutMs }),
    status: {
      update: (project, workerId, report) =>
        statusSync
          ? statusSync.update(project, workerId, report)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法同步工人状态')),
    },
    usage: {
      record: (project, workerId, samples) =>
        usageSync
          ? usageSync.record(project, workerId, samples)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法上报 usage')),
    },
    sessions: {
      start: (project, workerId, input) =>
        sessionSync
          ? sessionSync.start(project, workerId, input)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法登记工人会话')),
      end: (project, workerId, sessionId, input) =>
        sessionSync?.end
          ? sessionSync.end(project, workerId, sessionId, input)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法结束工人会话')),
    },
  });
  ctx.tools.register(createWorkerWaitTool(sessions));
  registered.push('tool:worker_wait');
  const toolRuntime = { getClient: () => client, sessions, logger };
  const collaborationTools = [
    ...createWorkerTools(toolRuntime),
    ...createHandoffTools(toolRuntime),
    ...createTemplateTools(toolRuntime),
    ...createChannelTools(toolRuntime),
    ...createBoardTools(toolRuntime),
    ...createWikiTools(toolRuntime),
  ];
  for (const tool of collaborationTools) {
    ctx.tools.register(tool);
    registered.push(`tool:${tool.name}`);
  }

  const pluginRuntime = createRuntime(ctx, logger, config, registered, (supervisor) => {
    const runtime = supervisor.runtimeFile();
    if (!runtime || client) return;
    try {
      client = createServiceClient({ runtime });
    } catch (error) {
      logger.error(`[iflow] 创建服务客户端失败: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    statusSync = createWorkerStatusSync(client);
    sessionSync = createWorkerSessionSync(client);
    usageSync = createWorkerUsageSync(client);
    if (config.dispatch?.enabled === false) return;
    const dispatch = config.dispatch ?? {};
    pluginRuntime.runner = new DispatchRunner({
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
    });
    pluginRuntime.runner.start();
    registered.push('dispatch');
    logger.info('[iflow] dispatch runner started');
  });
  pluginRuntime.sessions = sessions;

  registerEntry(ctx, logger, resolved, pluginRuntime);
  registered.push('command:iflow');

  ctx.effect(() => () => {
    void pluginRuntime.runner?.stop();
    void sessions.disposeAll();
  }, 'iflow: dispatch/session lifecycle');

  if (resolved.printStartupBanner) {
    process.stderr.write(
      `[iflow] plugin loaded name=${name} version=${IFLOW_VERSION} pid=${process.pid} registrations=${registered.join(',')}\n`,
    );
  }

  ctx.effect(() => {
    logger.info(
      `[iflow] plugin activated (version=${IFLOW_VERSION}, pid=${process.pid}, registrations=${registered.join(',')})`,
    );
    return () => {
      logger.info(`[iflow] plugin disposed (version=${IFLOW_VERSION}, pid=${process.pid})`);
    };
  }, 'iflow: lifecycle');
}

export { UI_PATH };
