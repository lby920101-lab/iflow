import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkFreshBuild,
  findNewestDistArtifact,
  FriendlyError,
  resolveHostProcess,
} from '../../scripts/e2e-acceptance.mjs';

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-e2e-preflight-'));
  tempRoots.push(dir);
  return dir;
}

/** 往 <root>/<rel> 写一个夹具文件，并把 mtime 固定到 at。 */
function writeArtifact(root: string, rel: string, at: Date): string {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '// fixture\n', 'utf8');
  fs.utimesSync(file, at, at);
  return file;
}

function runtime(pid: unknown, serviceStartedAt = new Date()) {
  // startedAt 只是 runtime.json 的旧字段；判据不再使用它，保留以模拟真实文件。
  return { pid, startedAt: serviceStartedAt.toISOString() };
}

const SERVICE_PID = 178320;
const HOST_PID = 188656;
const HOST_START = new Date('2026-12-08T13:10:16.000Z');
const SERVICE_START = new Date(HOST_START.getTime() + 3_000);
const MINUTE = 60_000;

/**
 * 伪造进程树：service 的父进程是 host。
 * 传入的 queryProcess 与真实探测签名一致，checkFreshBuild 只通过它取时间。
 */
function fakeProcessTree(options: {
  servicePid?: number;
  hostPid?: number;
  serviceStartedAt?: Date;
  hostStartedAt?: Date;
  failOn?: number[];
}) {
  const servicePid = options.servicePid ?? SERVICE_PID;
  const hostPid = options.hostPid ?? HOST_PID;
  const serviceStartedAt = options.serviceStartedAt ?? SERVICE_START;
  const hostStartedAt = options.hostStartedAt ?? HOST_START;
  const failOn = new Set(options.failOn ?? []);
  const queryProcess = (pid: number) => {
    if (failOn.has(pid)) throw new Error(`进程 ${pid} 不存在`);
    if (pid === servicePid) return { startedAt: serviceStartedAt, parentPid: hostPid };
    if (pid === hostPid) return { startedAt: hostStartedAt, parentPid: 1 };
    throw new Error(`进程 ${pid} 不存在`);
  };
  return { servicePid, hostPid, serviceStartedAt, hostStartedAt, queryProcess };
}

function capture(fn: () => void): FriendlyError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(FriendlyError);
    return error as FriendlyError;
  }
  throw new Error('checkFreshBuild 应当抛 FriendlyError，但没有抛');
}

