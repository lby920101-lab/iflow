import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DispatchCommand, Project, Worker } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartOptions, type StartedService } from '../src/server.js';
import { openProjectStore } from '../src/store/project.js';
import { createDispatchCommandRepository } from '../src/store/commands.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-commands-'));
  homes.push(home);
  return home;
}

async function start(home: string, commands: NonNullable<StartOptions['commands']> = {}): Promise<StartedService> {
  const service = await startService({
    home,
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    commands: { longPollMaxMs: 2_000, redeliveryMs: 500, ...commands },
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

async function seed(service: StartedService): Promise<{ project: Project; worker: Worker }> {
  const projectResponse = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug: 'demo', name: 'Demo' }),
  });
  expect(projectResponse.status).toBe(201);
  const workerResponse = await api(service, '/v1/projects/demo/workers', {
    method: 'POST',
    body: JSON.stringify({ name: 'W', presetId: 'standard' }),
  });
  expect(workerResponse.status).toBe(201);
  const worker = (await workerResponse.json()) as Worker;
  const project = (await (await api(service, '/v1/projects/demo')).json()) as Project;
  return { project, worker };
}

function enqueue(service: StartedService, project: Project, workerId: string, kind: 'interrupt' | 'pause' = 'interrupt'): DispatchCommand {
  const store = openProjectStore(path.join(project.rootPath, '.iflow', 'data', 'iflow.db'), project.id);
  try {
    return createDispatchCommandRepository(store.db, project.id).insert({
      id: `cmd-${Math.random().toString(36).slice(2)}`,
      workerId,
      kind,
      reason: kind === 'pause' ? 'test pause' : null,
      createdAt: new Date().toISOString(),
    });
  } finally {
    store.close();
  }
}

function poll(service: StartedService, workerId: string, waitMs = 0): Promise<Response> {
  return api(service, `/v1/projects/demo/commands?workerId=${encodeURIComponent(workerId)}&waitMs=${waitMs}`);
}

function ack(service: StartedService, commandId: string): Promise<Response> {
  return api(service, `/v1/projects/demo/commands/${encodeURIComponent(commandId)}/ack`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('指令通道（T3.0 / D15）', () => {
  it('long-polls a queued command, redelivers before ack, and acks idempotently', async () => {
    const home = tempHome();
    const service = await start(home);
    const { project, worker } = await seed(service);
    const command = enqueue(service, project, worker.id);

    const first = await poll(service, worker.id, 1_000);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { items: DispatchCommand[] };
    expect(firstBody.items).toHaveLength(1);
    expect(firstBody.items[0]).toMatchObject({
      id: command.id,
      projectId: project.id,
      workerId: worker.id,
      kind: 'interrupt',
      reason: null,
      status: 'delivered',
    });
    expect(firstBody.items[0]?.deliveredAt).not.toBeNull();
    expect(firstBody.items[0]?.ackedAt).toBeNull();

    // delivered 且未到重投间隔：不重复投递。
    expect((await poll(service, worker.id, 0)).status).toBe(204);

    // 超过重投间隔：同一 id 再投一次（插件按 id 幂等）。
    await sleep(650);
    const redeliveredBody = (await (await poll(service, worker.id, 0)).json()) as { items: DispatchCommand[] };
    expect(redeliveredBody.items.map((item) => item.id)).toEqual([command.id]);

    // ack 幂等：第一次 changed=true，第二次 changed=false。
    const firstAck = await ack(service, command.id);
    expect(firstAck.status).toBe(200);
    const firstAckBody = (await firstAck.json()) as { command: DispatchCommand; changed: boolean };
    expect(firstAckBody.changed).toBe(true);
    expect(firstAckBody.command.status).toBe('acked');
    expect(firstAckBody.command.ackedAt).not.toBeNull();

    const secondAck = await ack(service, command.id);
    expect(secondAck.status).toBe(200);
    const secondAckBody = (await secondAck.json()) as { command: DispatchCommand; changed: boolean };
    expect(secondAckBody.changed).toBe(false);
    expect(secondAckBody.command.ackedAt).toBe(firstAckBody.command.ackedAt);

    // ack 后永不再投。
    expect((await poll(service, worker.id, 0)).status).toBe(204);
  });

  it('returns 204 after the long-poll timeout when the worker is offline', async () => {
    const home = tempHome();
    const service = await start(home, { longPollMaxMs: 40 });
    const { worker } = await seed(service);
    const startedAt = Date.now();
    expect((await poll(service, worker.id, 40)).status).toBe(204);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(30);
  });

  it('targets one worker and validates workerId/commandId', async () => {
    const home = tempHome();
    const service = await start(home);
    const { project, worker } = await seed(service);
    const otherResponse = await api(service, '/v1/projects/demo/workers', {
      method: 'POST',
      body: JSON.stringify({ name: 'Other', presetId: 'standard' }),
    });
    const other = (await otherResponse.json()) as Worker;
    enqueue(service, project, other.id, 'pause');

    expect((await poll(service, worker.id, 0)).status).toBe(204);
    const mine = (await (await poll(service, other.id, 500)).json()) as { items: DispatchCommand[] };
    expect(mine.items[0]?.kind).toBe('pause');
    expect(mine.items[0]?.reason).toBe('test pause');

    expect((await api(service, '/v1/projects/demo/commands')).status).toBe(400);
    expect((await poll(service, 'missing-worker', 0)).status).toBe(404);
    expect((await ack(service, 'missing-command')).status).toBe(404);
  });

  it('queues commands while the plugin is offline and delivers on reconnect', async () => {
    const home = tempHome();
    const service = await start(home);
    const { project, worker } = await seed(service);
    enqueue(service, project, worker.id);
    await sleep(20);
    const delivered = (await (await poll(service, worker.id, 1_000)).json()) as { items: DispatchCommand[] };
    expect(delivered.items).toHaveLength(1);
  });
});
