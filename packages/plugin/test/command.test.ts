/**
 * `/iflow` 命令（T8.2/T8.3）：子命令解析、`.stopped` 语义、init 幂等。
 *
 * init 用真服务（不 mock REST），覆盖「建项目 + dev 工人 + general 频道」与重复执行不重复建；
 * import 回退用两个独立 IFLOW_HOME 模拟「目录里已有 .iflow 数据但当前控制面没登记」。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Channel, ChannelMember, Project, Worker } from '@iflow/shared';
import { createIflowCommand, parseCommandLine, tokenizeCommandLine } from '../src/command.js';
import type { CommandRuntime } from '../src/command.js';
import type { ServiceBinding } from '../src/service/binding.js';
import { createServiceClient, type ServiceClient } from '../src/service/client.js';
import type { ServiceSupervisor, ServiceStatus } from '../src/service/supervisor.js';
import { clearStopped, isStoppedByUser, markStopped, readStoppedMarker } from '../src/service/stopped.js';
import { createLogger } from '../../service/src/logger.js';
import { startService, type StartedService } from '../../service/src/server.js';

const silentLogger = createLogger({ write: () => undefined });
const hostLogger = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const homes: string[] = [];
const running: StartedService[] = [];

function tempHome(prefix = 'iflow-p8-command-'): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  homes.push(home);
  return home;
}

async function start(): Promise<StartedService> {
  const service = await startService({ home: tempHome('iflow-p8-service-'), token: 'p8-token', printReady: false, logger: silentLogger });
  running.push(service);
  return service;
}

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

interface FakeSupervisor {
  supervisor: ServiceSupervisor;
  calls: { start: number; stop: number; restart: number };
  state: { value: ServiceStatus };
}

function fakeSupervisor(initial?: ServiceStatus, runtimeFile?: StartedService['runtime']): FakeSupervisor {
  const calls = { start: 0, stop: 0, restart: 0 };
  const state = { value: initial ?? ({ state: 'stopped', attempts: 0 } as ServiceStatus) };
  const supervisor = {
    status: () => state.value,
    start: async () => {
      calls.start += 1;
      state.value = { ...state.value, state: 'running' };
    },
    stop: async () => {
      calls.stop += 1;
      state.value = { state: 'stopped', attempts: 0 };
    },
    restart: async () => {
      calls.restart += 1;
      state.value = { ...state.value, state: 'running' };
    },
    runtimeFile: () => runtimeFile,
  } as unknown as ServiceSupervisor;
  return { supervisor, calls, state };
}

function fakeBinding(client?: ServiceClient): ServiceBinding {
  return {
    client,
    ensure: async () => client,
  } as unknown as ServiceBinding;
}

function makeCommand(home: string, supervisor: ServiceSupervisor, binding: ServiceBinding) {
  const runtime: CommandRuntime = {
    supervisor,
    binding,
    home,
    managed: true,
    status: () => supervisor.status(),
  };
  return createIflowCommand({ logger: hostLogger, logEntryTrigger: false, runtime });
}

describe('/iflow 命令解析（T8.2）', () => {
  it('识别子命令与引号参数', () => {
    expect(parseCommandLine('')).toEqual({ help: false, args: [] });
    expect(parseCommandLine('  status  ')).toMatchObject({ subcommand: 'status', args: [] });
    expect(parseCommandLine('INIT iflow D:\\repo')).toMatchObject({ subcommand: 'init', args: ['iflow', 'D:\\repo'] });
    expect(tokenizeCommandLine('init demo "D:\\my repo\\iflow"')).toEqual(['init', 'demo', 'D:\\my repo\\iflow']);
  });

  it('未知子命令与 help 有明确结果', () => {
    expect(parseCommandLine('bogus x')).toMatchObject({ unknown: 'bogus', args: ['x'] });
    expect(parseCommandLine('help')).toMatchObject({ help: true });
    expect(parseCommandLine('--help')).toMatchObject({ help: true });
  });
});

describe('/iflow stop/start/restart 与 .stopped 标记（T8.2）', () => {
  it('stop 写标记并停服务；文案说明重启宿主也不会自动拉起', async () => {
    const home = tempHome();
    const { supervisor, calls } = fakeSupervisor({ state: 'running', port: 55982, attempts: 0 });
    const result = await makeCommand(home, supervisor, fakeBinding()).handler({ rawInput: 'stop' });
    expect(result.kind).toBe('success');
    expect(calls.stop).toBe(1);
    expect(isStoppedByUser(home)).toBe(true);
    expect(result.text).toContain('不会自动拉起');
    expect(readStoppedMarker(home)?.by).toBe('user');
  });

  it('存在标记时裸 /iflow 不自动启动，只提示恢复方式', async () => {
    const home = tempHome();
    markStopped(home);
    const { supervisor, calls } = fakeSupervisor({ state: 'stopped', attempts: 0 });
    const result = await makeCommand(home, supervisor, fakeBinding()).handler({ rawInput: '' });
    expect(calls.start).toBe(0);
    expect(result.text).toContain('用户停止');
    expect(result.text).toContain('/iflow start');
  });

  it('无标记时裸 /iflow 自动启动服务', async () => {
    const home = tempHome();
    const { supervisor, calls } = fakeSupervisor({ state: 'stopped', attempts: 0 });
    await makeCommand(home, supervisor, fakeBinding()).handler({ rawInput: '' });
    expect(calls.start).toBe(1);
  });

  it('start 清标记并启动', async () => {
    const home = tempHome();
    markStopped(home);
    const { supervisor, calls } = fakeSupervisor({ state: 'stopped', attempts: 0 });
    const result = await makeCommand(home, supervisor, fakeBinding({} as ServiceClient)).handler({ rawInput: 'start' });
    expect(calls.start).toBe(1);
    expect(isStoppedByUser(home)).toBe(false);
    expect(result.text).toContain('client 已重建');
  });

  it('restart 直接 restart() 并清标记', async () => {
    const home = tempHome();
    markStopped(home);
    const { supervisor, calls } = fakeSupervisor({ state: 'running', port: 5000, attempts: 0 });
    const result = await makeCommand(home, supervisor, fakeBinding({} as ServiceClient)).handler({ rawInput: 'restart' });
    expect(calls.restart).toBe(1);
    expect(calls.stop).toBe(0);
    expect(isStoppedByUser(home)).toBe(false);
    expect(result.text).toContain('已重建');
  });

  it('未托管服务时 status 给出提示，写操作给出错误', async () => {
    const command = createIflowCommand({
      logger: hostLogger,
      logEntryTrigger: false,
      runtime: { managed: false, status: () => undefined },
    });
    const status = await command.handler({ rawInput: 'status' });
    expect(status.kind).toBe('success');
    expect(status.text).toContain('未启用');
    const stopped = await command.handler({ rawInput: 'stop' });
    expect(stopped.kind).toBe('error');
    expect(stopped.text).toContain('未启用');
  });
});

describe('.stopped 标记文件（T8.2）', () => {
  it('写/读/清幂等', () => {
    const home = tempHome();
    expect(isStoppedByUser(home)).toBe(false);
    markStopped(home, { at: '2026-12-05T00:00:00.000Z', pid: 42 });
    expect(isStoppedByUser(home)).toBe(true);
    expect(readStoppedMarker(home)).toMatchObject({ stoppedAt: '2026-12-05T00:00:00.000Z', pid: 42, by: 'user' });
    clearStopped(home);
    expect(isStoppedByUser(home)).toBe(false);
    clearStopped(home);
  });
});

async function api(service: StartedService, pathname: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${service.port}${pathname}`, {
    headers: { authorization: `Bearer ${service.token}` },
  });
}

async function projectCounts(service: StartedService, slug: string): Promise<{ workers: Worker[]; channels: Channel[]; members: ChannelMember[] }> {
  const workers = (await (await api(service, `/v1/projects/${slug}/workers`)).json()) as { items: Worker[] };
  const channels = (await (await api(service, `/v1/projects/${slug}/channels?includeArchived=1`)).json()) as { items: Channel[] };
  const general = channels.items.find((item) => item.name === 'general');
  const members = general
    ? ((await (await api(service, `/v1/projects/${slug}/channels/${general.id}/members`)).json()) as { items: ChannelMember[] })
    : { items: [] };
  return { workers: workers.items, channels: channels.items, members: members.items };
}

describe('/iflow init（T8.3）', () => {
  it('建出项目 + dev 工人 + general 频道；重复执行不重复建', async () => {
    const service = await start();
    const client = createServiceClient({ runtime: service.runtime });
    const { supervisor } = fakeSupervisor({ state: 'running', port: service.port, attempts: 0 }, service.runtime);
    const home = tempHome();
    const command = makeCommand(home, supervisor, fakeBinding(client));
    const repo = path.join(tempHome(), 'repo');

    const first = await command.handler({ rawInput: `init demo "${repo}"` });
    expect(first.kind).toBe('success');
    expect(first.text).toContain('iflow init 完成');
    expect(first.text).toContain('新建');

    const project = (await (await api(service, '/v1/projects/demo')).json()) as Project;
    expect(project.rootPath).toBe(repo);
    const created = await projectCounts(service, 'demo');
    expect(created.workers).toHaveLength(1);
    expect(created.workers[0]).toMatchObject({ name: 'dev', workspacePath: repo });
    expect(created.channels.map((item) => item.name)).toEqual(['general']);
    expect(created.members.map((item) => item.workerId)).toEqual([created.workers[0]?.id]);

    const second = await command.handler({ rawInput: `init demo "${repo}"` });
    expect(second.kind).toBe('success');
    expect(second.text).toContain('复用');
    expect(second.text).toContain('已存在');

    const after = await projectCounts(service, 'demo');
    expect(after.workers).toHaveLength(1);
    expect(after.workers[0]?.id).toBe(created.workers[0]?.id);
    expect(after.channels).toHaveLength(1);
    expect(after.channels[0]?.id).toBe(created.channels[0]?.id);
    expect(after.members).toHaveLength(1);
    expect(second.text).toContain('工作台');
  });

  it('目录里已有 .iflow 数据但控制面没登记时，走 import 认领而不是重建', async () => {
    const first = await start();
    const firstClient = createServiceClient({ runtime: first.runtime });
    const repo = path.join(tempHome(), 'existing-repo');
    await firstClient.request('/v1/projects', { method: 'POST', body: { slug: 'existing', name: 'existing', rootPath: repo } });
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, '.iflow', 'project.json'), 'utf8')) as { id: string };

    // 换一个干净的 IFLOW_HOME：目录还在，但控制面没有这条登记。
    const second = await start();
    const { supervisor } = fakeSupervisor({ state: 'running', port: second.port, attempts: 0 }, second.runtime);
    const command = makeCommand(tempHome(), supervisor, fakeBinding(createServiceClient({ runtime: second.runtime })));
    const result = await command.handler({ rawInput: `init existing "${repo}"` });
    expect(result.kind).toBe('success');
    expect(result.text).toContain('导入已有数据');
    const project = (await (await api(second, '/v1/projects/existing')).json()) as Project;
    expect(project.id).toBe(manifest.id);
  });

  it('slug 非法 / 参数过多 / 服务被用户停止时给出可操作错误', async () => {
    const home = tempHome();
    const { supervisor } = fakeSupervisor({ state: 'running', port: 5000, attempts: 0 });
    const command = makeCommand(home, supervisor, fakeBinding());
    expect((await command.handler({ rawInput: 'init Bad_Slug' })).text).toContain('slug 不合法');
    expect((await command.handler({ rawInput: 'init a b c' })).text).toContain('参数过多');
    markStopped(home);
    const stopped = await command.handler({ rawInput: 'init demo' });
    expect(stopped.kind).toBe('error');
    expect(stopped.text).toContain('先执行 /iflow start');
  });
});
