import type { Worker, WorkerTemplate } from '@iflow/shared';
import type { HostToolDefinition } from '../host.js';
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
  type ToolRuntime,
  type ToolTextResult,
} from './common.js';

const JSON_OBJECT = { type: 'object' } as const;
const KIND = { type: 'string', enum: ['normal', 'hr'] } as const;
const SKILLS = { type: 'array', items: { type: 'string' } } as const;

export function createTemplateTools(runtime: ToolRuntime): HostToolDefinition[] {
  return [
    textTool(
      'template_list',
      'List worker templates in the current project.',
      { type: 'object', properties: {}, additionalProperties: false },
      async (_args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'template_list');
        if (denied) return denied;
        try {
          const response = await caller.client.request<{ items: WorkerTemplate[] }>(
            projectPath(caller, '/templates'),
          );
          return result(true, `共 ${response.items.length} 个模板。`, response.items);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'template_get',
      'Get one worker template in the current project.',
      {
        type: 'object',
        properties: { templateId: { type: 'string' } },
        required: ['templateId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'template_get');
        if (denied) return denied;
        const templateId = idArg(args, 'templateId');
        if (!templateId) return failure('templateId 必填');
        try {
          const template = await caller.client.request<WorkerTemplate>(
            projectPath(caller, `/templates/${encodeURIComponent(templateId)}`),
          );
          return result(true, `模板 ${template.name}（${template.kind}）。`, template);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'template_create',
      'Create a worker template (HR permission required); it carries kind/preset/tools/skills/roleplay/listen policy. skills is a list of kebab-case skill names to prioritize for workers hired from this template; add project skills via the workbench templates page or GET /v1/projects/{slug}/skills. Recommended listenPolicy: {"level":"mention"} for shared channels, "silent" for noisy ones, "full" only for core collaborators; workers may adjust at runtime via channel_set_listen_level (audited).',
      {
        type: 'object',
        properties: {
          name: { type: 'string' },
          kind: KIND,
          persona: { type: 'string' },
          presetId: { type: 'string' },
          model: { type: 'string' },
          tools: JSON_OBJECT,
          skills: SKILLS,
          listenPolicy: JSON_OBJECT,
          roleplay: JSON_OBJECT,
          defaultBudget: JSON_OBJECT,
        },
        required: ['name'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'template_create') ?? requirePermission(caller, 'manageTemplates');
        if (denied) return denied;
        try {
          const template = await caller.client.request<WorkerTemplate>(projectPath(caller, '/templates'), {
            method: 'POST',
            body: args,
          });
          return result(true, `模板已创建（${template.id}）。`, { id: template.id, name: template.name });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'template_update',
      'Update a worker template (HR permission required).',
      {
        type: 'object',
        properties: {
          templateId: { type: 'string' },
          name: { type: 'string' },
          kind: KIND,
          persona: { type: 'string' },
          presetId: { type: 'string' },
          model: { type: 'string' },
          tools: JSON_OBJECT,
          skills: SKILLS,
          listenPolicy: JSON_OBJECT,
          roleplay: JSON_OBJECT,
          defaultBudget: JSON_OBJECT,
        },
        required: ['templateId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'template_update') ?? requirePermission(caller, 'manageTemplates');
        if (denied) return denied;
        const templateId = idArg(args, 'templateId');
        if (!templateId) return failure('templateId 必填');
        const body = { ...args };
        delete body.templateId;
        try {
          const template = await caller.client.request<WorkerTemplate>(
            projectPath(caller, `/templates/${encodeURIComponent(templateId)}`),
            { method: 'PATCH', body },
          );
          return result(true, `模板已更新（${template.id}）。`, { id: template.id, name: template.name });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'template_delete',
      'Delete a worker template (HR permission required).',
      {
        type: 'object',
        properties: { templateId: { type: 'string' } },
        required: ['templateId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'template_delete') ?? requirePermission(caller, 'manageTemplates');
        if (denied) return denied;
        const templateId = idArg(args, 'templateId');
        if (!templateId) return failure('templateId 必填');
        try {
          await caller.client.request(projectPath(caller, `/templates/${encodeURIComponent(templateId)}`), {
            method: 'DELETE',
          });
          return result(true, `模板已删除（${templateId}）。`);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'template_from_worker',
      'Create a worker template from an existing worker (HR permission required): captures persona/preset/model/tools/skills/roleplay/listen policy and kind, so a proven configuration can be reused for hiring.',
      {
        type: 'object',
        properties: {
          workerId: { type: 'string' },
          name: { type: 'string' },
          kind: KIND,
        },
        required: ['workerId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'template_from_worker') ?? requirePermission(caller, 'manageTemplates');
        if (denied) return denied;
        const workerId = idArg(args, 'workerId');
        if (!workerId) return failure('workerId 必填');
        try {
          const worker = await caller.client.request<Worker>(
            projectPath(caller, `/workers/${encodeURIComponent(workerId)}`),
          );
          const template = await caller.client.request<WorkerTemplate>(projectPath(caller, '/templates'), {
            method: 'POST',
            body: {
              name: stringArg(args, 'name')?.trim() || `${worker.name} 模板`,
              kind: stringArg(args, 'kind') ?? worker.kind,
              persona: worker.persona,
              presetId: worker.presetId,
              model: worker.model,
              tools: worker.tools,
              skills: worker.skills,
              roleplay: worker.roleplay,
              listenPolicy: worker.listenPolicy,
            },
          });
          return result(true, `已从工人 ${worker.name} 生成模板 ${template.name}（${template.id}）。`, {
            id: template.id,
            name: template.name,
            kind: template.kind,
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),
  ];
}
