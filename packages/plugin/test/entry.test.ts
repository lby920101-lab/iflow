import { describe, expect, it, vi } from 'vitest';
import { apply, entryText, inject, name } from '../src/index.js';
import type { HostCommandDefinition, HostContext, HostLogger, HostToolDefinition } from '../src/host.js';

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
    debug: (format, ...params) => void logs.push(String(format) + JSON.stringify(params)),
    info: (format, ...params) => void logs.push(`${String(format)} ${params.join(' ')}`),
    warn: () => undefined,
    error: () => undefined,
  };
  const loggerService = Object.assign((_name?: string) => logger, logger) as unknown as HostContext['logger'];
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
    effect: (callback) => {
      const dispose = callback();
      if (typeof dispose === 'function') disposers.push(dispose);
      return () => undefined;
    },
  };
  return { ctx, logs, commands, tools, disposers };
}

/** 默认静音启动横幅，避免测试输出噪声。 */
function applyQuiet(host: FakeHost, config: Record<string, boolean> = {}): void {
  apply(host.ctx, { logEntryTrigger: true, printStartupBanner: false, ...config });
}

describe('iflow plugin entry', () => {
  it('declares the cordis identity and injected services', () => {
    expect(name).toBe('iflow');
    expect([...inject]).toEqual(['commands', 'tools']);
  });

  it('registers one GUI entry command and one verification tool', () => {
    const host = fakeHost();
    applyQuiet(host);
    expect(host.commands.map((command) => command.name)).toEqual(['iflow']);
    expect(host.tools.map((tool) => tool.name)).toEqual(['iflow_ping']);
  });

  it('logs a recognizable line when the entry is triggered', () => {
    const host = fakeHost();
    applyQuiet(host);
    const command = host.commands[0];
    expect(command).toBeDefined();
    const result = command?.handler({ rawInput: '' });
    expect(result).toEqual({ kind: 'success', text: entryText() });
    expect(host.logs.some((line) => line.includes('[iflow] command /iflow triggered'))).toBe(true);
  });

  it('can be silenced through config', () => {
    const host = fakeHost();
    applyQuiet(host, { logEntryTrigger: false });
    host.commands[0]?.handler({ rawInput: '' });
    expect(host.logs.some((line) => line.includes('command /iflow triggered'))).toBe(false);
  });

  it('prints a startup banner on stderr by default (P0 observability)', () => {
    const host = fakeHost();
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    apply(host.ctx);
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

  it('builds a registry-shaped tool definition with a renderable output', async () => {
    const host = fakeHost();
    applyQuiet(host);
    const tool = host.tools[0];
    expect(tool?.output.schema).toMatchObject({ type: 'object', required: ['ok', 'version', 'pid'] });
    const value = await tool?.execute({}, {});
    expect(value).toMatchObject({ ok: true, version: expect.any(String), pid: process.pid });
    expect(tool?.output.render({}, value)).toEqual([{ type: 'text', text: JSON.stringify(value) }]);
  });

  it('never touches the network or filesystem on load', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const host = fakeHost();
    applyQuiet(host);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
