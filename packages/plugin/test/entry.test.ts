import { describe, expect, it, vi } from 'vitest';
import { apply, inject, name, statusText } from '../src/index.js';
import type { HostAgentsService, HostCommandDefinition, HostContext, HostLogger, HostToolDefinition } from '../src/host.js';
import type { ServiceStatus } from '../src/service/supervisor.js';

interface FakeHost {
  ctx: HostContext;
  logs: string[];
  commands: HostCommandDefinition[];
  tools: HostToolDefinition[];
  disposers: Array<() => void>;
}

function fakeHost(): FakeHost {
  const logs: string[] = [];
  const commands: HostCommandDefinition[] = [];
  const tools: HostToolDefinition[] = [];
  const disposers: Array<() => void> = [];
  const logger: HostLogger = {
    debug: (format) => void logs.push(String(format)),
    info: (format) => void logs.push(String(format)),
    warn: () => undefined,
    error: () => undefined,
  };
  const loggerService = Object.assign((_name?: string) => logger, logger) as unknown as HostContext['logger'];
  const agents: HostAgentsService = {
    create: async () => {
      throw new Error('fake host: agents.create is not used by the P1 entry tests');
    },
    resume: async () => {
      throw new Error('fake host: agents.resume is not used by the P1 entry tests');
    },
  };
  const ctx: HostContext = {
    logger: loggerService,
    commands: {
      register: (definition) => {
        commands.push(definition);
        return () => undefined;
      },
    },
    tools: {
      register: (definition) => {
        tools.push(definition);
        return () => undefined;
      },
    },
    agents,
    effect: (callback) => {
      const dispose = callback();
      if (typeof dispose === 'function') disposers.push(dispose);
      return () => undefined;
    },
  };
  return { ctx, logs, commands, tools, disposers };
}

/** 默认关掉服务管理（避免单测拉起真实进程）。 */
function applyQuiet(host: FakeHost, config: Record<string, unknown> = {}): void {
  apply(host.ctx, {
    logEntryTrigger: true,
    printStartupBanner: false,
    service: { enabled: false },
    ...config,
  });
}

describe('iflow plugin entry (P1)', () => {
  it('declares its cordis identity and injected services', () => {
    expect(name).toBe('iflow');
    expect([...inject]).toEqual(['commands', 'agents', 'tools']);
  });

  it('registers exactly one GUI entry command', () => {
    const host = fakeHost();
    applyQuiet(host);
    expect(host.commands.map((command) => command.name)).toEqual(['iflow']);
  });

  it('registers the worker_wait tool (T2.13)', () => {
    const host = fakeHost();
    applyQuiet(host);
    expect(host.tools.map((tool) => tool.name)).toContain('worker_wait');
  });

  it('reports a disabled service through /iflow', async () => {
    const host = fakeHost();
    applyQuiet(host);
    const result = await host.commands[0]?.handler({ rawInput: '' });
    expect(result?.kind).toBe('success');
    expect(result?.text).toContain('服务管理未启用');
  });

  it('logs a recognizable line when the entry is triggered', async () => {
    const host = fakeHost();
    applyQuiet(host);
    await host.commands[0]?.handler({ rawInput: '' });
    expect(host.logs.some((line) => line.includes('[iflow] command /iflow triggered'))).toBe(true);
  });

  it('can be silenced through config', async () => {
    const host = fakeHost();
    applyQuiet(host, { logEntryTrigger: false });
    await host.commands[0]?.handler({ rawInput: '' });
    expect(host.logs.some((line) => line.includes('command /iflow triggered'))).toBe(false);
  });

  it('prints a startup banner on stderr by default', () => {
    const host = fakeHost();
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    apply(host.ctx, { service: { enabled: false } });
    const printed = write.mock.calls.map((call) => String(call[0])).join('');
    write.mockRestore();
    expect(printed).toContain('[iflow] plugin loaded name=iflow');
    expect(printed).toContain('command:iflow');
  });

  it('logs activation and disposal through ctx.effect', () => {
    const host = fakeHost();
    applyQuiet(host);
    expect(host.logs.some((line) => line.includes('[iflow] plugin activated'))).toBe(true);
    for (const dispose of host.disposers) dispose();
    expect(host.logs.some((line) => line.includes('[iflow] plugin disposed'))).toBe(true);
  });

  it('formats running and failed status text', () => {
    const running: ServiceStatus = {
      state: 'running',
      port: 5000,
      pid: 42,
      version: '0.1.0',
      attempts: 0,
      url: 'http://127.0.0.1:5000/ui?token=abc',
    };
    const text = statusText(running, true);
    expect(text).toContain('服务状态：running');
    expect(text).toContain('http://127.0.0.1:5000/ui?token=abc');

    const failed: ServiceStatus = { state: 'failed', attempts: 10, lastError: 'boom' };
    const failedText = statusText(failed, true);
    expect(failedText).toContain('failed');
    expect(failedText).toContain('连续失败：10 次');

    expect(statusText(undefined, false)).toContain('未启用');
  });
});
