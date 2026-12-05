import type { ExtRouteMeta, JsonSchema } from './types.js';

/**
 * OpenAPI 3.1 生成器（T6.3）：输入只能是**对外路由注册表**。
 *
 * 手写 spec 必然漂移（p6 §7），所以这里不维护第二份路由清单：
 * `EXT_ROUTE_METAS` → `buildOpenApi()`；契约测试反向断言 spec 里每个
 * path+method 都能命中注册表路由。
 */
export interface OpenApiOptions {
  /** 实际监听地址（`http://127.0.0.1:<port>`）；默认占位。 */
  serverUrl?: string;
  version?: string;
  title?: string;
}

const ERROR_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['error'],
  additionalProperties: false,
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', description: '稳定错误码（见 ERROR_CODES）' },
        message: { type: 'string' },
        details: { description: '机器可读细节；不含敏感信息' },
      },
    },
  },
};

/** `:id` → `{id}`（OpenAPI 路径模板）。 */
export function openApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/gu, '{$1}');
}

function pathParamNames(meta: ExtRouteMeta): string[] {
  const names = new Set<string>();
  for (const match of meta.path.matchAll(/:([A-Za-z0-9_]+)/gu)) {
    const name = match[1];
    if (name) names.add(name);
  }
  return [...names];
}

function parametersOf(meta: ExtRouteMeta): unknown[] {
  const parameters: unknown[] = [];
  const declared = meta.params ?? {};
  for (const name of pathParamNames(meta)) {
    parameters.push({
      name,
      in: 'path',
      required: true,
      description: declared[name]?.description ?? `路径参数 ${name}`,
      schema: declared[name]?.schema ?? { type: 'string', minLength: 1 },
    });
  }
  for (const [name, spec] of Object.entries(meta.query ?? {})) {
    parameters.push({
      name,
      in: 'query',
      required: spec.required === true,
      ...(spec.description === undefined ? {} : { description: spec.description }),
      schema: spec.schema,
    });
  }
  return parameters;
}

function errorResponses(meta: ExtRouteMeta): Record<string, unknown> {
  const statuses = new Set<number>([401, 403, 429, ...(meta.errors ?? [])]);
  statuses.delete(meta.response.status);
  const responses: Record<string, unknown> = {};
  for (const status of [...statuses].sort((a, b) => a - b)) {
    responses[String(status)] = {
      description:
        status === 401
          ? 'token 缺失/无效/已吊销（带审计）'
          : status === 403
            ? 'scope 不足，或 ext token 访问了内部端点'
            : status === 429
              ? '按 token 的令牌桶超限（带 Retry-After）'
              : '请求错误',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
    };
  }
  return responses;
}

export function buildOpenApi(metas: readonly ExtRouteMeta[], options: OpenApiOptions = {}): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const meta of metas) {
    const path = openApiPath(meta.path);
    const item = paths[path] ?? {};
    item[meta.method.toLowerCase()] = {
      operationId: meta.operationId,
      summary: meta.summary,
      ...(meta.description === undefined ? {} : { description: meta.description }),
      tags: [meta.scope],
      security: [{ bearerAuth: [] }],
      'x-iflow-scope': meta.scope,
      parameters: parametersOf(meta),
      ...(meta.request === undefined
        ? {}
        : {
            requestBody: {
              required: true,
              ...(meta.request.description === undefined ? {} : { description: meta.request.description }),
              content: {
                'application/json': {
                  schema: meta.request.schema,
                  ...(meta.request.example === undefined ? {} : { example: meta.request.example }),
                },
              },
            },
          }),
      responses: {
        [String(meta.response.status)]: {
          description: meta.response.description ?? '成功',
          content: {
            'application/json': {
              schema: meta.response.schema,
              ...(meta.response.example === undefined ? {} : { example: meta.response.example }),
            },
          },
        },
        ...errorResponses(meta),
      },
    };
    paths[path] = item;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: options.title ?? 'iflow 对外 API',
      version: options.version ?? '0.1.0',
      description:
        '由服务端路由注册表生成的最小投影（workers/budget/channels/messages/boards/wiki）。' +
        '认证：`Authorization: Bearer iflow_<prefix>_<secret>`；token 只能由本地通道创建。',
    },
    servers: [{ url: options.serverUrl ?? 'http://127.0.0.1:0', description: '本机回环服务' }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: '对外 API token（iflow_<prefix>_<secret>）' },
      },
      schemas: { Error: ERROR_SCHEMA },
    },
    paths,
  };
}
