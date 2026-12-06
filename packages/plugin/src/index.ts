/**
 * @iflow/plugin —— dsh 侧 cordis 插件。
 *
 * P1：GUI 入口（`/iflow` 命令）+ 服务生命周期（探测/拉起/退避/优雅退出）。
 * P2：工人在宿主进程内跑（session manager）、`worker_wait` 工具、调度执行闭环。
 */
import fs from 'node:fs';
import { IFLOW_VERSION, UI_PATH, type RuntimeFile } from '@iflow/shared';
import type { HostCommandDefinition, HostContext, HostLogger } from './host.js';
import { createIflowCommand } from './command.js';
import { defaultHome, defaultServiceEntry, realSupervisorDeps } from './service/adapters.js';
import { ServiceBinding } from './service/binding.js';
import { ServiceSupervisor, type ServiceStatus } from './service/supervisor.js';
import { isStoppedByUser, stoppedMarkerPath } from './service/stopped.js';
import { WORKBENCH_OPEN_PATH, registerWorkbenchEntry } from './workbench-entry.js';
import type { DispatchRunner } from './dispatch/runner.js';
import { WorkerSessionManager } from './session/manager.js';
import { createWorkerWaitTool } from './tools/worker-wait.js';
import { createWorkerTools } from './tools/worker-tools.js';
import { createHandoffTools } from './tools/handoff-tools.js';
import { createChannelTools } from './tools/channel-tools.js';
import { createBoardTools } from './tools/board-tools.js';
import { createWikiTools } from './tools/wiki-tools.js';
import { createTemplateTools } from './tools/template-tools.js';
import { createHumanTools } from './tools/human-tools.js';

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
  /** 单 turn 等待上限；默认 15 分钟。 */
  turnTimeoutMs?: number;
  /** P0-3：上下文超过该值在 turn 边界新建会话；默认 160k。 */
  contextResetTokens?: number;
  /** P0-3：上下文超过该值只提醒；默认 120k。 */
  contextWarnTokens?: number;
  /** 可重试失败的退避。 */
  retryDelaysMs?: number[];
  /** 工人未配 preset 时的兜底；默认 standard。 */
  defaultPresetId?: string;
  /** 工人未配 model 时的兜底；默认 deepseek-flash。 */
  defaultModel?: string;
  /** DSH 要求 provider+model 成对；默认 deepseek-account。 */
  defaultProvider?: string;
  /**
   * 工人会话的权限预设（sandbox + approval 打包）；默认 `danger-full-access`
   * = 全盘可写 + 从不询问，避免无人值守的 turn 卡在审批弹窗。
   * 想保留审批门可配 `workspace-write`。
   */
  workerPermissionPreset?: string;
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
  /** 服务就绪绑定（client / 三个同步端口 / runner）的实际持有者。 */
  binding?: ServiceBinding;
  /** IFLOW_HOME（停止标记位置）；未托管服务时为空。 */
  home?: string;
  /** 是否由本插件管理服务进程（入口存在且未被配置关闭）。 */
  managed: boolean;
  status(): ServiceStatus | undefined;
  sessions?: WorkerSessionManager;
  /** 当前 runner（每次服务就绪都会重建；只读）。 */
  readonly runner?: DispatchRunner;
}

export { statusText } from './command.js';

/**
 * 注册 GUI 入口：`/iflow` 斜杠命令。
 * 子命令解析与「确保服务/启停/初始化」都在 command.ts；这里只做注册。
 */
export function registerEntry(
  ctx: HostContext,
  logger: HostLogger,
  config: Required<Pick<Config, 'logEntryTrigger'>>,
  runtime: PluginRuntime,
): HostCommandDefinition {
  const definition = createIflowCommand({ logger, logEntryTrigger: config.logEntryTrigger, runtime });
  ctx.commands.register(definition);
  return definition;
}

