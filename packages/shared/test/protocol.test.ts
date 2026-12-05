import { describe, expect, it } from 'vitest';
import {
  apiError,
  ERROR_CODES,
  formatReadyLine,
  IFLOW_VERSION,
  isCompatibleVersion,
  parseReadyLine,
  uiUrl,
} from '../src/index.js';

describe('shared protocol', () => {
  it('round-trips the IFLOW_READY handshake line', () => {
    const line = { port: 43123, token: 'abc', pid: 42, version: IFLOW_VERSION, protocolVersion: 1 };
    const parsed = parseReadyLine(formatReadyLine(line));
    expect(parsed).toEqual(line);
  });

  it('ignores unrelated stdout', () => {
    expect(parseReadyLine('noise')).toBeUndefined();
    expect(parseReadyLine('IFLOW_READY not-json')).toBeUndefined();
    expect(parseReadyLine('IFLOW_READY {"port":"1"}')).toBeUndefined();
  });

  it('builds the workbench URL with an encoded token', () => {
    expect(uiUrl(1234)).toBe('http://127.0.0.1:1234/ui');
    expect(uiUrl(1234, 'a b/c')).toBe('http://127.0.0.1:1234/ui?token=a%20b%2Fc');
  });

  it('compares only major versions', () => {
    expect(isCompatibleVersion('0.1.0', '0.9.3')).toBe(true);
    expect(isCompatibleVersion('1.0.0', '0.1.0')).toBe(false);
  });

  it('keeps the error shape stable', () => {
    expect(apiError(ERROR_CODES.UNAUTHORIZED, 'x')).toEqual({
      error: { code: 'unauthorized', message: 'x' },
    });
  });
});
