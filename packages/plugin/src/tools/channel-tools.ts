import type {
  Channel,
  ChannelInterruptResponse,
  ChannelMember,
  ListenLevel,
  Message,
  MessageSearchResponse,
} from '@iflow/shared';
import { DEFAULT_LISTEN_LEVEL } from '@iflow/shared';
import type { HostToolDefinition } from '../host.js';
import { ServiceClientError } from '../service/client.js';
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

function channelPath(caller: CallerContext, channelId: string, suffix = ''): string {
  return projectPath(caller, `/channels/${encodeURIComponent(channelId)}${suffix}`);
}

async function getChannel(caller: CallerContext, channelId: string): Promise<Channel> {
  return caller.client.request<Channel>(channelPath(caller, channelId));
}

function stringListArg(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function channelSummary(channel: Channel): Record<string, unknown> {
  return {
    id: channel.id,
    name: channel.name,
    topic: channel.topic,
    status: channel.status,
    msgCount: channel.msgCount,
    msgLimit: channel.msgLimit,
    createdBy: channel.createdBy,
  };
}

/**
 * 频道/消息工具（P3 T3.3/T3.7）。
 *
 * 监听级别由工人依据自身 skill/模板策略调用 `channel_set_listen_level`；
 * 平台不设管理员审批，但服务端记录 who/when/from→to 审计（D8）。
 */
export function createChannelTools(runtime: ToolRuntime): HostToolDefinition[] {
  return [
    textTool(
      'channel_create',
      'Create a channel in the current project. The creator joins as a full-listening member; msgLimit defaults to 500.',
      {
        type: 'object',
        properties: {
          name: { type: 'string' },
          topic: { type: 'string' },
          msgLimit: { type: 'number' },
          memberIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['name'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'channel_create');
        if (denied) return denied;
        const name = stringArg(args, 'name')?.trim();
        if (!name) return failure('name 必填');
        try {
          const channel = await caller.client.request<Channel>(projectPath(caller, '/channels'), {
            method: 'POST',
            body: {
              name,
              ...(stringArg(args, 'topic') ? { topic: stringArg(args, 'topic') } : {}),
              ...(numberArg(args, 'msgLimit') === undefined ? {} : { msgLimit: numberArg(args, 'msgLimit') }),
              ...(stringListArg(args, 'memberIds') ? { memberIds: stringListArg(args, 'memberIds') } : {}),
              createdBy: caller.workerId,
            },
          });
          return result(true, `已创建频道 ${channel.name}（${channel.id}）。`, channelSummary(channel));
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'channel_add_member',
      'Add a worker to a channel (self, or HR adding others); listenLevel defaults to mention. Use this to onboard a new hire into a channel.',
      {
        type: 'object',
        properties: {
          channelId: { type: 'string' },
          workerId: { type: 'string' },
          listenLevel: { type: 'string', enum: ['full', 'mention', 'silent'] },
        },
        required: ['channelId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'channel_add_member');
        if (denied) return denied;
        const channelId = idArg(args, 'channelId');
        if (!channelId) return failure('channelId 必填');
        const target = stringArg(args, 'workerId')?.trim() || caller.workerId;
        if (target !== caller.workerId) {
          const permission = requirePermission(caller, 'createWorker');
          if (permission) return permission;
        }
        const listenLevel = stringArg(args, 'listenLevel') ?? DEFAULT_LISTEN_LEVEL;
        try {
          const member = await caller.client.request<ChannelMember>(channelPath(caller, channelId, '/members'), {
            method: 'POST',
            body: { workerId: target, listenLevel },
          });
          return result(true, `已把工人 ${member.workerId} 加入频道（${member.listenLevel}）。`, member);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'channel_list',
      'List channels in the current project (including archived ones).',
      { type: 'object', properties: {}, additionalProperties: false },
      async (_args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'channel_list');
        if (denied) return denied;
        try {
          const response = await caller.client.request<{ items: Channel[] }>(
            projectPath(caller, '/channels?includeArchived=1'),
          );
          return result(true, `共 ${response.items.length} 个频道。`, response.items.map(channelSummary));
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'channel_archive',
      'Archive a channel (creator, or a worker with archiveChannel permission). Archived channels stay searchable but reject writes.',
      {
        type: 'object',
        properties: { channelId: { type: 'string' } },
        required: ['channelId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'channel_archive');
        if (denied) return denied;
        const channelId = idArg(args, 'channelId');
        if (!channelId) return failure('channelId 必填');
        try {
          const channel = await getChannel(caller, channelId);
          if (channel.createdBy !== caller.workerId) {
            const permission = requirePermission(caller, 'archiveChannel');
            if (permission) return permission;
          }
          const archived = await caller.client.request<Channel>(channelPath(caller, channelId, '/archive'), {
            method: 'POST',
            body: { actorId: caller.workerId },
          });
          return result(true, `频道 ${archived.name} 已归档。`, channelSummary(archived));
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'channel_interrupt',
      'Interrupt every running member of a channel (requires interruptChannel permission). Reason is visible in the audit log.',
      {
        type: 'object',
        properties: {
          channelId: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['channelId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'channel_interrupt') ?? requirePermission(caller, 'interruptChannel');
        if (denied) return denied;
        const channelId = idArg(args, 'channelId');
        if (!channelId) return failure('channelId 必填');
        try {
          const response = await caller.client.request<ChannelInterruptResponse>(
            channelPath(caller, channelId, '/interrupt'),
            {
              method: 'POST',
              body: {
                ...(stringArg(args, 'reason') ? { reason: stringArg(args, 'reason') } : {}),
                actorId: caller.workerId,
              },
            },
          );
          return result(true, `已中断 ${response.interrupted.length} 个运行中的成员。`, response);
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'channel_set_listen_level',
      'Set YOUR OWN listen level for a channel: full=receive all, mention=only when @-mentioned, silent=no push but still searchable. Decide based on your skill/template policy; changes are audited (who/when/from→to), no approval needed.',
      {
        type: 'object',
        properties: {
          channelId: { type: 'string' },
          level: { type: 'string', enum: ['full', 'mention', 'silent'] },
        },
        required: ['channelId', 'level'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'channel_set_listen_level');
        if (denied) return denied;
        const channelId = idArg(args, 'channelId');
        const level = stringArg(args, 'level') as ListenLevel | undefined;
        if (!channelId) return failure('channelId 必填');
        if (level !== 'full' && level !== 'mention' && level !== 'silent') {
          return failure('level 必须是 full/mention/silent');
        }
        try {
          const member = await caller.client.request<ChannelMember>(
            channelPath(caller, channelId, `/members/${encodeURIComponent(caller.workerId)}`),
            { method: 'PATCH', body: { listenLevel: level, updatedBy: caller.workerId } },
          );
          return result(true, `频道监听级别已设为 ${member.listenLevel}。`, {
            channelId: member.channelId,
            workerId: member.workerId,
            listenLevel: member.listenLevel,
          });
        } catch (error) {
          return failure(`${toMessage(error)}（如尚未加入，可先用 message_subscribe）`);
        }
      },
    ),

    textTool(
      'message_send',
      'Send a message to a channel as the current worker. @WorkerName / @workerId mentions are resolved server-side; mention targets get interactive priority.',
      {
        type: 'object',
        properties: {
          channelId: { type: 'string' },
          body: { type: 'string' },
          refs: { type: 'array', items: { type: 'string' } },
        },
        required: ['channelId', 'body'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'message_send');
        if (denied) return denied;
        const channelId = idArg(args, 'channelId');
        const body = stringArg(args, 'body');
        if (!channelId) return failure('channelId 必填');
        if (!body) return failure('body 必填');
        try {
          const response = await caller.client.request<{ message: Message; deliveredTo: string[] }>(
            channelPath(caller, channelId, '/messages'),
            {
              method: 'POST',
              body: {
                body,
                sender: caller.workerId,
                ...(stringListArg(args, 'refs') ? { refs: stringListArg(args, 'refs') } : {}),
              },
            },
          );
          // P1-2 输出卫生：只提示不阻断；长内容应该落文件/wiki，别把正文灌进频道历史。
          const hint =
            body.length > 2_000
              ? `（提示：这条 ${body.length} 字符，频道建议 ≤800；长内容请写文件/wiki 后给链接，否则它会一直留在所有人的上下文里。）`
              : '';
          return result(true, `已发送（#${response.message.seq}，推送给 ${response.deliveredTo.length} 人）。${hint}`, {
            messageId: response.message.id,
            seq: response.message.seq,
            mentions: response.message.mentions,
            deliveredTo: response.deliveredTo,
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'message_search',
      'Search one channel history by keyword (trigram for 3+ chars, LIKE fallback for 1–2 chars), optionally filtered by sender/time. Silent channels remain searchable.',
      {
        type: 'object',
        properties: {
          channelId: { type: 'string' },
          q: { type: 'string' },
          sender: { type: 'string' },
          since: { type: 'string' },
          until: { type: 'string' },
          limit: { type: 'number' },
        },
        required: ['channelId', 'q'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'message_search');
        if (denied) return denied;
        const channelId = idArg(args, 'channelId');
        const q = stringArg(args, 'q')?.trim();
        if (!channelId) return failure('channelId 必填');
        if (!q) return failure('q 必填');
        const query = new URLSearchParams({ q });
        for (const key of ['sender', 'since', 'until'] as const) {
          const value = stringArg(args, key);
          if (value) query.set(key, value);
        }
        const limit = numberArg(args, 'limit');
        if (limit !== undefined) query.set('limit', String(limit));
        try {
          const response = await caller.client.request<MessageSearchResponse>(
            channelPath(caller, channelId, `/messages?${query.toString()}`),
          );
          return result(
            true,
            `命中 ${response.items.length} 条（${response.mode}）。`,
            response.items.map((hit) => ({
              seq: hit.message.seq,
              sender: hit.message.sender,
              snippet: hit.snippet,
              at: hit.message.createdAt,
            })),
          );
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'message_subscribe',
      'Join a channel (if needed) and set your listen level. Same semantics as channel_set_listen_level; no approval, audited.',
      {
        type: 'object',
        properties: {
          channelId: { type: 'string' },
          level: { type: 'string', enum: ['full', 'mention', 'silent'] },
        },
        required: ['channelId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'message_subscribe');
        if (denied) return denied;
        const channelId = idArg(args, 'channelId');
        const level = (stringArg(args, 'level') as ListenLevel | undefined) ?? DEFAULT_LISTEN_LEVEL;
        if (!channelId) return failure('channelId 必填');
        if (level !== 'full' && level !== 'mention' && level !== 'silent') {
          return failure('level 必须是 full/mention/silent');
        }
        try {
          try {
            const member = await caller.client.request<ChannelMember>(
              channelPath(caller, channelId, `/members/${encodeURIComponent(caller.workerId)}`),
              { method: 'PATCH', body: { listenLevel: level, updatedBy: caller.workerId } },
            );
            return result(true, `已订阅（${member.listenLevel}）。`, { listenLevel: member.listenLevel });
          } catch (error) {
            if (!(error instanceof ServiceClientError) || error.status !== 404) throw error;
            // 不是成员：加入时直接带上级别（服务端会记录成员与审计）。
            const member = await caller.client.request<ChannelMember>(channelPath(caller, channelId, '/members'), {
              method: 'POST',
              body: { workerId: caller.workerId, listenLevel: level },
            });
            return result(true, `已加入频道并订阅（${member.listenLevel}）。`, { listenLevel: member.listenLevel });
          }
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),
  ];
}
