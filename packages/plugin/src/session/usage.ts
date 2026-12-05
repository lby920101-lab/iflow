import type { HostAgent, HostSessionEvent } from '../host.js';

/** DSH `assistant/message.data.usage`（ADR-1 V4；`totalTokens` 含 cache）。 */
export interface HostUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
}

/** 一条可入账的 usage 样本；幂等键 = `sessionId + seq`（ADR-1 §4.1）。 */
export interface UsageSample {
  sessionId: string;
  seq: number;
  turn?: number;
  step?: number;
  model?: string;
  usage: HostUsage;
  at: number;
}

export interface UsageCollectorOptions {
  onChange(sample: UsageSample): void;
  onError?(error: unknown): void;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeUsage(raw: unknown): HostUsage | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const inputTokens = asNumber(record.inputTokens);
  const outputTokens = asNumber(record.outputTokens);
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const usage: HostUsage = { inputTokens, outputTokens };
  const cacheReadTokens = asNumber(record.cacheReadTokens);
  const cacheWriteTokens = asNumber(record.cacheWriteTokens);
  const totalTokens = asNumber(record.totalTokens);
  if (cacheReadTokens !== undefined) usage.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens !== undefined) usage.cacheWriteTokens = cacheWriteTokens;
  if (totalTokens !== undefined) usage.totalTokens = totalTokens;
  return usage;
}

/**
 * 订阅一个 agent 的 `session/event`，把带 usage 的 `assistant/message` 规范化。
 *
 * 关键约束（ADR-1 V4）：
 * - 被取消/无 usage 的消息不产生样本（不能当 0 成本）；
 * - 同一 step 的重试会重复出现 `(turn,step)`，所以按 `sessionId+seq` 去重；
 * - 只订阅 agent 作用域，避免拿到别的会话事件。
 */
export function attachUsageCollector(agent: HostAgent, options: UsageCollectorOptions): () => void {
  const ctx = agent.ctx;
  if (!ctx || typeof ctx.on !== 'function') throw new Error('agent 没有可订阅的 ctx，无法采集 usage');
  const seen = new Set<string>();

  const listener = (...args: unknown[]): void => {
    try {
      // 真实回调是 `(session, event)`；兼容只传 event 的形状。
      const first = asRecord(args[0]);
      const event = (asRecord(args[1]) ?? first) as unknown as HostSessionEvent | undefined;
      if (!event || event.type !== 'assistant/message') return;
      const data = asRecord(event.data);
      if (!data) return;
      const usage = normalizeUsage(data.usage);
      if (!usage) return;
      const sessionId = typeof first?.id === 'string' ? first.id : agent.id;
      const seq = asNumber(event.seq);
      if (seq === undefined) return;
      const key = `${sessionId}:${seq}`;
      if (seen.has(key)) return;
      seen.add(key);

      const message = asRecord(data.message);
      const source = asRecord(message?.source);
      const sample: UsageSample = {
        sessionId,
        seq,
        usage,
        at: typeof event.time === 'number' ? event.time : Date.now(),
      };
      const turn = asNumber(data.turn);
      const step = asNumber(data.step);
      if (turn !== undefined) sample.turn = turn;
      if (step !== undefined) sample.step = step;
      if (typeof source?.model === 'string') sample.model = source.model;
      options.onChange(sample);
    } catch (error) {
      options.onError?.(error);
    }
  };

  return ctx.on('session/event', listener);
}
