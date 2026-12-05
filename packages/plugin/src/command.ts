/**
 * `/iflow` 斜杠命令（P8 T8.2/T8.3）：解析 `rawInput` 的子命令，不新增命令名。
 *
 * 子命令：`status` / `start` / `restart` / `stop` / `init [slug] [rootPath]`。
 * 停止语义（§7）：`stop` 写 `<IFLOW_HOME>/.stopped` 并停服务；插件加载时看到标记
 * 就跳过自动启动（重启宿主也不拉起）；`start`/`restart` 清标记。
 */
import path from 'node:path';
import { IFLOW_VERSION, PROJECT_SLUG_PATTERN } from '@iflow/shared';
import type { HostCommandDefinition, HostCommandResult, HostLogger } from './host.js';
import { initializeProject } from './init.js';
import type { ServiceBinding } from './service/binding.js';
import { ServiceClientError, type ServiceClient } from './service/client.js';
import type { ServiceSupervisor, ServiceStatus } from './service/supervisor.js';
import { clearStopped, isStoppedByUser, readStoppedMarker, stoppedMarkerPath, markStopped } from './service/stopped.js';

export const IFLOW_USAGE = [
  '用法：',
  '/iflow                          查看服务状态（未运行且未被用户停止时自动启动）',
  '/iflow status                   查看状态',
  '/iflow start                    启动服务（清除「用户停止」标记）',
  '/iflow restart                  重启服务（插件侧会重建 client 与调度）',
  '/iflow stop                     停止服务；重启 DSH 宿主也不会自动拉起',
  '/iflow init [slug] [rootPath]   建项目 + dev 工人 + general 频道（幂等）',
].join('\n');

export const IFLOW_SUBCOMMANDS = ['status', 'start', 'restart', 'stop', 'init'] as const;
export type IflowSubcommand = (typeof IFLOW_SUBCOMMANDS)[number];

export interface ParsedCommandLine {
  /** 已识别的子命令；裸 `/iflow` 时为空。 */
  subcommand?: IflowSubcommand;
  /** 第一个 token 不是已知子命令（也不是 help）。 */
  unknown?: string;
  /** `help` / `--help` / `-h`。 */
  help: boolean;
  /** 子命令之后的参数（已按引号切分）。 */
  args: string[];
}

/** 按空白切分，支持 `"带空格的路径"` 与 `'单引号'`。 */
export function tokenizeCommandLine(rawInput: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/gu;
  for (const match of rawInput.matchAll(pattern)) {
    const token = match[1] ?? match[2] ?? match[3] ?? '';
    if (token.length > 0) tokens.push(token);
  }
  return tokens;
}

export function parseCommandLine(rawInput: string): ParsedCommandLine {
  const tokens = tokenizeCommandLine(rawInput.trim());
  const first = tokens[0]?.toLowerCase();
  if (first === undefined) return { help: false, args: [] };
  if (first === 'help' || first === '--help' || first === '-h') return { help: true, args: [] };
  if ((IFLOW_SUBCOMMANDS as readonly string[]).includes(first)) {
    return { subcommand: first as IflowSubcommand, help: false, args: tokens.slice(1) };
  }
  return { unknown: tokens[0] ?? first, help: false, args: tokens.slice(1) };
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
    lines.push('', '工作台在服务就绪后可用；执行 /iflow start 可重试启动。');
  }
  return lines.join('\n');
}

/** 命令侧需要的最小运行时面（`PluginRuntime` 结构化兼容）。 */
export interface CommandRuntime {
  supervisor?: ServiceSupervisor;
  binding?: ServiceBinding;
  /** IFLOW_HOME（`.stopped` 标记位置）；未托管时为空。 */
  home?: string;
  managed: boolean;
  status(): ServiceStatus | undefined;
}

export interface IflowCommandOptions {
  logger: HostLogger;
  /** 每次命令触发写一行可识别日志。 */
  logEntryTrigger: boolean;
  runtime: CommandRuntime;
}

function failure(message: string): HostCommandResult {
  return { kind: 'error', text: message };
}

