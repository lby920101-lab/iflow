import {
  DEFAULT_EVENT_POLL_MS,
  DEFAULT_HEARTBEAT_MS,
  ERROR_CODES,
  IFLOW_VERSION,
  type EventRecord,
} from '@iflow/shared';
import type { ServerResponse } from 'node:http';
import type { ProjectService } from '../domain/projects.js';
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

/** 项目 CRUD 路由 + 事件流（T1.5）。 */
export function createProjectsRouter(projects: ProjectService, options: ProjectsRouterOptions = {}): Router {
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
