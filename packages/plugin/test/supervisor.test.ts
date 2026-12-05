import { describe, expect, it, vi } from 'vitest';
import type { RuntimeFile } from '@iflow/shared';
import type { HostLogger } from '../src/host.js';
import {
  ServiceSupervisor,
  backoffDelay,
  withTimeout,
  type SpawnedProcess,
  type SupervisorDeps,
} from '../src/service/supervisor.js';

const silentLogger: HostLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

interface FakeChild extends SpawnedProcess {
  lines: Array<(line: string) => void>;
  exits: Array<(code: number | null) => void>;
  killed: number;
}

function fakeChild(): FakeChild {
  const lines: Array<(line: string) => void> = [];
  const exits: Array<(code: number | null) => void> = [];
  const child: FakeChild = {
    lines,
    exits,
    killed: 0,
    onLine: (listener) => lines.push(listener),
    onExit: (listener) => exits.push(listener),
    kill: () => {
      child.killed += 1;
    },
  };
  return child;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function makeDeps(overrides: Partial<SupervisorDeps> = {}): {
  deps: SupervisorDeps;
  spawns: FakeChild[];
  ports: Array<number | undefined>;
  sleeps: number[];
  shutdowns: Array<{ port: number; token: string }>;
} {
  const spawns: FakeChild[] = [];
  const ports: Array<number | undefined> = [];
  const sleeps: number[] = [];
  const shutdowns: Array<{ port: number; token: string }> = [];
  const deps: SupervisorDeps = {
    home: 'C:/tmp/iflow-test',
    entry: 'C:/tmp/service.js',
    logger: silentLogger,
    readRuntime: () => undefined,
    isHealthy: async () => true,
    spawnService: (_entry, _home, port) => {
      ports.push(port);
      const child = fakeChild();
      spawns.push(child);
      return child;
    },
    requestShutdown: async (port, token) => {
      shutdowns.push({ port, token });
      return true;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
    now: () => 1_700_000_000_000,
    maxAttempts: 3,
    readyTimeoutMs: 1_000,
    shutdownTimeoutMs: 20,
    ...overrides,
  };
  return { deps, spawns, ports, sleeps, shutdowns };
}

function readyLine(port: number, token: string, pid = 1234): string {
  return `IFLOW_READY ${JSON.stringify({ port, token, pid, version: '0.1.0', protocolVersion: 1 })}`;
}

function runtimeFile(port: number, token: string): RuntimeFile {
  return {
    schemaVersion: 1,
    protocolVersion: 1,
    port,
    token,
    pid: 4321,
    version: '0.1.0',
    startedAt: '2026-12-05T00:00:00.000Z',
    home: 'C:/tmp/iflow-test',
  };
}

describe('backoff', () => {
  it('grows exponentially with jitter and caps', () => {
    expect(backoffDelay(1, 1000, 30_000, () => 0.5)).toBe(1000);
    expect(backoffDelay(2, 1000, 30_000, () => 0.5)).toBe(2000);
    expect(backoffDelay(3, 1000, 30_000, () => 0.5)).toBe(4000);
    expect(backoffDelay(10, 1000, 30_000, () => 0.5)).toBe(30_000);
    expect(backoffDelay(1, 1000, 30_000, () => 0)).toBe(800);
    expect(backoffDelay(1, 1000, 30_000, () => 1)).toBe(1200);
  });

  it('withTimeout returns the fallback on timeout', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 100, 'fallback')).resolves.toBe('ok');
    await expect(withTimeout(new Promise(() => undefined), 10, 'fallback')).resolves.toBe('fallback');
  });
});