function describe(error: unknown): string {
  if (error instanceof ServiceClientError) return `${error.code}${error.status ? `（HTTP ${error.status}）` : ''}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

/** 停止标记的可读提示（只在标记存在时调用）。 */
function stoppedHint(runtime: CommandRuntime): string {
  const home = runtime.home;
  if (!home) return '';
  const marker = readStoppedMarker(home);
  const at = marker ? `（${marker.stoppedAt}）` : '';
  return `服务被用户停止${at}：重启 DSH 宿主也不会自动拉起；先执行 /iflow start 恢复。标记文件：${stoppedMarkerPath(home)}`;
}

async function currentClient(runtime: CommandRuntime): Promise<ServiceClient | undefined> {
  const supervisor = runtime.supervisor;
  const binding = runtime.binding;
  if (!supervisor || !binding) return undefined;
  return binding.ensure(supervisor.runtimeFile());
}

export function createIflowCommand(options: IflowCommandOptions): HostCommandDefinition {
  const { logger, runtime } = options;

  const statusResult = (): HostCommandResult => {
    const status = runtime.status();
    const parts = [statusText(status, runtime.managed)];
    if (runtime.managed && runtime.home && isStoppedByUser(runtime.home)) {
      parts.push('', stoppedHint(runtime));
    }
    return { kind: status?.state === 'failed' ? 'error' : 'success', text: parts.join('\n') };
  };

  const ensureStarted = async (): Promise<void> => {
    const supervisor = runtime.supervisor;
    if (!supervisor) return;
    if (supervisor.status().state !== 'running') await supervisor.start();
  };

  const runInit = async (args: string[]): Promise<HostCommandResult> => {
    if (args.length > 2) return failure(`参数过多。\n\n${IFLOW_USAGE}`);
    const slug = (args[0] ?? 'iflow').trim();
    if (!new RegExp(PROJECT_SLUG_PATTERN, 'u').test(slug)) {
      return failure(`slug 不合法：${slug}（只允许小写字母/数字/连字符，2–63 位）`);
    }
    const rootPath = args[1] === undefined ? undefined : path.resolve(args[1]);
    if (!runtime.supervisor) return failure('iflow 服务管理未启用，无法初始化项目。');
    if (runtime.home && isStoppedByUser(runtime.home)) {
      return failure(`无法初始化：${stoppedHint(runtime)}`);
    }
    await ensureStarted().catch(() => undefined);
    const client = await currentClient(runtime);
    if (!client) {
      return failure('iflow 服务尚未就绪，无法建项目；执行 /iflow status 查看原因后重试。');
    }
    try {
      const result = await initializeProject(client, { slug, name: slug, ...(rootPath === undefined ? {} : { rootPath }) });
      const url = runtime.status()?.url;
      const lines = [result.text];
      if (rootPath !== undefined && result.project.rootPath !== rootPath) {
        lines.push(`注意：项目根目录以已登记为准（${result.project.rootPath}），与请求的 ${rootPath} 不同。`);
      }
      lines.push(
        url ? `工作台：${url}` : '工作台：服务就绪后可用（/iflow status 查看）。',
        '下一步：侧栏点 iflow 打开工作台；或在聊天里直接让模型建工人/开频道。',
      );
      return { kind: 'success', text: lines.join('\n') };
    } catch (error) {
      return failure(
        `初始化失败：${describe(error)}\n可重试：/iflow init ${slug}${rootPath === undefined ? '' : ` "${rootPath}"`}`,
      );
    }
  };

  return {
    name: 'iflow',
    description: 'iflow 服务状态/启动/重启/停止，以及一条命令初始化项目',
    input: { hint: '[status|start|restart|stop|init [slug] [rootPath]]' },
    handler: async ({ rawInput }): Promise<HostCommandResult> => {
      const parsed = parseCommandLine(rawInput ?? '');
      if (options.logEntryTrigger) {
        logger.info(
          `[iflow] command /iflow triggered (sub=${parsed.subcommand ?? (parsed.help ? 'help' : 'status')}, pid=${process.pid}, version=${IFLOW_VERSION})`,
        );
      }
      if (parsed.help) return { kind: 'success', text: IFLOW_USAGE };
      if (parsed.unknown !== undefined) {
        return failure(`未知子命令：${parsed.unknown}\n\n${IFLOW_USAGE}`);
      }
      if (!runtime.managed) {
        if (parsed.subcommand === undefined || parsed.subcommand === 'status') {
          return { kind: 'success', text: statusText(runtime.status(), false) };
        }
        return failure('iflow 服务管理未启用（config.service.enabled=false 或服务入口缺失），无法执行该子命令。');
      }

      switch (parsed.subcommand) {
        case 'status':
          return statusResult();
        case 'stop': {
          const supervisor = runtime.supervisor;
          if (!supervisor) return failure('iflow 服务管理未启用，无法停止服务。');
          const before = supervisor.status();
          if (runtime.home) markStopped(runtime.home, { pid: process.pid });
          await supervisor.stop();
          const status = runtime.status();
          return {
            kind: 'success',
            text: [
              `iflow 服务已停止${before.port ? `（原端口 127.0.0.1:${before.port}）` : ''}。`,
              `已写入用户停止标记（status=${status?.state ?? 'stopped'}）。`,
              '重启 DSH 宿主也不会自动拉起；执行 /iflow start 恢复。',
            ].join('\n'),
          };
        }
        case 'start': {
          const supervisor = runtime.supervisor;
          if (!supervisor) return failure('iflow 服务管理未启用，无法启动服务。');
          if (runtime.home) clearStopped(runtime.home);
          await supervisor.start().catch((error: unknown) => {
            logger.error(`[iflow] 启动服务失败: ${describe(error)}`);
          });
          const client = await currentClient(runtime);
          const result = statusResult();
          const lines = [result.text];
          if (!client) lines.push('', '提示：服务端口已就绪但插件侧 client 仍未建立，执行 /iflow status 或重启宿主。');
          else lines.push('', '插件侧 client 已重建，工具调用可用。');
          return { kind: result.kind, text: lines.join('\n') };
        }
        case 'restart': {
          const supervisor = runtime.supervisor;
          if (!supervisor) return failure('iflow 服务管理未启用，无法重启服务。');
          if (runtime.home) clearStopped(runtime.home);
          await supervisor.restart().catch((error: unknown) => {
            logger.error(`[iflow] 重启服务失败: ${describe(error)}`);
          });
          const client = await currentClient(runtime);
          const status = runtime.status();
          const lines = [statusText(status, true)];
          if (client) lines.push('', '插件侧 client 已重建（新 token），工具调用可用。');
          else lines.push('', '警告：client 仍未建立，工具调用可能失败；执行 /iflow status 查看。');
          return { kind: status?.state === 'failed' ? 'error' : 'success', text: lines.join('\n') };
        }
        case 'init':
          return runInit(parsed.args);
        case undefined: {
          if (runtime.home && isStoppedByUser(runtime.home)) return statusResult();
          await ensureStarted().catch((error: unknown) => {
            logger.error(`[iflow] 启动服务失败: ${describe(error)}`);
          });
          return statusResult();
        }
        default:
          return failure(`未知子命令。\n\n${IFLOW_USAGE}`);
      }
    },
  };
}
