import type { Worker } from '@iflow/shared';
import { isWorkerToolAllowed, workerPermissions } from '@iflow/shared';
import type { HostLogger, HostToolDefinition, ToolExecution } from '../host.js';
import type { ServiceClient } from '../service/client.js';
import { ServiceClientError } from '../service/client.js';
import type { WorkerSessionManager } from '../session/manager.js';

export interface ToolRuntime {
  getClient(): ServiceClient | undefined;
  sessions: WorkerSessionManager;
  logger: HostLogger;
}

export interface ToolTextResult {
  ok: boolean;
  message: string;
  /** JSON 字符串（模型/UI 可解析）；无数据时为空字符串。 */
  data: string;
}

export interface CallerContext {
  client: ServiceClient;
  worker: Worker;
  workerId: string;
  project: string;
}

export function result(ok: boolean, message: string, data?: unknown): ToolTextResult {
  return { ok, message, data: data === undefined ? '' : JSON.stringify(data) };
}

export function failure(message: string): ToolTextResult {
  return result(false, message);
}

export function outputSchema(): HostToolDefinition['output'] {
  return {
    schema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        message: { type: 'string' },
        data: { type: 'string' },
      },
      required: ['ok', 'message', 'data'],
      additionalProperties: false,
    },
    render: (_args, value) => {
      const typed = value as ToolTextResult;
      const text = typed.data.length > 0 ? `${typed.message}\n${typed.data}` : typed.message;
      return [{ type: 'text', text }];
    },
  };
}

export function textTool(
  name: string,
  description: string,
  parameters: HostToolDefinition['parameters'],
  execute: (args: Record<string, unknown>, exec: ToolExecution) => Promise<ToolTextResult>,
): HostToolDefinition {
  return { name, description, parameters, output: outputSchema(), execute };
}

/** 找到调用工具的那个 iflow 工人（会话 → worker → worker 记录）。 */
export async function loadCaller(
  runtime: ToolRuntime,
  exec: ToolExecution,
): Promise<CallerContext | ToolTextResult> {
  const sessionId = exec.agent?.id;
  const workerId = sessionId ? runtime.sessions.workerIdForSession(sessionId) : undefined;
  if (!workerId) return failure('该工具只能在 iflow 工人的会话里使用。');
  const info = runtime.sessions.info(workerId);
  if (!info) return failure('找不到当前工人的会话上下文。');
  const client = runtime.getClient();
  if (!client) return failure('iflow 服务尚未就绪，请稍后重试。');
  try {
    const worker = await client.request<Worker>(
      `/v1/projects/${encodeURIComponent(info.project)}/workers/${encodeURIComponent(workerId)}`,
    );
    return { client, worker, workerId, project: info.project };
  } catch (error) {
    return failure(toMessage(error));
  }
}

export function allowed(caller: CallerContext, toolName: string): ToolTextResult | undefined {
  return isWorkerToolAllowed(caller.worker, toolName) ? undefined : failure(`工具 ${toolName} 被该工人的策略禁用。`);
}

export function requirePermission(
  caller: CallerContext,
  permission: 'createWorker' | 'interruptOthers' | 'manageTemplates' | 'manageHandoffs',
): ToolTextResult | undefined {
  if (workerPermissions(caller.worker)[permission]) return undefined;
  return failure(`当前工人没有权限：${permission}`);
}

export function projectPath(caller: CallerContext, suffix: string): string {
  return `/v1/projects/${encodeURIComponent(caller.project)}${suffix}`;
}

export function toMessage(error: unknown): string {
  if (error instanceof ServiceClientError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function idArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' ? value : undefined;
}
