import {
  apiTokenDisplayPrefix,
  EXT_OPENAPI_PATH,
  EXT_WHOAMI_PATH,
  USER_SENDER,
  type ExtBoard,
  type ExtCard,
  type ExtChannel,
  type ExtList,
  type ExtMessage,
  type ExtThreadMessage,
  type ExtWikiPage,
  type ExtWikiSearchHit,
  type ExtWorker,
  type MessageSendInput,
  type Project,
} from '@iflow/shared';
import { DomainError } from '../../domain/errors.js';
import { readJsonBody, sendJson } from '../respond.js';
import { buildOpenApi } from './openapi.js';
import {
  toExtBoard,
  toExtBoardDetail,
  toExtBudget,
  toExtCard,
  toExtChannel,
  toExtMessage,
  toExtSearchHit,
  toExtWikiDetail,
  toExtWikiPage,
  toExtWorker,
} from './projections.js';
import type { ExtRoute, ExtRouteHandler, ExtRouteMeta, ExtServices, JsonSchema } from './types.js';

/* ------------------------------------------------------------------ */
/* JSON Schema 小工具（手写；只覆盖本 API 用到的子集）                   */
/* ------------------------------------------------------------------ */

const stringSchema: JsonSchema = { type: 'string' };
const nullableString: JsonSchema = { type: ['string', 'null'] };
const integerSchema: JsonSchema = { type: 'integer' };
const nullableInteger: JsonSchema = { type: ['integer', 'null'] };

function objectSchema(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: 'object', additionalProperties: false, properties, required };
}

function listSchema(item: JsonSchema): JsonSchema {
  return objectSchema({ items: { type: 'array', items: item }, nextCursor: nullableString }, ['items', 'nextCursor']);
}

const PROJECT_REF_SCHEMA = objectSchema({ slug: stringSchema, name: stringSchema }, ['slug', 'name']);

const WHOAMI_SCHEMA = objectSchema(
  {
    tokenId: stringSchema,
    tokenPrefix: stringSchema,
    scopes: { type: 'array', items: { type: 'string', enum: ['read', 'write', 'admin'] } },
    project: PROJECT_REF_SCHEMA,
  },
  ['tokenId', 'tokenPrefix', 'scopes', 'project'],
);

const WORKER_SCHEMA = objectSchema(
  {
    id: stringSchema,
    name: stringSchema,
    kind: { type: 'string', enum: ['normal', 'hr'] },
    status: { type: 'string', enum: ['idle', 'running', 'waiting', 'attention', 'paused'] },
    waitReason: nullableString,
    waitUntil: nullableString,
    attentionReason: nullableString,
    statusVersion: integerSchema,
    model: nullableString,
    lastActivityAt: nullableString,
    createdAt: stringSchema,
  },
  ['id', 'name', 'kind', 'status', 'statusVersion', 'model', 'createdAt'],
);

const BUDGET_SCHEMA = objectSchema(
  {
    workerId: stringSchema,
    currency: stringSchema,
    totalCents: nullableInteger,
    perTaskCents: nullableInteger,
    period: stringSchema,
    warnRatioBp: integerSchema,
    spentCents: integerSchema,
    periodSpentCents: integerSchema,
    remainingCents: nullableInteger,
    periodStartedAt: nullableString,
    updatedAt: stringSchema,
  },
  ['workerId', 'currency', 'period', 'warnRatioBp', 'spentCents', 'periodSpentCents', 'updatedAt'],
);

const CHANNEL_SCHEMA = objectSchema(
  {
    id: stringSchema,
    name: stringSchema,
    topic: nullableString,
    msgLimit: integerSchema,
    msgCount: integerSchema,
    status: { type: 'string', enum: ['active', 'archived'] },
    archivedAt: nullableString,
    createdBy: stringSchema,
    createdAt: stringSchema,
  },
  ['id', 'name', 'msgLimit', 'msgCount', 'status', 'createdBy', 'createdAt'],
);

