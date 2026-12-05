/**
 * T8.1：每次服务就绪都重建 client / 三个同步端口 / runner。
 *
 * 用假 supervisor 的就绪回调模拟「服务重启两次」：同一个 binding 连续 attach 两个
 * 不同 runtime，断言旧 runner 先停、client 与 runner 都被替换；同一 runtime 重复
 * 通知不重复重建。
 */
import { describe, expect, it, vi } from 'vitest';
import type { RuntimeFile } from '@iflow/shared';
import type { DispatchRunner } from '../src/dispatch/runner.js';
import type { HostLogger } from '../src/host.js';
import { ServiceBinding } from '../src/service/binding.js';
import type { ServiceClient } from '../src/service/client.js';
import type { WorkerSessionManager } from '../src/session/manager.js';

const silentLogger: HostLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function runtime(port: number, token: string): RuntimeFile {
  return {
    schemaVersion: 3,
    protocolVersion: 1,
    port,
    token,
    pid: port * 2,
    version: '0.1.0',
    startedAt: '2026-12-05T00:00:00.000Z',
    home: 'C:/tmp/iflow-test',
  };
}

interface FakeRunner {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function makeBinding(options: { dispatch?: { enabled?: boolean } } = {}) {
  const clients: ServiceClient[] = [];
  const runners: FakeRunner[] = [];
  const order: string[] = [];
  const createClient = vi.fn((value: RuntimeFile): ServiceClient => {
    order.push(`client:${value.port}`);
    const client = {
      baseUrl: `http://127.0.0.1:${value.port}`,
      runtime: value,
      request: async () => undefined,
      health: async () => undefined,
    } as unknown as ServiceClient;
    clients.push(client);
    return client;
  });
  const createRunner = vi.fn(() => {
    order.push('runner');
    const runner: FakeRunner = {
      start: vi.fn(() => order.push('start')),
      stop: vi.fn(async () => {
        order.push('stop');
      }),
    };
    runners.push(runner);
    return runner as unknown as DispatchRunner;
  });
  const binding = new ServiceBinding({
    logger: silentLogger,
    sessions: {} as unknown as WorkerSessionManager,
    createClient,
    createRunner,
    ...(options.dispatch === undefined ? {} : { dispatch: options.dispatch }),
  });
  return { binding, clients, runners, order, createClient, createRunner };
}

describe('service binding（T8.1 生命周期重建）', () => {
  it('两次就绪 → client 与 runner 都被替换，旧 runner 先停', async () => {
    const { binding, clients, runners, order } = makeBinding();
    const first = runtime(5100, 'tok-a');
    const second = runtime(5200, 'tok-b');

    await binding.attach(first);
    const firstClient = binding.client;
    const firstRunner = binding.runner;
    expect(firstClient?.runtime.token).toBe('tok-a');
    expect(firstRunner).toBeDefined();
    expect(runners[0]?.start).toHaveBeenCalledTimes(1);

    await binding.attach(second);

    expect(binding.client).not.toBe(firstClient);
    expect(binding.client?.runtime.token).toBe('tok-b');
    expect(binding.runner).not.toBe(firstRunner);
    expect(clients).toHaveLength(2);
    expect(runners).toHaveLength(2);
    expect(runners[0]?.stop).toHaveBeenCalledTimes(1);
    // 顺序：旧 runner 先停，再建新 client，最后起新 runner。
    expect(order).toEqual(['client:5100', 'runner', 'start', 'stop', 'client:5200', 'runner', 'start']);
  });

  it('同一 runtime 重复通知不重复重建（幂等）', async () => {
    const { binding, clients } = makeBinding();
    const value = runtime(5100, 'tok-a');
    await binding.attach(value);
    const client = binding.client;
    await binding.attach(value);
    expect(binding.client).toBe(client);
    expect(clients).toHaveLength(1);
  });

  it('三个同步端口随 client 一起重建', async () => {
    const { binding } = makeBinding();
    await binding.attach(runtime(5100, 'tok-a'));
    const syncs = [binding.statusSync, binding.sessionSync, binding.usageSync];
    expect(syncs.every((sync) => sync !== undefined)).toBe(true);
    await binding.attach(runtime(5200, 'tok-b'));
    expect(binding.statusSync).not.toBe(syncs[0]);
    expect(binding.sessionSync).not.toBe(syncs[1]);
    expect(binding.usageSync).not.toBe(syncs[2]);
  });

  it('dispatch.enabled=false 时只建 client，不建 runner', async () => {
    const { binding, createRunner } = makeBinding({ dispatch: { enabled: false } });
    await binding.attach(runtime(5100, 'tok-a'));
    expect(binding.client).toBeDefined();
    expect(binding.runner).toBeUndefined();
    expect(createRunner).not.toHaveBeenCalled();
  });

  it('ensure 在首次就绪后返回 client；dispose 停掉 runner', async () => {
    const { binding, runners } = makeBinding();
    const value = runtime(5100, 'tok-a');
    expect(await binding.ensure(value)).toBe(binding.client);
    expect(binding.client).toBeDefined();
    await binding.dispose();
    expect(runners[0]?.stop).toHaveBeenCalled();
  });
});
