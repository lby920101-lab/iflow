import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultLogRef } from '../src/session/manager.js';

const saved = process.env.DSH_HOME;
afterEach(() => {
  if (saved === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = saved;
});

describe('defaultLogRef（会话日志索引）', () => {
  it('keeps dots in the normalized cwd so .iflow workspaces resolve', () => {
    process.env.DSH_HOME = 'C:/dsh-home';
    const ref = defaultLogRef('session-2', 'D:\\coding-is-fun\\iflow\\.iflow\\workspaces\\w1');
    expect(ref).toBe(
      path.join('C:/dsh-home', 'sessions', '--D-coding-is-fun-iflow-.iflow-workspaces-w1--', 'session-2'),
    );
  });

  it('still collapses drive colons and separators', () => {
    process.env.DSH_HOME = 'C:/dsh-home';
    const ref = defaultLogRef('session-3', 'E:\\iflow');
    expect(ref).toContain('--E-iflow--');
  });
});
