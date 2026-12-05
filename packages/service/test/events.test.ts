import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const aborts: AbortController[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-events-'));
  homes.push(home);
  return home;
}

async function start(home: string, events?: { pollMs?: number; heartbeatMs?: number }): Promise<StartedService> {
  const service = await startService({ home, token: 'test-token', printReady: false, logger: silentLogger, ...(events ? { events } : {}) });
  running.push(service);
  return service;
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

/** 从流里按行收集最多 `count` 行；超时抛错。 */
async function collect(
  response: Response,
  count: number,
  timeoutMs = 4_000,
): Promise<Array<Record<string, unknown>>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('没有响应体');
  const decoder = new TextDecoder();
  const out: Array<Record<string, unknown>> = [];
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  let timer: NodeJS.Timeout | undefined;
  try {
    while (out.length < count) {
      const remain = deadline - Date.now();
      if (remain <= 0) throw new Error(`收集超时: ${JSON.stringify(out)}`);
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`读取超时: ${JSON.stringify(out)}`)), remain);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line.length > 0) out.push(JSON.parse(line) as Record<string, unknown>);
        if (out.length >= count) break;
        index = buffer.indexOf('\n');
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return out;
}

afterEach(async () => {
  for (const abort of aborts.splice(0)) abort.abort();
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('project event stream', () => {
  it('replays project/created as NDJSON with a monotonic seq', async () => {
    const service = await start(tempHome());
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });

    const response = await api(service, '/v1/projects/demo/events?since=0&once=1');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const events = await collect(response, 1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ seq: 1, type: 'project/created' });
    expect((events[0]?.payload as Record<string, unknown>).slug).toBe('demo');
  });

  it('honours since for catch-up and skips older events', async () => {
    const service = await start(tempHome());
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });
    await api(service, '/v1/projects/demo', { method: 'PATCH', body: JSON.stringify({ name: 'Renamed' }) });

    const afterFirst = await collect(await api(service, '/v1/projects/demo/events?since=1&once=1'), 1);
    expect(afterFirst[0]).toMatchObject({ seq: 2, type: 'project/updated' });

    // 超过最新 seq：once 模式直接结束，返回空流而不是挂住。
    const none = await collect(await api(service, '/v1/projects/demo/events?since=99&once=1'), 1, 500);
    expect(none).toHaveLength(0);
  });

  it('pushes live events and emits heartbeats', async () => {
    const service = await start(tempHome(), { pollMs: 10, heartbeatMs: 40 });
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });

    const abort = new AbortController();
    aborts.push(abort);
    const response = await fetch(`http://127.0.0.1:${service.port}/v1/projects/demo/events?since=0`, {
      headers: { authorization: `Bearer ${service.token}` },
      signal: abort.signal,
    });
    const reader = response.body?.getReader();
    if (!reader) throw new Error('没有响应体');

    // 第一条是历史 project/created。
    let buffer = '';
    const decoder = new TextDecoder();
    const first = await reader.read();
    buffer += decoder.decode(first.value, { stream: true });
    expect(buffer).toContain('project/created');

    // 之后产生新事件；流里应能读到它和至少一条心跳。
    await api(service, '/v1/projects/demo', { method: 'PATCH', body: JSON.stringify({ name: 'Live' }) });

    const seen: Array<Record<string, unknown>> = [];
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      if (seen.some((line) => line.type === 'project/updated') && seen.some((line) => line.heartbeat === true)) break;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('读流超时')), 1_000)),
      ]);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line.length > 0) seen.push(JSON.parse(line) as Record<string, unknown>);
        index = buffer.indexOf('\n');
      }
    }
    await reader.cancel().catch(() => undefined);
    expect(seen.some((line) => line.type === 'project/updated')).toBe(true);
    const beat = seen.find((line) => line.heartbeat === true);
    expect(beat).toBeDefined();
    expect(beat?.seq).toBeUndefined();
    expect(typeof beat?.at).toBe('string');
  });

  it('resumes from the last seq without duplicating events', async () => {
    const service = await start(tempHome());
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });
    const first = await collect(await api(service, '/v1/projects/demo/events?since=0&once=1'), 1);
    const lastSeq = Number(first[0]?.seq ?? 0);

    await api(service, '/v1/projects/demo', { method: 'PATCH', body: JSON.stringify({ name: 'Second' }) });
    const resumed = await collect(await api(service, `/v1/projects/demo/events?since=${lastSeq}&once=1`), 5);
    expect(resumed.map((line) => line.seq)).toEqual([lastSeq + 1]);
    expect(resumed.map((line) => line.type)).toEqual(['project/updated']);
  });

  it('validates project and since', async () => {
    const service = await start(tempHome());
    expect((await api(service, '/v1/projects/missing/events?once=1')).status).toBe(404);
    await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });
    expect((await api(service, '/v1/projects/demo/events?since=-1')).status).toBe(400);
    expect((await api(service, '/v1/projects/demo/events?since=abc')).status).toBe(400);
  });
});
