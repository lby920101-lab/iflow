import type { ApiScope } from '@iflow/shared';
import type { ExtHttpClient } from './http-client.js';
import type { JsonSchema } from '../http/ext/types.js';

/**
 * MCP 工具集（P6 T6.4）= 对外 REST 的最小读子集 + 按 scope 开放的写操作。
 *
 * 刻意**不**暴露内部 102 条路由：每个工具都是一条已登记的 `/v1/ext/*` 调用，
 * 逻辑仍在服务领域层，MCP 只做协议转换。
 */
export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  requiredScope: ApiScope;
  run(client: ExtHttpClient, args: Record<string, unknown>): Promise<unknown>;
}

function object(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: 'object', additionalProperties: false, properties, required };
}

const str: JsonSchema = { type: 'string' };
const bool: JsonSchema = { type: 'boolean' };

function requiredString(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`缺少参数 ${name}（非空字符串）`);
  }
  return value;
}

function optionalString(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`参数 ${name} 必须是字符串`);
  return value;
}

function optionalBoolean(args: Record<string, unknown>, name: string): boolean | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new Error(`参数 ${name} 必须是布尔值`);
  return value;
}

function optionalInteger(args: Record<string, unknown>, name: string): number | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`参数 ${name} 必须是整数`);
  return value;
}

function optionalStringArray(args: Record<string, unknown>, name: string): string[] | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`参数 ${name} 必须是字符串数组`);
  }
  return value as string[];
}