describe('e2e 预检：宿主进程判据', () => {
  it('宿主旧 + dist 新 + 服务刚重启：拒绝并指出只重启了服务', () => {
    const root = tempRoot();
    // 旧检查只看 plugin/dist/index.js：它很旧，会漏掉 runner.js。
    writeArtifact(root, 'packages/plugin/dist/index.js', new Date(HOST_START.getTime() - 2 * 24 * 60 * MINUTE));
    writeArtifact(root, 'packages/plugin/dist/dispatch/runner.js', new Date(HOST_START.getTime() + 5 * MINUTE));
    // 服务在构建之后重启，但宿主仍停在构建之前。
    const tree = fakeProcessTree({ serviceStartedAt: new Date(HOST_START.getTime() + 30 * MINUTE) });

    const error = capture(() =>
      checkFreshBuild(runtime(tree.servicePid), {
        root,
        servicePid: tree.servicePid,
        queryProcess: tree.queryProcess,
        log: () => undefined,
      }),
    );
    expect(error.message).toContain(`pid=${SERVICE_PID}`);
    expect(error.message).toContain(`pid=${HOST_PID}`);
    expect(error.message).toContain('runner.js');
    expect(error.message).toContain('只重启了服务');
    expect(error.message).toContain('查询方式');
  });

  it('宿主旧 + dist 新 + 服务也早于产物：仍失败，但不误报只重启服务', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() + 10 * MINUTE));
    // 服务是宿主的子进程，必然晚于宿主；但它早于本次构建，所以不是「只重启服务」。
    const tree = fakeProcessTree({});

    const error = capture(() =>
      checkFreshBuild(runtime(tree.servicePid), {
        root,
        servicePid: tree.servicePid,
        queryProcess: tree.queryProcess,
        log: () => undefined,
      }),
    );
    expect(error.message).toContain('构建产物比 DSH 宿主进程新');
    expect(error.message).not.toContain('只重启了服务');
  });

  it('pid 缺失 / 不可解析：直接失败，报 pid 与查询方式', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - MINUTE));
    let queried = 0;

    for (const pid of [undefined, null, 'not-a-pid', 0, -1, 1.5]) {
      const error = capture(() =>
        checkFreshBuild(runtime(pid), {
          root,
          servicePid: pid,
          queryProcess: () => {
            queried += 1;
            return { startedAt: HOST_START, parentPid: HOST_PID };
          },
          log: () => undefined,
        }),
      );
      expect(error.message).toContain('pid');
      expect(error.message).toContain('查询方式');
    }
    expect(queried).toBe(0);
  });

  it('runtime.json.pid 与 /v1/health 的服务 pid 不一致：失败', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - MINUTE));
    const tree = fakeProcessTree({});

    const error = capture(() =>
      checkFreshBuild(runtime(SERVICE_PID + 1), {
        root,
        servicePid: tree.servicePid,
        queryProcess: tree.queryProcess,
        log: () => undefined,
      }),
    );
    expect(error.message).toContain('不一致');
    expect(error.message).toContain(`pid=${SERVICE_PID}`);
    expect(error.message).toContain('查询方式');
  });

  it('服务 pid 存在但父进程（宿主）取不到：失败并报两个 pid 与查询方式', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - MINUTE));
    const tree = fakeProcessTree({ failOn: [HOST_PID] });

    const error = capture(() =>
      checkFreshBuild(runtime(tree.servicePid), {
        root,
        servicePid: tree.servicePid,
        queryProcess: tree.queryProcess,
        log: () => undefined,
      }),
    );
    expect(error.message).toContain(`pid=${SERVICE_PID}`);
    expect(error.message).toContain(`pid=${HOST_PID}`);
    expect(error.message).toContain('父进程');
    expect(error.message).toContain('查询方式');
  });

  it('服务 pid 本身取不到：失败并带 pid', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - MINUTE));
    const tree = fakeProcessTree({ failOn: [SERVICE_PID] });

    const error = capture(() =>
      checkFreshBuild(runtime(tree.servicePid), {
        root,
        servicePid: tree.servicePid,
        queryProcess: tree.queryProcess,
        log: () => undefined,
      }),
    );
    expect(error.message).toContain(`pid=${SERVICE_PID}`);
    expect(error.message).toContain('查询方式');
  });

  it('宿主比 dist 新：预检通过', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - 5 * MINUTE));
    writeArtifact(root, 'packages/plugin/dist/dispatch/runner.js', new Date(HOST_START.getTime() - MINUTE));
    const lines: string[] = [];

    expect(() =>
      checkFreshBuild(runtime(SERVICE_PID), {
        root,
        servicePid: SERVICE_PID,
        queryProcess: fakeProcessTree({}).queryProcess,
        log: (line: string) => lines.push(line),
      }),
    ).not.toThrow();
    expect(lines.join('\n')).toContain('构建新鲜');
    expect(lines.join('\n')).toContain(`pid=${HOST_PID}`);
  });

  it('resolveHostProcess 返回服务与宿主的 pid/启动时间', () => {
    const tree = fakeProcessTree({});
    const resolved = resolveHostProcess(runtime(SERVICE_PID), {
      servicePid: SERVICE_PID,
      queryProcess: tree.queryProcess,
    });
    expect(resolved.servicePid).toBe(SERVICE_PID);
    expect(resolved.hostPid).toBe(HOST_PID);
    expect(resolved.hostStartedAt.getTime()).toBe(HOST_START.getTime());
    expect(resolved.serviceStartedAt.getTime()).toBe(SERVICE_START.getTime());
  });

  it('宿主启动晚于服务：父子关系可疑，拒绝', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - MINUTE));
    const tree = fakeProcessTree({ hostStartedAt: new Date(SERVICE_START.getTime() + MINUTE) });

    const error = capture(() =>
      checkFreshBuild(runtime(tree.servicePid), {
        root,
        servicePid: tree.servicePid,
        queryProcess: tree.queryProcess,
        log: () => undefined,
      }),
    );
    expect(error.message).toContain('父子关系可疑');
    expect(error.message).toContain(`pid=${HOST_PID}`);
  });

  it('只看 .js：.map / .tsbuildinfo 变新不触发重启', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - 5 * MINUTE));
    writeArtifact(root, 'packages/service/dist/domain/board.js.map', new Date(HOST_START.getTime() + 5 * MINUTE));
    writeArtifact(root, 'packages/service/dist/.tsbuildinfo', new Date(HOST_START.getTime() + 5 * MINUTE));
    writeArtifact(root, 'packages/plugin/dist/index.js.map', new Date(HOST_START.getTime() + 5 * MINUTE));

    expect(() =>
      checkFreshBuild(runtime(SERVICE_PID), {
        root,
        servicePid: SERVICE_PID,
        queryProcess: fakeProcessTree({}).queryProcess,
        log: () => undefined,
      }),
    ).not.toThrow();
    expect(findNewestDistArtifact(root)?.file.endsWith('board.js')).toBe(true);
  });

  it('--force 临时绕过并留日志，不冒充验收', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() + 5 * MINUTE));
    const lines: string[] = [];

    expect(() =>
      checkFreshBuild(runtime(SERVICE_PID), {
        root,
        force: true,
        servicePid: SERVICE_PID,
        queryProcess: fakeProcessTree({}).queryProcess,
        log: (line: string) => lines.push(line),
      }),
    ).not.toThrow();
    const logged = lines.join('\n');
    expect(logged).toContain('--force');
    expect(logged).toContain('不能作为验收证据');
  });
});