describe('service supervisor', () => {
  it('attaches to an already healthy instance instead of spawning', async () => {
    const { deps, spawns } = makeDeps({
      readRuntime: () => runtimeFile(5100, 'tok'),
      isHealthy: async () => true,
    });
    const supervisor = new ServiceSupervisor(deps);
    await supervisor.start();
    const status = supervisor.status();
    expect(status.state).toBe('running');
    expect(status.port).toBe(5100);
    expect(status.url).toContain('/ui?token=tok');
    expect(spawns).toHaveLength(0);
  });

  it('spawns, waits for IFLOW_READY and follows with a health check', async () => {
    const { deps, spawns } = makeDeps();
    const supervisor = new ServiceSupervisor(deps);
    const starting = supervisor.start();
    await flush();
    spawns[0]?.lines.forEach((listener) => listener(readyLine(5200, 'tok-2')));
    await starting;
    expect(supervisor.status()).toMatchObject({ state: 'running', port: 5200 });
  });

  it('retries with backoff and ends failed after maxAttempts', async () => {
    const { deps, spawns, sleeps } = makeDeps();
    const supervisor = new ServiceSupervisor(deps);
    const starting = supervisor.start();
    for (let index = 0; index < 3; index += 1) {
      await flush();
      spawns[index]?.exits.forEach((listener) => listener(1));
      await flush();
    }
    await starting;
    expect(supervisor.status().state).toBe('failed');
    expect(supervisor.status().attempts).toBe(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('stops gracefully through /v1/shutdown without killing', async () => {
    const { deps, spawns, shutdowns } = makeDeps();
    const supervisor = new ServiceSupervisor(deps);
    const starting = supervisor.start();
    await flush();
    spawns[0]?.lines.forEach((listener) => listener(readyLine(5300, 'tok-3')));
    await starting;
    const kill = vi.spyOn(spawns[0] as FakeChild, 'kill');
    await supervisor.stop();
    expect(shutdowns).toEqual([{ port: 5300, token: 'tok-3' }]);
    expect(kill).not.toHaveBeenCalled();
    expect(supervisor.status().state).toBe('stopped');
  });

  it('falls back to kill when graceful shutdown fails', async () => {
    const { deps, spawns } = makeDeps({ requestShutdown: async () => false });
    const supervisor = new ServiceSupervisor(deps);
    const starting = supervisor.start();
    await flush();
    spawns[0]?.lines.forEach((listener) => listener(readyLine(5400, 'tok-4')));
    await starting;
    const kill = vi.spyOn(spawns[0] as FakeChild, 'kill');
    await supervisor.stop();
    expect(kill).toHaveBeenCalled();
  });

  it('restarts after a crash when running', async () => {
    vi.useFakeTimers();
    try {
      const { deps, spawns } = makeDeps();
      const supervisor = new ServiceSupervisor(deps);
      const starting = supervisor.start();
      await vi.advanceTimersByTimeAsync(0);
      spawns[0]?.lines.forEach((listener) => listener(readyLine(5500, 'tok-5')));
      await vi.advanceTimersByTimeAsync(0);
      await starting;
      expect(supervisor.status().state).toBe('running');

      spawns[0]?.exits.forEach((listener) => listener(1));
      expect(supervisor.status().state).toBe('restarting');

      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(0);
      spawns[1]?.lines.forEach((listener) => listener(readyLine(5501, 'tok-6')));
      await vi.advanceTimersByTimeAsync(0);
      expect(supervisor.status()).toMatchObject({ state: 'running', port: 5501 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('notifies onReady on every readiness and reuses the last port after a crash（T8.1）', async () => {
    vi.useFakeTimers();
    try {
      const readies: RuntimeFile[] = [];
      const { deps, spawns, ports } = makeDeps({
        onReady: async (runtime) => {
          readies.push(runtime);
        },
      });
      const supervisor = new ServiceSupervisor(deps);
      const starting = supervisor.start();
      await vi.advanceTimersByTimeAsync(0);
      spawns[0]?.lines.forEach((listener) => listener(readyLine(5500, 'tok-1')));
      await vi.advanceTimersByTimeAsync(0);
      await starting;
      expect(readies.map((runtime) => runtime.token)).toEqual(['tok-1']);
      expect(ports).toEqual([undefined]);

      // 服务崩溃 → supervisor 退避后重启；插件收到第二次就绪，且沿用旧端口。
      spawns[0]?.exits.forEach((listener) => listener(1));
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(0);
      spawns[1]?.lines.forEach((listener) => listener(readyLine(5500, 'tok-2')));
      await vi.advanceTimersByTimeAsync(0);
      expect(readies.map((runtime) => runtime.token)).toEqual(['tok-1', 'tok-2']);
      expect(ports).toEqual([undefined, 5500]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the old process to exit before respawning on the same port（手动重启）', async () => {
    const { deps, spawns, ports } = makeDeps();
    const supervisor = new ServiceSupervisor(deps);
    const starting = supervisor.start();
    await flush();
    spawns[0]?.lines.forEach((listener) => listener(readyLine(5600, 'tok-a')));
    await starting;

    const restarting = supervisor.restart();
    await flush();
    // 已发出优雅关闭请求，但旧进程还没退出：此刻不能拉新进程（否则同端口 EADDRINUSE）。
    expect(ports).toEqual([undefined]);

    spawns[0]?.exits.forEach((listener) => listener(0));
    await flush();
    await flush();
    spawns[1]?.lines.forEach((listener) => listener(readyLine(5600, 'tok-b')));
    await restarting;
    expect(ports).toEqual([undefined, 5600]);
    expect(supervisor.status()).toMatchObject({ state: 'running', port: 5600 });
  });

  it('falls back to a random port when the preferred port cannot be reused', async () => {
    const { deps, spawns, ports } = makeDeps();
    const supervisor = new ServiceSupervisor(deps);
    const starting = supervisor.start();
    await flush();
    spawns[0]?.lines.forEach((listener) => listener(readyLine(5700, 'tok-a')));
    await starting;

    const restarting = supervisor.restart();
    await flush();
    spawns[0]?.exits.forEach((listener) => listener(0));
    await flush();
    await flush();
    // 新进程启动失败（旧端口被别的进程占住）→ 第二轮改用随机端口。
    spawns[1]?.exits.forEach((listener) => listener(1));
    await flush();
    await flush();
    spawns[2]?.lines.forEach((listener) => listener(readyLine(5800, 'tok-b')));
    await restarting;
    expect(ports).toEqual([undefined, 5700, undefined]);
    expect(supervisor.status()).toMatchObject({ state: 'running', port: 5800 });
  });
});
