import { WAIT_REASONS, type WaitReason } from '@iflow/shared';
import type { HostToolDefinition } from '../host.js';
import type { WorkerSessionManager } from '../session/manager.js';

export interface WorkerWaitToolResult {
  ok: boolean;
  message: string;
  /** ISO 时间；未指定超时时为空字符串（DSH output schema 不支持 type 数组）。 */
  waitUntil: string;
}

const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 24 * 60 * 60_000;

function parseArgs(args: Record<string, unknown>): { reason: WaitReason; timeoutMs?: number; note?: string } | undefined {
  const reason = args.reason;
  if (typeof reason !== 'string' || !(WAIT_REASONS as readonly string[]).includes(reason)) return undefined;
  const timeoutRaw = args.timeout_ms;
  if (timeoutRaw !== undefined) {
    if (typeof timeoutRaw !== 'number' || !Number.isInteger(timeoutRaw) || timeoutRaw < MIN_TIMEOUT_MS || timeoutRaw > MAX_TIMEOUT_MS) {
      return undefined;
    }
  }
  const note = args.note;
  if (note !== undefined && (typeof note !== 'string' || note.length > 2_000)) return undefined;
  return {
    reason: reason as WaitReason,
    ...(timeoutRaw === undefined ? {} : { timeoutMs: timeoutRaw as number }),
    ...(note === undefined ? {} : { note: note as string }),
  };
}

/**
 * `worker_wait` 工具（T2.13）。
 *
 * 工人在 turn 内登记等待原因与可选超时；turn 结束后由会话管理器上报
 * `waiting(reason)`（释放租约），超时定时器转 `attention(timeout)`。
 * 新请求到达时由服务唤醒为 `idle` 并重新排队（interactive 优先）。
 */
export function createWorkerWaitTool(manager: WorkerSessionManager): HostToolDefinition {
  return {
    name: 'worker_wait',
    description:
      'Register that this worker is waiting for an external signal (worker message / user decision / external signal / time window). Takes effect after the current turn; optional timeout moves the worker to attention(timeout).',
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          enum: [...WAIT_REASONS],
          description: 'Why this worker is waiting.',
        },
        timeout_ms: {
          type: 'integer',
          minimum: MIN_TIMEOUT_MS,
          maximum: MAX_TIMEOUT_MS,
          description: 'Optional timeout in milliseconds (1s–24h). On expiry the worker enters attention(timeout).',
        },
        note: {
          type: 'string',
          maxLength: 2_000,
          description: 'Optional human-readable note for logs/UI.',
        },
      },
      required: ['reason'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          waitUntil: { type: 'string' },
        },
        required: ['ok', 'message', 'waitUntil'],
        additionalProperties: false,
      },
      render: (_args, value) => {
        const result = value as WorkerWaitToolResult;
        return [{ type: 'text', text: result.message }];
      },
    },
    execute: async (args, exec): Promise<WorkerWaitToolResult> => {
      const sessionId = exec.agent?.id;
      const workerId = sessionId ? manager.workerIdForSession(sessionId) : undefined;
      if (!workerId) {
        return { ok: false, message: 'worker_wait 只能在 iflow 工人的会话里使用。', waitUntil: '' };
      }
      const parsed = parseArgs(args);
      if (!parsed) {
        return {
          ok: false,
          message: `参数不合法：reason 必须是 ${WAIT_REASONS.join('/')}；timeout_ms 必须在 1s–24h。`,
          waitUntil: '',
        };
      }
      await manager.registerWait(workerId, parsed);
      const waitUntil = parsed.timeoutMs === undefined ? '' : new Date(Date.now() + parsed.timeoutMs).toISOString();
      return {
        ok: true,
        message: `已登记等待（${parsed.reason}${parsed.timeoutMs === undefined ? '' : `，超时 ${parsed.timeoutMs}ms`}），将在当前 turn 结束后生效。`,
        waitUntil,
      };
    },
  };
}
