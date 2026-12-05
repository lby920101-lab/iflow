/**
 * 插件侧 HTTP 客户端（T1.7）：token 注入、超时、幂等 GET 重试、错误映射、版本校验。
 * 只依赖注入的 fetch，便于单测；运行时由 supervisor 的 runtime 文件提供 port/token。
 */
import {
  ERROR_CODES,
  isCompatibleVersion,
  IFLOW_VERSION,
  type ApiErrorBody,
  type ErrorCode,
  type HealthResponse,
  type RuntimeFile,
} from '@iflow/shared';

export class ServiceClientError extends Error {
  constructor(
    readonly code: ErrorCode | 'network_error' | 'timeout' | 'aborted',
    message: string,
    readonly status?: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ServiceClientError';
  }
}

export interface ServiceClientOptions {
  runtime: RuntimeFile;
  /** 覆盖 baseUrl（默认按 runtime.port 拼 127.0.0.1）。 */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** 单次请求超时；默认 5s。 */
  timeoutMs?: number;
  /** 幂等 GET 的额外重试次数；默认 2。 */
  maxRetries?: number;
  /** 重试间隔基数；默认 100ms。 */
  retryBaseMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  retries?: number;
  timeoutMs?: number;
  /** 外部取消（如插件停止/服务关闭）；触发时抛 `aborted`，不按超时重试。 */
  signal?: AbortSignal;
}

export interface ServiceClient {
  readonly baseUrl: string;
  readonly runtime: RuntimeFile;
  request<T = unknown>(path: string, options?: RequestOptions): Promise<T>;
  health(): Promise<HealthResponse>;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_RETRIES = 2;

function retryable(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function parseError(body: string): { code?: ErrorCode; message?: string; details?: unknown } {
  try {
    const parsed = JSON.parse(body) as Partial<ApiErrorBody>;
    return { ...(parsed.error?.code ? { code: parsed.error.code } : {}), ...(parsed.error?.message ? { message: parsed.error.message } : {}), ...(parsed.error?.details === undefined ? {} : { details: parsed.error.details }) };
  } catch {
    return {};
  }
}

export function createServiceClient(options: ServiceClientOptions): ServiceClient {
  const runtime = options.runtime;
  const baseUrl = options.baseUrl ?? `http://127.0.0.1:${runtime.port}`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_RETRIES;
  const retryBaseMs = options.retryBaseMs ?? 100;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  if (!isCompatibleVersion(runtime.version, IFLOW_VERSION)) {
    throw new ServiceClientError(
      ERROR_CODES.VERSION_MISMATCH,
      `服务版本 ${runtime.version} 与插件 ${IFLOW_VERSION} 主版本不一致`,
    );
  }

  async function once<T>(path: string, request: RequestOptions): Promise<T> {
    const controller = new AbortController();
    let abortedByCaller = false;
    const onAbort = (): void => {
      abortedByCaller = true;
      controller.abort();
    };
    if (request.signal?.aborted) onAbort();
    else request.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: request.method ?? 'GET',
        headers: {
          authorization: `Bearer ${runtime.token}`,
          ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        const parsed = parseError(text);
        throw new ServiceClientError(
          parsed.code ?? ERROR_CODES.INTERNAL,
          parsed.message ?? `HTTP ${response.status}`,
          response.status,
          parsed.details,
        );
      }
      return (text.length === 0 ? undefined : JSON.parse(text)) as T;
    } catch (error) {
      if (error instanceof ServiceClientError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        if (abortedByCaller) throw new ServiceClientError('aborted', `请求已取消: ${path}`);
        throw new ServiceClientError('timeout', `请求超时: ${path}`, undefined, { timeoutMs: request.timeoutMs ?? timeoutMs });
      }
      throw new ServiceClientError('network_error', error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
    }
  }

  async function request<T>(path: string, requestOptions: RequestOptions = {}): Promise<T> {
    const method = requestOptions.method ?? 'GET';
    const idempotent = method === 'GET' || method === 'DELETE';
    const retries = requestOptions.retries ?? (idempotent ? maxRetries : 0);
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await once<T>(path, requestOptions);
      } catch (error) {
        lastError = error;
        const status = error instanceof ServiceClientError ? error.status : undefined;
        const shouldRetry =
          attempt < retries &&
          (status === undefined || retryable(status)) &&
          (error instanceof ServiceClientError
            ? error.code !== 'aborted' &&
              error.code !== ERROR_CODES.UNAUTHORIZED &&
              error.code !== ERROR_CODES.VALIDATION_FAILED
            : true);
        if (!shouldRetry) throw error;
        await sleep(retryBaseMs * 2 ** attempt);
      }
    }
    throw lastError;
  }

  return {
    baseUrl,
    runtime,
    request,
    health: async () => {
      const health = await request<HealthResponse>('/v1/health', { retries: maxRetries });
      if (!isCompatibleVersion(health.version, IFLOW_VERSION)) {
        throw new ServiceClientError(ERROR_CODES.VERSION_MISMATCH, `健康检查返回不兼容版本 ${health.version}`);
      }
      return health;
    },
  };
}
