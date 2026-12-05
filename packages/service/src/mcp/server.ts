import readline from 'node:readline';
import { grantsScope, IFLOW_VERSION, type ApiScope, type ExtWhoAmI } from '@iflow/shared';
import { ExtApiError, ExtHttpClient } from './http-client.js';
import { MCP_TOOL_BY_NAME, MCP_TOOLS } from './tools.js';

/**
 * 最小 MCP Server（P6 T6.4）：stdio + JSON-RPC 2.0 换行分帧。
 *
 * 通道纪律（p6 §5）：**stdout 只允许 JSON-RPC 帧**；日志/警告一律 stderr，
 * 否则 MCP 客户端解析直接崩。这里没有任何 `console.log`。
 *
 * 鉴权复用 REST：启动/initialize 时用 env token 调 `/v1/ext/whoami`，
 * 按 scope 裁剪工具；写工具在 read token 下即使被点名调用也返回 isError。
 */

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_NAME = 'iflow-mcp';

export interface McpServerOptions {
  baseUrl: string;
  token: string;
  /** 只接收完整的 JSON-RPC 行（含换行）。 */
  stdout: (line: string) => void;
  /** 日志出口；测试可收集以断言 stdout 纯净。 */
  stderr: (line: string) => void;
  fetchImpl?: typeof fetch;
  client?: ExtHttpClient;
}

export interface McpServer {
  /** 处理一行输入（换行已去掉）。 */
  handleLine(line: string): Promise<void>;
  /** 处理一条已解析消息（测试/嵌入用）。 */
  handleMessage(message: unknown): Promise<void>;
  /** initialize 后可用；未初始化时为空。 */
  scopes(): readonly ApiScope[];
  identity(): ExtWhoAmI | undefined;
}

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const AUTH_ERROR = -32001;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === 'string' || typeof value === 'number';
}

export function createMcpServer(options: McpServerOptions): McpServer {
  const client =
    options.client ??
    new ExtHttpClient({
      baseUrl: options.baseUrl,
      token: options.token,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });

  let identity: ExtWhoAmI | undefined;

  const log = (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    fields: Record<string, unknown> = {},
  ): void => {
    options.stderr(`${JSON.stringify({ ts: new Date().toISOString(), level, msg: message, ...fields })}\n`);
  };

  const write = (frame: JsonRpcResponse): void => {
    options.stdout(`${JSON.stringify(frame)}\n`);
  };

  const respondResult = (id: JsonRpcId, result: unknown): void => write({ jsonrpc: '2.0', id, result });
  const respondError = (id: JsonRpcId, code: number, message: string, data?: unknown): void => {
    write({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } });
  };

  const toolsForScopes = (): typeof MCP_TOOLS => {
    const scopes = identity?.scopes ?? [];
    return MCP_TOOLS.filter((tool) => grantsScope(scopes, tool.requiredScope));
  };

  const handleInitialize = async (id: JsonRpcId): Promise<void> => {
    if (!identity) {
      try {
        identity = await client.whoami();
      } catch (error) {
        const status = error instanceof ExtApiError ? error.status : 0;
        const message = error instanceof Error ? error.message : String(error);
        log('error', 'mcp initialize failed', { status, error: message });
        respondError(id, AUTH_ERROR, `iflow 鉴权失败: ${message}`, { status });
        return;
      }
      log('info', 'mcp initialized', { project: identity.project.slug, tokenId: identity.tokenId, scopes: identity.scopes });
    }
    respondResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: MCP_SERVER_NAME, version: IFLOW_VERSION },
      instructions: 'iflow 协作服务的最小只读/写入工具集；写工具需要 write/admin scope。',
    });
  };

  const handleToolsList = (id: JsonRpcId): void => {
    if (!identity) {
      respondError(id, INTERNAL_ERROR, 'MCP 尚未 initialize');
      return;
    }
    respondResult(id, {
      tools: toolsForScopes().map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    });
  };

  const handleToolsCall = async (id: JsonRpcId, params: unknown): Promise<void> => {
    if (!isRecord(params) || typeof params.name !== 'string') {
      respondError(id, INVALID_PARAMS, 'tools/call 需要 params.name');
      return;
    }
    const tool = MCP_TOOL_BY_NAME.get(params.name);
    if (!tool) {
      respondError(id, INVALID_PARAMS, `未知工具: ${params.name}`);
      return;
    }
    if (!identity) {
      respondError(id, INTERNAL_ERROR, 'MCP 尚未 initialize');
      return;
    }
    if (!grantsScope(identity.scopes, tool.requiredScope)) {
      // 协议层能到（客户端可能缓存了工具列表），但执行层必须拒绝。
      respondResult(id, {
        content: [{ type: 'text', text: `scope 不足：${tool.name} 需要 ${tool.requiredScope}，当前为 ${identity.scopes.join(',')}` }],
        isError: true,
      });
      return;
    }
    const args = isRecord(params.arguments) ? params.arguments : {};
    try {
      const data = await tool.run(client, args);
      respondResult(id, { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError: false });
    } catch (error) {
      if (error instanceof ExtApiError) {
        log('warn', 'mcp tool failed', { tool: tool.name, status: error.status, code: error.code });
        respondResult(id, {
          content: [
            {
              type: 'text',
              text: `${error.status === 0 ? '网络错误' : `HTTP ${error.status}`}: ${error.code}: ${error.message}`,
            },
          ],
          isError: true,
        });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      log('warn', 'mcp tool threw', { tool: tool.name, error: message });
      respondResult(id, { content: [{ type: 'text', text: message }], isError: true });
    }
  };

  const handleMessage = async (message: unknown): Promise<void> => {
    if (!isRecord(message)) {
      respondError(null, INVALID_REQUEST, 'JSON-RPC 消息必须是对象');
      return;
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    const id = isId(message.id) ? message.id : null;
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      respondError(hasId ? id : null, INVALID_REQUEST, '不是合法的 JSON-RPC 2.0 请求');
      return;
    }
    const request = message as unknown as JsonRpcRequest;
    const method = request.method;

    // 通知（无 id）不产生响应。
    if (!hasId) {
      if (method === 'notifications/initialized' || method.startsWith('notifications/')) return;
      log('debug', 'mcp notification ignored', { method });
      return;
    }

    switch (method) {
      case 'initialize':
        await handleInitialize(id);
        return;
      case 'ping':
        respondResult(id, {});
        return;
      case 'tools/list':
        handleToolsList(id);
        return;
      case 'tools/call':
        await handleToolsCall(id, request.params);
        return;
      default:
        respondError(id, METHOD_NOT_FOUND, `未实现的方法: ${method}`);
    }
  };

  const handleLine = async (line: string): Promise<void> => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      respondError(null, PARSE_ERROR, 'JSON 解析失败');
      return;
    }
    await handleMessage(parsed);
  };

  return {
    handleLine,
    handleMessage,
    scopes: () => identity?.scopes ?? [],
    identity: () => identity,
  };
}