const MESSAGE_SCHEMA = objectSchema(
  {
    id: stringSchema,
    channelId: stringSchema,
    seq: integerSchema,
    sender: stringSchema,
    kind: { type: 'string', enum: ['user', 'worker', 'system'] },
    body: stringSchema,
    mentions: { type: 'array', items: stringSchema },
    refs: { type: 'array', items: stringSchema },
    createdAt: stringSchema,
  },
  ['id', 'channelId', 'seq', 'sender', 'kind', 'body', 'mentions', 'refs', 'createdAt'],
);

const THREAD_MESSAGE_SCHEMA = objectSchema({ message: MESSAGE_SCHEMA, snippet: stringSchema }, ['message', 'snippet']);

const BOARD_SCHEMA = objectSchema(
  {
    id: stringSchema,
    name: stringSchema,
    description: nullableString,
    status: { type: 'string', enum: ['active', 'archived'] },
    archivedAt: nullableString,
    createdAt: stringSchema,
    updatedAt: stringSchema,
  },
  ['id', 'name', 'status', 'createdAt', 'updatedAt'],
);

const COLUMN_SCHEMA = objectSchema(
  { id: stringSchema, boardId: stringSchema, name: stringSchema, order: integerSchema },
  ['id', 'boardId', 'name', 'order'],
);

const CARD_SCHEMA = objectSchema(
  {
    id: stringSchema,
    boardId: stringSchema,
    columnId: stringSchema,
    title: stringSchema,
    detail: stringSchema,
    assignee: nullableString,
    deps: { type: 'array', items: stringSchema },
    status: { type: 'string', enum: ['open', 'done'] },
    order: integerSchema,
    rev: integerSchema,
    archivedAt: nullableString,
    createdAt: stringSchema,
    updatedAt: stringSchema,
  },
  ['id', 'boardId', 'columnId', 'title', 'detail', 'status', 'order', 'rev', 'createdAt', 'updatedAt'],
);

const WIKI_PAGE_SCHEMA = objectSchema(
  {
    id: stringSchema,
    title: stringSchema,
    slug: stringSchema,
    currentRev: integerSchema,
    tags: { type: 'array', items: stringSchema },
    status: { type: 'string', enum: ['active', 'archived'] },
    archivedAt: nullableString,
    createdAt: stringSchema,
    updatedAt: stringSchema,
  },
  ['id', 'title', 'slug', 'currentRev', 'tags', 'status', 'createdAt', 'updatedAt'],
);

const WIKI_DETAIL_SCHEMA = objectSchema(
  {
    page: WIKI_PAGE_SCHEMA,
    revision: objectSchema(
      {
        rev: integerSchema,
        title: stringSchema,
        bodyMd: stringSchema,
        tags: { type: 'array', items: stringSchema },
        author: stringSchema,
        note: nullableString,
        createdAt: stringSchema,
      },
      ['rev', 'title', 'bodyMd', 'tags', 'author', 'createdAt'],
    ),
    history: {
      type: 'array',
      items: objectSchema(
        {
          rev: integerSchema,
          title: stringSchema,
          author: stringSchema,
          note: nullableString,
          bodyChars: integerSchema,
          createdAt: stringSchema,
        },
        ['rev', 'title', 'author', 'bodyChars', 'createdAt'],
      ),
    },
  },
  ['page', 'revision', 'history'],
);

const CHANNEL_CREATE_SCHEMA = objectSchema(
  {
    name: { type: 'string', maxLength: 120 },
    topic: { type: ['string', 'null'], maxLength: 2000 },
    msgLimit: { type: 'integer', minimum: 1, maximum: 100_000 },
    memberIds: { type: 'array', items: stringSchema, maxItems: 100 },
  },
  ['name'],
);

const MESSAGE_SEND_SCHEMA = objectSchema(
  {
    body: { type: 'string', minLength: 1, maxLength: 20_000 },
    refs: { type: 'array', items: stringSchema, maxItems: 20 },
  },
  ['body'],
);

