import { describe, expect, it, vi } from 'vitest';
import type { RuntimeFile } from '@iflow/shared';
import { createServiceClient, ServiceClientError } from '../src/service/client.js';

function runtime(overrides: Partial<RuntimeFile> = {}): RuntimeFile {
  return {
    schemaVersion: 1,
    protocolVersion: 1,
    port: 5000,
    token: 'tok',
    pid: 1,
    version: '0.1.0',
    startedAt: '2026-12-05T00:00:00.000Z',
    home: 'C:/tmp',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('service client', () => {
  it('injects the bearer token and parses JSON', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ ok: true }));
    const client = createServiceClient({ runtime: runtime(), fetchImpl: fetchImpl as unknown as typeof fetch });
    const body = await client.request<{ ok: boolean }>('/v1/health');
    expect(body.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('maps error bodies to ServiceClientError', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: { code: 'not_found', message: '项目不存在: x', details: { slug: 'x' } } }, 404),
    );
    const client = createServiceClient({ runtime: runtime(), fetchImpl: fetchImpl as unknown as typeof fetch, maxRetries: 0 });
    await expect(client.request('/v1/projects/x')).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
      message: '项目不存在: x',
    });
  });

  it('retries idempotent GET on transient 503 and succeeds', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response('unavailable', { status: 503 });
      return jsonResponse({ ok: true });
    });
    const client = createServiceClient({
      runtime: runtime(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 2,
      retryBaseMs: 1,
      sleep: async () => undefined,
    });
    await expect(client.request('/v1/projects')).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it('does not retry non-idempotent POST by default', async () => {
    const fetchImpl = vi.fn(async () => new Response('unavailable', { status: 503 }));
    const client = createServiceClient({ runtime: runtime(), fetchImpl: fetchImpl as unknown as typeof fetch, maxRetries: 3, sleep: async () => undefined });
    await expect(client.request('/v1/projects', { method: 'POST', body: {} })).rejects.toBeInstanceOf(ServiceClientError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports timeouts as a typed error', async () => {
    const fetchImpl = vi.fn(
      async (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );
    const client = createServiceClient({
      runtime: runtime(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 0,
      timeoutMs: 5,
    });
    await expect(client.request('/v1/health')).rejects.toMatchObject({ code: 'timeout' });
  });

  it('refuses an incompatible service version', () => {
    expect(() => createServiceClient({ runtime: runtime({ version: '1.0.0' }) })).toThrow(ServiceClientError);
  });

  it('validates health payload version', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: true, version: '1.0.0', protocolVersion: 1, schemaVersion: 2, pid: 1, uptimeMs: 1, db: 'ok' }),
    );
    const client = createServiceClient({ runtime: runtime(), fetchImpl: fetchImpl as unknown as typeof fetch, maxRetries: 0 });
    await expect(client.health()).rejects.toMatchObject({ code: 'version_mismatch' });
  });
});