/* ------------------------------------------------------------------ */
/* stdio 入口                                                          */
/* ------------------------------------------------------------------ */

export interface McpConfig {
  baseUrl: string;
  token: string;
}

export class McpConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpConfigError';
  }
}

/**
 * 从 env 读取配置：
 * - 服务地址：`IFLOW_API_URL` / `IFLOW_URL`，或 `IFLOW_PORT`（回环）；
 * - token：`IFLOW_API_TOKEN` / `IFLOW_TOKEN`（iflow_…）。
 */
export function resolveMcpConfig(env: NodeJS.ProcessEnv): McpConfig {
  const token = env.IFLOW_API_TOKEN ?? env.IFLOW_TOKEN;
  if (token === undefined || token.trim().length === 0) {
    throw new McpConfigError('缺少 IFLOW_TOKEN（或 IFLOW_API_TOKEN）：需要一个 iflow_ 对外 token');
  }
  const rawUrl = env.IFLOW_API_URL ?? env.IFLOW_URL;
  const port = env.IFLOW_PORT;
  let baseUrl: string;
  if (rawUrl !== undefined && rawUrl.trim().length > 0) {
    baseUrl = rawUrl.trim();
  } else if (port !== undefined && /^\d{1,5}$/u.test(port.trim())) {
    baseUrl = `http://127.0.0.1:${port.trim()}`;
  } else {
    throw new McpConfigError('缺少服务地址：设置 IFLOW_API_URL=http://127.0.0.1:<port>（或 IFLOW_PORT）');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new McpConfigError(`服务地址不是合法 URL: ${baseUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new McpConfigError(`服务地址必须是 http/https: ${baseUrl}`);
  }
  return { baseUrl: baseUrl.replace(/\/+$/u, ''), token: token.trim() };
}

export interface RunMcpStdioOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  error: NodeJS.WritableStream;
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

/** 逐行读 stdin、逐帧写 stdout；EOF 时 resolve（进程自然退出）。 */
export async function runMcpStdio(options: RunMcpStdioOptions): Promise<void> {
  const config = resolveMcpConfig(options.env);
  const server = createMcpServer({
    baseUrl: config.baseUrl,
    token: config.token,
    stdout: (line) => options.output.write(line),
    stderr: (line) => options.error.write(line),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });
  options.error.write(`${JSON.stringify({ ts: new Date().toISOString(), level: 'info', msg: 'iflow mcp stdio started', baseUrl: config.baseUrl })}\n`);

  const reader = readline.createInterface({ input: options.input, crlfDelay: Infinity });
  for await (const line of reader) {
    await server.handleLine(line);
  }
  reader.close();
}
