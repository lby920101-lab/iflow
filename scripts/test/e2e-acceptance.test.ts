import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkFreshBuild,
  findNewestDistArtifact,
  FriendlyError,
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

function runtime(pid: unknown, serviceStartedAt: Date) {
  return { pid, startedAt: serviceStartedAt.toISOString() };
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

const HOST_START = new Date('2026-12-08T13:10:19.000Z');
const MINUTE = 60_000;

describe('e2e 预检：宿主进程判据', () => {
  it('宿主旧 + dist 新：即使服务刚重启也拒绝（只重启服务的假阳性）', () => {
    const root = tempRoot();
    // 旧检查只看 plugin/dist/index.js：它很旧，会漏掉 runner.js。
    writeArtifact(root, 'packages/plugin/dist/index.js', new Date(HOST_START.getTime() - 2 * 24 * 60 * MINUTE));
    writeArtifact(root, 'packages/plugin/dist/dispatch/runner.js', new Date(HOST_START.getTime() + 5 * MINUTE));
    const serviceRestartedAt = new Date(HOST_START.getTime() + 10 * MINUTE);

    const error = capture(() =>
      checkFreshBuild(runtime(178320, serviceRestartedAt), {
        root,
        queryStartTime: () => HOST_START,
        log: () => undefined,
      }),
    );
    expect(error.message).toContain('pid=178320');
    expect(error.message).toContain('runner.js');
    expect(error.message).toContain('只重启了服务');
  });

  it('pid 缺失 / 不可解析：直接失败，报 pid 与查询方式', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - MINUTE));
    let queried = 0;

    for (const pid of [undefined, null, 'not-a-pid', 0, -1, 1.5]) {
      const error = capture(() =>
        checkFreshBuild(runtime(pid, HOST_START), {
          root,
          queryStartTime: () => {
            queried += 1;
            return HOST_START;
          },
          log: () => undefined,
        }),
      );
      expect(error.message).toContain('pid');
      expect(error.message).toContain('查询方式');
    }
    expect(queried).toBe(0);
  });

  it('宿主启动时间取不到：失败并带上 pid 与查询方式', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - MINUTE));

    const error = capture(() =>
      checkFreshBuild(runtime(178320, HOST_START), {
        root,
        queryStartTime: () => {
          throw new Error('process lookup failed');
        },
        log: () => undefined,
      }),
    );
    expect(error.message).toContain('pid=178320');
    expect(error.message).toContain('process lookup failed');
    expect(error.message).toContain('查询方式');
  });

  it('宿主比 dist 新：预检通过', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - 5 * MINUTE));
    writeArtifact(root, 'packages/plugin/dist/dispatch/runner.js', new Date(HOST_START.getTime() - MINUTE));
    const lines: string[] = [];

    expect(() =>
      checkFreshBuild(runtime(178320, HOST_START), {
        root,
        queryStartTime: () => HOST_START,
        log: (line: string) => lines.push(line),
      }),
    ).not.toThrow();
    expect(lines.join('\n')).toContain('构建新鲜');
    expect(lines.join('\n')).toContain('pid=178320');
  });

  it('只看 .js：.map / .tsbuildinfo 变新不触发重启', () => {
    const root = tempRoot();
    writeArtifact(root, 'packages/service/dist/domain/board.js', new Date(HOST_START.getTime() - 5 * MINUTE));
    writeArtifact(root, 'packages/service/dist/domain/board.js.map', new Date(HOST_START.getTime() + 5 * MINUTE));
    writeArtifact(root, 'packages/service/dist/.tsbuildinfo', new Date(HOST_START.getTime() + 5 * MINUTE));
    writeArtifact(root, 'packages/plugin/dist/index.js.map', new Date(HOST_START.getTime() + 5 * MINUTE));

    expect(() =>
      checkFreshBuild(runtime(178320, HOST_START), {
        root,
        queryStartTime: () => HOST_START,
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
      checkFreshBuild(runtime(178320, HOST_START), {
        root,
        force: true,
        queryStartTime: () => HOST_START,
        log: (line: string) => lines.push(line),
      }),
    ).not.toThrow();
    const logged = lines.join('\n');
    expect(logged).toContain('--force');
    expect(logged).toContain('不能作为验收证据');
  });
});
