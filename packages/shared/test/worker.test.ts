import { describe, expect, it } from 'vitest';
import {
  allowedTransitions,
  applyWorkerStatusUpdate,
  ATTENTION_REASONS,
  canTransition,
  createInitialWorkerStatus,
  isWorkerToolAllowed,
  workerPermissions,
  WAIT_REASONS,
  WORKER_STATUSES,
  WORKER_STATUS_TRANSITIONS,
  WorkerStatusReportSchema,
  WorkerStatusStateSchema,
  type WorkerStatus,
  type WorkerStatusReport,
  type WorkerStatusState,
} from '../src/worker.js';

const ALL = WORKER_STATUSES;

function stateFor(status: WorkerStatus, statusVersion = 3): WorkerStatusState {
  return {
    status,
    waitReason: status === 'waiting' ? 'worker_message' : null,
    waitUntil: status === 'waiting' ? '2026-12-05T13:00:00.000Z' : null,
    attentionReason: status === 'attention' ? 'timeout' : null,
    statusVersion,
  };
}

function reportFor(status: WorkerStatus, statusVersion: number): WorkerStatusReport {
  if (status === 'waiting') {
    return {
      status,
      statusVersion,
      waitReason: 'external_signal',
      waitUntil: '2026-12-05T14:00:00.000Z',
    };
  }
  if (status === 'attention') return { status, statusVersion, attentionReason: 'error' };
  return { status, statusVersion };
}

