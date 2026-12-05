import { describe, expect, it } from 'vitest';
import {
  API_TOKEN_PATTERN,
  apiTokenDisplayPrefix,
  grantsScope,
  isApiTokenFormat,
  normalizeScopes,
  parseApiToken,
  ApiTokenCreateSchema,
} from '../src/api-token.js';

describe('api token contract (P6)', () => {
  it('parses iflow_<prefix>_<secret> and rejects local/short tokens', () => {
    const token = `iflow_1a2b3c4d_${'a'.repeat(43)}`;
    expect(API_TOKEN_PATTERN.test(token)).toBe(true);
    expect(parseApiToken(token)).toEqual({ prefix: '1a2b3c4d', secret: 'a'.repeat(43) });
    expect(parseApiToken('local-token')).toBeUndefined();
    expect(parseApiToken('iflow_short_x')).toBeUndefined();
    expect(isApiTokenFormat('iflow_1a2b3c4d_short')).toBe(false);
    expect(apiTokenDisplayPrefix('1a2b3c4d')).toBe('iflow_1a2b3c4d');
  });

  it('enforces the read < write < admin hierarchy', () => {
    expect(grantsScope(['read'], 'read')).toBe(true);
    expect(grantsScope(['read'], 'write')).toBe(false);
    expect(grantsScope(['write'], 'read')).toBe(true);
    expect(grantsScope(['write'], 'admin')).toBe(false);
    expect(grantsScope(['admin'], 'write')).toBe(true);
    expect(grantsScope([], 'read')).toBe(false);
  });

  it('normalizes scopes and validates create input', () => {
    expect(normalizeScopes(['admin', 'read', 'write', 'read'])).toEqual(['read', 'write', 'admin']);
    expect(ApiTokenCreateSchema.safeParse({ name: 'bot', scopes: ['read'] }).success).toBe(true);
    expect(ApiTokenCreateSchema.safeParse({ name: '', scopes: ['read'] }).success).toBe(false);
    expect(ApiTokenCreateSchema.safeParse({ name: 'bot', scopes: [] }).success).toBe(false);
    expect(ApiTokenCreateSchema.safeParse({ name: 'bot', scopes: ['root'] }).success).toBe(false);
    expect(ApiTokenCreateSchema.safeParse({ name: 'bot', scopes: ['read'], extra: 1 }).success).toBe(false);
  });
});
