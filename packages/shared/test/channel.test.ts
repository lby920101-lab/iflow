import { describe, expect, it } from 'vitest';
import {
  ChannelCreateSchema,
  MessageSendSchema,
  channelOverflowWarning,
  hasMentionAll,
  resolveMentions,
  shouldDeliver,
} from '../src/channel.js';

const alice = { id: 'w-alice', name: 'Alice' };
const bob1 = { id: 'w-bob-1', name: 'Bob' };
const bob2 = { id: 'w-bob-2', name: 'Bob' };
const zhang = { id: 'w-zhang', name: '张三' };

describe('频道/消息契约（T3.1）', () => {
  it('applies conservative defaults and rejects oversized bodies', () => {
    expect(ChannelCreateSchema.parse({ name: ' 战情室 ' })).toEqual({ name: '战情室' });
    expect(MessageSendSchema.safeParse({ body: '' }).success).toBe(false);
    expect(MessageSendSchema.safeParse({ body: 'x'.repeat(20_001) }).success).toBe(false);
  });

  it('writes the overflow warning with only the channel id', () => {
    expect(channelOverflowWarning('ch-1')).toBe('频道 ch-1 已达到消息上限，频道已归档。');
    expect(channelOverflowWarning('ch-1')).not.toMatch(/\d{3,}|成员|时间/u);
  });

  it('implements the three listen levels as delivery policy', () => {
    expect(shouldDeliver('full', false)).toBe(true);
    expect(shouldDeliver('full', true)).toBe(true);
    expect(shouldDeliver('mention', true)).toBe(true);
    expect(shouldDeliver('mention', false)).toBe(false);
    expect(shouldDeliver('silent', true)).toBe(false);
    expect(shouldDeliver('silent', false)).toBe(false);
  });

  it('resolves mentions by id or name, with id taking priority', () => {
    const candidates = [alice, bob1, bob2, zhang];
    expect(resolveMentions('请 @Alice 看一下', candidates)).toEqual(['w-alice']);
    expect(resolveMentions('请 @w-alice 看一下', candidates)).toEqual(['w-alice']);
    expect(resolveMentions('@张三 @Alice', candidates)).toEqual(['w-zhang', 'w-alice']);
    expect(resolveMentions('重复 @Alice @w-alice', candidates)).toEqual(['w-alice']);
  });

  it('treats duplicate names as ambiguous and requires ids', () => {
    const candidates = [alice, bob1, bob2];
    expect(resolveMentions('@Bob 请处理', candidates)).toEqual([]);
    expect(resolveMentions('@w-bob-2 请处理', candidates)).toEqual(['w-bob-2']);
  });

  it('does not resolve emails or unknown handles', () => {
    expect(resolveMentions('a@b.com 不是提及 @nobody', [alice])).toEqual([]);
    expect(resolveMentions('价格 100%_off', [alice])).toEqual([]);
  });

  it('resolves names with spaces by longest prefix and respects boundaries', () => {
    const aliceSmith = { id: 'w-alice-smith', name: 'Alice Smith' };
    expect(resolveMentions('@Alice Smith 看一下', [alice, aliceSmith])).toEqual(['w-alice-smith']);
    expect(resolveMentions('@Alice, 看一下', [alice, aliceSmith])).toEqual(['w-alice']);
    expect(resolveMentions('@AliceSmith 不算', [alice, aliceSmith])).toEqual([]);
  });

  it('detects @all / @所有人 broadcast mentions with boundaries', () => {
    expect(hasMentionAll('@all 开会')).toBe(true);
    expect(hasMentionAll('请 @ALL 看一下')).toBe(true);
    expect(hasMentionAll('请 @所有人 看一下')).toBe(true);
    expect(hasMentionAll('a@all.com')).toBe(false);
    expect(hasMentionAll('@alliance')).toBe(false);
    expect(hasMentionAll('@Alice')).toBe(false);
    expect(hasMentionAll('@所有人注意')).toBe(false);
  });

  it('keeps occurrences in body order and deduplicates', () => {
    expect(resolveMentions('@Alice @张三 @Alice', [alice, zhang])).toEqual(['w-alice', 'w-zhang']);
  });
});