describe('worker status model', () => {
  it('starts idle at version 1 with no reasons', () => {
    expect(createInitialWorkerStatus()).toEqual({
      status: 'idle',
      waitReason: null,
      waitUntil: null,
      attentionReason: null,
      statusVersion: 1,
    });
  });

  it('declares the exact 5-state transition table', () => {
    expect(WORKER_STATUS_TRANSITIONS).toEqual({
      idle: ['running', 'attention', 'paused'],
      running: ['idle', 'waiting', 'attention', 'paused'],
      waiting: ['idle', 'attention', 'paused'],
      attention: ['idle', 'paused'],
      paused: ['idle'],
    });
    for (const status of ALL) {
      expect(allowedTransitions(status)).toBe(WORKER_STATUS_TRANSITIONS[status]);
    }
  });

  it('covers every from/to edge: valid transitions bump version, invalid ones are rejected', () => {
    for (const from of ALL) {
      for (const to of ALL) {
        const allowed = from === to || WORKER_STATUS_TRANSITIONS[from].includes(to);
        expect(canTransition(from, to)).toBe(allowed);

        const current = stateFor(from);
        const snapshot = structuredClone(current);
        const result = applyWorkerStatusUpdate(current, reportFor(to, current.statusVersion));
        if (!allowed) {
          expect(result).toEqual({ ok: false, code: 'invalid_transition', state: snapshot });
          continue;
        }
        expect(result.ok).toBe(true);
        if (!result.ok) continue;
        if (from === to) {
          expect(result.changed).toBe(false);
          expect(result.state).toEqual(snapshot);
        } else {
          expect(result.changed).toBe(true);
          expect(result.state.status).toBe(to);
          expect(result.state.statusVersion).toBe(snapshot.statusVersion + 1);
        }
      }
    }
  });

  it('enters waiting with every wait reason without carrying attention state', () => {
    for (const reason of WAIT_REASONS) {
      const current = stateFor('running');
      const result = applyWorkerStatusUpdate(current, {
        status: 'waiting',
        statusVersion: current.statusVersion,
        waitReason: reason,
        waitUntil: '2026-12-06T00:00:00.000Z',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.state).toEqual({
        status: 'waiting',
        waitReason: reason,
        waitUntil: '2026-12-06T00:00:00.000Z',
        attentionReason: null,
        statusVersion: current.statusVersion + 1,
      });
    }
  });

  it('enters attention with every attention reason and clears wait fields', () => {
    for (const reason of ATTENTION_REASONS) {
      const current = stateFor('waiting');
      const result = applyWorkerStatusUpdate(current, {
        status: 'attention',
        statusVersion: current.statusVersion,
        attentionReason: reason,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.state).toEqual({
        status: 'attention',
        waitReason: null,
        waitUntil: null,
        attentionReason: reason,
        statusVersion: current.statusVersion + 1,
      });
    }
  });

  it('clears reason fields when leaving waiting / attention', () => {
    const fromWaiting = applyWorkerStatusUpdate(stateFor('waiting'), { status: 'idle', statusVersion: 3 });
    expect(fromWaiting.ok && fromWaiting.state).toMatchObject({
      status: 'idle',
      waitReason: null,
      waitUntil: null,
      attentionReason: null,
    });

    const fromAttention = applyWorkerStatusUpdate(stateFor('attention'), { status: 'idle', statusVersion: 3 });
    expect(fromAttention.ok && fromAttention.state).toMatchObject({
      status: 'idle',
      waitReason: null,
      waitUntil: null,
      attentionReason: null,
    });
  });

  it('rejects a stale status_version before looking at the transition', () => {
    const current = stateFor('paused', 5);
    const result = applyWorkerStatusUpdate(current, { status: 'running', statusVersion: 4 });
    expect(result).toEqual({ ok: false, code: 'stale_status_version', state: current });

    // 验收 9：settle 晚于新状态时丢弃，状态不回退。
    const settled = stateFor('idle', 4);
    const lateRunning = applyWorkerStatusUpdate(settled, { status: 'running', statusVersion: 3 });
    expect(lateRunning).toEqual({ ok: false, code: 'stale_status_version', state: settled });
  });

  it('requires a wait_reason for waiting and an attention_reason for attention', () => {
    expect(applyWorkerStatusUpdate(stateFor('running'), { status: 'waiting', statusVersion: 3 })).toMatchObject({
      ok: false,
      code: 'missing_reason',
    });
    expect(
      applyWorkerStatusUpdate(stateFor('running'), { status: 'waiting', statusVersion: 3, waitReason: null }),
    ).toMatchObject({ ok: false, code: 'missing_reason' });
    expect(applyWorkerStatusUpdate(stateFor('running'), { status: 'attention', statusVersion: 3 })).toMatchObject({
      ok: false,
      code: 'missing_reason',
    });
    expect(
      applyWorkerStatusUpdate(stateFor('running'), { status: 'attention', statusVersion: 3, attentionReason: null }),
    ).toMatchObject({ ok: false, code: 'missing_reason' });
  });

  it('rejects reason fields on statuses that do not own them', () => {
    expect(
      applyWorkerStatusUpdate(stateFor('idle'), { status: 'running', statusVersion: 3, waitReason: 'window' }),
    ).toMatchObject({ ok: false, code: 'unexpected_reason' });
    expect(
      applyWorkerStatusUpdate(stateFor('running'), { status: 'idle', statusVersion: 3, attentionReason: 'error' }),
    ).toMatchObject({ ok: false, code: 'unexpected_reason' });
    expect(
      applyWorkerStatusUpdate(stateFor('running'), {
        status: 'waiting',
        statusVersion: 3,
        waitReason: 'window',
        attentionReason: 'timeout',
      }),
    ).toMatchObject({ ok: false, code: 'unexpected_reason' });
    expect(
      applyWorkerStatusUpdate(stateFor('waiting'), {
        status: 'attention',
        statusVersion: 3,
        attentionReason: 'timeout',
        waitUntil: '2026-12-06T00:00:00.000Z',
      }),
    ).toMatchObject({ ok: false, code: 'unexpected_reason' });
    expect(
      applyWorkerStatusUpdate(stateFor('idle'), { status: 'idle', statusVersion: 3, waitReason: 'window' }),
    ).toMatchObject({ ok: false, code: 'unexpected_reason' });
  });

  it('treats a same-state report as an idempotent refresh without bumping version', () => {
    const running = stateFor('running', 7);
    expect(applyWorkerStatusUpdate(running, { status: 'running', statusVersion: 7 })).toEqual({
      ok: true,
      changed: false,
      state: running,
    });

    const waiting = stateFor('waiting', 7);
    expect(
      applyWorkerStatusUpdate(waiting, {
        status: 'waiting',
        statusVersion: 7,
        waitReason: 'window',
        waitUntil: '2026-12-07T00:00:00.000Z',
      }),
    ).toEqual({ ok: true, changed: false, state: waiting });
  });

  it('validates state/report schemas strictly', () => {
    expect(WorkerStatusStateSchema.parse(stateFor('waiting'))).toEqual(stateFor('waiting'));
    expect(WorkerStatusReportSchema.parse(reportFor('attention', 2))).toEqual(reportFor('attention', 2));

    expect(WorkerStatusStateSchema.safeParse({ ...stateFor('idle'), status: 'queued' }).success).toBe(false);
    expect(WorkerStatusStateSchema.safeParse({ ...stateFor('waiting'), waitReason: 'sleep' }).success).toBe(false);
    expect(WorkerStatusStateSchema.safeParse({ ...stateFor('idle'), statusVersion: 0 }).success).toBe(false);
    expect(WorkerStatusStateSchema.safeParse({ ...stateFor('idle'), extra: true }).success).toBe(false);
    expect(WorkerStatusReportSchema.safeParse({ status: 'idle', statusVersion: 1, extra: true }).success).toBe(false);
    expect(
      WorkerStatusReportSchema.safeParse({ status: 'waiting', statusVersion: 1, waitUntil: 'tomorrow' }).success,
    ).toBe(false);
  });

  it('enforces tool allow/deny and HR permission defaults', () => {
    expect(isWorkerToolAllowed({ tools: {} }, 'worker_list')).toBe(true);
    expect(isWorkerToolAllowed({ tools: { deny: ['worker_create'] } }, 'worker_create')).toBe(false);
    expect(isWorkerToolAllowed({ tools: { allow: ['worker_list'] } }, 'worker_create')).toBe(false);
    expect(isWorkerToolAllowed({ tools: { allow: ['worker_list'] } }, 'worker_list')).toBe(true);

    expect(workerPermissions({ kind: 'normal', tools: {} })).toEqual({
      createWorker: false,
      interruptOthers: false,
      manageTemplates: false,
      manageHandoffs: true,
      archiveChannel: false,
      interruptChannel: false,
    });
    expect(workerPermissions({ kind: 'hr', tools: {} })).toEqual({
      createWorker: true,
      interruptOthers: true,
      manageTemplates: true,
      manageHandoffs: true,
      archiveChannel: true,
      interruptChannel: true,
    });
    expect(
      workerPermissions({
        kind: 'normal',
        tools: {
          permissions: {
            createWorker: true,
            interruptOthers: true,
            manageTemplates: true,
            archiveChannel: true,
            interruptChannel: true,
          },
        },
      }),
    ).toEqual({
      createWorker: true,
      interruptOthers: true,
      manageTemplates: true,
      manageHandoffs: true,
      archiveChannel: true,
      interruptChannel: true,
    });
  });
});
