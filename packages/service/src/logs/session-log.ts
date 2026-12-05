import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

export interface SessionLogEvent {
  type: string;
  seq?: number;
  time?: number;
  data?: Record<string, unknown>;
}

export interface SessionLogTool {
  callId: string;
  name: string;
  arguments: unknown;
  result: string | null;
  isError: boolean;
  error: unknown;
  turn: number | null;
  step: number | null;
  callSeq: number | null;
  resultSeq: number | null;
  durationMs: number | null;
}

export interface SessionLogStep {
  turn: number;
  step: number;
  startSeq: number | null;
  startTime: number | null;
  endSeq: number | null;
  endTime: number | null;
  durationMs: number | null;
  llmMs: number | null;
  model: string | null;
  text: string | null;
  usage: unknown;
}

export interface SessionLogTurn {
  turn: number;
  startSeq: number | null;
  startTime: number | null;
  endSeq: number | null;
  endTime: number | null;
  durationMs: number | null;
  reason: unknown;
  steps: SessionLogStep[];
}

export interface SessionLogSummary {
  sessionId: string;
  logRef: string;
  file: string;
  eventCount: number;
  eventTypeCounts: Record<string, number>;
  turns: SessionLogTurn[];
  tools: SessionLogTool[];
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function readZstdFrames(buffer: Buffer): Buffer {
  const offsets: number[] = [];
  for (let index = 0; index <= buffer.length - 4; index += 1) {
    if (buffer.subarray(index, index + 4).equals(ZSTD_MAGIC)) offsets.push(index);
  }
  if (offsets.length === 0) throw new Error('不是 zstd 文件');
  const chunks: Buffer[] = [];
  for (let index = 0; index < offsets.length; index += 1) {
    const start = offsets[index] ?? 0;
    const end = offsets[index + 1] ?? buffer.length;
    chunks.push(zstdDecompressSync(buffer.subarray(start, end)));
  }
  return Buffer.concat(chunks);
}

/** 解析会话日志目录/文件 → 事件数组；zstd 按多帧拼接（DSH 追加写）。 */
export function readSessionLogFile(logRef: string): { file: string; events: SessionLogEvent[] } {
  const resolved = path.resolve(logRef);
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!stat) throw new Error(`日志不存在: ${logRef}`);
  let file = resolved;
  if (stat.isDirectory()) {
    const candidates = fs
      .readdirSync(resolved)
      .filter((name) => /^session\.v\d+\.jsonl(?:\.zstd)?$/u.test(name))
      .sort()
      .reverse();
    const name = candidates[0];
    if (!name) throw new Error(`日志目录里没有 session.v*.jsonl: ${logRef}`);
    file = path.join(resolved, name);
  }
  const buffer = fs.readFileSync(file);
  const text = file.endsWith('.zstd') ? readZstdFrames(buffer).toString('utf8') : buffer.toString('utf8');
  const events: SessionLogEvent[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as SessionLogEvent;
      if (parsed && typeof parsed.type === 'string') events.push(parsed);
    } catch {
      // 忽略坏行；日志可能被截断/仍在写。
    }
  }
  return { file, events };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .map((block) => {
      const record = asRecord(block);
      return typeof record?.text === 'string' ? record.text : '';
    })
    .filter((text) => text.length > 0)
    .join('\n');
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | null {
  const value = record?.[key];
  return typeof value === 'number' ? value : null;
}

