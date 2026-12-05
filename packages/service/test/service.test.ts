import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { RUNTIME_FILE_NAME, uiUrl } from '@iflow/shared';
import { AlreadyRunningError, startService, type StartedService } from '../src/server.js';
import { readRuntimeFile } from '../src/runtime.js';

const running: StartedService[] = [];

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-service-test-'));
}

const silentLogger = createLogger({ write: () => undefined });

async function start(home: string, token = 'test-token'): Promise<StartedService> {
  const service = await startService({ home, token, printReady: false, logger: silentLogger });
  running.push(service);
  return service;
}

afterEach(async () => {
  while (running.length > 0) {
    const service = running.pop();
    if (service) await service.close();
  }
});

describe('minimal service', () => {
  it('writes runtime.json with the actual port, token, pid and version', async () => {
    const home = tempHome();
    const service = await start(home);
    const file = path.join(home, RUNTIME_FILE_NAME);
    expect(fs.existsSync(file)).toBe(true);
    const runtime = readRuntimeFile(home);
    expect(runtime?.port).toBe(service.port);
    expect(runtime?.token).toBe(service.token);
    expect(runtime?.pid).toBe(process.pid);
    // 控制面已迁移到 v3（project.timezone），runtime 必须写真实版本而不是硬编码 1。
    expect(runtime?.schemaVersion).toBe(3);
    expect(runtime?.port).toBeGreaterThan(0);
  });

  it('requires the bearer token for /v1/health and reports db ok', async () => {
    const home = tempHome();
    const service = await start(home);

    const unauthorized = await fetch(`http://127.0.0.1:${service.port}/v1/health`);
    expect(unauthorized.status).toBe(401);

    const authorized = await fetch(`http://127.0.0.1:${service.port}/v1/health`, {
      headers: { authorization: `Bearer ${service.token}` },
    });
    expect(authorized.status).toBe(200);
    expect(authorized.headers.get('x-iflow-version')).toMatch(/^\d+\.\d+\.\d+/);
    const body = (await authorized.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.db).toBe('ok');
    expect(body.pid).toBe(process.pid);
    expect(typeof body.uptimeMs).toBe('number');
  });

  it('accepts the token from the header, not from a /v1 query string', async () => {
    const home = tempHome();
    const service = await start(home);
    const viaQuery = await fetch(`http://127.0.0.1:${service.port}/v1/health?token=${service.token}`);
    expect(viaQuery.status).toBe(401);
    const viaHeader = await fetch(`http://127.0.0.1:${service.port}/v1/health`, {
      headers: { authorization: `Bearer ${service.token}` },
    });
    expect(viaHeader.status).toBe(200);
  });

  it('exchanges the /ui query token for an HttpOnly cookie and serves the page', async () => {
    const home = tempHome();
    const service = await start(home);
    const bootstrap = await fetch(uiUrl(service.port, service.token), { redirect: 'manual' });
    expect(bootstrap.status).toBe(303);
    expect(bootstrap.headers.get('location')).toBe('/ui');
    const cookie = bootstrap.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('iflow_token=');
    expect(cookie.toLowerCase()).toContain('httponly');

    const page = await fetch(`http://127.0.0.1:${service.port}/ui`, {
      headers: { cookie: cookie.split(';')[0] ?? '' },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('iflow 工作台');
    // P1 SPA 壳：项目列表、状态页、事件列表、i18n 字典都在同一页面里。
    expect(html).toContain('新建项目');
    expect(html).toContain('event-list');
    expect(html).toContain('#/status');
    expect(html).toContain("'zh-CN'");
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");

    const anonymous = await fetch(`http://127.0.0.1:${service.port}/ui`, { redirect: 'manual' });
    expect(anonymous.status).toBe(401);
  });

  it('shutdown removes the runtime file and refuses a second instance while alive', async () => {
    const home = tempHome();
    const service = await start(home);

    const duplicate = await startService({ home, printReady: false, logger: silentLogger }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(duplicate).toBeInstanceOf(AlreadyRunningError);

    const response = await fetch(`http://127.0.0.1:${service.port}/v1/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${service.token}` },
    });
    expect(response.status).toBe(202);
    await service.close();
    expect(fs.existsSync(path.join(home, RUNTIME_FILE_NAME))).toBe(false);
    running.length = 0;
  });

  it('POST /v1/service/restart answers 202 before closing and exits for the supervisor（T8.5）', async () => {
    const home = tempHome();
    const exits: number[] = [];
    let notifyExit: () => void = () => undefined;
    const exited = new Promise<void>((resolve) => {
      notifyExit = resolve;
    });
    const service = await startService({
      home,
      token: 'restart-token',
      printReady: false,
      logger: silentLogger,
      exit: (code) => {
        exits.push(code);
        notifyExit();
      },
    });
    running.push(service);

    const unauthorized = await fetch(`http://127.0.0.1:${service.port}/v1/service/restart`, { method: 'POST' });
    expect(unauthorized.status).toBe(401);

    const response = await fetch(`http://127.0.0.1:${service.port}/v1/service/restart`, {
      method: 'POST',
      headers: { authorization: `Bearer ${service.token}` },
    });
    // 先拿到 202（前端不能收到网络错误），随后服务优雅关闭并以 0 退出，由 supervisor 拉起。
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ ok: true, restarting: true });
    await exited;
    expect(exits).toEqual([0]);
    expect(fs.existsSync(path.join(home, RUNTIME_FILE_NAME))).toBe(false);
  });
});
