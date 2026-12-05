import { describe, expect, it, vi } from 'vitest';
import { WAIT_REASONS } from '@iflow/shared';
import type { WorkerSessionManager } from '../src/session/manager.js';
import { createWorkerWaitTool, type WorkerWaitToolResult } from '../src/tools/worker-wait.js';

function fakeManager(): { manager: WorkerSessionManager; registerWait: ReturnType<typeof vi.fn> } {
  const registerWait = vi.fn(async () => undefined);
  const manager = {
    workerIdForSession: (sessionId: string) => (sessionId === 'sess-1' ? 'w1' : undefined),
    registerWait,
  } as unknown as WorkerSessionManager;
  return { manager, registerWait };
}

describe('worker_wait tool (T2.13)', () => {
  it('registers a wait for the worker that owns the calling session', async () => {
    const { manager, registerWait } = fakeManager();
    const tool = createWorkerWaitTool(manager);
    expect(tool.name).toBe('worker_wait');
    expect((tool.parameters.properties.reason as { enum: string[] }).enum).toEqual([...WAIT_REASONS]);

    const result = (await tool.execute(
      { reason: 'window', timeout_ms: 5_000, note: '谷时' },
      { agent: { id: 'sess-1' } },
    )) as WorkerWaitToolResult;
    expect(result.ok).toBe(true);
    expect(result.waitUntil).toMatch(/^\d{4}-/u);
    expect(registerWait).toHaveBeenCalledWith('w1', {
      reason: 'window',
      timeoutMs: 5_000,
      note: '谷时',
    });
  });

  it('rejects reason/timeout violations and non-worker sessions', async () => {
    const { manager, registerWait } = fakeManager();
    const tool = createWorkerWaitTool(manager);

    expect((await tool.execute({ reason: 'sleep' }, { agent: { id: 'sess-1' } })) as WorkerWaitToolResult).toMatchObject({
      ok: false,
    });
    expect(
      (await tool.execute({ reason: 'window', timeout_ms: 10 }, { agent: { id: 'sess-1' } })) as WorkerWaitToolResult,
    ).toMatchObject({ ok: false });
    expect((await tool.execute({ reason: 'window' }, { agent: { id: 'other' } })) as WorkerWaitToolResult).toMatchObject({
      ok: false,
    });
    expect(registerWait).not.toHaveBeenCalled();
  });

  it('renders a text block from the tool result', () => {
    const { manager } = fakeManager();
    const tool = createWorkerWaitTool(manager);
    expect(tool.output.render({}, { ok: true, message: 'hello', waitUntil: '' })).toEqual([
      { type: 'text', text: 'hello' },
    ]);
  });
});
