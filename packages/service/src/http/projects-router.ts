import {
  DEFAULT_EVENT_POLL_MS,
  DEFAULT_HEARTBEAT_MS,
  ERROR_CODES,
  IFLOW_VERSION,
  type EventRecord,
} from '@iflow/shared';
import type { ServerResponse } from 'node:http';
import type { ChannelService, MessageListQuery } from '../domain/channels.js';
import type { CommandService } from '../domain/commands.js';
import type { DispatchService } from '../domain/dispatch.js';
import type { BoardService } from '../domain/board.js';
import type { WikiService } from '../domain/wiki.js';
import { DomainError } from '../domain/errors.js';
import type { ProjectService } from '../domain/projects.js';
import type { WorkerService } from '../domain/workers.js';
import type { WorkerOverviewService } from '../domain/worker-overview.js';
import type { OverviewService } from '../domain/overview.js';
import type { UsageService } from '../domain/usage.js';
import type { BudgetService } from '../domain/budget.js';
import type { AccountService } from '../domain/account.js';
import type { HumanService } from '../domain/human.js';
import type { AdminService } from '../domain/admin.js';
import type { ScheduleService } from '../domain/schedule.js';
import type { PriceWindowService, WorkWindowService } from '../domain/windows.js';
import type { HandoffService, TemplateService } from '../domain/collaboration.js';
import type { SkillService } from '../domain/skills.js';
import type { SessionLogService } from '../domain/session-logs.js';
import type { ApiTokenService } from '../domain/api-tokens.js';
import type { DiagnosticsService } from '../domain/diagnostics.js';
import { Router } from './router.js';
import { buildBootstrap } from '../domain/bootstrap.js';
import { readJsonBody, sendError, sendJson } from './respond.js';

export interface ProjectsRouterOptions {
  /** 增量轮询间隔（默认 300ms）。 */
  pollMs?: number;
  /** 心跳间隔（默认 15s）。 */
  heartbeatMs?: number;
  /** 服务关闭信号：触发时结束挂起的 NDJSON 流，避免 close() 被长连接拖死。 */
  signal?: AbortSignal;
}

function writeLine(res: ServerResponse, line: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`${JSON.stringify(line)}\n`);
}

function queryInt(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.length === 0) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw DomainError.badRequest(`${name} 必须是非负整数`, { [name]: raw });
  return value;
}

function messageQuery(url: URL): MessageListQuery {
  const q = url.searchParams.get('q');
  const sender = url.searchParams.get('sender');
  const since = url.searchParams.get('since');
  const until = url.searchParams.get('until');
  const beforeSeq = queryInt(url, 'beforeSeq');
  const afterSeq = queryInt(url, 'afterSeq');
  const limit = queryInt(url, 'limit');
  return {
    ...(q === null ? {} : { q }),
    ...(sender === null || sender.length === 0 ? {} : { sender }),
    ...(since === null ? {} : { since }),
    ...(until === null ? {} : { until }),
    ...(beforeSeq === undefined ? {} : { beforeSeq }),
    ...(afterSeq === undefined ? {} : { afterSeq }),
    ...(limit === undefined ? {} : { limit }),
  };
}

