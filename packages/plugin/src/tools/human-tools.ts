/**
 * 人工账号工具（P9）。
 *
 * 与 worker_* / channel_* 不同：这些工具不要求调用者是 iflow 工人，而是给
 * **操作者会话**（用户在 dsh chat 里的 agent）用——以项目内的人工身份发言。
 * 工人会话调用会被拒绝，避免工人冒充人。
 */
import os from 'node:os';
import type { Channel, ChannelHumanMember, Human, Message } from '@iflow/shared';
import type { HostToolDefinition } from '../host.js';
import {
  failure,
  result,
  stringArg,
  textTool,
  toMessage,
  type ToolRuntime,
  type ToolTextResult,
} from './common.js';

interface HumanPage {
  items: Human[];
}

interface ChannelPage {
  items: Channel[];
}

interface HumanChannelMemberPage {
  items: ChannelHumanMember[];
}

interface SendResult {
  message: Message;
  deliveredTo: string[];
}

function projectArg(args: Record<string, unknown>): string | undefined {
  return stringArg(args, 'project')?.trim() || process.env.IFLOW_PROJECT?.trim();
}

function projectPath(project: string, suffix: string): string {
  return `/v1/projects/${encodeURIComponent(project)}${suffix}`;
}

function humanName(): string {
  const configured = process.env.IFLOW_HUMAN_NAME?.trim();
  if (configured) return configured;
  try {
    return os.userInfo().username || 'owner';
  } catch {
    return 'owner';
  }
}

function isWorkerSession(runtime: ToolRuntime, exec: { agent?: { id?: string } }): boolean {
  const sessionId = exec.agent?.id;
  return sessionId !== undefined && runtime.sessions.workerIdForSession(sessionId) !== undefined;
}

/** 找到（或按当前系统用户创建）项目里的人工账号；同名即同一个人。 */
async function ensureHuman(client: NonNullable<ReturnType<ToolRuntime['getClient']>>, project: string): Promise<Human> {
  const name = humanName();
  const page = await client.request<HumanPage>(projectPath(project, '/humans'));
  const existing = page.items.find((human) => human.name === name);
  if (existing) return existing;
  try {
    return await client.request<Human>(projectPath(project, '/humans'), {
      method: 'POST',
      body: { name, note: '由 chat 侧首次发言自动登记' },
    });
  } catch (error) {
    // 并发下另一个请求先建了同名账号：重查一次。
    const retry = await client.request<HumanPage>(projectPath(project, '/humans'));
    const found = retry.items.find((human) => human.name === name);
    if (found) return found;
    throw error;
  }
}

async function resolveChannel(
  client: NonNullable<ReturnType<ToolRuntime['getClient']>>,
  project: string,
  channel: string,
): Promise<Channel | undefined> {
  const page = await client.request<ChannelPage>(projectPath(project, '/channels?includeArchived=1'));
  return page.items.find((item) => item.id === channel) ?? page.items.find((item) => item.name === channel);
}

function operatorOnly(runtime: ToolRuntime, exec: { agent?: { id?: string } }): ToolTextResult | undefined {
  if (isWorkerSession(runtime, exec)) {
    return failure('human_* 工具只给人工/操作者会话使用；工人请用 channel_send。');
  }
  const client = runtime.getClient();
  if (!client) return failure('iflow 服务尚未就绪，请稍后重试（/iflow status 查看）。');
  return undefined;
}

