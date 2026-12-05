import { randomUUID } from 'node:crypto';
import type { HostUserMessage } from '../host.js';

/**
 * 构造投递给 DSH agent 的用户消息（ADR-1 V3/§4.4）。
 *
 * 不 import `@deepseek-ai/*`：字面量等价于 `createUserMessage`，
 * `id` 必填（inbox 用它去重），`source.kind` 由 iflow 自定。
 */
export function createUserMessage(text: string, sourceKind = 'iflow'): HostUserMessage {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new Error('消息内容不能为空');
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: trimmed }],
    source: { kind: sourceKind },
  };
}
