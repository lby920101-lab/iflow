import type { Worker } from '@iflow/shared';
import type { HostToolDefinition } from '../host.js';
import type { WorkerSessionInfo } from '../session/manager.js';
import {
  allowed,
  failure,
  idArg,
  loadCaller,
  projectPath,
  requirePermission,
  result,
  stringArg,
  textTool,
  toMessage,
  type CallerContext,
  type ToolRuntime,
  type ToolTextResult,
} from './common.js';

async function getWorker(caller: CallerContext, workerId: string): Promise<Worker> {
  return caller.client.request<Worker>(projectPath(caller, `/workers/${encodeURIComponent(workerId)}`));
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

async function reportStatus(
  caller: CallerContext,
  worker: Worker,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<Worker> {
  const response = await caller.client.request<{ worker: Worker }>(
    projectPath(caller, `/workers/${encodeURIComponent(worker.id)}/status`),
    { method: 'POST', body: { status, statusVersion: worker.statusVersion, ...extra } },
  );
  return response.worker;
}

export function createWorkerTools(runtime: ToolRuntime): HostToolDefinition[] {
  return [
    textTool(
      'worker_list',
      'List workers in the current project (id, name, kind, status, preset, model).',
      { type: 'object', properties: {}, additionalProperties: false },
      async (_args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_list');
        if (denied) return denied;
        try {
          const response = await caller.client.request<{ items: Worker[] }>(projectPath(caller, '/workers'));
          return result(
            true,
            `共 ${response.items.length} 个工人。`,
            response.items.map((worker) => ({
              id: worker.id,
              name: worker.name,
              kind: worker.kind,
              status: worker.status,
              presetId: worker.presetId,
              model: worker.model,
            })),
          );
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_get',
      'Get one worker in the current project.',
      {
        type: 'object',
        properties: { workerId: { type: 'string' } },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_get');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        try {
          return result(true, 'ok', await getWorker(caller, workerId));
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_create',
      'Create a worker in the current project (HR permission required).',
      {
        type: 'object',
        properties: {
          name: { type: 'string' },
          kind: { type: 'string', enum: ['normal', 'hr'] },
          persona: { type: 'string' },
          presetId: { type: 'string' },
          model: { type: 'string' },
          templateId: { type: 'string' },
          skills: { type: 'array', items: { type: 'string' } },
        },
        required: ['name'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_create') ?? requirePermission(caller, 'createWorker');
        if (denied) return denied;
        const name = stringArg(args, 'name')?.trim();
        if (!name) return failure('name 必填');
        try {
          const worker = await caller.client.request<Worker>(projectPath(caller, '/workers'), {
            method: 'POST',
            body: {
              name,
              ...(stringArg(args, 'kind') ? { kind: stringArg(args, 'kind') } : {}),
              ...(stringArg(args, 'persona') ? { persona: stringArg(args, 'persona') } : {}),
              ...(stringArg(args, 'presetId') ? { presetId: stringArg(args, 'presetId') } : {}),
              ...(stringArg(args, 'model') ? { model: stringArg(args, 'model') } : {}),
              ...(stringArg(args, 'templateId') ? { templateId: stringArg(args, 'templateId') } : {}),
              ...(Array.isArray(args.skills) ? { skills: args.skills } : {}),
            },
          });
          return result(true, `已创建工人 ${worker.name}（${worker.id}）。`, {
            id: worker.id,
            name: worker.name,
            status: worker.status,
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_update',
      'Update a worker in the current project (self or HR). `sessionPolicy.perTask` enables task-level sessions.',
      {
        type: 'object',
        properties: {
          workerId: { type: 'string' },
          name: { type: 'string' },
          persona: { type: 'string' },
          presetId: { type: 'string' },
          model: { type: 'string' },
          tools: { type: 'object' },
          skills: { type: 'array', items: { type: 'string' } },
          listenPolicy: { type: 'object' },
          sessionPolicy: {
            type: 'object',
            properties: { perTask: { type: 'boolean' } },
            additionalProperties: false,
          },
        },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_update');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        if (workerId !== caller.workerId) {
          const permission = requirePermission(caller, 'createWorker');
          if (permission) return permission;
        }
        const body: Record<string, unknown> = {};
        for (const key of ['name', 'persona', 'presetId', 'model', 'tools', 'skills', 'listenPolicy', 'sessionPolicy'] as const) {
          const value = args[key];
          if (value !== undefined) body[key] = value;
        }
        if (Object.keys(body).length === 0) return failure('没有要更新的字段');
        try {
          const worker = await caller.client.request<Worker>(
            projectPath(caller, `/workers/${encodeURIComponent(workerId)}`),
            { method: 'PATCH', body },
          );
          return result(true, `已更新工人 ${worker.name}。`, { id: worker.id, name: worker.name });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_interrupt',
      'Interrupt a running worker turn (self always; others need interruptOthers).',
      {
        type: 'object',
        properties: { workerId: { type: 'string' } },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_interrupt');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        if (workerId !== caller.workerId) {
          const permission = requirePermission(caller, 'interruptOthers');
          if (permission) return permission;
          try {
            await getWorker(caller, workerId);
          } catch (error) {
            return failure(toMessage(error));
          }
        }
        try {
          await runtime.sessions.interrupt(workerId);
          return result(true, `已中断工人 ${workerId} 的当前 turn。`);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_restart',
      'Restart a worker session: soft waits for the current turn, hard interrupts immediately (idempotent).',
      {
        type: 'object',
        properties: {
          workerId: { type: 'string' },
          mode: { type: 'string', enum: ['soft', 'hard'] },
        },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_restart');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        if (workerId !== caller.workerId) {
          const permission = requirePermission(caller, 'interruptOthers');
          if (permission) return permission;
          try {
            await getWorker(caller, workerId);
          } catch (error) {
            return failure(toMessage(error));
          }
        }
        const mode = stringArg(args, 'mode') === 'hard' ? 'hard' : 'soft';
        try {
          const info: WorkerSessionInfo = await runtime.sessions.restart(workerId, mode);
          return result(true, `已${mode === 'hard' ? '硬' : '软'}重启工人 ${workerId}。`, {
            sessionId: info.sessionId,
            statusVersion: info.statusVersion,
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_stop',
      'Stop a worker: interrupt its turn and set status paused.',
      {
        type: 'object',
        properties: { workerId: { type: 'string' } },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_stop');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        if (workerId !== caller.workerId) {
          const permission = requirePermission(caller, 'interruptOthers');
          if (permission) return permission;
        }
        try {
          const worker = await getWorker(caller, workerId);
          if (worker.status !== 'paused') {
            if (runtime.sessions.info(workerId)) await runtime.sessions.interrupt(workerId);
            const latest = await getWorker(caller, workerId);
            if (latest.status !== 'paused') await reportStatus(caller, latest, 'paused');
          }
          return result(true, `工人 ${workerId} 已暂停。`);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_start',
      'Resume a paused/attention/waiting worker to idle so the dispatcher can pick work.',
      {
        type: 'object',
        properties: { workerId: { type: 'string' } },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_start');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        if (workerId !== caller.workerId) {
          const permission = requirePermission(caller, 'createWorker');
          if (permission) return permission;
        }
        try {
          const worker = await getWorker(caller, workerId);
          if (worker.status === 'idle' || worker.status === 'running') {
            return result(true, `工人 ${workerId} 已在 ${worker.status}。`);
          }
          await reportStatus(caller, worker, 'idle');
          return result(true, `工人 ${workerId} 已恢复为 idle。`);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'worker_budget_set',
      'Set a worker budget (HR permission required; this is the budget field the HR skill uses). totalCents=null means unlimited; period defaults to total.',
      {
        type: 'object',
        properties: {
          workerId: { type: 'string' },
          totalCents: { type: 'number' },
          perTaskCents: { type: 'number' },
          period: { type: 'string', enum: ['total', 'day', 'week', 'month'] },
        },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'worker_budget_set') ?? requirePermission(caller, 'createWorker');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        const totalCents = numberArg(args, 'totalCents');
        const perTaskCents = numberArg(args, 'perTaskCents');
        const period = stringArg(args, 'period');
        if (totalCents === undefined && perTaskCents === undefined && period === undefined) {
          return failure('至少要给 totalCents / perTaskCents / period 之一');
        }
        try {
          const budget = await caller.client.request<Record<string, unknown>>(
            projectPath(caller, `/workers/${encodeURIComponent(workerId)}/budget`),
            {
              method: 'PATCH',
              body: {
                ...(totalCents === undefined ? {} : { totalCents }),
                ...(perTaskCents === undefined ? {} : { perTaskCents }),
                ...(period === undefined ? {} : { period }),
              },
            },
          );
          return result(true, `工人 ${workerId} 预算已更新。`, {
            totalCents: budget.totalCents,
            perTaskCents: budget.perTaskCents,
            period: budget.period,
            remainingCents: budget.remainingCents,
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),
  ];
}
