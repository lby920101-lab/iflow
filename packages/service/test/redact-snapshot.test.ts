import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Account, Project, Worker } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { redactText, redactUrl, redactValue } from '../src/http/redact.js';
import { startService, type StartedService } from '../src/server.js';

const running: StartedService[] = [];
const homes: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('redact layer (T4.7)', () => {
  it('redacts URL query, JSON fields, bearer tokens and JWTs', () => {
    expect(redactUrl('/v1/x?token=abc123&password=pw&x=1')).toBe('/v1/x?token=***&password=***&x=1');
    expect(redactText('{"password":"secret","note":"ok"}')).toBe('{"password":"***","note":"ok"}');
    expect(redactText('Authorization: Bearer abcdefghijklmnop')).not.toContain('abcdefghijklmnop');
    expect(redactText('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')).toBe(
      'jwt ***',
    );
  });

  it('deep-redacts structured log values by key and keeps errors useful', () => {
    const redacted = redactValue({
      msg: 'x',
      password: 'p',
      nested: { apiKey: 'k', note: 'n' },
      error: 'connect failed ?secret=abc',
      list: ['keep', 'token=abc'],
    }) as Record<string, unknown>;
    expect(redacted.password).toBe('***');
    expect((redacted.nested as Record<string, unknown>).apiKey).toBe('***');
    expect((redacted.nested as Record<string, unknown>).note).toBe('n');
    expect(redacted.error).toBe('connect failed ?secret=***');
    expect(redacted.list).toEqual(['keep', 'token=***']);
  });

  it('leaves zero plaintext in logs, events, API snapshots and exports', async () => {
    const password = 'T47-GREP-UNIQUE-P@ssw0rd-1b7c';
    const logs: string[] = [];
    const logger = createLogger({ write: (line) => logs.push(line) });
    const home = tempDir('iflow-redact-');
    const dshHome = tempDir('iflow-redact-dsh-');
    const service = await startService({
      home,
      dshHome,
      token: 'test-token',
      printReady: false,
      logger,
      tick: { intervalMs: 60_000 },
    });
    running.push(service);
    const api = (pathname: string, init: RequestInit = {}): Promise<Response> =>
      fetch(`http://127.0.0.1:${service.port}${pathname}`, {
        ...init,
        headers: { authorization: `Bearer ${service.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });

    const snapshots: string[] = [];
    const snapshot = async (response: Response): Promise<unknown> => {
      const text = await response.text();
      snapshots.push(text);
      return JSON.parse(text) as unknown;
    };
    const project = (await snapshot(
      await api('/v1/projects', {
        method: 'POST',
        body: JSON.stringify({ slug: 'demo', name: 'demo' }),
      }),
    )) as Project;

    const worker = (await snapshot(
      await api('/v1/projects/demo/workers', {
        method: 'POST',
        body: JSON.stringify({ name: 'W' }),
      }),
    )) as Worker;

    const account = (await snapshot(
      await api('/v1/projects/demo/accounts', {
        method: 'POST',
        body: JSON.stringify({ name: 'grep', password, note: '身份' }),
      }),
    )) as Account;
    expect(account.hasPassword).toBe(true);

    await snapshot(
      await api(`/v1/projects/demo/accounts/${account.id}/bind`, {
        method: 'POST',
        body: JSON.stringify({ workerId: worker.id }),
      }),
    );
    await snapshot(await api('/v1/projects/demo/accounts'));
    await snapshot(await api(`/v1/projects/demo/accounts/${account.id}`));
    await snapshot(await api('/v1/projects/demo/workers'));
    await snapshot(
      await api(`/v1/projects/demo/accounts/${account.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ note: '改备注' }),
      }),
    );

    // 事件流（导出快照）
    const events = await api('/v1/projects/demo/events?since=0&once=1');
    const eventsText = await events.text();
    snapshots.push(eventsText);

    // 会话导出（T2.5 NDJSON）：造一条普通会话日志，导出内容不应含密码。
    const sessionId = 'sess-export';
    const logDir = path.join(dshHome, 'sessions', '--tmp--', sessionId);
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      path.join(logDir, 'session.v1.jsonl'),
      `${JSON.stringify({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'hello' }] } })}\n`,
    );
    expect(
      (
        await api('/v1/projects/demo/workers/' + worker.id + '/sessions', {
          method: 'POST',
          body: JSON.stringify({ sessionId, cwd: logDir, logRef: logDir }),
        })
      ).status,
    ).toBe(201);
    const exported = await api(`/v1/projects/demo/workers/${worker.id}/sessions/${sessionId}/export`);
    snapshots.push(await exported.text());

    // 故意让日志层记录一次密码字段，验证统一出口脱敏确实生效。
    logger.info('redact self-check', { password, nested: { token: password } });

    const artifacts = [...logs, ...snapshots].join('\n');
    expect(artifacts).not.toContain(password);
    expect(logs.join('\n')).toContain('"password":"***"');
    expect(logs.join('\n')).toContain('"token":"***"');
    // 账户事件里也不能出现密码正文。
    expect(eventsText).toContain('account/created');
    expect(eventsText).not.toContain(password);
    expect(project.slug).toBe('demo');
  });
});
