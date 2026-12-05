import { apiTokenDisplayPrefix, ERROR_CODES, grantsScope } from '@iflow/shared';
import { sendError } from '../respond.js';
import { matchExtRoute } from './registry.js';
import type { ExtRoute, ExtRouteContext, ExtServices } from './types.js';

/**
 * 对外路由分发：scope 判定 + 限额计数 + 审计。
 *
 * 中间件（server.ts）已保证：调用到这里的一定是有效 ext token，且路径在 `/v1/ext/*`。
 * 这里再按「路由所需 scope」做一次授权，并把鉴权失败写进审计（T6.5）。
 */
export interface ExtDispatcher {
  routes: ExtRoute[];
  services: ExtServices;
}

export async function handleExtRequest(
  dispatcher: ExtDispatcher,
  ctx: Omit<ExtRouteContext, 'params'>,
): Promise<void> {
  const { req, res, url, project, auth, services } = ctx;
  const method = (req.method ?? 'GET').toUpperCase();
  const match = matchExtRoute(dispatcher.routes, method, url.pathname);
  if (!match) {
    services.metrics.recordStatus(404);
    sendError(res, 404, ERROR_CODES.NOT_FOUND, `没有该对外端点: ${method} ${url.pathname}`);
    return;
  }
  if ('methodMismatch' in match) {
    services.metrics.recordStatus(405);
    sendError(res, 405, ERROR_CODES.METHOD_NOT_ALLOWED, `方法不允许: ${method} ${url.pathname}`);
    return;
  }

  const route = match.route;
  if (!grantsScope(auth.scopes, route.scope)) {
    services.metrics.recordAuthFailure();
    services.metrics.recordStatus(403);
    services.apiTokens.audit(project, 'ext/auth_failed', {
      reason: 'scope_denied',
      tokenId: auth.tokenId,
      tokenPrefix: apiTokenDisplayPrefix(auth.prefix),
      method,
      path: route.path,
      operationId: route.operationId,
      requiredScope: route.scope,
      status: 403,
    });
    sendError(res, 403, ERROR_CODES.FORBIDDEN, `token scope 不足：需要 ${route.scope}`, {
      requiredScope: route.scope,
      grantedScopes: auth.scopes,
    });
    return;
  }

  services.metrics.recordRequest(method, route.scope);
  res.on('finish', () => {
    services.metrics.recordStatus(res.statusCode);
    // 只记写操作（GET 只计数聚合，p6 §7：避免审计洪泛）。
    if (method === 'GET') return;
    services.apiTokens.audit(project, 'ext/request', {
      tokenId: auth.tokenId,
      tokenPrefix: apiTokenDisplayPrefix(auth.prefix),
      method,
      path: route.path,
      operationId: route.operationId,
      scope: route.scope,
      status: res.statusCode,
    });
  });

  await route.handler({ ...ctx, params: match.params });
}
