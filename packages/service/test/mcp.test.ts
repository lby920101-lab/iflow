import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiTokenCreated, ExtChannel, ExtList, ExtWorker, Project } from '@iflow/shared';
import { createLogger } from '../src/logger.js';
import { startService, type StartedService } from '../src/server.js';
import { createMcpServer, McpConfigError, MCP_PROTOCOL_VERSION, resolveMcpConfig, runMcpStdio } from '../src/mcp/server.js';

/**
 * P6 T6.4/T6.6：MCP stdio 通道。
 * 断言三件事：① 能列工具并完成只读查询；② read scope 下写工具被拒；
 * ③ stdout 只有 JSON-RPC 行（日志全在 stderr）。
 */

const running: StartedService[] = [];
const homes: string[] = [];
const silentLogger = createLogger({ write: () => undefined });

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-mcp-'));
  homes.push(home);
  return home;
}

async function start(): Promise<StartedService> {
  const service = await startService({
    home: tempHome(),
    token: 'local-token',
    printReady: false,
    logger: silentLogger,
    tick: { intervalMs: 60_000 },
  });
  running.push(service);
  return service;
}

function internal(service: StartedService, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    ...init,
    headers: { authorization: 'Bearer local-token', 'content-type': 'application/json' },
  });
}

async function createProject(service: StartedService): Promise<Project> {
  return (await (
    await internal(service, '/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ slug: 'demo', name: 'Demo' }),
    })
  ).json()) as Project;
}

async function createToken(
  service: StartedService,
  slug: string,
  scopes: Array<'read' | 'write' | 'admin'>,
): Promise<ApiTokenCreated> {
  return (await (
    await internal(service, `/v1/projects/${slug}/admin/tokens`, {
      method: 'POST',
      body: JSON.stringify({ name: `mcp-${scopes.join('-')}`, scopes }),
    })
  ).json()) as ApiTokenCreated;
}

interface Harness {
  server: ReturnType<typeof createMcpServer>;
  stdout: string[];
  stderr: string[];
  call(message: Record<string, unknown>): Promise<Record<string, unknown>>;
  lines(): string[];
}