const CARD_MOVE_SCHEMA = objectSchema(
  {
    rev: { type: 'integer', minimum: 1 },
    columnId: stringSchema,
    beforeCardId: stringSchema,
    afterCardId: stringSchema,
  },
  ['rev', 'columnId'],
);

const BUDGET_PATCH_SCHEMA = objectSchema({
  totalCents: nullableInteger,
  perTaskCents: nullableInteger,
  period: { type: 'string', enum: ['total', 'day', 'week', 'month'] },
  warnRatioBp: { type: 'integer', minimum: 0, maximum: 10_000 },
});

/* ------------------------------------------------------------------ */
/* 路由注册表（唯一源）                                                 */
/* ------------------------------------------------------------------ */

export const EXT_ROUTE_METAS: readonly ExtRouteMeta[] = [
  {
    operationId: 'whoami',
    method: 'GET',
    path: EXT_WHOAMI_PATH,
    scope: 'read',
    summary: '当前 token 的身份、scope 与绑定项目',
    response: {
      status: 200,
      schema: WHOAMI_SCHEMA,
      example: { tokenId: '…', tokenPrefix: 'iflow_1a2b3c4d', scopes: ['read'], project: { slug: 'demo', name: 'Demo' } },
    },
  },
  {
    operationId: 'openapi',
    method: 'GET',
    path: EXT_OPENAPI_PATH,
    scope: 'read',
    summary: '本 API 的 OpenAPI 3.1 文档（由路由注册表生成）',
    response: { status: 200, schema: { type: 'object' }, example: { openapi: '3.1.0' } },
  },
  {
    operationId: 'listWorkers',
    method: 'GET',
    path: '/v1/ext/workers',
    scope: 'read',
    summary: '列出项目工人（最小投影，不含工作区路径）',
    response: { status: 200, schema: listSchema(WORKER_SCHEMA) },
  },
  {
    operationId: 'getWorker',
    method: 'GET',
    path: '/v1/ext/workers/:workerId',
    scope: 'read',
    summary: '读取单个工人',
    params: { workerId: { description: '工人 id' } },
    response: { status: 200, schema: WORKER_SCHEMA, description: '工人投影' },
    errors: [404],
  },
  {
    operationId: 'listBudgets',
    method: 'GET',
    path: '/v1/ext/budgets',
    scope: 'read',
    summary: '列出全部工人的预算与花费（金额单位：分）',
    response: { status: 200, schema: listSchema(BUDGET_SCHEMA) },
  },
  {
    operationId: 'getWorkerBudget',
    method: 'GET',
    path: '/v1/ext/workers/:workerId/budget',
    scope: 'read',
    summary: '读取单个工人的预算与花费',
    params: { workerId: { description: '工人 id' } },
    response: { status: 200, schema: BUDGET_SCHEMA },
    errors: [404],
  },
  {
    operationId: 'listChannels',
    method: 'GET',
    path: '/v1/ext/channels',
    scope: 'read',
    summary: '列出频道（默认只看 active）',
    query: { includeArchived: { schema: { type: 'boolean' }, description: 'true 时包含已归档频道' } },
    response: { status: 200, schema: listSchema(CHANNEL_SCHEMA) },
  },
  {
    operationId: 'getChannel',
    method: 'GET',
    path: '/v1/ext/channels/:channelId',
    scope: 'read',
    summary: '读取单个频道（含已归档）',
    params: { channelId: { description: '频道 id' } },
    response: { status: 200, schema: CHANNEL_SCHEMA },
    errors: [404],
  },
  {
    operationId: 'listMessages',
    method: 'GET',
    path: '/v1/ext/channels/:channelId/messages',
    scope: 'read',
    summary: '按 seq 分页读取频道消息；q 存在时走全文检索',
    params: { channelId: { description: '频道 id' } },
    query: {
      limit: { schema: { type: 'integer', minimum: 1, maximum: 200 }, description: '每页条数（默认 50）' },
      beforeSeq: { schema: { type: 'integer', minimum: 0 }, description: '读取该 seq 之前的消息' },
      afterSeq: { schema: { type: 'integer', minimum: 0 }, description: '读取该 seq 之后的消息' },
      q: { schema: { type: 'string', maxLength: 200 }, description: '检索词（trigram，<3 字走 LIKE）' },
    },
    response: {
      status: 200,
      description: '普通分页返回消息对象；检索模式（带 q）返回 {message, snippet}',
      schema: objectSchema(
        {
          items: { type: 'array', items: { oneOf: [MESSAGE_SCHEMA, THREAD_MESSAGE_SCHEMA] } },
          nextCursor: nullableString,
          mode: { type: 'string', enum: ['trigram', 'like', 'none'] },
        },
        ['items', 'nextCursor'],
      ),
    },
    errors: [404],
  },
  {
    operationId: 'listBoards',
    method: 'GET',
    path: '/v1/ext/boards',
    scope: 'read',
    summary: '列出看板',
    query: { includeArchived: { schema: { type: 'boolean' }, description: 'true 时包含已归档看板' } },
    response: { status: 200, schema: listSchema(BOARD_SCHEMA) },
  },
  {
    operationId: 'getBoard',
    method: 'GET',
    path: '/v1/ext/boards/:boardId',
    scope: 'read',
    summary: '读取看板快照（列 + 卡；不含活动流水）',
    params: { boardId: { description: '看板 id' } },
    response: {
      status: 200,
      schema: objectSchema(
        {
          board: BOARD_SCHEMA,
          columns: { type: 'array', items: COLUMN_SCHEMA },
          cards: { type: 'array', items: CARD_SCHEMA },
        },
        ['board', 'columns', 'cards'],
      ),
    },
    errors: [404],
  },
  {
    operationId: 'listCards',
    method: 'GET',
    path: '/v1/ext/boards/:boardId/cards',
    scope: 'read',
    summary: '列出看板卡片（可按列过滤）',
    params: { boardId: { description: '看板 id' } },
    query: {
      columnId: { schema: { type: 'string' }, description: '只看该列' },
      includeArchived: { schema: { type: 'boolean' }, description: 'true 时包含已归档卡片' },
    },
    response: { status: 200, schema: listSchema(CARD_SCHEMA) },
    errors: [404],
  },
  {
    operationId: 'listWikiPages',
    method: 'GET',
    path: '/v1/ext/wiki/pages',
    scope: 'read',
    summary: '列出百科页面',
    query: { includeArchived: { schema: { type: 'boolean' }, description: 'true 时包含已归档页面' } },
    response: { status: 200, schema: listSchema(WIKI_PAGE_SCHEMA) },
  },
  {
    operationId: 'getWikiPage',
    method: 'GET',
    path: '/v1/ext/wiki/pages/:pageId',
    scope: 'read',
    summary: '读取百科页面当前版本与历史摘要',
    params: { pageId: { description: '页面 id' } },
    response: { status: 200, schema: WIKI_DETAIL_SCHEMA },
    errors: [404],
  },
  {
    operationId: 'searchWiki',
    method: 'GET',
    path: '/v1/ext/wiki/search',
    scope: 'read',
    summary: '全文检索百科（标题 + 正文）',
    query: {
      q: { schema: { type: 'string', minLength: 1, maxLength: 200 }, description: '检索词', required: true },
      limit: { schema: { type: 'integer', minimum: 1, maximum: 100 } },
    },
    response: {
      status: 200,
      schema: objectSchema(
        {
          items: {
            type: 'array',
            items: objectSchema(
              {
                page: WIKI_PAGE_SCHEMA,
                rev: integerSchema,
                titleSnippet: stringSchema,
                snippet: stringSchema,
              },
              ['page', 'rev', 'titleSnippet', 'snippet'],
            ),
          },
          nextCursor: nullableString,
          mode: { type: 'string', enum: ['trigram', 'like', 'none'] },
        },
        ['items', 'nextCursor'],
      ),
    },
  },
  {
    operationId: 'createChannel',
    method: 'POST',
    path: '/v1/ext/channels',
    scope: 'write',
    summary: '创建频道（以本机用户身份创建）',
    request: {
      schema: CHANNEL_CREATE_SCHEMA,
      example: { name: 'deploy', topic: '发布协调' },
    },
    response: { status: 201, schema: CHANNEL_SCHEMA },
    errors: [400, 409],
  },
  {
    operationId: 'sendMessage',
    method: 'POST',
    path: '/v1/ext/channels/:channelId/messages',
    scope: 'write',
    summary: '向频道发送消息（以本机用户身份）',
    params: { channelId: { description: '频道 id' } },
    request: { schema: MESSAGE_SEND_SCHEMA, example: { body: '构建完成，@qa 请验收' } },
    response: {
      status: 201,
      schema: objectSchema(
        { message: MESSAGE_SCHEMA, deliveredTo: { type: 'array', items: stringSchema } },
        ['message', 'deliveredTo'],
      ),
    },
    errors: [400, 404, 409],
  },
  {
    operationId: 'moveCard',
    method: 'POST',
    path: '/v1/ext/boards/:boardId/cards/:cardId/move',
    scope: 'write',
    summary: '移动卡片到目标列（带 rev 的 CAS）',
    params: { boardId: { description: '看板 id' }, cardId: { description: '卡片 id' } },
    request: { schema: CARD_MOVE_SCHEMA, example: { rev: 1, columnId: 'col-done' } },
    response: { status: 200, schema: CARD_SCHEMA },
    errors: [400, 404, 409],
  },
  {
    operationId: 'adjustBudget',
    method: 'PATCH',
    path: '/v1/ext/workers/:workerId/budget',
    scope: 'admin',
    summary: '调整工人预算（admin scope；写审计）',
    params: { workerId: { description: '工人 id' } },
    request: { schema: BUDGET_PATCH_SCHEMA, example: { totalCents: 500, perTaskCents: 100 } },
    response: { status: 200, schema: BUDGET_SCHEMA },
    errors: [400, 404],
  },
];

