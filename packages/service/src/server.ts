import crypto from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  apiError,
  apiTokenDisplayPrefix,
  ERROR_CODES,
  HEALTH_PATH,
  IFLOW_VERSION,
  isApiTokenFormat,
  isExtApiPath,
  PROTOCOL_VERSION,
  SERVICE_RESTART_PATH,
  SHUTDOWN_PATH,
  UI_PATH,
  uiUrl,
  formatReadyLine,
  type HealthResponse,
  type Project,
  type ReadyLine,
  type RuntimeFile,
  type ErrorCode,
} from '@iflow/shared';
import { loadConfig } from './config.js';
import { ApiTokenService } from './domain/api-tokens.js';
import { DiagnosticsService } from './domain/diagnostics.js';
import { ChannelService } from './domain/channels.js';
import { CommandService, type CommandServiceOptions } from './domain/commands.js';
import { BudgetService } from './domain/budget.js';
import { AccountService } from './domain/account.js';
import { HumanService } from './domain/human.js';
import { BoardService } from './domain/board.js';
import { WikiService } from './domain/wiki.js';
import { DispatchService, type DispatchOptions } from './domain/dispatch.js';
import { AdminService } from './domain/admin.js';
import { ScheduleService } from './domain/schedule.js';
import { PriceWindowService, WorkWindowService } from './domain/windows.js';
import { HandoffService, TemplateService } from './domain/collaboration.js';
import { SkillService } from './domain/skills.js';
import { SessionLogService } from './domain/session-logs.js';
import { UsageService } from './domain/usage.js';
import { DomainError } from './domain/errors.js';
import { ProjectService } from './domain/projects.js';
import { WorkerService } from './domain/workers.js';
import { TickHost, DEFAULT_DISPATCH_TICK_MS } from './dispatch/tick-host.js';
import { createProjectsRouter } from './http/projects-router.js';
import { OverviewService } from './domain/overview.js';
import { WorkerOverviewService } from './domain/worker-overview.js';
import { createRateLimiter, DEFAULT_DISPATCH_RATE_LIMIT, isDispatchPath, type RateLimiterOptions } from './http/rate-limit.js';
import { ExtMetrics } from './http/ext/metrics.js';
import { ExtTokenBucketLimiter, type ExtRateLimiterOptions } from './http/ext/rate-limit.js';
import { createExtRoutes } from './http/ext/registry.js';
import { handleExtRequest } from './http/ext/router.js';
import type { ExtServices } from './http/ext/types.js';
import { redactUrl } from './http/redact.js';
import { BodyError, sendError, sendJson } from './http/respond.js';
import { createServiceLifecycle } from './lifecycle.js';
import { createLogger, type Logger } from './logger.js';
import { isProcessAlive, makeRuntimeFile, readRuntimeFile, removeRuntimeFile, writeRuntimeFile } from './runtime.js';
import { openControlStore, type ControlStore } from './store/control.js';
import { renderWorkbench } from './ui/index.js';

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
  /** 事件流节奏（测试可调小）。 */
  events?: { pollMs?: number; heartbeatMs?: number };
  /** 限流配额（测试可调小）；全局、`/dispatch/*` 与对外 API 按 token 三通道分开记账。 */
  rateLimit?: { global?: RateLimiterOptions; dispatch?: RateLimiterOptions; ext?: ExtRateLimiterOptions };
  /** 调度 tick 宿主；T2.3 接入调度器前默认空任务（测试可注入以验证关闭顺序）。 */
  tick?: { intervalMs?: number; run?: () => void | Promise<void> };
  /** 调度参数（合并窗/租约 TTL/重试上限/长轮询上限；测试可调小）。 */
  dispatch?: DispatchOptions;
  /** 指令通道参数（长轮询/重投间隔；测试可调小）。 */
  commands?: CommandServiceOptions;
  /** 删除工人：等待 interrupt ack 的上限（测试可调小）。 */
  workerDelete?: { interruptTimeoutMs?: number };
  /** DSH_HOME（会话日志索引/读取；默认环境变量或 ~/.dsh）。 */
  dshHome?: string;
  /** 测试注入时钟（毫秒）；缺省 Date.now。窗口/cron/预算周期都读它。 */
  now?: () => number;
  /** 测试用：替换 `process.exit`（`POST /v1/service/restart` 优雅关闭后调用）。 */
  exit?: (code: number) => void;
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
  requestId: string;
}

