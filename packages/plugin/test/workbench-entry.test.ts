/**
 * T8.4：宿主 `GET /iflow/open`（302 到工作台）与降级路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { HostContext, HostHttpResponse, HostLogger, HostWebServerRoute } from '../src/host.js';
import type { ServiceStatus } from '../src/service/supervisor.js';
import { WORKBENCH_OPEN_PATH, createOpenHandler, registerWorkbenchEntry } from '../src/workbench-entry.js';

const clientEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'client', 'client.js');

interface FakeResponse extends HostHttpResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}

function fakeResponse(): FakeResponse {
  const res: FakeResponse = {
    writeHead: (status, headers) => {
      res.status = status;
      res.headers = headers;
      return res;
    },
    end: (body) => {
      res.body = body;
      return res;
    },
  };
  return res;
}

function loggerSpy(): HostLogger & { infos: string[]; warnings: string[] } {
  const infos: string[] = [];
  const warnings: string[] = [];
  const logger = {
    infos,
    warnings,
    debug: () => undefined,
    info: (format: unknown) => void infos.push(String(format)),
    warn: (format: unknown) => void warnings.push(String(format)),
    error: () => undefined,
  };
  return logger;
}

const running: ServiceStatus = {
  state: 'running',
  port: 55982,
  pid: 42,
  attempts: 0,
  url: 'http://127.0.0.1:55982/ui?token=secret-token',
};

describe('/iflow/open（T8.4）', () => {
  it('服务运行中：302 到工作台，token 只出现在 Location，且 no-store', () => {
    const logger = loggerSpy();
    const handler = createOpenHandler({ managed: true, status: () => running });
    const res = fakeResponse();
    handler({ headers: {} }, res);
    expect(res.status).toBe(302);
    expect(res.headers?.location).toBe(running.url);
    expect(res.headers?.['cache-control']).toBe('no-store');
    // 不写日志：token 不能进日志。
    expect(logger.infos).toHaveLength(0);
  });

  it('服务未就绪：503 + 可操作提示（不再 alert）', () => {
    const handler = createOpenHandler({ managed: true, status: () => ({ state: 'stopped', attempts: 0 }) });
    const res = fakeResponse();
    handler({ headers: {} }, res);
    expect(res.status).toBe(503);
    expect(res.headers?.['cache-control']).toBe('no-store');
    expect(res.body).toContain('/iflow start');
    expect(res.body).toContain('stopped');
  });

  it('用 ctx.inject 等 webServer 就绪后再注册路由（缺失不阻断插件）', () => {
    const logger = loggerSpy();
    const routes: HostWebServerRoute[] = [];
    const disposers: Array<() => void> = [];
    let injected: string[] | undefined;
    const ctx = {
      logger: (() => logger) as unknown as HostContext['logger'],
      commands: { register: () => undefined },
      tools: { register: () => undefined },
      agents: {} as HostContext['agents'],
      effect: (callback: () => void | (() => void)) => {
        const dispose = callback();
        if (typeof dispose === 'function') disposers.push(dispose);
        return () => undefined;
      },
      inject: (deps: string[], callback: (child: HostContext) => void) => {
        injected = deps;
        const child: HostContext = {
          ...ctx,
          webServer: {
            register: (route) => {
              routes.push(route);
              return () => undefined;
            },
          },
        };
        callback(child);
        return () => undefined;
      },
    } as HostContext;

    expect(registerWorkbenchEntry(ctx, logger, { managed: true, status: () => running })).toBe(true);
    expect(injected).toEqual(['webServer']);
    expect(routes.map((route) => route.path)).toEqual([WORKBENCH_OPEN_PATH]);
    expect(routes[0]?.kind).toBe('exact');

    const res = fakeResponse();
    void routes[0]?.handler({ headers: {} }, res);
    expect(res.status).toBe(302);
    expect(disposers).toHaveLength(1);
  });

  it('宿主没有 webServer：只记降级提示，不抛错', () => {
    const logger = loggerSpy();
    const ctx = {
      logger: (() => logger) as unknown as HostContext['logger'],
      commands: { register: () => undefined },
      tools: { register: () => undefined },
      agents: {} as HostContext['agents'],
      effect: () => () => undefined,
    } as HostContext;
    expect(registerWorkbenchEntry(ctx, logger, { managed: true, status: () => running })).toBe(false);
    expect(logger.warnings.join('\n')).toContain('/iflow status');
  });

  it('侧栏客户端 bundle 是普通链接，不再 alert', () => {
    const source = fs.readFileSync(clientEntry, 'utf8');
    expect(source).toContain('href: \'/iflow/open\'');
    expect(source).toContain("target: '_blank'");
    expect(source).toContain('rel: \'noreferrer\'');
    expect(source).not.toContain('window.alert');
    expect(source).toContain('[iflow] entry clicked');
  });
});