/** 项目 CRUD 路由 + 事件流（T1.5）+ 工人/会话（T2.2）+ 调度（T2.3/T2.12）。 */
export function createProjectsRouter(
  projects: ProjectService,
  workers: WorkerService,
  overviews: WorkerOverviewService,
  dispatch: DispatchService,
  commands: CommandService,
  usage: UsageService,
  budget: BudgetService,
  accounts: AccountService,
  humans: HumanService,
  admin: AdminService,
  schedules: ScheduleService,
  workWindows: WorkWindowService,
  priceWindows: PriceWindowService,
  channels: ChannelService,
  templates: TemplateService,
  skills: SkillService,
  handoffs: HandoffService,
  logs: SessionLogService,
  boards: BoardService,
  wiki: WikiService,
  apiTokens: ApiTokenService,
  diagnostics: DiagnosticsService,
  homeOverview: OverviewService,
  options: ProjectsRouterOptions = {},
): Router {
  const pollMs = options.pollMs ?? DEFAULT_EVENT_POLL_MS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const router = new Router();

  router.add('GET', '/v1/overview', ({ res, url }) => {
    const includeArchived = url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    const rawLimit = url.searchParams.get('activityLimit');
    let activityLimit = 20;
    if (rawLimit !== null && rawLimit.length > 0) {
      const parsed = queryInt(url, 'activityLimit');
      if (parsed === undefined || parsed < 1 || parsed > 50) {
        throw DomainError.badRequest('activityLimit 必须在 1–50 之间', { activityLimit: rawLimit });
      }
      activityLimit = parsed;
    }
    sendJson(res, 200, homeOverview.get({ includeArchived, activityLimit }));
  });

  router.add('GET', '/v1/projects', ({ res, url }) => {
    const includeArchived = url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    sendJson(res, 200, { items: projects.list(includeArchived), nextCursor: null });
  });

  router.add('POST', '/v1/projects', async ({ req, res }) => {
    const body = await readJsonBody(req);
    const project = projects.create(body);
    sendJson(res, 201, project, { location: `/v1/projects/${encodeURIComponent(project.slug)}` });
  });

  /** 从已有目录导入（读 `.iflow/project.json`，不重建库、不改数据）。 */
  router.add('POST', '/v1/projects/import', async ({ req, res }) => {
    const body = await readJsonBody(req);
    const project = projects.importFrom(body);
    sendJson(res, 201, project, { location: `/v1/projects/${encodeURIComponent(project.slug)}` });
  });

  router.add('GET', '/v1/projects/:slug', ({ res, params }) => {
    sendJson(res, 200, projects.get(params.slug ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, projects.update(params.slug ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug', ({ res, params }) => {
    sendJson(res, 200, projects.archive(params.slug ?? ''));
  });

  // 工人 / 会话（T2.2）：全部按项目 slug 收口，workerId 跨项目一律 404。
  router.add('GET', '/v1/projects/:slug/workers', ({ res, params }) => {
    sendJson(res, 200, { items: workers.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/workers', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const worker = workers.create(params.slug ?? '', body);
    sendJson(res, 201, worker, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/workers/${worker.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/workers/:workerId', ({ res, params }) => {
    sendJson(res, 200, workers.get(params.slug ?? '', params.workerId ?? ''));
  });

  // 工人详情聚合（P16 A2a）：只读，一次返回人设/权限/工具/技能/预算/会话/卡/频道。
  router.add('GET', '/v1/projects/:slug/workers/:workerId/overview', ({ res, params }) => {
    sendJson(res, 200, overviews.overview(params.slug ?? '', params.workerId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/workers/:workerId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, workers.update(params.slug ?? '', params.workerId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/workers/:workerId/status', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, workers.reportStatus(params.slug ?? '', params.workerId ?? '', body));
  });

  router.add('GET', '/v1/projects/:slug/workers/:workerId/sessions', ({ res, params }) => {
    sendJson(res, 200, { items: workers.listSessions(params.slug ?? '', params.workerId ?? ''), nextCursor: null });
  });

  // P0-2：新会话引导包（≤6k 字符）。插件只在「新建会话」时取，attach 不取。
  router.add('GET', '/v1/projects/:slug/workers/:workerId/bootstrap', ({ res, params, url }) => {
    const slug = params.slug ?? '';
    const worker = workers.get(slug, params.workerId ?? '');
    const project = projects.get(slug);
    const store = projects.projectStore(project);
    const taskKey = url.searchParams.get('taskKey') ?? undefined;
    sendJson(res, 200, buildBootstrap({ store, project, worker, ...(taskKey ? { taskKey } : {}) }));
  });

  router.add('POST', '/v1/projects/:slug/workers/:workerId/sessions', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const session = workers.startSession(params.slug ?? '', params.workerId ?? '', body);
    sendJson(res, 201, session);
  });

  router.add(
    'POST',
    '/v1/projects/:slug/workers/:workerId/sessions/task-switch-failed',
    async ({ req, res, params }) => {
      const body = await readJsonBody(req);
      workers.taskSwitchFailed(params.slug ?? '', params.workerId ?? '', body);
      sendJson(res, 200, { ok: true });
    },
  );

  router.add(
    'POST',
    '/v1/projects/:slug/workers/:workerId/sessions/task-switch',
    async ({ req, res, params }) => {
      const body = await readJsonBody(req);
      workers.taskSwitch(params.slug ?? '', params.workerId ?? '', body);
      sendJson(res, 200, { ok: true });
    },
  );

  router.add(
    'POST',
    '/v1/projects/:slug/workers/:workerId/sessions/:sessionId/end',
    async ({ req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(
        res,
        200,
        workers.endSession(params.slug ?? '', params.workerId ?? '', params.sessionId ?? '', body),
      );
    },
  );

  // 会话日志（T2.5）：summary / 分页 raw / NDJSON 导出。
  router.add(
    'GET',
    '/v1/projects/:slug/workers/:workerId/sessions/:sessionId/log',
    ({ res, params }) => {
      sendJson(res, 200, logs.summary(params.slug ?? '', params.workerId ?? '', params.sessionId ?? ''));
    },
  );

  router.add(
    'GET',
    '/v1/projects/:slug/workers/:workerId/sessions/:sessionId/log/raw',
    ({ res, params, url }) => {
      const offsetRaw = url.searchParams.get('offset');
      const limitRaw = url.searchParams.get('limit');
      const offset = offsetRaw === null ? 0 : Number(offsetRaw);
      const limit = limitRaw === null ? 200 : Number(limitRaw);
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1) {
        sendError(res, 400, ERROR_CODES.BAD_REQUEST, 'offset/limit 必须是非负整数');
        return;
      }
      sendJson(res, 200, logs.raw(params.slug ?? '', params.workerId ?? '', params.sessionId ?? '', { offset, limit }));
    },
  );

  router.add(
    'GET',
    '/v1/projects/:slug/workers/:workerId/sessions/:sessionId/export',
    ({ res, params }) => {
      const file = logs.exportNdjson(params.slug ?? '', params.workerId ?? '', params.sessionId ?? '');
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'content-disposition': `attachment; filename="${file.filename.replace(/"/gu, '')}"`,
        'cache-control': 'no-store',
        'x-iflow-version': IFLOW_VERSION,
      });
      res.end(file.content);
    },
  );

  // 账本与计价（P4 T4.1/T4.2）：上报 / 明细 / 汇总 / 调账 / 对账 / 单价表。
  router.add('POST', '/v1/projects/:slug/workers/:workerId/usage', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 201, usage.ingest(params.slug ?? '', params.workerId ?? '', body));
  });

  router.add('GET', '/v1/projects/:slug/workers/:workerId/usage', ({ res, params, url }) => {
    const query: Record<string, string | number> = {};
    for (const name of ['from', 'to', 'before']) {
      const value = url.searchParams.get(name);
      if (value !== null && value.length > 0) query[name] = value;
    }
    const limit = queryInt(url, 'limit');
    if (limit !== undefined) query.limit = limit;
    sendJson(res, 200, {
      items: usage.list(params.slug ?? '', params.workerId ?? '', query),
      nextCursor: null,
    });
  });

  router.add('GET', '/v1/projects/:slug/usage/summary', ({ res, params, url }) => {
    const query: Record<string, string> = {};
    for (const name of ['workerId', 'from', 'to']) {
      const value = url.searchParams.get(name);
      if (value !== null && value.length > 0) query[name] = value;
    }
    sendJson(res, 200, usage.summary(params.slug ?? '', query));
  });

  router.add('POST', '/v1/projects/:slug/usage/adjust', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 201, usage.adjust(params.slug ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/usage/reconcile', async ({ req, res, params }) => {
    const body = (await readJsonBody(req)) as { from?: unknown; to?: unknown; workerId?: unknown };
    const from = typeof body?.from === 'string' ? body.from : '';
    const to = typeof body?.to === 'string' ? body.to : '';
    if (from.length === 0 || to.length === 0) {
      sendError(res, 400, ERROR_CODES.VALIDATION_FAILED, 'from/to 必填（ISO-8601）');
      return;
    }
    sendJson(
      res,
      200,
      usage.reconcile(params.slug ?? '', {
        from,
        to,
        ...(typeof body?.workerId === 'string' ? { workerId: body.workerId } : {}),
      }),
    );
  });

  router.add('GET', '/v1/projects/:slug/prices', ({ res, params }) => {
    sendJson(res, 200, { items: usage.listPrices(params.slug ?? ''), nextCursor: null });
  });

  // 预算（P4 T4.3/T4.5）：查/调额；调额写审计事件。
  router.add('GET', '/v1/projects/:slug/workers/:workerId/budget', ({ res, params }) => {
    sendJson(res, 200, budget.view(params.slug ?? '', params.workerId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/workers/:workerId/budget', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const operator =
      body !== null && typeof body === 'object' && typeof (body as { operator?: unknown }).operator === 'string'
        ? (body as { operator: string }).operator
        : 'owner';
    const patch =
      body !== null && typeof body === 'object' && 'patch' in (body as Record<string, unknown>)
        ? (body as { patch: unknown }).patch
        : body;
    sendJson(res, 200, budget.update(params.slug ?? '', params.workerId ?? '', patch, operator));
  });

  // 账户（P4 T4.6）：只暴露 name/note/hasPassword；密码正文永不出 API/事件/日志。
  router.add('GET', '/v1/projects/:slug/accounts', ({ res, params }) => {
    sendJson(res, 200, { items: accounts.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/accounts', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const account = accounts.create(params.slug ?? '', body);
    sendJson(res, 201, account, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/accounts/${account.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/accounts/:accountId', ({ res, params }) => {
    sendJson(res, 200, accounts.get(params.slug ?? '', params.accountId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/accounts/:accountId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, accounts.update(params.slug ?? '', params.accountId ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/accounts/:accountId', ({ res, params }) => {
    sendJson(res, 200, accounts.delete(params.slug ?? '', params.accountId ?? ''));
  });

  router.add('POST', '/v1/projects/:slug/accounts/:accountId/bind', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, accounts.bind(params.slug ?? '', params.accountId ?? '', body));
  });

  // 人工账号（P9）：项目内的参与者身份；无密码、不绑工人，可入频道/发消息/被 @。
  router.add('GET', '/v1/projects/:slug/humans', ({ res, params }) => {
    sendJson(res, 200, { items: humans.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/humans', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const human = humans.create(params.slug ?? '', body);
    sendJson(res, 201, human, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/humans/${human.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/humans/:humanId', ({ res, params }) => {
    sendJson(res, 200, humans.get(params.slug ?? '', params.humanId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/humans/:humanId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, humans.update(params.slug ?? '', params.humanId ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/humans/:humanId', ({ res, params }) => {
    sendJson(res, 200, humans.delete(params.slug ?? '', params.humanId ?? ''));
  });

  // 后台工人管理（P4 T4.5）：列表 / 中止 / 重启 / 立即放行 / 审计。
  router.add('GET', '/v1/projects/:slug/admin/workers', ({ res, params }) => {
    sendJson(res, 200, { items: admin.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/admin/workers/:workerId/interrupt', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, admin.interrupt(params.slug ?? '', params.workerId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/admin/workers/:workerId/restart', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, admin.restart(params.slug ?? '', params.workerId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/admin/workers/:workerId/dispatch-now', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, admin.dispatchNow(params.slug ?? '', params.workerId ?? '', body));
  });

  // 删除工人（P16 A1）：确认名 + 工作区白名单 + 事务清理；失败不产生任何删除副作用。
  router.add('DELETE', '/v1/projects/:slug/admin/workers/:workerId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, await workers.dispose(params.slug ?? '', params.workerId ?? '', body));
  });

  router.add('GET', '/v1/projects/:slug/admin/audit', ({ res, params, url }) => {
    const limit = queryInt(url, 'limit') ?? 100;
    const type = url.searchParams.get('type');
    const since = url.searchParams.get('since');
    const until = url.searchParams.get('until');
    sendJson(res, 200, {
      items: admin.audit(params.slug ?? '', {
        limit,
        ...(type === null || type.length === 0 ? {} : { type }),
        ...(since === null || since.length === 0 ? {} : { since }),
        ...(until === null || until.length === 0 ? {} : { until }),
      }),
      nextCursor: null,
    });
  });

  // 对外 API token 管理（P6 T6.1）：**只**挂在本地通道下（/v1/projects/*），
  // ext token 在中间件层就被 403 挡住，连这里都到不了（防提权）。
  router.add('GET', '/v1/projects/:slug/admin/tokens', ({ res, params }) => {
    sendJson(res, 200, { items: apiTokens.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/admin/tokens', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const created = apiTokens.create(params.slug ?? '', body);
    sendJson(res, 201, created, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/admin/tokens/${created.id}`,
    });
  });

  router.add('POST', '/v1/projects/:slug/admin/tokens/:tokenId/revoke', ({ res, params }) => {
    sendJson(res, 200, apiTokens.revoke(params.slug ?? '', params.tokenId ?? ''));
  });

  // 诊断包（P6 T6.5）：默认单 JSON；`format=ndjson` 按块流式导出。导出前统一 redact。
  router.add('GET', '/v1/projects/:slug/admin/diagnostics', ({ res, params, url }) => {
    const limit = queryInt(url, 'limit') ?? 100;
    const slug = params.slug ?? '';
    if (url.searchParams.get('format') === 'ndjson') {
      const text = diagnostics.exportNdjson(slug, { auditLimit: limit });
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'content-length': Buffer.byteLength(text),
        'cache-control': 'no-store',
        'x-iflow-version': IFLOW_VERSION,
      });
      res.end(text);
      return;
    }
    sendJson(res, 200, diagnostics.export(slug, { auditLimit: limit }));
  });

  // 定时 / 时间窗 / 谷时倍率（P4 T4.9–T4.11）。
  router.add('GET', '/v1/projects/:slug/schedules', ({ res, params }) => {
    sendJson(res, 200, { items: schedules.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/schedules', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const schedule = schedules.create(params.slug ?? '', body);
    sendJson(res, 201, schedule, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/schedules/${schedule.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/schedules/:scheduleId', ({ res, params }) => {
    sendJson(res, 200, schedules.get(params.slug ?? '', params.scheduleId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/schedules/:scheduleId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, schedules.update(params.slug ?? '', params.scheduleId ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/schedules/:scheduleId', ({ res, params }) => {
    sendJson(res, 200, schedules.delete(params.slug ?? '', params.scheduleId ?? ''));
  });

  router.add('GET', '/v1/projects/:slug/windows', ({ res, params }) => {
    sendJson(res, 200, { items: workWindows.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/windows', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const window = workWindows.create(params.slug ?? '', body);
    sendJson(res, 201, window, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/windows/${window.id}`,
    });
  });

  router.add('PATCH', '/v1/projects/:slug/windows/:windowId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, workWindows.update(params.slug ?? '', params.windowId ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/windows/:windowId', ({ res, params }) => {
    sendJson(res, 200, workWindows.delete(params.slug ?? '', params.windowId ?? ''));
  });

  router.add('GET', '/v1/projects/:slug/price-windows', ({ res, params }) => {
    sendJson(res, 200, { items: priceWindows.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/price-windows', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const window = priceWindows.create(params.slug ?? '', body);
    sendJson(res, 201, window, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/price-windows/${window.id}`,
    });
  });

  router.add('PATCH', '/v1/projects/:slug/price-windows/:windowId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, priceWindows.update(params.slug ?? '', params.windowId ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/price-windows/:windowId', ({ res, params }) => {
    sendJson(res, 200, priceWindows.delete(params.slug ?? '', params.windowId ?? ''));
  });

  // 模板库（T2.8）与交接记录（T2.7）。
  router.add('GET', '/v1/projects/:slug/templates', ({ res, params }) => {
    sendJson(res, 200, { items: templates.list(params.slug ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/templates', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const template = templates.create(params.slug ?? '', body);
    sendJson(res, 201, template, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/templates/${template.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/templates/:templateId', ({ res, params }) => {
    sendJson(res, 200, templates.get(params.slug ?? '', params.templateId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/templates/:templateId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, templates.update(params.slug ?? '', params.templateId ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/templates/:templateId', ({ res, params }) => {
    templates.delete(params.slug ?? '', params.templateId ?? '');
    sendJson(res, 200, { ok: true });
  });

  // 项目技能库（P18）：<projectRoot>/.dsh/skills 读写 + 全局技能只读目录。
  router.add('GET', '/v1/projects/:slug/skills', ({ res, params }) => {
    sendJson(res, 200, skills.list(params.slug ?? ''));
  });

  router.add('POST', '/v1/projects/:slug/skills', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const skill = skills.create(params.slug ?? '', body);
    sendJson(res, 201, skill, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/skills/${encodeURIComponent(skill.name)}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/skills/:skillName', ({ res, params }) => {
    sendJson(res, 200, skills.get(params.slug ?? '', params.skillName ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/skills/:skillName', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, skills.update(params.slug ?? '', params.skillName ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/skills/:skillName', ({ res, params }) => {
    skills.delete(params.slug ?? '', params.skillName ?? '');
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/v1/projects/:slug/handoffs', ({ res, params, url }) => {
    sendJson(res, 200, {
      items: handoffs.list(params.slug ?? '', {
        ...(url.searchParams.get('workerId') ? { workerId: url.searchParams.get('workerId') ?? undefined } : {}),
        ...(url.searchParams.get('fromWorkerId')
          ? { fromWorkerId: url.searchParams.get('fromWorkerId') ?? undefined }
          : {}),
        ...(url.searchParams.get('toWorkerId') ? { toWorkerId: url.searchParams.get('toWorkerId') ?? undefined } : {}),
        ...(url.searchParams.get('since') ? { since: url.searchParams.get('since') ?? undefined } : {}),
        ...(url.searchParams.get('until') ? { until: url.searchParams.get('until') ?? undefined } : {}),
      }),
      nextCursor: null,
    });
  });

  router.add('POST', '/v1/projects/:slug/handoffs', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const handoff = handoffs.create(params.slug ?? '', body);
    sendJson(res, 201, handoff, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/handoffs/${handoff.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/handoffs/:handoffId', ({ res, params }) => {
    sendJson(res, 200, handoffs.get(params.slug ?? '', params.handoffId ?? ''));
  });

  // 调度（T2.3 / T2.12）：统一触发入口 + 长轮询 claim + settle + 队列视图。
  router.add('POST', '/v1/projects/:slug/work', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const result = dispatch.enqueue(params.slug ?? '', body);
    sendJson(res, result.deduped ? 200 : 201, result);
  });

  router.add('GET', '/v1/projects/:slug/dispatch/queue', ({ res, params, url }) => {
    const workerId = url.searchParams.get('workerId') ?? undefined;
    sendJson(res, 200, dispatch.queue(params.slug ?? '', workerId));
  });

  router.add('POST', '/v1/projects/:slug/dispatch/claim', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const claimed = await dispatch.claim(params.slug ?? '', body, options.signal);
    if (!claimed) {
      res.writeHead(204, { 'x-iflow-version': IFLOW_VERSION, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    sendJson(res, 200, claimed);
  });

  router.add(
    'POST',
    '/v1/projects/:slug/dispatch/:leaseId/settle',
    async ({ req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, dispatch.settle(params.slug ?? '', params.leaseId ?? '', body));
    },
  );

  // 服务 → 插件指令通道（T3.0 / D15）：长轮询 + ack；不混入事件流。
  router.add('GET', '/v1/projects/:slug/commands', async ({ res, url, params }) => {
    const workerId = url.searchParams.get('workerId');
    if (!workerId) {
      sendError(res, 400, ERROR_CODES.BAD_REQUEST, 'workerId 必填');
      return;
    }
    const waitRaw = url.searchParams.get('waitMs');
    const waitMs = waitRaw === null ? undefined : Number(waitRaw);
    if (waitMs !== undefined && (!Number.isInteger(waitMs) || waitMs < 0)) {
      sendError(res, 400, ERROR_CODES.BAD_REQUEST, 'waitMs 必须是非负整数');
      return;
    }
    const items = await commands.poll(params.slug ?? '', workerId, waitMs, options.signal);
    if (items.length === 0) {
      res.writeHead(204, { 'x-iflow-version': IFLOW_VERSION, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    sendJson(res, 200, { items });
  });

  router.add(
    'POST',
    '/v1/projects/:slug/commands/:commandId/ack',
    async ({ req, res, params }) => {
      await readJsonBody(req);
      sendJson(res, 200, commands.ack(params.slug ?? '', params.commandId ?? ''));
    },
  );

  // 租约心跳（T3.0）：长 turn 每 60s 续期，避免 TTL 回收造成重复 turn。
  router.add(
    'POST',
    '/v1/projects/:slug/dispatch/:leaseId/heartbeat',
    async ({ res, params }) => {
      sendJson(res, 200, dispatch.heartbeat(params.slug ?? '', params.leaseId ?? ''));
    },
  );

  // 频道 / 成员 / 消息（P3 T3.1–T3.6）。
  router.add('GET', '/v1/projects/:slug/channels', ({ res, params, url }) => {
    const includeArchived = url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    sendJson(res, 200, { items: channels.list(params.slug ?? '', includeArchived), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/channels', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const channel = channels.create(params.slug ?? '', body);
    sendJson(res, 201, channel, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/channels/${channel.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/channels/:channelId', ({ res, params }) => {
    sendJson(res, 200, channels.get(params.slug ?? '', params.channelId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/channels/:channelId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, channels.patch(params.slug ?? '', params.channelId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/channels/:channelId/archive', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const actorId =
      body !== null && typeof body === 'object' && typeof (body as { actorId?: unknown }).actorId === 'string'
        ? (body as { actorId: string }).actorId
        : undefined;
    sendJson(res, 200, channels.archive(params.slug ?? '', params.channelId ?? '', actorId));
  });

  router.add('POST', '/v1/projects/:slug/channels/:channelId/interrupt', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, channels.interrupt(params.slug ?? '', params.channelId ?? '', body));
  });

  router.add('GET', '/v1/projects/:slug/channels/:channelId/members', ({ res, params }) => {
    sendJson(res, 200, { items: channels.members(params.slug ?? '', params.channelId ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/channels/:channelId/members', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 201, channels.addMember(params.slug ?? '', params.channelId ?? '', body));
  });

  router.add(
    'PATCH',
    '/v1/projects/:slug/channels/:channelId/members/:workerId',
    async ({ req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(
        res,
        200,
        channels.setListenLevel(
          params.slug ?? '',
          params.channelId ?? '',
          params.workerId ?? '',
          body,
        ),
      );
    },
  );

  router.add(
    'DELETE',
    '/v1/projects/:slug/channels/:channelId/members/:workerId',
    ({ res, params }) => {
      channels.removeMember(params.slug ?? '', params.channelId ?? '', params.workerId ?? '');
      sendJson(res, 200, { ok: true });
    },
  );

  // 频道里的人工成员（P9）：没有监听级别，不参与 work_request 扇出。
  router.add('GET', '/v1/projects/:slug/channels/:channelId/humans', ({ res, params }) => {
    sendJson(res, 200, {
      items: channels.listHumanMembers(params.slug ?? '', params.channelId ?? ''),
      nextCursor: null,
    });
  });

  router.add('POST', '/v1/projects/:slug/channels/:channelId/humans', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 201, channels.addHumanMember(params.slug ?? '', params.channelId ?? '', body));
  });

  router.add(
    'DELETE',
    '/v1/projects/:slug/channels/:channelId/humans/:humanId',
    ({ res, params }) => {
      channels.removeHumanMember(params.slug ?? '', params.channelId ?? '', params.humanId ?? '');
      sendJson(res, 200, { ok: true });
    },
  );

  router.add('GET', '/v1/projects/:slug/channels/:channelId/messages', ({ res, params, url }) => {
    sendJson(res, 200, channels.listMessages(params.slug ?? '', params.channelId ?? '', messageQuery(url)));
  });

  router.add('POST', '/v1/projects/:slug/channels/:channelId/messages', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const result = channels.send(params.slug ?? '', params.channelId ?? '', body);
    sendJson(res, 201, result, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/channels/${encodeURIComponent(
        params.channelId ?? '',
      )}/messages/${result.message.id}`,
    });
  });

  // 看板（P5 T5.1/T5.2）：板 / 列 / 卡 / 活动流水；卡片写操作走 rev CAS。
  router.add('GET', '/v1/projects/:slug/boards', ({ res, params, url }) => {
    const includeArchived = url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    sendJson(res, 200, { items: boards.list(params.slug ?? '', includeArchived), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/boards', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const board = boards.create(params.slug ?? '', body);
    sendJson(res, 201, board, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/boards/${board.id}`,
    });
  });

  // 单板快照（board + columns + cards + 最近活动）：SPA 一次拉齐，工具也复用它。
  router.add('GET', '/v1/projects/:slug/boards/:boardId', ({ res, params }) => {
    sendJson(res, 200, boards.get(params.slug ?? '', params.boardId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/boards/:boardId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, boards.patch(params.slug ?? '', params.boardId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/boards/:boardId/archive', async ({ req, res, params }) => {
    const body = (await readJsonBody(req)) as { actor?: unknown };
    const actor = typeof body?.actor === 'string' ? body.actor : 'user';
    sendJson(res, 200, boards.archive(params.slug ?? '', params.boardId ?? '', actor));
  });

  router.add('GET', '/v1/projects/:slug/boards/:boardId/columns', ({ res, params }) => {
    sendJson(res, 200, { items: boards.columns(params.slug ?? '', params.boardId ?? ''), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/boards/:boardId/columns', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 201, boards.addColumn(params.slug ?? '', params.boardId ?? '', body));
  });

  router.add('PATCH', '/v1/projects/:slug/boards/:boardId/columns/:columnId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, boards.patchColumn(params.slug ?? '', params.boardId ?? '', params.columnId ?? '', body));
  });

  router.add('DELETE', '/v1/projects/:slug/boards/:boardId/columns/:columnId', ({ res, params }) => {
    boards.deleteColumn(params.slug ?? '', params.boardId ?? '', params.columnId ?? '');
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/v1/projects/:slug/boards/:boardId/cards', ({ res, params, url }) => {
    const columnId = url.searchParams.get('columnId');
    const includeArchived =
      url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    const items = boards.listCards(params.slug ?? '', params.boardId ?? '', {
      ...(columnId === null || columnId.length === 0 ? {} : { columnId }),
      includeArchived,
    });
    sendJson(res, 200, { items, nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/boards/:boardId/cards', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const card = boards.createCard(params.slug ?? '', params.boardId ?? '', body);
    sendJson(res, 201, card, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/boards/${encodeURIComponent(
        params.boardId ?? '',
      )}/cards/${card.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/boards/:boardId/cards/:cardId', ({ res, params }) => {
    sendJson(res, 200, boards.getCard(params.slug ?? '', params.boardId ?? '', params.cardId ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/boards/:boardId/cards/:cardId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, boards.updateCard(params.slug ?? '', params.boardId ?? '', params.cardId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/boards/:boardId/cards/:cardId/move', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, boards.moveCard(params.slug ?? '', params.boardId ?? '', params.cardId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/boards/:boardId/cards/:cardId/archive', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, boards.archiveCard(params.slug ?? '', params.boardId ?? '', params.cardId ?? '', body));
  });

  // 提交验收（C1）：证据必填 → 进「待评审」，status 仍 open；作者不能自验由 review 端点把关。
  router.add('POST', '/v1/projects/:slug/boards/:boardId/cards/:cardId/submit', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, boards.submitCard(params.slug ?? '', params.boardId ?? '', params.cardId ?? '', body));
  });

  // 验收结论（C1）：accepted → done + 已完成；rejected → 进行中 + reviewed(attempt+1)。
  router.add('POST', '/v1/projects/:slug/boards/:boardId/cards/:cardId/review', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, boards.reviewCard(params.slug ?? '', params.boardId ?? '', params.cardId ?? '', body));
  });

  router.add('GET', '/v1/projects/:slug/boards/:boardId/activity', ({ res, params, url }) => {
    const limit = queryInt(url, 'limit') ?? 50;
    const cardId = url.searchParams.get('cardId');
    sendJson(res, 200, {
      items: boards.activity(params.slug ?? '', params.boardId ?? '', limit, cardId ?? undefined),
      nextCursor: null,
    });
  });

  // 百科（P5 T5.4/T5.5）：页面 / 版本 / 回滚 / 检索。保存即新增 revision，回滚也是新增。
  router.add('GET', '/v1/projects/:slug/wiki/tree', ({ res, params, url }) => {
    const includeArchived =
      url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    sendJson(res, 200, wiki.tree(params.slug ?? '', includeArchived));
  });

  router.add('GET', '/v1/projects/:slug/wiki/pages', ({ res, params, url }) => {
    const includeArchived = url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    sendJson(res, 200, { items: wiki.list(params.slug ?? '', includeArchived), nextCursor: null });
  });

  router.add('POST', '/v1/projects/:slug/wiki/pages', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const detail = wiki.create(params.slug ?? '', body);
    sendJson(res, 201, detail, {
      location: `/v1/projects/${encodeURIComponent(params.slug ?? '')}/wiki/pages/${detail.page.id}`,
    });
  });

  router.add('GET', '/v1/projects/:slug/wiki/search', ({ res, params, url }) => {
    const q = url.searchParams.get('q') ?? '';
    const limit = queryInt(url, 'limit');
    const includeArchived =
      url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    sendJson(
      res,
      200,
      wiki.search(params.slug ?? '', {
        q,
        ...(limit === undefined ? {} : { limit }),
        includeArchived,
      }),
    );
  });

  router.add('GET', '/v1/projects/:slug/wiki/pages/:pageId', ({ res, params }) => {
    sendJson(res, 200, wiki.get(params.slug ?? '', params.pageId ?? ''));
  });

  // 按 slug 读（工具/`[[双链]]` 用；slug 在项目内唯一）。
  router.add('GET', '/v1/projects/:slug/wiki/pages/by-slug/:pageSlug', ({ res, params }) => {
    sendJson(res, 200, wiki.getBySlug(params.slug ?? '', params.pageSlug ?? ''));
  });

  router.add('PATCH', '/v1/projects/:slug/wiki/pages/:pageId', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, wiki.update(params.slug ?? '', params.pageId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/wiki/pages/:pageId/archive', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, wiki.archive(params.slug ?? '', params.pageId ?? '', body));
  });

  router.add('POST', '/v1/projects/:slug/wiki/pages/:pageId/rollback', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    sendJson(res, 200, wiki.rollback(params.slug ?? '', params.pageId ?? '', body));
  });

  router.add('GET', '/v1/projects/:slug/wiki/pages/:pageId/revisions', ({ res, params, url }) => {
    const limit = queryInt(url, 'limit');
    sendJson(res, 200, {
      items: wiki.history(params.slug ?? '', params.pageId ?? '', limit),
      nextCursor: null,
    });
  });

  router.add('GET', '/v1/projects/:slug/wiki/pages/:pageId/revisions/:rev', ({ res, params }) => {
    const rev = Number(params.rev);
    if (!Number.isInteger(rev) || rev < 1) {
      sendError(res, 400, ERROR_CODES.BAD_REQUEST, 'rev 必须是正整数');
      return;
    }
    sendJson(res, 200, wiki.readRevision(params.slug ?? '', params.pageId ?? '', rev));
  });

  /**
   * `GET /v1/projects/{slug}/events?since=<seq>`：NDJSON。
   * - 先补发 `since` 之后的历史（分页读完再进入实时）；
   * - 之后按 pollMs 增量推送，按 heartbeatMs 发心跳（无 `seq`，客户端按 `heartbeat` 识别）；
   * - `once=1` 仅补发历史后关闭（脚本/测试用）。
   */
  router.add('GET', '/v1/projects/:slug/events', async ({ req, res, url, params }) => {
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw === null ? 0 : Number(sinceRaw);
    if (!Number.isInteger(since) || since < 0) {
      sendError(res, 400, ERROR_CODES.BAD_REQUEST, 'since 必须是非负整数');
      return;
    }
    const project = projects.get(params.slug ?? '');
    const once = url.searchParams.get('once') === '1';
    const store = projects.projectStore(project);
    const signal = options.signal;
    if (signal?.aborted) {
      sendError(res, 503, ERROR_CODES.SHUTTING_DOWN, '服务正在退出');
      return;
    }

    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-iflow-version': IFLOW_VERSION,
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    });

    let lastSeq = since;
    const drain = (): boolean => {
      let wrote = false;
      for (;;) {
        const batch = store.listEvents(lastSeq, 500);
        if (batch.length === 0) break;
        for (const event of batch) {
          writeLine(res, event satisfies EventRecord);
          lastSeq = event.seq;
          wrote = true;
        }
        if (batch.length < 500) break;
      }
      return wrote;
    };

    drain();
    if (once) {
      res.end();
      return;
    }

    const poll = setInterval(() => drain(), pollMs);
    const heartbeat = setInterval(() => writeLine(res, { heartbeat: true, at: new Date().toISOString() }), heartbeatMs);
    const onClosing = (): void => {
      if (!res.writableEnded) res.end();
    };
    signal?.addEventListener('abort', onClosing, { once: true });
    await new Promise<void>((resolve) => {
      res.once('close', () => resolve());
      void req;
    });
    signal?.removeEventListener('abort', onClosing);
    clearInterval(poll);
    clearInterval(heartbeat);
  });

  return router;
}