/** 同进程内的单实例登记：跨进程靠 runtime 文件的 pid 存活检查，同进程靠它。 */
const activeHomes = new Set<string>();

function sendApiError(
  res: ServerResponse,
  status: number,
  code: ErrorCode,
  message: string,
  details?: unknown,
  requestId?: string,
): void {
  const headers: Record<string, string> = requestId ? { 'x-request-id': requestId } : {};
  const text = JSON.stringify(apiError(code, message, details));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-iflow-version': IFLOW_VERSION,
    ...headers,
  });
  res.end(text);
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

function acquireGuard(home: string, logger: Logger): void {
  if (activeHomes.has(home)) throw new AlreadyRunningError(process.pid);
  const existing = readRuntimeFile(home);
  if (existing && existing.pid !== process.pid && isProcessAlive(existing.pid)) {
    logger.warn('existing instance detected', { pid: existing.pid, port: existing.port });
    throw new AlreadyRunningError(existing.pid);
  }
}

function requestIdOf(req: IncomingMessage): string {
  const header = req.headers['x-request-id'];
  if (typeof header === 'string' && /^[\w.:-]{1,80}$/u.test(header)) return header;
  return crypto.randomUUID();
}

/**
 * 启动服务：监听 127.0.0.1、写 runtime 文件、打印 IFLOW_READY。
 * 路由：/v1/health、/v1/shutdown、/ui、/v1/projects*（P1 T1.3/T1.4）。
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
  let control: ControlStore;
  try {
    control = openControlStore(home);
  } catch (error) {
    activeHomes.delete(home);
    throw error;
  }
  const clock = options.now === undefined ? {} : { now: options.now };
  const projects = new ProjectService({ home, control, logger });
  const workers = new WorkerService({
    projects,
    logger,
    ...(options.workerDelete?.interruptTimeoutMs === undefined
      ? {}
      : { interruptTimeoutMs: options.workerDelete.interruptTimeoutMs }),
  });
  const accounts = new AccountService({ projects, workers, logger });
  const humans = new HumanService({ projects, logger });
  const budget = new BudgetService({ projects, workers, logger, ...clock });
  workers.setBudgetPort({
    update: (slug, workerId, raw, operator) => budget.update(slug, workerId, raw, operator),
  });
  const workWindow = new WorkWindowService({ projects, logger, ...clock });
  const priceWindow = new PriceWindowService({ projects, logger, ...clock });
  const dispatch = new DispatchService({ projects, workers, logger, budget, workWindow }, { ...(options.dispatch ?? {}), ...clock });
  const commands = new CommandService({ projects, workers, logger }, { ...(options.commands ?? {}), ...clock });
  budget.setInterruptPort({
    interrupt: (slug, workerId, reason) => {
      commands.enqueue(slug, { workerId, kind: 'interrupt', reason });
      commands.wake();
    },
  });
  const channels = new ChannelService({ projects, workers, dispatch, commands, logger });
  const boards = new BoardService({ projects, dispatch, logger, commands });
  const wiki = new WikiService({ projects, logger });
  const templates = new TemplateService({ projects, logger });
  const skills = new SkillService({
    projects,
    logger,
    ...(options.dshHome === undefined ? {} : { dshHome: options.dshHome }),
  });
  const handoffs = new HandoffService({ projects, logger });
  const logs = new SessionLogService({
    projects,
    logger,
    ...(options.dshHome === undefined ? {} : { dshHome: options.dshHome }),
  });
  const usage = new UsageService({
    projects,
    logs,
    logger,
    onUsage: (slug, workerId) => budget.afterUsage(slug, workerId),
    priceWindow: (project, model, atMs) => priceWindow.resolve(project, model, atMs),
    ...clock,
  });
  const schedules = new ScheduleService({ projects, dispatch, logger, ...clock });
  const admin = new AdminService({ projects, workers, usage, budget, dispatch, commands, logger, ...clock });
  const overviews = new WorkerOverviewService({ projects, workers, usage, budget, logger, ...clock });
  const homeOverview = new OverviewService({ projects, ...clock });
  // 删除运行中工人前先走后台中断（指令通道 + paused），避免绕过统一停 turn 路径。
  workers.setInterruptPort({
    interrupt: (slug, workerId, reason) => {
      return admin.interrupt(slug, workerId, { actor: 'owner', reason }).commandId;
    },
  });
  const apiTokens = new ApiTokenService({ projects, logger, ...clock });
  const extMetrics = new ExtMetrics();
  const extLimiter = new ExtTokenBucketLimiter({ ...(options.rateLimit?.ext ?? {}), ...clock });
  const diagnostics = new DiagnosticsService({
    projects,
    workers,
    usage,
    budget,
    dispatch,
    admin,
    apiTokens,
    metrics: extMetrics,
    version,
    protocolVersion: PROTOCOL_VERSION,
    schemaVersion: control.schemaVersion,
    ...clock,
  });
  const lifecycle = createServiceLifecycle();
  const router = createProjectsRouter(
    projects,
    workers,
    overviews,
    dispatch,
    commands,
    usage,
    budget,
    accounts,
    humans,
    admin,
    schedules,
    workWindow,
    priceWindow,
    channels,
    templates,
    skills,
    handoffs,
    logs,
    boards,
    wiki,
    apiTokens,
    diagnostics,
    homeOverview,
    {
      ...(options.events ?? {}),
      signal: lifecycle.signal,
    },
  );
  const extServices: ExtServices = {
    workers,
    budget,
    channels,
    boards,
    wiki,
    apiTokens,
    metrics: extMetrics,
    version,
    protocolVersion: PROTOCOL_VERSION,
  };
  const extRoutes = createExtRoutes(extServices);
  const limiter = createRateLimiter({
    ...(config.rateLimit === undefined ? {} : { limit: config.rateLimit }),
    ...options.rateLimit?.global,
  });
  const dispatchLimiter = createRateLimiter({
    limit: DEFAULT_DISPATCH_RATE_LIMIT,
    ...options.rateLimit?.dispatch,
  });
  const ticker = new TickHost({
    intervalMs: options.tick?.intervalMs ?? DEFAULT_DISPATCH_TICK_MS,
    run:
      options.tick?.run ??
      (async () => {
        await dispatch.tick();
        schedules.tick();
      }),
    logger,
  });
  const token = options.token ?? config.token ?? crypto.randomBytes(32).toString('hex');

  const runtime = makeRuntimeFile({ port: 0, token, version, home, schemaVersion: control.schemaVersion });
  let closing: Promise<void> | undefined;

  const close = async (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      // 1) 停 tick：清定时器并等在途 tick 结束，之后才允许碰库。
      await ticker.stop();
      // 2) 标记 closing：新请求 503；在途 claim/事件流收到 abort 后收尾。
      lifecycle.beginClosing();
      // 3) 等 HTTP 连接结束，再关库（顺序反了 tick/请求会碰已关闭连接）。
      //    周期性关空闲 keep-alive：在途 503/事件流结束后连接不会拖到 keepAliveTimeout。
      const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
      const idleSweep = setInterval(() => server.closeIdleConnections(), 50);
      await httpClosed;
      clearInterval(idleSweep);
      server.closeAllConnections();
      projects.close();
      control.close();
      activeHomes.delete(home);
      removeRuntimeFile(home, token);
      logger.info('service stopped', { pid: process.pid, home });
    })();
    return closing;
  };

  let restartRequested = false;
  /**
   * 服务自重启动（T8.5）：**先写完 202 再退出**，否则前端收到网络错误。
   * 优雅关闭（停 tick / 关 HTTP / 关库）后退出码 0，由 supervisor 重新拉起；
   * 端口由 supervisor 沿用（IFLOW_PORT），工作台页面 URL 不变。
   */
  const requestRestart = (res: ServerResponse): void => {
    sendJson(res, 202, { ok: true, restarting: true });
    if (restartRequested) return;
    restartRequested = true;
    logger.info('service restart requested', { pid: process.pid });
    const exitProcess = options.exit ?? ((code: number) => process.exit(code));
    setTimeout(() => {
      void close()
        .catch((error: unknown) => {
          logger.error('restart close failed', { error: error instanceof Error ? error.message : String(error) });
        })
        .then(() => exitProcess(0));
    }, 25);
  };

  /**
   * 鉴权与路由（P6 T6.1）：
   *
   * - 本地 token（Bearer/Cookie/UI 首屏 query）→ 内部通道，行为不变；
   * - ext token → **只**允许 `/v1/ext/*`，其它路径一律 403 + 审计（防提权）；
   * - 吊销/无效 ext token → 401（吊销可审计，未知 token 只计数）；
   * - 三条限流通道：全局、`/dispatch`、ext 按 token；ext 流量不碰内部桶。
   */
  const auditExtFailure = (
    project: Project | undefined,
    reason: string,
    record: { id: string; prefix: string } | undefined,
    method: string,
    path: string,
    status: number,
  ): void => {
    extMetrics.recordAuthFailure();
    extMetrics.recordStatus(status);
    if (!project || !record) return;
    apiTokens.audit(project, 'ext/auth_failed', {
      reason,
      tokenId: record.id,
      tokenPrefix: apiTokenDisplayPrefix(record.prefix),
      method,
      path,
      status,
    });
  };

  const handle = async ({ req, res, url, requestId }: RequestContext): Promise<void> => {
    const path = url.pathname;
    if (lifecycle.closing) {
      sendError(res, 503, ERROR_CODES.SHUTTING_DOWN, '服务正在退出');
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    const presented = readToken(req, url, path === UI_PATH);
    const local = presented !== undefined && tokenEqual(presented, token);
    const ext = !local && presented !== undefined ? apiTokens.authenticate(presented) : undefined;

    if (ext !== undefined && ext.kind !== 'invalid') {
      if (ext.kind === 'revoked') {
        auditExtFailure(ext.project, 'revoked_token', ext.record, method, path, 401);
        sendError(res, 401, ERROR_CODES.UNAUTHORIZED, '对外 token 已吊销');
        return;
      }
      // 提权防护：valid ext token 也只能走对外命名空间。
      if (!isExtApiPath(path)) {
        auditExtFailure(ext.project, 'internal_path_forbidden', ext.record, method, path, 403);
        sendError(res, 403, ERROR_CODES.FORBIDDEN, '对外 token 不能访问内部端点');
        return;
      }
      const decision = extLimiter.take(ext.record.id);
      if (!decision.ok) {
        extMetrics.recordRateLimited();
        extMetrics.recordStatus(429);
        const retryAfterSeconds = Math.max(1, Math.ceil((decision.retryAfterMs ?? 1000) / 1000));
        sendError(
          res,
          429,
          ERROR_CODES.RATE_LIMITED,
          `对外 API 请求过于频繁（按 token 计）`,
          { limit: decision.limit, retryAfterMs: decision.retryAfterMs ?? 1000 },
          {
            'retry-after': String(retryAfterSeconds),
            'x-ratelimit-limit': String(decision.limit),
            'x-ratelimit-remaining': '0',
          },
        );
        return;
      }
      apiTokens.markUsed(ext.project, ext.record);
      await handleExtRequest(
        { routes: extRoutes, services: extServices },
        {
          req,
          res,
          url,
          project: ext.project,
          auth: { tokenId: ext.record.id, prefix: ext.record.prefix, scopes: ext.record.scopes },
          services: extServices,
          baseUrl: `http://127.0.0.1:${runtime.port}`,
          requestId,
        },
      );
      return;
    }

    if (isExtApiPath(path)) {
      if (local) {
        sendError(res, 403, ERROR_CODES.FORBIDDEN, '对外 API 需要 iflow_ 外部 token（本地 token 不在此通道使用）');
        return;
      }
      if (presented !== undefined && isApiTokenFormat(presented)) {
        auditExtFailure(undefined, 'invalid_token', undefined, method, path, 401);
        sendError(res, 401, ERROR_CODES.UNAUTHORIZED, '对外 token 无效');
        return;
      }
      sendError(res, 401, ERROR_CODES.UNAUTHORIZED, '缺少对外 API token');
      return;
    }

    const tokenOk = local;

    if (path === HEALTH_PATH && req.method === 'GET') {
      if (!tokenOk) {
        sendError(res, 401, ERROR_CODES.UNAUTHORIZED, '缺少或错误的本地 token');
        return;
      }
      const body: HealthResponse = {
        ok: true,
        version,
        protocolVersion: PROTOCOL_VERSION,
        schemaVersion: control.schemaVersion,
        pid: process.pid,
        uptimeMs: Date.now() - startedAtMs,
        db: control.db.prepare('SELECT 1 AS ok').get() ? 'ok' : 'unavailable',
      };
      sendJson(res, 200, body);
      return;
    }

    if (path === SHUTDOWN_PATH && req.method === 'POST') {
      if (!tokenOk) {
        sendError(res, 401, ERROR_CODES.UNAUTHORIZED, '缺少或错误的本地 token');
        return;
      }
      sendJson(res, 202, { ok: true });
      logger.info('shutdown requested', { pid: process.pid });
      setImmediate(() => void close());
      return;
    }

    if (path === SERVICE_RESTART_PATH && req.method === 'POST') {
      if (!tokenOk) {
        sendError(res, 401, ERROR_CODES.UNAUTHORIZED, '缺少或错误的本地 token');
        return;
      }
      requestRestart(res);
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
        sendError(res, 401, ERROR_CODES.UNAUTHORIZED, '缺少或错误的本地 token');
        return;
      }
      // `/dispatch/*` 独立配额：长轮询不挤占全局桶（overall.md §3.3）。
      const dispatch = isDispatchPath(path);
      if (!(dispatch ? dispatchLimiter : limiter).hit()) {
        sendError(
          res,
          429,
          ERROR_CODES.RATE_LIMITED,
          dispatch ? '调度请求过于频繁（/dispatch 独立配额）' : '请求过于频繁（P1 占位限流）',
        );
        return;
      }
      const match = router.match(req.method ?? 'GET', path);
      if (!match) {
        sendError(res, 404, ERROR_CODES.NOT_FOUND, `没有该端点: ${req.method} ${path}`);
        return;
      }
      if ('methodMismatch' in match) {
        sendError(res, 405, ERROR_CODES.METHOD_NOT_ALLOWED, `方法不允许: ${req.method} ${path}`);
        return;
      }
      await match.handler({ req, res, url, params: match.params });
      return;
    }

    sendError(res, 404, ERROR_CODES.NOT_FOUND, `没有该资源: ${path}`);
  };

  const server = http.createServer((req, res) => {
    const requestId = requestIdOf(req);
    const started = Date.now();
    res.setHeader('x-request-id', requestId);
    res.on('finish', () => {
      logger.info('request', {
        requestId,
        method: req.method,
        path: redactUrl(req.url ?? ''),
        status: res.statusCode,
        ms: Date.now() - started,
      });
    });
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    handle({ req, res, url, requestId }).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof DomainError) {
        sendApiError(res, error.status, error.code, error.message, error.details, requestId);
        return;
      }
      if (error instanceof BodyError) {
        sendApiError(res, error.status, ERROR_CODES.BAD_REQUEST, error.message, undefined, requestId);
        return;
      }
      logger.error('request failed', {
        requestId,
        path: url.pathname,
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
      sendApiError(res, 500, ERROR_CODES.INTERNAL, '内部错误', undefined, requestId);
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

  // 启动对账：回收上次进程遗留、且已过 TTL 的孤儿租约（未到期不动）。
  await dispatch.startupScan();
  // 定时补算（T4.9）：停机期间错过的触发点按 catchup 策略处理。
  schedules.startupCatchup();
  // 日终对账（T4.1）：只核对昨天，差异写事件；不阻塞就绪。
  void usage.startupReconcile().catch((error: unknown) => {
    logger.warn('usage startup reconcile crashed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  const ready: ReadyLine = {
    port: runtime.port,
    token,
    pid: process.pid,
    version,
    protocolVersion: PROTOCOL_VERSION,
    schemaVersion: control.schemaVersion,
  };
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

  // 监听成功后再起 tick：启动失败不留下空转定时器（close() 顺序见上）。
  ticker.start();

  return {
    port: runtime.port,
    token,
    pid: process.pid,
    url: uiUrl(runtime.port),
    runtime,
    close,
  };
}
