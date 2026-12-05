import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';
import { buildOpenApi, openApiPath } from '../src/http/ext/openapi.js';
import { createExtRoutes, EXT_ROUTE_METAS, matchExtRoute } from '../src/http/ext/registry.js';
import type { ExtServices } from '../src/http/ext/types.js';

/**
 * P6 T6.3：OpenAPI 与实现的双向契约。
 *
 * 唯一源是 `EXT_ROUTE_METAS`：spec 由它生成；测试反向断言 spec 里每个
 * path+method 都能命中注册表生成的路由（不是另一份手写清单）。
 */

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-openapi-'));
  homes.push(home);
  return home;
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

interface SpecOperation {
  operationId?: string;
  'x-iflow-scope'?: string;
  security?: unknown[];
  responses?: Record<string, unknown>;
}

interface Spec {
  openapi: string;
  info: { title: string; version: string };
  servers?: Array<{ url: string }>;
  paths: Record<string, Record<string, SpecOperation>>;
  components: { securitySchemes: Record<string, unknown> };
}

/** `:param` → 具体值；供路由匹配用。 */
function concretePath(template: string): string {
  return template.replace(/:([A-Za-z0-9_]+)/gu, (_, name: string) => `${name}-sample`);
}

function specPathToTemplate(pathname: string): string {
  return pathname.replace(/\{([A-Za-z0-9_]+)\}/gu, ':$1');
}

/** 只用于匹配（不调用 handler），因此服务依赖可以留空。 */
const bareRoutes = createExtRoutes({} as unknown as ExtServices);

describe('OpenAPI contract (T6.3)', () => {
  it('keeps operation ids and method+path unique', () => {
    const ids = EXT_ROUTE_METAS.map((meta) => meta.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = EXT_ROUTE_METAS.map((meta) => `${meta.method} ${openApiPath(meta.path)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('generates a spec whose ops exactly match the registry (both directions)', () => {
    const spec = buildOpenApi(EXT_ROUTE_METAS, { serverUrl: 'http://127.0.0.1:1234' }) as unknown as Spec;
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.components.securitySchemes.bearerAuth).toBeDefined();

    const specOps = new Map<string, SpecOperation>();
    for (const [pathname, item] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        specOps.set(`${method.toUpperCase()} ${specPathToTemplate(pathname)}`, operation);
      }
    }

    // 注册表 → spec
    for (const meta of EXT_ROUTE_METAS) {
      const key = `${meta.method} ${meta.path}`;
      const operation = specOps.get(key);
      expect(operation, `spec 缺少 ${key}`).toBeDefined();
      expect(operation?.operationId).toBe(meta.operationId);
      expect(operation?.['x-iflow-scope']).toBe(meta.scope);
      expect(operation?.security).toEqual([{ bearerAuth: [] }]);
      expect(operation?.responses?.[String(meta.response.status)]).toBeDefined();
      expect(operation?.responses?.['401']).toBeDefined();
      expect(operation?.responses?.['403']).toBeDefined();
      expect(operation?.responses?.['429']).toBeDefined();
    }

    // spec → 注册表：不允许多出手写端点。
    expect(specOps.size).toBe(EXT_ROUTE_METAS.length);
    for (const key of specOps.keys()) {
      const [method, template] = key.split(' ');
      const matched = matchExtRoute(bareRoutes, method ?? 'GET', concretePath(template ?? ''));
      expect(matched, `spec 端点 ${key} 没有实现路由`).toBeDefined();
      expect(matched !== undefined && 'route' in matched).toBe(true);
    }
  });

  it('exposes only the ext namespace and the minimal operation set', () => {
    const spec = buildOpenApi(EXT_ROUTE_METAS) as unknown as Spec;
    const paths = Object.keys(spec.paths);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((pathname) => pathname.startsWith('/v1/ext'))).toBe(true);
    for (const forbidden of ['/v1/projects', '/v1/projects/{slug}', '/admin', '/ui']) {
      expect(paths).not.toContain(forbidden);
    }

    const scopes = EXT_ROUTE_METAS.map((meta) => meta.scope);
    expect(scopes.filter((scope) => scope === 'read').length).toBeGreaterThan(0);
    expect(scopes.filter((scope) => scope === 'write').length).toBeGreaterThanOrEqual(3);
    expect(scopes.filter((scope) => scope === 'admin').length).toBe(1);
  });

  it('serves the generated document from GET /v1/ext/openapi.json', async () => {
    const service = await startService({
      home: tempHome(),
      token: 'local-token',
      printReady: false,
      logger: silentLogger,
      tick: { intervalMs: 60_000 },
    });
    running.push(service);
    const internal = (pathname: string, init: RequestInit = {}): Promise<Response> =>
      fetch(`http://127.0.0.1:${service.port}${pathname}`, {
        ...init,
        headers: { authorization: 'Bearer local-token', 'content-type': 'application/json' },
      });
    const project = (await (
      await internal('/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) })
    ).json()) as { slug: string };
    const token = (await (
      await internal(`/v1/projects/${project.slug}/admin/tokens`, {
        method: 'POST',
        body: JSON.stringify({ name: 'docs', scopes: ['read'] }),
      })
    ).json()) as { token: string };

    const response = await fetch(`http://127.0.0.1:${service.port}/v1/ext/openapi.json`, {
      headers: { authorization: `Bearer ${token.token}` },
    });
    expect(response.status).toBe(200);
    const live = (await response.json()) as Spec;
    const expected = buildOpenApi(EXT_ROUTE_METAS, {
      serverUrl: `http://127.0.0.1:${service.port}`,
      version: '0.1.0',
    }) as unknown as Spec;
    expect(live.openapi).toBe(expected.openapi);
    expect(Object.keys(live.paths).sort()).toEqual(Object.keys(expected.paths).sort());
    expect(live.servers?.[0]?.url).toBe(`http://127.0.0.1:${service.port}`);

    // 每个 spec 端点都能在运行时路由中命中（不是 404/405）。
    for (const [pathname, item] of Object.entries(live.paths)) {
      for (const method of Object.keys(item)) {
        const matched = matchExtRoute(bareRoutes, method.toUpperCase(), concretePath(specPathToTemplate(pathname)));
        expect(matched && 'route' in matched, `${method} ${pathname}`).toBe(true);
      }
    }
  });
});
