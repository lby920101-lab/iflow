/**
 * @iflow/plugin —— dsh 侧 cordis 插件。
 *
 * P0 只做三件事：证明能被 profile 加载、能注册 GUI 入口（`/iflow` 命令）、
 * 能注册一个验证工具（`iflow_ping`）。服务生命周期、消息桥、预算采集在 P1 起实现。
 */
import { IFLOW_VERSION, UI_PATH } from '@iflow/shared';
import type {
  HostCommandDefinition,
  HostContext,
  HostLogger,
  HostToolDefinition,
} from './host.js';

/** cordis 插件名（出现在加载日志与 fiber 名称里）。 */
export const name = 'iflow';

/** 依赖的宿主服务：命令面与工具面（dsh-base 均已提供）。 */
export const inject = ['commands', 'tools'] as const;

/** 插件配置；P0 只有日志开关。 */
export interface Config {
  /**
   * 是否在每次命令触发时向宿主日志写一行可识别标记。
   * 默认 true —— V1.3 的「可识别日志」验收依赖它。
   */
  logEntryTrigger?: boolean;
  /**
   * 是否在加载时向宿主 stderr 打一行启动横幅。
   * P0 必需：出厂组合没有 logger → 控制台 exporter（doc/p0/dsh-plugin-api.md §2），
   * 只有 stderr 能被 V1.2 的验收脚本读到。P1 接入正式诊断后默认关闭。
   */
  printStartupBanner?: boolean;
}

const COMMAND_NAME = 'iflow';

/** `/iflow` 的返回文案（P0 不拉服务，只暴露入口）。 */
export function entryText(): string {
  return [
    `iflow ${IFLOW_VERSION} · 入口已就绪（P0）`,
    '',
    'P0 只验证插件加载与入口注册；服务托管的工作台（127.0.0.1 随机端口 + 本地 token）将在 P1 接管此入口。',
    `工作台路径预留为 ${UI_PATH}（由服务提供，P1 起可用）。`,
  ].join('\n');
}

/**
 * 注册 GUI 入口：`/iflow` 斜杠命令。
 *
 * 选斜杠命令而不是客户端插件的原因见 ADR-1「GUI 入口」：命令面由宿主插件直接注册，
 * 不需要构建浏览器产物，满足 D9「插件只放入口」且成本最低。
 */
export function registerEntry(
  ctx: HostContext,
  logger: HostLogger,
  config: Required<Config>,
): HostCommandDefinition {
  const definition: HostCommandDefinition = {
    name: COMMAND_NAME,
    description: '打开 iflow 工作台入口（P0 占位）',
    handler: () => {
      if (config.logEntryTrigger) {
        logger.info(`[iflow] command /${COMMAND_NAME} triggered (pid=${process.pid}, version=${IFLOW_VERSION})`);
      }
      return { kind: 'success', text: entryText() };
    },
  };
  ctx.commands.register(definition);
  return definition;
}

/**
 * 注册验证工具 `iflow_ping`（P0 delta；验证 ctx.tools.register 链路后删除）。
 * 不 import `@deepseek-ai/dsh-tools`：`register()` 只校验形状，工具对象可直接字面量构造。
 */
export function registerPingTool(ctx: HostContext): HostToolDefinition {
  const definition: HostToolDefinition = {
    name: 'iflow_ping',
    description: 'P0 验证工具：返回 iflow 插件的版本与宿主 pid。P0 结束后移除。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          version: { type: 'string' },
          pid: { type: 'number' },
        },
        required: ['ok', 'version', 'pid'],
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute() {
      return { ok: true, version: IFLOW_VERSION, pid: process.pid };
    },
  };
  ctx.tools.register(definition);
  return definition;
}

/** cordis 插件入口。 */
export function apply(ctx: HostContext, config: Config = {}): void {
  const resolved: Required<Config> = {
    logEntryTrigger: config.logEntryTrigger ?? true,
    printStartupBanner: config.printStartupBanner ?? true,
  };
  const logger = ctx.logger('iflow');
  const registered: string[] = [];

  registerEntry(ctx, logger, resolved);
  registered.push(`command:${COMMAND_NAME}`);
  registerPingTool(ctx);
  registered.push('tool:iflow_ping');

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
