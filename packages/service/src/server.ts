import crypto from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  apiError,
  ERROR_CODES,
  HEALTH_PATH,
  IFLOW_VERSION,
  SHUTDOWN_PATH,
  UI_PATH,
  uiUrl,
  type ApiErrorBody,
  type HealthResponse,
  type ReadyLine,
  type RuntimeFile,
  formatReadyLine,
  PROTOCOL_VERSION,
} from '@iflow/shared';
import { loadConfig } from './config.js';
import { checkDb, openControlDb, type ControlDb } from './db.js';
import { createLogger, type Logger } from './logger.js';
import { isProcessAlive, makeRuntimeFile, readRuntimeFile, removeRuntimeFile, writeRuntimeFile } from './runtime.js';
import { renderWorkbench } from './ui.js';

const COOKIE_NAME = 'iflow_token';

export class AlreadyRunningError extends Error {
  constructor(readonly pid: number) {
    super(`已有 iflow 服务在运行（pid ${pid}）`);
    this.name = 'AlreadyRunningError';
  }
}

export interface StartOptions {
  home?: string;
  port?: number;
  token?: string;
  printReady?: boolean;
  logger?: Logger;
  version?: string;
  /** 测试用：替换 stdout 打印。 */
  writeReady?: (line: string) => void;
}

export interface StartedService {
  port: number;
  token: string;
  pid: number;
  url: string;
  runtime: RuntimeFile;
  close(): Promise<void>;
}

interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-iflow-version': IFLOW_VERSION,
  });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, body: ApiErrorBody): void {
  sendJson(res, status, body);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) out[name] = decodeURIComponent(value);
  }
  return out;
}

function tokenEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function readToken(req: IncomingMessage, url: URL, allowQueryToken: boolean): string | undefined {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  // 查询参数只用于 /ui 首屏注入：/v1/* 不接受 URL 里的 token，避免被日志/Referer 带出。
  if (allowQueryToken) {
    const queryToken = url.searchParams.get('token');
    if (queryToken) return queryToken;
  }
  return parseCookies(req.headers.cookie)[COOKIE_NAME];
}

/** 同进程内的单实例登记：跨进程靠 runtime 文件的 pid 存活检查，同进程靠它。 */
const activeHomes = new Set<string>();

function acquireGuard(home: string, logger: Logger): void {
  if (activeHomes.has(home)) {
    throw new AlreadyRunningError(process.pid);
  }
  const existing = readRuntimeFile(home);
  if (existing && existing.pid !== process.pid && isProcessAlive(existing.pid)) {
    logger.warn('existing instance detected', { pid: existing.pid, port: existing.port });
    throw new AlreadyRunningError(existing.pid);
  }
}

/**
 * 启动最小服务：监听 127.0.0.1、写 runtime 文件、打印 IFLOW_READY。
 * 路由只有 /v1/health、/v1/shutdown、/ui —— P0 的 delta。
 */