/* ------------------------------------------------------------------ */
/* 查询参数与请求体助手                                                 */
/* ------------------------------------------------------------------ */

function queryInt(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.length === 0) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw DomainError.badRequest(`${name} 必须是非负整数`, { [name]: raw });
  return value;
}

function queryBool(url: URL, name: string): boolean {
  const raw = url.searchParams.get(name);
  return raw === '1' || raw === 'true' || raw === 'yes';
}

function queryText(url: URL, name: string, maxLength = 200): string | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim().length === 0) return undefined;
  if (raw.length > maxLength) throw DomainError.badRequest(`${name} 过长（≤${maxLength}）`, { [name]: raw });
  return raw;
}

/** 只取白名单字段，防止第三方把内部专用字段（sender/createdBy）塞进来。 */
function pick(source: unknown, keys: readonly string[]): Record<string, unknown> {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    throw DomainError.badRequest('请求体必须是 JSON 对象');
  }
  const record = source as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (record[key] !== undefined) out[key] = record[key];
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* handlers                                                            */
/* ------------------------------------------------------------------ */

function createHandlers(services: ExtServices): Record<string, ExtRouteHandler> {
  const workerList = (project: Project): ExtWorker[] =>
    services.workers.list(project.slug).map((worker) => toExtWorker(worker));

  return {
    whoami: ({ res, auth, project }) => {
      sendJson(res, 200, {
        tokenId: auth.tokenId,
        tokenPrefix: apiTokenDisplayPrefix(auth.prefix),
        scopes: auth.scopes,
        project: { slug: project.slug, name: project.name },
      });
    },

    openapi: ({ res, baseUrl }) => {
      sendJson(res, 200, buildOpenApi(EXT_ROUTE_METAS, { serverUrl: baseUrl, version: services.version }));
    },

    listWorkers: ({ res, project }) => {
      const body: ExtList<ExtWorker> = { items: workerList(project), nextCursor: null };
      sendJson(res, 200, body);
    },

    getWorker: ({ res, project, params }) => {
      sendJson(res, 200, toExtWorker(services.workers.get(project.slug, params.workerId ?? '')));
    },

    listBudgets: ({ res, project }) => {
      const items = services.workers
        .list(project.slug)
        .map((worker) => toExtBudget(services.budget.view(project.slug, worker.id)));
      const body: ExtList<ReturnType<typeof toExtBudget>> = { items, nextCursor: null };
      sendJson(res, 200, body);
    },

    getWorkerBudget: ({ res, project, params }) => {
      sendJson(res, 200, toExtBudget(services.budget.view(project.slug, params.workerId ?? '')));
    },

    listChannels: ({ res, project, url }) => {
      const includeArchived = queryBool(url, 'includeArchived');
      const body: ExtList<ExtChannel> = {
        items: services.channels.list(project.slug, includeArchived).map(toExtChannel),
        nextCursor: null,
      };
      sendJson(res, 200, body);
    },

    getChannel: ({ res, project, params }) => {
      sendJson(res, 200, toExtChannel(services.channels.get(project.slug, params.channelId ?? '')));
    },

    listMessages: ({ res, project, params, url }) => {
      const limit = queryInt(url, 'limit');
      const beforeSeq = queryInt(url, 'beforeSeq');
      const afterSeq = queryInt(url, 'afterSeq');
      const q = queryText(url, 'q');
      const result = services.channels.listMessages(project.slug, params.channelId ?? '', {
        ...(limit === undefined ? {} : { limit }),
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
        ...(afterSeq === undefined ? {} : { afterSeq }),
        ...(q === undefined ? {} : { q }),
      });
      if ('mode' in result) {
        const items: ExtThreadMessage[] = result.items.map(toExtSearchHit);
        sendJson(res, 200, { items, nextCursor: result.nextCursor, mode: result.mode });
        return;
      }
      const items: ExtMessage[] = result.items.map(toExtMessage);
      sendJson(res, 200, { items, nextCursor: result.nextCursor, mode: 'none' });
    },

    listBoards: ({ res, project, url }) => {
      const includeArchived = queryBool(url, 'includeArchived');
      const body: ExtList<ExtBoard> = {
        items: services.boards.list(project.slug, includeArchived).map(toExtBoard),
        nextCursor: null,
      };
      sendJson(res, 200, body);
    },

    getBoard: ({ res, project, params }) => {
      sendJson(res, 200, toExtBoardDetail(services.boards.get(project.slug, params.boardId ?? '')));
    },

    listCards: ({ res, project, params, url }) => {
      const columnId = url.searchParams.get('columnId');
      const includeArchived = queryBool(url, 'includeArchived');
      const cards = services.boards.listCards(project.slug, params.boardId ?? '', {
        ...(columnId === null || columnId.length === 0 ? {} : { columnId }),
        includeArchived,
      });
      const body: ExtList<ExtCard> = { items: cards.map(toExtCard), nextCursor: null };
      sendJson(res, 200, body);
    },

    listWikiPages: ({ res, project, url }) => {
      const includeArchived = queryBool(url, 'includeArchived');
      const body: ExtList<ExtWikiPage> = {
        items: services.wiki.list(project.slug, includeArchived).map(toExtWikiPage),
        nextCursor: null,
      };
      sendJson(res, 200, body);
    },

    getWikiPage: ({ res, project, params }) => {
      sendJson(res, 200, toExtWikiDetail(services.wiki.get(project.slug, params.pageId ?? '')));
    },

    searchWiki: ({ res, project, url }) => {
      const q = queryText(url, 'q');
      if (q === undefined) throw DomainError.badRequest('缺少检索词 q');
      const limit = queryInt(url, 'limit');
      const result = services.wiki.search(project.slug, { q, ...(limit === undefined ? {} : { limit }) });
      const items: ExtWikiSearchHit[] = result.items.map((hit) => ({
        page: toExtWikiPage(hit.page),
        rev: hit.rev,
        titleSnippet: hit.titleSnippet,
        snippet: hit.snippet,
      }));
      sendJson(res, 200, { items, nextCursor: result.nextCursor, mode: result.mode });
    },

    createChannel: async ({ req, res, project, baseUrl }) => {
      const body = await readJsonBody(req);
      const input = pick(body, ['name', 'topic', 'msgLimit', 'memberIds']);
      const channel = services.channels.create(project.slug, { ...input, createdBy: USER_SENDER });
      sendJson(res, 201, toExtChannel(channel), {
        location: `${baseUrl}/v1/ext/channels/${encodeURIComponent(channel.id)}`,
      });
    },

    sendMessage: async ({ req, res, project, params }) => {
      const body = await readJsonBody(req);
      const input: Pick<MessageSendInput, 'body' | 'refs'> = pick(body, ['body', 'refs']) as Pick<
        MessageSendInput,
        'body' | 'refs'
      >;
      const result = services.channels.send(project.slug, params.channelId ?? '', input);
      sendJson(res, 201, { message: toExtMessage(result.message), deliveredTo: result.deliveredTo });
    },

    moveCard: async ({ req, res, project, params }) => {
      const body = await readJsonBody(req);
      const input = pick(body, ['rev', 'columnId', 'beforeCardId', 'afterCardId']);
      const card = services.boards.moveCard(project.slug, params.boardId ?? '', params.cardId ?? '', input);
      sendJson(res, 200, toExtCard(card));
    },

    adjustBudget: async ({ req, res, project, params, auth }) => {
      const body = await readJsonBody(req);
      const input = pick(body, ['totalCents', 'perTaskCents', 'period', 'warnRatioBp']);
      const budget = services.budget.update(
        project.slug,
        params.workerId ?? '',
        input,
        `ext:${apiTokenDisplayPrefix(auth.prefix)}`,
      );
      sendJson(res, 200, toExtBudget(budget));
    },
  };
}

