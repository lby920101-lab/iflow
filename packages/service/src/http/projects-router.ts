import type { ProjectService } from '../domain/projects.js';
import { ERROR_CODES } from '@iflow/shared';
import { Router } from './router.js';
import { readJsonBody, sendError, sendJson } from './respond.js';

/** 项目 CRUD 路由（T1.3/T1.4）；事件流在 T1.5 单独挂。 */
export function createProjectsRouter(projects: ProjectService): Router {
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

  router.add('GET', '/v1/projects/:slug/events', ({ res, url, params }) => {
    // T1.5 之前只做明确的 501 占位，避免客户端误以为“空事件流”是正常结果。
    const since = Number(url.searchParams.get('since') ?? '0');
    if (!Number.isInteger(since) || since < 0) {
      sendError(res, 400, ERROR_CODES.BAD_REQUEST, 'since 必须是非负整数');
      return;
    }
    sendError(res, 501, ERROR_CODES.INTERNAL, `事件流端点将在 T1.5 落地（project=${params.slug ?? ''}, since=${since}）`);
  });

  return router;
}