export async function startService(options: StartOptions = {}): Promise<StartedService> {
  const config = loadConfig();
  const home = options.home ?? config.home;
  const port = options.port ?? config.port;
  const printReady = options.printReady ?? config.printReady;
  const version = options.version ?? IFLOW_VERSION;
  const logger = options.logger ?? createLogger();
  const startedAtMs = Date.now();

  acquireGuard(home, logger);
  activeHomes.add(home);
  let control: ControlDb;
  try {
    control = openControlDb(home);
  } catch (error) {
    activeHomes.delete(home);
    throw error;
  }
  const token = options.token ?? config.token ?? crypto.randomBytes(32).toString('hex');

  const runtime = makeRuntimeFile({ port: 0, token, version, home });
  let closed = false;
  let closing: Promise<void> | undefined;

  const close = async (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      closed = true;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      control.close();
      activeHomes.delete(home);
      removeRuntimeFile(home, token);
      logger.info('service stopped', { pid: process.pid, home });
    })();
    return closing;
  };

  const handle = async ({ req, res, url }: RequestContext): Promise<void> => {
    if (closed) {
      sendError(res, 503, apiError(ERROR_CODES.SHUTTING_DOWN, '服务正在退出'));
      return;
    }
    const path = url.pathname;
    const tokenOk = tokenEqual(readToken(req, url, path === UI_PATH) ?? '', token);

    if (path === HEALTH_PATH && req.method === 'GET') {
      if (!tokenOk) {
        sendError(res, 401, apiError(ERROR_CODES.UNAUTHORIZED, '缺少或错误的本地 token'));
        return;
      }
      const body: HealthResponse = {
        ok: true,
        version,
        protocolVersion: PROTOCOL_VERSION,
        schemaVersion: control.schemaVersion,
        pid: process.pid,
        uptimeMs: Date.now() - startedAtMs,
        db: checkDb(control.db) ? 'ok' : 'unavailable',
      };
      sendJson(res, 200, body);
      return;
    }

    if (path === SHUTDOWN_PATH && req.method === 'POST') {
      if (!tokenOk) {
        sendError(res, 401, apiError(ERROR_CODES.UNAUTHORIZED, '缺少或错误的本地 token'));
        return;
      }
      sendJson(res, 202, { ok: true });
      logger.info('shutdown requested', { pid: process.pid });
      setImmediate(() => void close());
      return;
    }

    if (path === UI_PATH && req.method === 'GET') {
      const queryToken = url.searchParams.get('token');
      if (queryToken) {
        if (!tokenEqual(queryToken, token)) {
          res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'x-iflow-version': IFLOW_VERSION });
          res.end('token 无效');
          return;
        }
        // 首屏注入：查询参数换 HttpOnly SameSite Cookie，随后重定向去掉 URL 里的 token。
        res.writeHead(303, {
          location: UI_PATH,
          'set-cookie': `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`,
          'x-iflow-version': IFLOW_VERSION,
        });
        res.end();
        return;
      }
      if (!tokenOk) {
        res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'x-iflow-version': IFLOW_VERSION });
        res.end('<!doctype html><meta charset="utf-8"><title>iflow</title><p>缺少 token：请从插件入口重新打开工作台。</p>');
        return;
      }
      const html = renderWorkbench({
        version,
        port: runtime.port,
        pid: process.pid,
        schemaVersion: control.schemaVersion,
        home,
      });
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy':
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'x-iflow-version': IFLOW_VERSION,
        'referrer-policy': 'no-referrer',
      });
      res.end(html);
      return;
    }

    if (path === '/ui/favicon.ico' && req.method === 'GET') {
      res.writeHead(204, { 'x-iflow-version': IFLOW_VERSION });
      res.end();
      return;
    }

    if (path.startsWith('/v1/')) {
      if (!tokenOk) {
        sendError(res, 401, apiError(ERROR_CODES.UNAUTHORIZED, '缺少或错误的本地 token'));
        return;
      }
      sendError(res, 404, apiError(ERROR_CODES.NOT_FOUND, `没有该端点: ${req.method} ${path}`));
      return;
    }

    sendError(res, 404, apiError(ERROR_CODES.NOT_FOUND, `没有该资源: ${path}`));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    handle({ req, res, url }).catch((error: unknown) => {
      logger.error('request failed', { path: url.pathname, error: String(error) });
      if (!res.headersSent) sendError(res, 500, apiError(ERROR_CODES.INTERNAL, '内部错误'));
      else res.end();
    });
  });
  server.keepAliveTimeout = 5_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  runtime.port = address.port;
  writeRuntimeFile(home, runtime);

  const ready: ReadyLine = { port: runtime.port, token, pid: process.pid, version, protocolVersion: PROTOCOL_VERSION };
  if (printReady) {
    const line = formatReadyLine(ready);
    (options.writeReady ?? ((text: string) => process.stdout.write(`${text}\n`)))(line);
  }

  logger.info('service listening', {
    port: runtime.port,
    pid: process.pid,
    version,
    schemaVersion: control.schemaVersion,
    home,
  });

  return {
    port: runtime.port,
    token,
    pid: process.pid,
    url: uiUrl(runtime.port),
    runtime,
    close,
  };
}