function createRuntime(
  ctx: HostContext,
  logger: HostLogger,
  config: Config,
  registered: string[],
  onReady: (runtime: RuntimeFile) => void | Promise<void>,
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

  const deps = {
    ...realSupervisorDeps({
      home,
      entry,
      logger,
      ...(serviceConfig.maxAttempts === undefined ? {} : { maxAttempts: serviceConfig.maxAttempts }),
    }),
    // T8.1：每次就绪（首次/崩溃重启/手动 restart/复用已运行实例）都通知插件重建绑定。
    onReady,
  };
  const supervisor = new ServiceSupervisor(deps);
  registered.push('service');
  // 用户用 /iflow stop 停过服务时尊重其意图：不自动拉起（重启宿主也不拉起）。
  if (isStoppedByUser(home)) {
    logger.info(`[iflow] 检测到用户停止标记 ${stoppedMarkerPath(home)}，跳过服务自动启动；执行 /iflow start 恢复`);
  } else {
    // 启动失败不阻塞插件加载；状态由 /iflow 命令与日志反映。
    void supervisor.start().catch((error: unknown) => {
      logger.error(`[iflow] 服务启动异常: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  ctx.effect(() => () => {
    // 只在用户 stop 时写停止标记；dispose（宿主退出/插件卸载）不写。
    void supervisor.stop();
  }, 'iflow: service lifecycle');
  return { supervisor, managed: true, home, status: () => supervisor.status() };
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
  // 用 ref 承接 binding：会话管理器的闭包在构造时还看不到 binding，
  // 但服务就绪回调永远晚于这里的赋值。
  const bindingRef: { current?: ServiceBinding } = {};
  const sessions = new WorkerSessionManager({
    agents: ctx.agents,
    logger,
    permissionPreset: config.dispatch?.workerPermissionPreset ?? 'danger-full-access',
    ...(config.dispatch?.turnTimeoutMs === undefined ? {} : { timeoutMs: config.dispatch.turnTimeoutMs }),
    status: {
      update: (project, workerId, report) =>
        bindingRef.current?.statusSync
          ? bindingRef.current.statusSync.update(project, workerId, report)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法同步工人状态')),
    },
    usage: {
      record: (project, workerId, samples) =>
        bindingRef.current?.usageSync
          ? bindingRef.current.usageSync.record(project, workerId, samples)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法上报 usage')),
    },
    sessions: {
      start: (project, workerId, input) =>
        bindingRef.current?.sessionSync
          ? bindingRef.current.sessionSync.start(project, workerId, input)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法登记工人会话')),
      end: (project, workerId, sessionId, input) =>
        bindingRef.current?.sessionSync?.end
          ? bindingRef.current.sessionSync.end(project, workerId, sessionId, input)
          : Promise.reject(new Error('iflow 服务尚未就绪，无法结束工人会话')),
    },
  });
  const binding = new ServiceBinding({ logger, sessions, ...(config.dispatch === undefined ? {} : { dispatch: config.dispatch }) });
  bindingRef.current = binding;
  ctx.tools.register(createWorkerWaitTool(sessions));
  registered.push('tool:worker_wait');
  const toolRuntime = { getClient: () => binding?.client, sessions, logger };
  const collaborationTools = [
    ...createWorkerTools(toolRuntime),
    ...createHandoffTools(toolRuntime),
    ...createTemplateTools(toolRuntime),
    ...createChannelTools(toolRuntime),
    ...createHumanTools(toolRuntime),
    ...createBoardTools(toolRuntime),
    ...createWikiTools(toolRuntime),
  ];
  for (const tool of collaborationTools) {
    ctx.tools.register(tool);
    registered.push(`tool:${tool.name}`);
  }

  const base = createRuntime(ctx, logger, config, registered, (runtime) => binding.attach(runtime));
  const pluginRuntime: PluginRuntime = {
    ...base,
    binding,
    sessions,
    get runner() {
      return binding?.runner;
    },
  };

  registerEntry(ctx, logger, resolved, pluginRuntime);
  registered.push('command:iflow');
  registerWorkbenchEntry(ctx, logger, pluginRuntime);
  registered.push(`route:${WORKBENCH_OPEN_PATH}`);

  ctx.effect(() => () => {
    void binding?.dispose();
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
