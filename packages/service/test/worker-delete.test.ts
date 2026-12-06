import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AdminAuditEntry,
  Board,
  BoardDetail,
  Card,
  Channel,
  DispatchCommand,
  DispatchQueue,
  Project,
  Worker,
  WorkerDeleteResult,
} from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

async function start(interruptTimeoutMs = 2_000): Promise<StartedService> {
  const service = await startService({
    home: tempDir('iflow-delete-home-'),
    dshHome: tempDir('iflow-delete-dsh-'),
    token: 'test-token',
    printReady: false,
    logger: silentLogger,
    dispatch: { mergeWindowMs: 0, leaseTtlMs: 60_000, maxAttempts: 3, longPollMaxMs: 1_000 },
    tick: { intervalMs: 60_000 },
    workerDelete: { interruptTimeoutMs },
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

async function createProject(service: StartedService, slug = 'demo'): Promise<Project> {
  const response = await api(service, '/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ slug, name: slug, timezone: 'Asia/Shanghai' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Project;
}

async function createWorker(
  service: StartedService,
  body: Record<string, unknown>,
  slug = 'demo',
): Promise<Worker> {
  const response = await api(service, `/v1/projects/${slug}/workers`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Worker;
}

async function deleteWorker(
  service: StartedService,
  workerId: string,
  body: Record<string, unknown>,
  slug = 'demo',
): Promise<Response> {
  return api(service, `/v1/projects/${slug}/admin/workers/${workerId}`, {
    method: 'DELETE',
    body: JSON.stringify(body),
  });
}

async function createChannel(service: StartedService, workerId: string): Promise<Channel> {
  const response = await api(service, '/v1/projects/demo/channels', {
    method: 'POST',
    body: JSON.stringify({ name: 'ops', msgLimit: 500 }),
  });
  expect(response.status).toBe(201);
  const channel = (await response.json()) as Channel;
  const member = await api(service, `/v1/projects/demo/channels/${channel.id}/members`, {
    method: 'POST',
    body: JSON.stringify({ workerId, listenLevel: 'mention' }),
  });
  expect(member.status).toBe(201);
  return channel;
}

async function createBoard(service: StartedService): Promise<Board> {
  const response = await api(service, '/v1/projects/demo/boards', {
    method: 'POST',
    body: JSON.stringify({ name: '迭代' }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Board;
}

async function boardDetail(service: StartedService, boardId: string): Promise<BoardDetail> {
  const response = await api(service, `/v1/projects/demo/boards/${boardId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as BoardDetail;
}

async function createCard(
  service: StartedService,
  boardId: string,
  body: Record<string, unknown>,
): Promise<Card> {
  const response = await api(service, `/v1/projects/demo/boards/${boardId}/cards`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Card;
}

async function enqueue(service: StartedService, workerId: string, dedupeKey: string): Promise<void> {
  const response = await api(service, '/v1/projects/demo/work', {
    method: 'POST',
    body: JSON.stringify({ workerId, source: 'manual', dedupeKey, payload: { text: 'hi' } }),
  });
  expect([200, 201]).toContain(response.status);
}

async function claim(service: StartedService, workerId: string): Promise<Response> {
  return api(service, '/v1/projects/demo/dispatch/claim', {
    method: 'POST',
    body: JSON.stringify({ workerId, availableSlots: 4, waitMs: 0 }),
  });
}

async function commands(service: StartedService, workerId: string): Promise<DispatchCommand[]> {
  const response = await api(service, `/v1/projects/demo/commands?workerId=${workerId}&waitMs=0`);
  if (response.status === 204) return [];
  expect(response.status).toBe(200);
  return ((await response.json()) as { items: DispatchCommand[] }).items;
}

async function ackCommand(service: StartedService, commandId: string): Promise<void> {
  const response = await api(service, `/v1/projects/demo/commands/${commandId}/ack`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  expect(response.status).toBe(200);
}

async function waitForInterrupt(service: StartedService, workerId: string): Promise<DispatchCommand> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const pending = (await commands(service, workerId)).find((command) => command.kind === 'interrupt');
    if (pending) return pending;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('没有等到 interrupt 指令');
}

async function audit(service: StartedService, type: string): Promise<AdminAuditEntry[]> {
  const response = await api(service, `/v1/projects/demo/admin/audit?type=${encodeURIComponent(type)}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { items: AdminAuditEntry[] }).items;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe('worker delete + workspace disposal (P16 A1)', () => {
  it('rejects a wrong confirm name without touching the worker or workspace', async () => {
    const service = await start();
    await createProject(service);
    const worker = await createWorker(service, { name: 'Writer' });
    const marker = path.join(worker.workspacePath, 'marker.txt');
    fs.writeFileSync(marker, 'keep');

    const missing = await deleteWorker(service, worker.id, {});
    expect(missing.status).toBe(400);

    const wrong = await deleteWorker(service, worker.id, { confirmName: 'writer' });
    expect(wrong.status).toBe(400);
    const wrongBody = (await wrong.json()) as { error: { code: string; details: { code: string } } };
    expect(wrongBody.error.code).toBe('validation_failed');
    expect(wrongBody.error.details.code).toBe('worker_name_mismatch');

    expect((await api(service, `/v1/projects/demo/workers/${worker.id}`)).status).toBe(200);
    expect(fs.existsSync(marker)).toBe(true);
    expect(await audit(service, 'worker/deleted')).toHaveLength(0);
  });

  it('deletes the worker and cleans sessions, leases, requests, cards, members, budget and workspace', async () => {
    const service = await start();
    const project = await createProject(service);
    const target = await createWorker(service, { name: 'Target' });
    const other = await createWorker(service, { name: 'Other' });

    const rootMarker = path.join(project.rootPath, 'root-marker.txt');
    const otherMarker = path.join(other.workspacePath, 'other-marker.txt');
    fs.writeFileSync(rootMarker, 'root');
    fs.writeFileSync(otherMarker, 'other');

    const channel = await createChannel(service, target.id);

    const board = await createBoard(service);
    const detail = await boardDetail(service, board.id);
    const openCard = await createCard(service, board.id, {
      title: 'open card',
      columnId: detail.columns[0]?.id,
      assignee: target.id,
    });
    const doneCard = await createCard(service, board.id, {
      title: 'done card',
      columnId: detail.columns[0]?.id,
      assignee: target.id,
      status: 'done',
    });

    const session = await api(service, `/v1/projects/demo/workers/${target.id}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ sessionId: 'sess-delete-1', cwd: target.workspacePath, logRef: null }),
    });
    expect(session.status).toBe(201);
    expect(
      (
        await api(service, `/v1/projects/demo/workers/${target.id}/budget`, {
          method: 'PATCH',
          body: JSON.stringify({ totalCents: 1_000 }),
        })
      ).status,
    ).toBe(200);

    await enqueue(service, target.id, 'delete-queued-1');
    expect((await claim(service, target.id)).status).toBe(200);
    await enqueue(service, target.id, 'delete-queued-2');

    const response = await deleteWorker(service, target.id, { confirmName: 'Target' });
    expect(response.status).toBe(200);
    const result = (await response.json()) as WorkerDeleteResult;
    expect(result.ok).toBe(true);
    expect(result.workerId).toBe(target.id);
    expect(result.workspaceRemoved).toBe(true);
    expect(result.counts).toMatchObject({
      sessionsEnded: 1,
      sessionsDeleted: 1,
      leasesSettled: 1,
      leasesDeleted: 1,
      // 2 条手工请求 + 2 张指派卡各自产生的 board work_request。
      requestsCancelled: 4,
      requestsDeleted: 4,
      cardsUnassigned: 1,
      channelMembersRemoved: 1,
      budgetsDeleted: 1,
    });

    expect((await api(service, `/v1/projects/demo/workers/${target.id}`)).status).toBe(404);
    expect((await api(service, `/v1/projects/demo/workers/${target.id}/budget`)).status).toBe(404);
    expect((await api(service, `/v1/projects/demo/workers/${target.id}/sessions`)).status).toBe(404);

    const afterBoard = await boardDetail(service, board.id);
    const afterOpen = afterBoard.cards.find((card) => card.id === openCard.id);
    const afterDone = afterBoard.cards.find((card) => card.id === doneCard.id);
    expect(afterOpen?.assignee).toBeNull();
    expect(afterDone?.assignee).toBe(target.id);

    const members = (await (await api(service, `/v1/projects/demo/channels/${channel.id}/members`)).json()) as {
      items: Array<{ workerId: string }>;
    };
    expect(members.items.some((member) => member.workerId === target.id)).toBe(false);

    const queue = (await (await api(service, '/v1/projects/demo/dispatch/queue')).json()) as DispatchQueue;
    expect(queue.requests.filter((request) => request.workerId === target.id)).toHaveLength(0);
    expect(queue.leases.filter((lease) => lease.workerId === target.id)).toHaveLength(0);

    expect(fs.existsSync(target.workspacePath)).toBe(false);
    expect(fs.existsSync(other.workspacePath)).toBe(true);
    expect(fs.existsSync(otherMarker)).toBe(true);
    expect(fs.existsSync(rootMarker)).toBe(true);
    expect(fs.existsSync(project.rootPath)).toBe(true);

    const deletedAudit = await audit(service, 'worker/deleted');
    expect(deletedAudit).toHaveLength(1);
    expect(deletedAudit[0]?.payload).toMatchObject({
      workerId: target.id,
      name: 'Target',
      counts: { sessionsEnded: 1, requestsCancelled: 4, cardsUnassigned: 1 },
    });

    expect((await deleteWorker(service, target.id, { confirmName: 'Target' })).status).toBe(404);
  });

  it('refuses a workspace outside the allowlist and leaves both worker and path intact', async () => {
    const service = await start();
    const project = await createProject(service);
    const outside = path.join(project.rootPath, '..', 'outside-workspace');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');

    const outsideWorker = await createWorker(service, { name: 'Outside', workspacePath: outside });
    const rootWorker = await createWorker(service, { name: 'AtRoot', workspacePath: project.rootPath });
    expect(fs.existsSync(path.join(project.rootPath, 'root-only.txt'))).toBe(false);
    fs.writeFileSync(path.join(project.rootPath, 'root-only.txt'), 'root');

    const outsideResponse = await deleteWorker(service, outsideWorker.id, { confirmName: 'Outside' });
    expect(outsideResponse.status).toBe(409);
    const outsideBody = (await outsideResponse.json()) as {
      error: { code: string; details: { code: string; reason: string } };
    };
    expect(outsideBody.error.code).toBe('conflict');
    expect(outsideBody.error.details.code).toBe('workspace_outside_allowlist');
    expect(outsideBody.error.details.reason).toBe('target_not_allowlisted');

    const rootResponse = await deleteWorker(service, rootWorker.id, { confirmName: 'AtRoot' });
    expect(rootResponse.status).toBe(409);
    const rootBody = (await rootResponse.json()) as { error: { details: { code: string; reason: string } } };
    expect(rootBody.error.details.code).toBe('workspace_outside_allowlist');
    expect(rootBody.error.details.reason).toBe('target_is_protected_root');

    expect((await api(service, `/v1/projects/demo/workers/${outsideWorker.id}`)).status).toBe(200);
    expect((await api(service, `/v1/projects/demo/workers/${rootWorker.id}`)).status).toBe(200);
    expect(fs.existsSync(path.join(outside, 'keep.txt'))).toBe(true);
    expect(fs.existsSync(path.join(project.rootPath, 'root-only.txt'))).toBe(true);
    expect(await audit(service, 'worker/deleted')).toHaveLength(0);
  });

  it('interrupts a running worker, waits for the command ack, then deletes it', async () => {
    const service = await start();
    await createProject(service);
    const worker = await createWorker(service, { name: 'Runner' });
    const runningResponse = await api(service, `/v1/projects/demo/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'running', statusVersion: worker.statusVersion }),
    });
    expect(runningResponse.status).toBe(200);

    const pendingDelete = deleteWorker(service, worker.id, { confirmName: 'Runner' });
    const command = await waitForInterrupt(service, worker.id);
    expect(command.kind).toBe('interrupt');
    await ackCommand(service, command.id);

    const response = await pendingDelete;
    expect(response.status).toBe(200);
    const result = (await response.json()) as WorkerDeleteResult;
    expect(result.counts.commandsDeleted).toBe(1);
    expect((await api(service, `/v1/projects/demo/workers/${worker.id}`)).status).toBe(404);
    expect(fs.existsSync(worker.workspacePath)).toBe(false);
    expect((await audit(service, 'admin/worker_interrupted')).length).toBeGreaterThanOrEqual(1);
    expect(await audit(service, 'worker/deleted')).toHaveLength(1);
  });

  it('returns worker_busy when the interrupt is not acked, then deletes after a late ack', async () => {
    const service = await start(250);
    await createProject(service);
    const worker = await createWorker(service, { name: 'SlowRunner' });
    const runningResponse = await api(service, `/v1/projects/demo/workers/${worker.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'running', statusVersion: worker.statusVersion }),
    });
    expect(runningResponse.status).toBe(200);

    const first = await deleteWorker(service, worker.id, { confirmName: 'SlowRunner' });
    expect(first.status).toBe(409);
    const firstBody = (await first.json()) as { error: { details: { code: string; reason: string } } };
    expect(firstBody.error.details.code).toBe('worker_busy');
    expect(firstBody.error.details.reason).toBe('interrupt_not_acked');
    const afterTimeout = (await (await api(service, `/v1/projects/demo/workers/${worker.id}`)).json()) as Worker;
    expect(afterTimeout.status).toBe('paused');
    expect(fs.existsSync(worker.workspacePath)).toBe(true);

    const command = await waitForInterrupt(service, worker.id);
    await ackCommand(service, command.id);
    const retry = await deleteWorker(service, worker.id, { confirmName: 'SlowRunner' });
    expect(retry.status).toBe(200);
    expect((await api(service, `/v1/projects/demo/workers/${worker.id}`)).status).toBe(404);
    expect(fs.existsSync(worker.workspacePath)).toBe(false);
  });
});
