import { describe, expect, it } from 'vitest';
import {
  MIN_TRIGRAM_CHARS,
  codePointLength,
  escapeLikePattern,
  messageSearchMode,
  normalizeSearchQuery,
  toFtsMatchExpression,
  toLikePattern,
} from '../src/search.js';

describe('消息检索策略（T3.0）', () => {
  it('routes 3+ code points to trigram and 1–2 to LIKE fallback', () => {
    expect(MIN_TRIGRAM_CHARS).toBe(3);
    expect(messageSearchMode('频道')).toBe('like');
    expect(messageSearchMode('协作频')).toBe('trigram');
    expect(messageSearchMode('  ')).toBe('none');
    expect(messageSearchMode('a')).toBe('like');
    expect(messageSearchMode('ab')).toBe('like');
    expect(messageSearchMode('abc')).toBe('trigram');
  });

  it('counts code points, not UTF-16 units (emoji/补充平面)', () => {
    expect(codePointLength('😀😀')).toBe(2);
    expect(codePointLength('😀a')).toBe(2);
    expect(messageSearchMode('😀😀')).toBe('like');
    expect(messageSearchMode('😀ab')).toBe('trigram');
  });

  it('normalizes NFC and collapses whitespace', () => {
    expect(normalizeSearchQuery('  e\u0301   x  ')).toBe('\u00e9 x');
    expect(messageSearchMode('  a   b  ')).toBe('trigram');
    expect(messageSearchMode('  a  ')).toBe('like');
  });

  it('escapes LIKE wildcards and builds a contains pattern', () => {
    expect(escapeLikePattern('100%_done\\')).toBe('100\\%\\_done\\\\');
    expect(toLikePattern('50%_off')).toBe('%50\\%\\_off%');
    expect(toLikePattern('频道')).toBe('%频道%');
  });

  it('quotes FTS5 phrases so query syntax characters stay literal', () => {
    expect(toFtsMatchExpression('协作频')).toBe('"协作频"');
    expect(toFtsMatchExpression('a AND b')).toBe('"a AND b"');
    expect(toFtsMatchExpression('say "hi"')).toBe('"say ""hi"""');
    expect(toFtsMatchExpression('  x   y  ')).toBe('"x y"');
  });
});
