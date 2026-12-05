import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ApiScope, Project } from '@iflow/shared';
import type { ApiTokenService } from '../../domain/api-tokens.js';
import type { BoardService } from '../../domain/board.js';
import type { BudgetService } from '../../domain/budget.js';
import type { ChannelService } from '../../domain/channels.js';
import type { WikiService } from '../../domain/wiki.js';
import type { WorkerService } from '../../domain/workers.js';
import type { ExtMetrics } from './metrics.js';

/** JSON Schema 子集（手写，不引第三方生成器）。 */
export type JsonSchema = Record<string, unknown>;

export type ExtMethod = 'GET' | 'POST' | 'PATCH';

export interface ExtParamSpec {
  description?: string;
  /** 路径参数目前都是非空字符串；保留 schema 便于将来扩展。 */
  schema?: JsonSchema;
}

export interface ExtQuerySpec {
  description?: string;
  /** 是否必填（OpenAPI parameter.required）。 */
  required?: boolean;
  schema: JsonSchema;
}

export interface ExtBodySpec {
  description?: string;
  schema: JsonSchema;
  example?: unknown;
}

export interface ExtResponseSpec {
  status: number;
  description?: string;
  schema: JsonSchema;
  example?: unknown;
}

/**
 * 一条对外路由的元数据 = OpenAPI 的唯一源。
 * 新增对外端点必须在这里登记，路由与 spec 同时生成（防漂移）。
 */
export interface ExtRouteMeta {
  operationId: string;
  method: ExtMethod;
  /** 模板形式（`:channeId` 等）；与内部 Router 同语法。 */
  path: string;
  scope: ApiScope;
  summary: string;
  description?: string;
  params?: Record<string, ExtParamSpec>;
  query?: Record<string, ExtQuerySpec>;
  request?: ExtBodySpec;
  response: ExtResponseSpec;
  /** 可能出现的错误状态（只用于文档）。 */
  errors?: number[];
}

export interface ExtServices {
  workers: WorkerService;
  budget: BudgetService;
  channels: ChannelService;
  boards: BoardService;
  wiki: WikiService;
  apiTokens: ApiTokenService;
  metrics: ExtMetrics;
  version: string;
  protocolVersion: number;
}

/** 中间件解析出的 token 身份；不含明文/哈希。 */
export interface ExtAuthContext {
  tokenId: string;
  /** 8 位前缀（展示用）。 */
  prefix: string;
  scopes: ApiScope[];
}

export interface ExtRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  project: Project;
  auth: ExtAuthContext;
  services: ExtServices;
  /** `http://127.0.0.1:<port>`，用于 OpenAPI servers。 */
  baseUrl: string;
  requestId: string;
}

export type ExtRouteHandler = (ctx: ExtRouteContext) => Promise<void> | void;

export interface ExtRoute extends ExtRouteMeta {
  handler: ExtRouteHandler;
}

export type ExtRouteMatch = { route: ExtRoute; params: Record<string, string> };
