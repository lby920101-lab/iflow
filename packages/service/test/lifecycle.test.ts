import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TickHost } from '../src/dispatch/tick-host.js';
import { createRateLimiter, isDispatchPath } from '../src/http/rate-limit.js';
import { createLogger } from '../src/logger.js';
import { startService, type StartOptions, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-lifecycle-'));
  homes.push(home);
  return home;
}

async function start(home: string, extra: StartOptions = {}): Promise<StartedService> {
  const service = await startService({
    home,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    ...extra,
  });
  running.push(service);
  return service;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(5);
  }
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('dispatch tick host', () => {
  it('runs on an interval and stops scheduling after stop()', async () => {
    let calls = 0;
    const host = new TickHost({ intervalMs: 5, run: () => void (calls += 1) });
    host.start();
    await waitFor(() => calls >= 2);
    await host.stop();
    expect(host.running).toBe(false);
    expect(host.inFlight).toBe(false);
    const frozen = calls;
    await delay(30);
    expect(calls).toBe(frozen);
  });

  it('stop() waits for the in-flight tick before resolving', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finished = false;
    const host = new TickHost({
      intervalMs: 5,
      run: async () => {
        await gate;
        finished = true;
      },
    });
    host.start();
    await waitFor(() => host.inFlight);

    let stopResolved = false;
    const stopping = host.stop().then(() => {
      stopResolved = true;
    });
    await delay(20);
    expect(stopResolved).toBe(false);
    expect(finished).toBe(false);

    release();
    await stopping;
    expect(finished).toBe(true);
    expect(stopResolved).toBe(true);
  });

  it('logs a failed tick and keeps the loop alive', async () => {
    const errors: string[] = [];
    const logger = createLogger({
      write: (line) => {
        const parsed = JSON.parse(line) as { level: string; msg: string };
        if (parsed.level === 'error') errors.push(parsed.msg);
      },
    });
    let calls = 0;
    const host = new TickHost({
      intervalMs: 5,
      logger,
      run: () => {
        calls += 1;
        throw new Error('tick boom');
      },
    });
    host.start();
    await waitFor(() => calls >= 2);
    await host.stop();
    expect(errors).toContain('dispatch tick failed');
  });

  it('rejects a non-positive interval', () => {
    expect(() => new TickHost({ intervalMs: 0, run: () => undefined })).toThrow(/正数/u);
  });
});

describe('service lifecycle', () => {
  it('stops the tick and drains the in-flight tick before closing the service', async () => {
    const home = tempHome();
    let started = 0;
    let finished = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = await start(home, {
      tick: {
        intervalMs: 5,
        run: async () => {
          started += 1;
          await gate;
          finished += 1;
        },
      },
    });
    await waitFor(() => started === 1);

    let closed = false;
    const closing = service.close().then(() => {
      closed = true;
    });
    await delay(20);
    expect(closed).toBe(false);
    expect(finished).toBe(0);

    release();
    await closing;
    expect(finished).toBe(1);
    expect(started).toBe(1);

    await delay(30);
    expect(started).toBe(1);
  });

  it('ends an open NDJSON event stream on shutdown instead of hanging', async () => {
    const home = tempHome();
    const service = await start(home);
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });

    const response = await api(service, '/v1/projects/demo/events?since=0');
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    const first = await reader?.read();
    expect(first?.done).toBe(false);

    const result = await Promise.race([
      service.close().then(() => 'closed'),
      delay(2_000).then(() => 'timeout'),
    ]);
    expect(result).toBe('closed');
    running.length = 0;

    const tail = await reader?.read().catch(() => ({ done: true as const }));
    expect(tail?.done).toBe(true);
  });
});

describe('dispatch rate limit', () => {
  it('matches only project-scoped dispatch paths', () => {
    expect(isDispatchPath('/v1/projects/demo/dispatch/claim')).toBe(true);
    expect(isDispatchPath('/v1/projects/demo/dispatch')).toBe(true);
    expect(isDispatchPath('/v1/projects/demo/dispatch/abc/settle')).toBe(true);
    expect(isDispatchPath('/v1/projects/demo/work')).toBe(false);
    expect(isDispatchPath('/v1/dispatch/claim')).toBe(false);
    expect(isDispatchPath('/v1/projects/demo/events')).toBe(false);
  });

  it('counts /dispatch/* separately from the global bucket', async () => {
    const home = tempHome();
    const service = await start(home, {
      rateLimit: {
        global: { limit: 2, windowMs: 60_000 },
        dispatch: { limit: 3, windowMs: 60_000 },
      },
    });

    expect((await api(service, '/v1/projects')).status).toBe(200);
    expect((await api(service, '/v1/projects')).status).toBe(200);
    expect((await api(service, '/v1/projects')).status).toBe(429);

    // 前 3 次进调度桶（路由尚未实现 → 404），第 4 次才 429；全局桶不被消耗。
    for (let index = 0; index < 3; index += 1) {
      expect((await api(service, '/v1/projects/demo/dispatch/claim', { method: 'POST' })).status).toBe(404);
    }
    expect((await api(service, '/v1/projects/demo/dispatch/claim', { method: 'POST' })).status).toBe(429);
    expect((await api(service, '/v1/projects')).status).toBe(429);
  });

  it('reports rate limiting through the shared limiter contract', () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 2, windowMs: 100, now: () => now });
    expect(limiter.hit()).toBe(true);
    expect(limiter.hit()).toBe(true);
    expect(limiter.hit()).toBe(false);
    now = 100;
    expect(limiter.hit()).toBe(true);
  });
});