/** 按 operationId 把元数据与 handler 绑定；缺 handler 直接启动失败（防漏注册）。 */
export function createExtRoutes(services: ExtServices): ExtRoute[] {
  const handlers = createHandlers(services);
  return EXT_ROUTE_METAS.map((meta) => {
    const handler = handlers[meta.operationId];
    if (!handler) throw new Error(`对外路由缺少 handler: ${meta.operationId}`);
    return { ...meta, handler };
  });
}

/* ------------------------------------------------------------------ */
/* 匹配（与内部 Router 同语法；对外独立，便于契约测试）                  */
/* ------------------------------------------------------------------ */

function segmentsOf(pathname: string): string[] {
  return pathname.split('/').filter((segment) => segment.length > 0);
}

export function matchExtRoute(
  routes: readonly ExtRoute[],
  method: string,
  pathname: string,
): { route: ExtRoute; params: Record<string, string> } | { methodMismatch: true } | undefined {
  const segments = segmentsOf(pathname);
  let methodMismatch = false;
  for (const route of routes) {
    const expected = segmentsOf(route.path);
    if (expected.length !== segments.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < expected.length; index += 1) {
      const pattern = expected[index] ?? '';
      const actual = segments[index] ?? '';
      if (pattern.startsWith(':')) {
        params[pattern.slice(1)] = decodeURIComponent(actual);
      } else if (pattern !== actual) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    if (route.method !== method.toUpperCase()) {
      methodMismatch = true;
      continue;
    }
    return { route, params };
  }
  return methodMismatch ? { methodMismatch: true } : undefined;
}