/** 构造只含已给字段的 query 对象。 */
function queryOf(entries: Record<string, string | number | boolean | undefined>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'list_workers',
    title: '列出工人',
    description: '列出当前项目的工人状态（最小投影，不含本机路径）。',
    inputSchema: object({}),
    requiredScope: 'read',
    run: (client) => client.request('GET', '/v1/ext/workers'),
  },
  {
    name: 'get_worker',
    title: '读取工人',
    description: '按 workerId 读取单个工人的状态与模型。',
    inputSchema: object({ workerId: str }, ['workerId']),
    requiredScope: 'read',
    run: (client, args) => client.request('GET', `/v1/ext/workers/${encodeURIComponent(requiredString(args, 'workerId'))}`),
  },
  {
    name: 'list_budgets',
    title: '列出预算',
    description: '列出全部工人的预算与花费（金额单位：分）。',
    inputSchema: object({}),
    requiredScope: 'read',
    run: (client) => client.request('GET', '/v1/ext/budgets'),
  },
  {
    name: 'get_worker_budget',
    title: '读取预算',
    description: '读取单个工人的预算、已花费与剩余（金额单位：分）。',
    inputSchema: object({ workerId: str }, ['workerId']),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', `/v1/ext/workers/${encodeURIComponent(requiredString(args, 'workerId'))}/budget`),
  },
  {
    name: 'list_channels',
    title: '列出频道',
    description: '列出频道；includeArchived=true 时包含已归档频道。',
    inputSchema: object({ includeArchived: bool }),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', '/v1/ext/channels', {
        query: queryOf({ includeArchived: optionalBoolean(args, 'includeArchived') }),
      }),
  },
  {
    name: 'get_channel',
    title: '读取频道',
    description: '按 channelId 读取频道元数据。',
    inputSchema: object({ channelId: str }, ['channelId']),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', `/v1/ext/channels/${encodeURIComponent(requiredString(args, 'channelId'))}`),
  },
  {
    name: 'list_messages',
    title: '读取频道消息',
    description: '按 seq 分页读取消息；q 存在时走全文检索（返回 message + snippet）。',
    inputSchema: object(
      {
        channelId: str,
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        beforeSeq: { type: 'integer', minimum: 0 },
        afterSeq: { type: 'integer', minimum: 0 },
        q: { type: 'string', maxLength: 200 },
      },
      ['channelId'],
    ),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', `/v1/ext/channels/${encodeURIComponent(requiredString(args, 'channelId'))}/messages`, {
        query: queryOf({
          limit: optionalInteger(args, 'limit'),
          beforeSeq: optionalInteger(args, 'beforeSeq'),
          afterSeq: optionalInteger(args, 'afterSeq'),
          q: optionalString(args, 'q'),
        }),
      }),
  },
  {
    name: 'list_boards',
    title: '列出看板',
    description: '列出看板；includeArchived=true 时包含已归档看板。',
    inputSchema: object({ includeArchived: bool }),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', '/v1/ext/boards', {
        query: queryOf({ includeArchived: optionalBoolean(args, 'includeArchived') }),
      }),
  },
  {
    name: 'get_board',
    title: '读取看板',
    description: '读取看板快照：board + columns + cards。',
    inputSchema: object({ boardId: str }, ['boardId']),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', `/v1/ext/boards/${encodeURIComponent(requiredString(args, 'boardId'))}`),
  },
  {
    name: 'list_cards',
    title: '列出卡片',
    description: '列出看板卡片；可按 columnId 过滤。',
    inputSchema: object({ boardId: str, columnId: str, includeArchived: bool }, ['boardId']),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', `/v1/ext/boards/${encodeURIComponent(requiredString(args, 'boardId'))}/cards`, {
        query: queryOf({
          columnId: optionalString(args, 'columnId'),
          includeArchived: optionalBoolean(args, 'includeArchived'),
        }),
      }),
  },
  {
    name: 'list_wiki_pages',
    title: '列出百科页面',
    description: '列出百科页面；includeArchived=true 时包含已归档页面。',
    inputSchema: object({ includeArchived: bool }),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', '/v1/ext/wiki/pages', {
        query: queryOf({ includeArchived: optionalBoolean(args, 'includeArchived') }),
      }),
  },
  {
    name: 'get_wiki_page',
    title: '读取百科页面',
    description: '按 pageId 读取页面当前版本正文与历史摘要。',
    inputSchema: object({ pageId: str }, ['pageId']),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', `/v1/ext/wiki/pages/${encodeURIComponent(requiredString(args, 'pageId'))}`),
  },
  {
    name: 'search_wiki',
    title: '检索百科',
    description: '全文检索百科标题与正文（trigram，<3 字走 LIKE）。',
    inputSchema: object({ q: { type: 'string', minLength: 1, maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, [
      'q',
    ]),
    requiredScope: 'read',
    run: (client, args) =>
      client.request('GET', '/v1/ext/wiki/search', {
        query: queryOf({ q: requiredString(args, 'q'), limit: optionalInteger(args, 'limit') }),
      }),
  },
  {
    name: 'create_channel',
    title: '创建频道',
    description: '创建频道（以本机用户身份）；需要 write scope。',
    inputSchema: object(
      {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        topic: { type: 'string', maxLength: 2000 },
        msgLimit: { type: 'integer', minimum: 1, maximum: 100_000 },
        memberIds: { type: 'array', items: str, maxItems: 100 },
      },
      ['name'],
    ),
    requiredScope: 'write',
    run: (client, args) =>
      client.request('POST', '/v1/ext/channels', {
        body: {
          name: requiredString(args, 'name'),
          ...(optionalString(args, 'topic') === undefined ? {} : { topic: optionalString(args, 'topic') }),
          ...(optionalInteger(args, 'msgLimit') === undefined ? {} : { msgLimit: optionalInteger(args, 'msgLimit') }),
          ...(optionalStringArray(args, 'memberIds') === undefined
            ? {}
            : { memberIds: optionalStringArray(args, 'memberIds') }),
        },
      }),
  },
  {
    name: 'send_message',
    title: '发送频道消息',
    description: '向频道发送消息（以本机用户身份）；需要 write scope。',
    inputSchema: object({ channelId: str, body: { type: 'string', minLength: 1, maxLength: 20_000 }, refs: { type: 'array', items: str, maxItems: 20 } }, [
      'channelId',
      'body',
    ]),
    requiredScope: 'write',
    run: (client, args) =>
      client.request('POST', `/v1/ext/channels/${encodeURIComponent(requiredString(args, 'channelId'))}/messages`, {
        body: {
          body: requiredString(args, 'body'),
          ...(optionalStringArray(args, 'refs') === undefined ? {} : { refs: optionalStringArray(args, 'refs') }),
        },
      }),
  },
  {
    name: 'move_card',
    title: '移动卡片',
    description: '把卡片移到目标列（提交当前 rev 做 CAS）；需要 write scope。',
    inputSchema: object(
      {
        boardId: str,
        cardId: str,
        rev: { type: 'integer', minimum: 1 },
        columnId: str,
        beforeCardId: str,
        afterCardId: str,
      },
      ['boardId', 'cardId', 'rev', 'columnId'],
    ),
    requiredScope: 'write',
    run: (client, args) => {
      const rev = optionalInteger(args, 'rev');
      if (rev === undefined) throw new Error('缺少参数 rev');
      return client.request(
        'POST',
        `/v1/ext/boards/${encodeURIComponent(requiredString(args, 'boardId'))}/cards/${encodeURIComponent(
          requiredString(args, 'cardId'),
        )}/move`,
        {
          body: {
            rev,
            columnId: requiredString(args, 'columnId'),
            ...(optionalString(args, 'beforeCardId') === undefined ? {} : { beforeCardId: optionalString(args, 'beforeCardId') }),
            ...(optionalString(args, 'afterCardId') === undefined ? {} : { afterCardId: optionalString(args, 'afterCardId') }),
          },
        },
      );
    },
  },
  {
    name: 'adjust_budget',
    title: '调整预算',
    description: '调整工人预算（金额单位：分）；需要 admin scope，写审计。',
    inputSchema: object({
      workerId: str,
      totalCents: { type: ['integer', 'null'] },
      perTaskCents: { type: ['integer', 'null'] },
      period: { type: 'string', enum: ['total', 'day', 'week', 'month'] },
      warnRatioBp: { type: 'integer', minimum: 0, maximum: 10_000 },
    }, ['workerId']),
    requiredScope: 'admin',
    run: (client, args) => {
      const body: Record<string, unknown> = {};
      for (const key of ['totalCents', 'perTaskCents', 'period', 'warnRatioBp'] as const) {
        if (args[key] !== undefined) body[key] = args[key];
      }
      return client.request(
        'PATCH',
        `/v1/ext/workers/${encodeURIComponent(requiredString(args, 'workerId'))}/budget`,
        { body },
      );
    },
  },
];

export const MCP_TOOL_BY_NAME: ReadonlyMap<string, McpToolDefinition> = new Map(
  MCP_TOOLS.map((tool) => [tool.name, tool]),
);
