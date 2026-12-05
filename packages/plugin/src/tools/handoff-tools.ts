import type { Handoff } from '@iflow/shared';
import type { HostToolDefinition } from '../host.js';
import {
  allowed,
  failure,
  idArg,
  loadCaller,
  projectPath,
  requirePermission,
  result,
  textTool,
  toMessage,
  type ToolRuntime,
  type ToolTextResult,
} from './common.js';

const STRING_ARRAY = {
  type: 'array',
  items: { type: 'string' },
} as const;

export function createHandoffTools(runtime: ToolRuntime): HostToolDefinition[] {
  return [
    textTool(
      'handoff_create',
      'Create a fixed-field handoff record from the current worker to another worker in the same project.',
      {
        type: 'object',
        properties: {
          toWorkerId: { type: 'string' },
          task: { type: 'string' },
          contextRefs: STRING_ARRAY,
          decisions: STRING_ARRAY,
          openQuestions: STRING_ARRAY,
          artifacts: STRING_ARRAY,
          nextActions: STRING_ARRAY,
          budgetSpentCents: { type: 'number', minimum: 0 },
        },
        required: ['toWorkerId', 'task', 'contextRefs', 'decisions', 'openQuestions', 'artifacts', 'nextActions'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'handoff_create') ?? requirePermission(caller, 'manageHandoffs');
        if (denied) return denied;
        const toWorkerId = idArg(args, 'toWorkerId');
        if (!toWorkerId) return failure('toWorkerId 必填');
        try {
          const handoff = await caller.client.request<Handoff>(projectPath(caller, '/handoffs'), {
            method: 'POST',
            body: { ...args, fromWorkerId: caller.workerId, toWorkerId },
          });
          return result(true, `交接记录已创建（${handoff.id}）。`, { id: handoff.id, toWorkerId: handoff.toWorkerId });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'handoff_list',
      'List handoff records in the current project, optionally filtered by worker/time.',
      {
        type: 'object',
        properties: {
          workerId: { type: 'string' },
          fromWorkerId: { type: 'string' },
          toWorkerId: { type: 'string' },
          since: { type: 'string' },
          until: { type: 'string' },
        },
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'handoff_list');
        if (denied) return denied;
        const query = new URLSearchParams();
        for (const key of ['workerId', 'fromWorkerId', 'toWorkerId', 'since', 'until'] as const) {
          const value = args[key];
          if (typeof value === 'string' && value.length > 0) query.set(key, value);
        }
        const suffix = [...query.keys()].length === 0 ? '' : `?${query.toString()}`;
        try {
          const response = await caller.client.request<{ items: Handoff[] }>(projectPath(caller, `/handoffs${suffix}`));
          return result(true, `共 ${response.items.length} 条交接记录。`, response.items);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),
  ];
}
