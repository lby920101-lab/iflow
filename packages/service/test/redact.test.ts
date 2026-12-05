import { describe, expect, it } from 'vitest';
import { redactText, redactUrl } from '../src/http/redact.js';

describe('log redaction (P1 placeholder)', () => {
  it('masks sensitive query parameters', () => {
    expect(redactUrl('/ui?token=abc123&x=1')).toBe('/ui?token=***&x=1');
    expect(redactUrl('/ui?x=1&token=abc')).toBe('/ui?x=1&token=***');
    expect(redactUrl('/v1/projects?password=p&key=k')).toBe('/v1/projects?password=***&key=***');
  });

  it('keeps non-sensitive URLs untouched', () => {
    expect(redactUrl('/v1/projects?includeArchived=1')).toBe('/v1/projects?includeArchived=1');
  });

  it('masks sensitive JSON fields in text', () => {
    expect(redactText('{"token":"abc","name":"x"}')).toBe('{"token":"***","name":"x"}');
  });
});
