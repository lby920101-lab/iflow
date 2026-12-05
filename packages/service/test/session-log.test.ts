import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { Worker } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const dirs: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function start(home: string, dshHome: string): Promise<StartedService> {
  const service = await startService({
    home,
    dshHome,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
  });
  running.push(service);
  return service;
}

function api(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

function sampleEvents(): Record<string, unknown>[] {
  return [
    { type: 'turn/start', seq: 1, time: 1_000, data: { turn: 1 } },
    { type: 'step/start', seq: 2, time: 1_001, data: { turn: 1, step: 1 } },
    {
      type: 'tool/call',
      seq: 3,
      time: 1_002,
      data: { turn: 1, step: 1, callId: 'c1', name: 'worker_wait', arguments: { reason: 'window' } },
    },
    {
      type: 'tool/result',
      seq: 4,
      time: 1_010,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          source: { kind: 'tool', callId: 'c1' },
          content: [{ type: 'text', text: '{"ok":true}' }],
          isError: false,
        },
      },
    },
    {
      type: 'assistant/message',
      seq: 5,
      time: 1_011,
      data: {
        turn: 1,
        step: 1,
        message: { content: [{ type: 'text', text: 'done' }], source: { model: 'deepseek-flash' } },
        usage: { inputTokens: 3, outputTokens: 1 },
      },
    },
    { type: 'step/end', seq: 6, time: 1_020, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 7, time: 1_030, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
}

async function setup(): Promise<{
  service: StartedService;
  worker: Worker;
  dshHome: string;
  sessionRef: string;
  file: string;
}> {
  const home = tempDir('iflow-logs-home-');
  const dshHome = tempDir('iflow-logs-dsh-');
  const sessionRef = path.join(dshHome, 'sessions', '--work--', 'sess-1');
  fs.mkdirSync(sessionRef, { recursive: true });
  const file = path.join(sessionRef, 'session.v4.jsonl');
  fs.writeFileSync(file, sampleEvents().map((event) => JSON.stringify(event)).join('\n') + '\n');

  const service = await start(home, dshHome);
  await api(service, '/v1/projects', { method: 'POST', body: JSON.stringify({ slug: 'demo', name: 'Demo' }) });
  const worker = (await (
    await api(service, '/v1/projects/demo/workers', { method: 'POST', body: JSON.stringify({ name: 'W' }) })
  ).json()) as Worker;
  const session = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions`, {
    method: 'POST',
    body: JSON.stringify({ sessionId: 'sess-1', cwd: path.join(home, 'work'), logRef: sessionRef }),
  });
  expect(session.status).toBe(201);
  return { service, worker, dshHome, sessionRef, file };
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('session log index (T2.5)', () => {
  it('summarizes turns/steps/tool calls with inputs and results', async () => {
    const { service, worker } = await setup();
    const response = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/sess-1/log`);
    expect(response.status).toBe(200);
    const summary = (await response.json()) as {
      eventCount: number;
      turns: Array<{
        turn: number;
        durationMs: number;
        steps: Array<{ step: number; durationMs: number; llmMs: number; model: string; text: string }>;
      }>;
      tools: Array<{
        name: string;
        arguments: unknown;
        result: string;
        isError: boolean;
        durationMs: number;
        turn: number;
        step: number;
      }>;
    };
    expect(summary.eventCount).toBe(7);
    expect(summary.turns).toHaveLength(1);
    expect(summary.turns[0]?.durationMs).toBe(30);
    expect(summary.turns[0]?.steps[0]).toMatchObject({
      step: 1,
      durationMs: 19,
      llmMs: 10,
      model: 'deepseek-flash',
      text: 'done',
    });
    expect(summary.tools).toEqual([
      {
        callId: 'c1',
        name: 'worker_wait',
        arguments: { reason: 'window' },
        result: '{"ok":true}',
        isError: false,
        error: null,
        turn: 1,
        step: 1,
        callSeq: 3,
        resultSeq: 4,
        durationMs: 8,
      },
    ]);
  });

  it('paginates raw events and exports NDJSON', async () => {
    const { service, worker } = await setup();
    const raw = (await (
      await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/sess-1/log/raw?offset=2&limit=2`)
    ).json()) as { total: number; offset: number; limit: number; events: Array<{ type: string }> };
    expect(raw).toMatchObject({ total: 7, offset: 2, limit: 2 });
    expect(raw.events.map((event) => event.type)).toEqual(['tool/call', 'tool/result']);

    const exported = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/sess-1/export`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-type')).toContain('application/x-ndjson');
    expect(exported.headers.get('content-disposition')).toContain('attachment');
    expect((await exported.text()).trim().split('\n')).toHaveLength(7);
  });

  it('reads multi-frame zstd logs', async () => {
    const { service, worker, file } = await setup();
    const lines = sampleEvents().map((event) => `${JSON.stringify(event)}\n`);
    const zstdFile = file.replace(/\.jsonl$/u, '.jsonl.zstd');
    fs.writeFileSync(
      zstdFile,
      Buffer.concat([zstdCompressSync(Buffer.from(lines[0] ?? '')), zstdCompressSync(Buffer.from(lines.slice(1).join('')) )]),
    );
    fs.rmSync(file);
    const response = await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/sess-1/log`);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { eventCount: number }).eventCount).toBe(7);
  });

  it('rejects log refs outside DSH sessions and misses', async () => {
    const { service, worker, dshHome } = await setup();
    const outside = path.join(dshHome, 'secret.jsonl');
    fs.writeFileSync(outside, '{}\n');
    await api(service, `/v1/projects/demo/workers/${worker.id}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ sessionId: 'sess-outside', cwd: path.join(dshHome, 'work'), logRef: outside }),
    });
    expect(
      (
        await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/sess-outside/log`)
      ).status,
    ).toBe(400);
    expect(
      (await api(service, `/v1/projects/demo/workers/${worker.id}/sessions/nope/log`)).status,
    ).toBe(404);
  });
});