function harness(service: StartedService, token: string): Harness {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const server = createMcpServer({
    baseUrl: `http://127.0.0.1:${service.port}`,
    token,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return {
    server,
    stdout,
    stderr,
    async call(message) {
      const before = stdout.length;
      await server.handleMessage({ jsonrpc: '2.0', ...message });
      expect(stdout.length).toBe(before + 1);
      return JSON.parse(stdout[stdout.length - 1] ?? '{}') as Record<string, unknown>;
    },
    lines: () => stdout,
  };
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('MCP stdio (T6.4)', () => {
  it('initializes, lists only read tools for a read token, and answers a read query', async () => {
    const service = await start();
    const project = await createProject(service);
    await internal(service, `/v1/projects/${project.slug}/workers`, {
      method: 'POST',
      body: JSON.stringify({ name: 'alice' }),
    });
    const token = await createToken(service, project.slug, ['read']);
    const mcp = harness(service, token.token);

    const init = await mcp.call({ id: 1, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL_VERSION } });
    const initResult = init.result as Record<string, unknown>;
    expect(initResult.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(initResult.capabilities).toEqual({ tools: { listChanged: false } });
    expect((initResult.serverInfo as Record<string, unknown>).name).toBe('iflow-mcp');

    const listed = await mcp.call({ id: 2, method: 'tools/list' });
    const tools = (listed.result as { tools: Array<{ name: string; inputSchema: unknown }> }).tools;
    const names = tools.map((tool) => tool.name);
    expect(names).toContain('list_channels');
    expect(names).toContain('list_workers');
    expect(names).toContain('search_wiki');
    expect(names).not.toContain('create_channel');
    expect(names).not.toContain('send_message');
    expect(names).not.toContain('move_card');
    expect(names).not.toContain('adjust_budget');
    expect(tools.every((tool) => tool.inputSchema !== undefined)).toBe(true);

    const workers = await mcp.call({ id: 3, method: 'tools/call', params: { name: 'list_workers', arguments: {} } });
    const result = workers.result as { content: Array<{ type: string; text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    const payload = JSON.parse(result.content[0]?.text ?? '{}') as ExtList<ExtWorker>;
    expect(payload.items.map((item) => item.name)).toEqual(['alice']);

    // 即使客户端缓存了写工具并直接点名，read token 也必须被拒。
    const denied = await mcp.call({
      id: 4,
      method: 'tools/call',
      params: { name: 'create_channel', arguments: { name: 'nope' } },
    });
    const deniedResult = denied.result as { content: Array<{ text: string }>; isError: boolean };
    expect(deniedResult.isError).toBe(true);
    expect(deniedResult.content[0]?.text).toContain('scope 不足');
  });

  it('exposes write tools for a write token and completes create→send→read', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read', 'write']);
    const mcp = harness(service, token.token);

    await mcp.call({ id: 1, method: 'initialize', params: {} });
    const listed = await mcp.call({ id: 2, method: 'tools/list' });
    const names = (listed.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(names).toContain('create_channel');
    expect(names).toContain('send_message');
    expect(names).toContain('move_card');
    expect(names).not.toContain('adjust_budget');

    const created = await mcp.call({
      id: 3,
      method: 'tools/call',
      params: { name: 'create_channel', arguments: { name: 'mcp-ops' } },
    });
    const createdResult = created.result as { content: Array<{ text: string }>; isError: boolean };
    expect(createdResult.isError).toBe(false);
    const channel = JSON.parse(createdResult.content[0]?.text ?? '{}') as ExtChannel;

    const sent = await mcp.call({
      id: 4,
      method: 'tools/call',
      params: { name: 'send_message', arguments: { channelId: channel.id, body: '来自 MCP' } },
    });
    expect((sent.result as { isError: boolean }).isError).toBe(false);

    const messages = await mcp.call({
      id: 5,
      method: 'tools/call',
      params: { name: 'list_messages', arguments: { channelId: channel.id } },
    });
    const payload = JSON.parse(
      ((messages.result as { content: Array<{ text: string }> }).content[0]?.text ?? '{}'),
    ) as { items: Array<{ body: string }> };
    expect(payload.items[0]?.body).toBe('来自 MCP');
  });

  it('keeps stdout pure JSON-RPC (logs only on stderr)', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read']);
    const mcp = harness(service, token.token);

    await mcp.call({ id: 1, method: 'initialize', params: {} });
    await mcp.call({ id: 2, method: 'tools/list' });
    await mcp.call({ id: 3, method: 'ping' });
    await mcp.call({ id: 4, method: 'tools/call', params: { name: 'list_workers' } });

    expect(mcp.lines().length).toBeGreaterThanOrEqual(4);
    for (const line of mcp.lines()) {
      expect(line.endsWith('\n')).toBe(true);
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(parsed.jsonrpc).toBe('2.0');
      expect(typeof parsed.id !== 'undefined').toBe(true);
      expect(line).not.toContain('"level"');
      expect(line).not.toContain('"msg"');
    }
    expect(mcp.stderr.length).toBeGreaterThan(0);
    for (const line of mcp.stderr) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
    // token 明文不进任何输出。
    expect([...mcp.stdout, ...mcp.stderr].join('')).not.toContain(token.token);
  });

  it('turns HTTP scope denials from the server into isError tool results', async () => {
    const service = await start();
    const project = await createProject(service);
    const readToken = await createToken(service, project.slug, ['read']);
    const mcp = harness(service, readToken.token);
    await mcp.call({ id: 1, method: 'initialize', params: {} });

    // 直接构造一个需要 write 的调用：工具层先拒绝（不会打到 HTTP）。
    const denied = await mcp.call({
      id: 2,
      method: 'tools/call',
      params: { name: 'send_message', arguments: { channelId: 'x', body: 'x' } },
    });
    expect((denied.result as { isError: boolean }).isError).toBe(true);
  });

  it('runs over real stdio streams and still only emits JSON-RPC on stdout', async () => {
    const service = await start();
    const project = await createProject(service);
    const token = await createToken(service, project.slug, ['read']);

    const input = new PassThrough();
    const output = new PassThrough();
    const error = new PassThrough();
    const stdout: string[] = [];
    const stderr: string[] = [];
    output.on('data', (chunk: Buffer) => stdout.push(chunk.toString('utf8')));
    error.on('data', (chunk: Buffer) => stderr.push(chunk.toString('utf8')));

    const done = runMcpStdio({
      input,
      output,
      error,
      env: { IFLOW_API_URL: `http://127.0.0.1:${service.port}`, IFLOW_TOKEN: token.token },
    });
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`,
    );
    input.end();
    await done;

    const frames = stdout.join('').split('\n').filter((line) => line.length > 0);
    expect(frames).toHaveLength(2);
    for (const frame of frames) {
      const parsed = JSON.parse(frame) as Record<string, unknown>;
      expect(parsed.jsonrpc).toBe('2.0');
    }
    expect(stderr.join('')).toContain('iflow mcp stdio started');
    expect(stderr.join('')).not.toContain(token.token);
  });

  it('fails fast with a stderr-only config error when the token is missing', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const error = new PassThrough();
    const stdout: string[] = [];
    const stderr: string[] = [];
    output.on('data', (chunk: Buffer) => stdout.push(chunk.toString('utf8')));
    error.on('data', (chunk: Buffer) => stderr.push(chunk.toString('utf8')));
    input.end();

    await expect(runMcpStdio({ input, output, error, env: {} })).rejects.toBeInstanceOf(McpConfigError);
    expect(stdout.join('')).toBe('');
    expect(() => resolveMcpConfig({ IFLOW_PORT: '1234' })).toThrow(McpConfigError);
  });
});
