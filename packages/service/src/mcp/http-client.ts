import type { ExtWhoAmI } from '@iflow/shared';

/**
 * MCP → 服务的 HTTP 薄客户端（P6 T6.4）。
 *
 * 只依赖 `node:http`/全局 fetch 与共享类型：**不 import host/plugin**，
 * 保证 MCP 进程没有 DSH 宿主也能独立运行。
 */
export interface ExtHttpClientOptions {
  /** 例如 `http://127.0.0.1:41234`（不带尾斜杠）。 */
  baseUrl: string;
  /** 对外 API token（iflow_…）；绝不写入日志/错误详情。 */
  token: string;
  /** 测试可注入。 */
  fetchImpl?: typeof fetch;
  /** 单请求超时（默认 30s）。 */
  timeoutMs?: number;
}

export class ExtApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ExtApiError';
  }
}

interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

export class ExtHttpClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(private readonly options: ExtHttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/u, '');
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  whoami(): Promise<ExtWhoAmI> {
    return this.request<ExtWhoAmI>('GET', '/v1/ext/whoami');
  }

  async request<T>(method: string, pathname: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(`${this.baseUrl}${pathname}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.token}`,
      accept: 'application/json',
    };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ExtApiError(0, 'network_error', `无法连接 iflow 服务: ${reason}`);
    }
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      const body = parsed as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined;
      const code = typeof body?.error?.code === 'string' ? body.error.code : `http_${response.status}`;
      const message = typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${response.status}`;
      throw new ExtApiError(response.status, code, message, body?.error?.details);
    }
    return parsed as T;
  }
}