export function createHumanTools(runtime: ToolRuntime): HostToolDefinition[] {
  return [
    textTool(
      'human_whoami',
      'Return the human account bound to this chat for a project (creates it on first use, named by IFLOW_HUMAN_NAME or the OS user). Use this when the user asks what role they have in iflow.',
      {
        type: 'object',
        properties: { project: { type: 'string' } },
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const denied = operatorOnly(runtime, exec);
        if (denied) return denied;
        const project = projectArg(args);
        if (!project) return failure('缺少 project（或在环境里设置 IFLOW_PROJECT）');
        try {
          const human = await ensureHuman(runtime.getClient()!, project);
          return result(true, `你在项目 ${project} 里的人工账号是 ${human.name}（${human.id}）。`, {
            project,
            human,
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'human_list',
      'List human accounts in an iflow project (identity records that can join channels and post messages).',
      {
        type: 'object',
        properties: { project: { type: 'string' } },
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const denied = operatorOnly(runtime, exec);
        if (denied) return denied;
        const project = projectArg(args);
        if (!project) return failure('缺少 project（或在环境里设置 IFLOW_PROJECT）');
        try {
          const page = await runtime.getClient()!.request<HumanPage>(projectPath(project, '/humans'));
          return result(true, `项目 ${project} 共 ${page.items.length} 个人工账号。`, page.items);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'human_channels',
      'List channels of an iflow project so the human can choose where to post.',
      {
        type: 'object',
        properties: { project: { type: 'string' } },
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const denied = operatorOnly(runtime, exec);
        if (denied) return denied;
        const project = projectArg(args);
        if (!project) return failure('缺少 project（或在环境里设置 IFLOW_PROJECT）');
        try {
          const page = await runtime.getClient()!.request<ChannelPage>(
            projectPath(project, '/channels?includeArchived=1'),
          );
          return result(
            true,
            `项目 ${project} 共 ${page.items.length} 个频道。`,
            page.items.map((channel) => ({
              id: channel.id,
              name: channel.name,
              status: channel.status,
              msgCount: channel.msgCount,
              msgLimit: channel.msgLimit,
            })),
          );
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'human_post',
      'Post a message to an iflow channel as the human account (kind=human, so workers see it as a person, not a worker). Joins the channel automatically if needed. Use channel name or id.',
      {
        type: 'object',
        properties: {
          project: { type: 'string' },
          channel: { type: 'string' },
          body: { type: 'string' },
          refs: { type: 'array', items: { type: 'string' } },
        },
        required: ['channel', 'body'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const denied = operatorOnly(runtime, exec);
        if (denied) return denied;
        const project = projectArg(args);
        if (!project) return failure('缺少 project（或在环境里设置 IFLOW_PROJECT）');
        const channelArg = stringArg(args, 'channel')?.trim();
        const body = stringArg(args, 'body');
        if (!channelArg || !body) return failure('channel 与 body 必填');
        const refs = Array.isArray(args.refs) ? args.refs.filter((item): item is string => typeof item === 'string') : undefined;
        try {
          const client = runtime.getClient()!;
          const human = await ensureHuman(client, project);
          const channel = await resolveChannel(client, project, channelArg);
          if (!channel) {
            const page = await client.request<ChannelPage>(projectPath(project, '/channels?includeArchived=1'));
            const names = page.items.map((item) => item.name).join(', ') || '（无频道）';
            return failure(`频道不存在: ${channelArg}；可用频道：${names}`);
          }
          const members = await client.request<HumanChannelMemberPage>(
            projectPath(project, `/channels/${encodeURIComponent(channel.id)}/humans`),
          );
          if (!members.items.some((member) => member.humanId === human.id)) {
            await client.request(projectPath(project, `/channels/${encodeURIComponent(channel.id)}/humans`), {
              method: 'POST',
              body: { humanId: human.id },
            });
          }
          const sent = await client.request<SendResult>(
            projectPath(project, `/channels/${encodeURIComponent(channel.id)}/messages`),
            {
              method: 'POST',
              body: {
                body,
                sender: human.id,
                kind: 'human',
                ...(refs === undefined ? {} : { refs }),
              },
            },
          );
          return result(
            true,
            `已以 ${human.name} 发到 #${channel.name}（#${sent.message.seq}，投递 ${sent.deliveredTo.length} 个工人）。`,
            {
              channelId: channel.id,
              channelName: channel.name,
              messageId: sent.message.id,
              seq: sent.message.seq,
              deliveredTo: sent.deliveredTo,
              human: { id: human.id, name: human.name },
            },
          );
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),
  ];
}
