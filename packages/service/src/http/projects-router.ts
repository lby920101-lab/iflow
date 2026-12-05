import {
  DEFAULT_EVENT_POLL_MS,
  DEFAULT_HEARTBEAT_MS,
  ERROR_CODES,
  IFLOW_VERSION,
  type EventRecord,
} from '@iflow/shared';
import type { ServerResponse } from 'node:http';
import type { CommandService } from '../domain/commands.js';
import type { DispatchService } from '../domain/dispatch.js';
import type { ProjectService } from '../domain/projects.js';
import type { WorkerService } from '../domain/workers.js';
import type { HandoffService, TemplateService } from '../domain/collaboration.js';
import type { SessionLogService } from '../domain/session-logs.js';
import { Router } from './router.js';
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

/** 项目 CRUD 路由 + 事件流（T1.5）+ 工人/会话（T2.2）+ 调度（T2.3/T2.12）。 */
export function createProjectsRouter(
  projects: ProjectService,
  workers: WorkerService,
  dispatch: DispatchService,
  commands: CommandService,
  templates: TemplateService,
  handoffs: HandoffService,
  logs: SessionLogService,
  options: ProjectsRouterOptions = {},
): Router {
  const pollMs = options.pollMs ?? DEFAULT_EVENT_POLL_MS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const router = new Router();

  router.add('GET', '/v1/projects', ({ res, url }) => {
    const includeArchived = url.searchParams.get('includeArchived') === '1' || url.searchParams.get('includeArchived') === 'true';
    sendJson(res, 200, { items: projects.list(includeArchived), nextCursor: null });
  });

  router.add('POST', '/v1/projects', async ({ req, res }) => {
    const body = await readJsonBody(req);
    const project = projects.create(body);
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

  router.add('POST', '/v1/projects/:slug/workers/:workerId/sessions', async ({ req, res, params }) => {
    const body = await readJsonBody(req);
    const session = workers.startSession(params.slug ?? '', params.workerId ?? '', body);
    sendJson(res, 201, session);
  });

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