/** 把事件流折叠成 turn/step/tool 视图（T2.5）。 */
export function summarizeSessionLog(
  sessionId: string,
  logRef: string,
  file: string,
  events: SessionLogEvent[],
): SessionLogSummary {
  const turns = new Map<number, SessionLogTurn>();
  const steps = new Map<string, SessionLogStep>();
  const tools = new Map<string, SessionLogTool>();
  const counts: Record<string, number> = {};

  const getTurn = (turn: number): SessionLogTurn => {
    let value = turns.get(turn);
    if (!value) {
      value = {
        turn,
        startSeq: null,
        startTime: null,
        endSeq: null,
        endTime: null,
        durationMs: null,
        reason: null,
        steps: [],
      };
      turns.set(turn, value);
    }
    return value;
  };
  const getStep = (turn: number, step: number): SessionLogStep => {
    const key = `${turn}:${step}`;
    let value = steps.get(key);
    if (!value) {
      value = {
        turn,
        step,
        startSeq: null,
        startTime: null,
        endSeq: null,
        endTime: null,
        durationMs: null,
        llmMs: null,
        model: null,
        text: null,
        usage: null,
      };
      steps.set(key, value);
      getTurn(turn).steps.push(value);
    }
    return value;
  };

  for (const event of events) {
    counts[event.type] = (counts[event.type] ?? 0) + 1;
    const data = event.data ?? {};
    if (event.type === 'turn/start') {
      const turn = getTurn(numberField(data, 'turn') ?? 0);
      turn.startSeq = event.seq ?? null;
      turn.startTime = event.time ?? null;
    } else if (event.type === 'turn/end') {
      const turn = getTurn(numberField(data, 'turn') ?? 0);
      turn.endSeq = event.seq ?? null;
      turn.endTime = event.time ?? null;
      turn.reason = data.reason ?? null;
      if (turn.startTime !== null && turn.endTime !== null) turn.durationMs = turn.endTime - turn.startTime;
    } else if (event.type === 'step/start') {
      const step = getStep(numberField(data, 'turn') ?? 0, numberField(data, 'step') ?? 0);
      step.startSeq = event.seq ?? null;
      step.startTime = event.time ?? null;
    } else if (event.type === 'step/end') {
      const step = getStep(numberField(data, 'turn') ?? 0, numberField(data, 'step') ?? 0);
      step.endSeq = event.seq ?? null;
      step.endTime = event.time ?? null;
      if (step.startTime !== null && step.endTime !== null) step.durationMs = step.endTime - step.startTime;
    } else if (event.type === 'assistant/message') {
      const message = asRecord(data.message);
      const source = asRecord(message?.source);
      const text = contentText(message?.content);
      const turn = numberField(data, 'turn') ?? 0;
      const stepNo = numberField(data, 'step') ?? 0;
      const step = getStep(turn, stepNo);
      step.text = text.length > 0 ? text : step.text;
      step.usage = data.usage ?? step.usage;
      if (typeof source?.model === 'string') step.model = source.model;
      if (step.startTime !== null && event.time !== undefined) step.llmMs = event.time - step.startTime;
    } else if (event.type === 'tool/call') {
      const callId = typeof data.callId === 'string' ? data.callId : `call-${event.seq ?? tools.size}`;
      const tool: SessionLogTool = {
        callId,
        name: typeof data.name === 'string' ? data.name : 'unknown',
        arguments: data.arguments,
        result: null,
        isError: false,
        error: null,
        turn: numberField(data, 'turn'),
        step: numberField(data, 'step'),
        callSeq: event.seq ?? null,
        resultSeq: null,
        durationMs: null,
      };
      tools.set(callId, tool);
      if (tool.turn !== null && tool.step !== null) getStep(tool.turn, tool.step);
    } else if (event.type === 'tool/result') {
      const message = asRecord(data.message);
      const source = asRecord(message?.source);
      const callId = typeof data.callId === 'string' ? data.callId : typeof source?.callId === 'string' ? source.callId : '';
      let tool: SessionLogTool | undefined;
      const seq = event.seq ?? null;
      if (callId) tool = tools.get(callId);
      if (!tool) {
        tool = [...tools.values()].reverse().find((item) => item.resultSeq === null);
      }
      if (tool) {
        tool.result = contentText(message?.content);
        tool.isError = message?.isError === true;
        tool.error = data.error ?? null;
        tool.resultSeq = seq;
        if (tool.callSeq !== null && event.time !== undefined) {
          const callEvent = events.find((item) => item.seq === tool?.callSeq);
          if (callEvent?.time !== undefined) tool.durationMs = event.time - callEvent.time;
        }
      }
    }
  }

  return {
    sessionId,
    logRef,
    file,
    eventCount: events.length,
    eventTypeCounts: counts,
    turns: [...turns.values()].sort((a, b) => a.turn - b.turn),
    tools: [...tools.values()].sort((a, b) => (a.callSeq ?? 0) - (b.callSeq ?? 0)),
  };
}

/** 日志根：优先显式配置，其次 `$DSH_HOME`，最后 `~/.dsh`。 */
export function resolveDshHome(explicit?: string): string {
  if (explicit) return path.resolve(explicit);
  const raw = process.env.DSH_HOME?.trim();
  return raw && raw.length > 0 ? path.resolve(raw) : path.join(os.homedir(), '.dsh');
}

/** 日志引用必须落在 `<dshHome>/sessions` 下，避免 API 读任意文件。 */
export function assertLogRefAllowed(logRef: string, dshHome: string): string {
  const root = path.resolve(dshHome, 'sessions');
  const resolved = path.resolve(logRef);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`日志引用不在 DSH sessions 目录下: ${logRef}`);
  }
  return resolved;
}
