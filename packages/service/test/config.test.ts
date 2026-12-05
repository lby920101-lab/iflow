import { describe, expect, it } from 'vitest';
import { loadConfig, resolveHome } from '../src/config.js';

/**
 * P7：压测/演练需要 `IFLOW_RATE_LIMIT` 临时调高全局限流。
 * 这里锁住解析行为，避免默认值被无意改变（默认仍是 1200/min，见 rate-limit.ts）。
 */
describe('服务配置（P7 IFLOW_RATE_LIMIT）', () => {
  it('未设置时不出现在配置里（默认限流不变）', () => {
    const config = loadConfig({});
    expect(config.rateLimit).toBeUndefined();
    expect(config.port).toBe(0);
    expect(config.printReady).toBe(true);
  });

  it('接受正整数并解析为 rateLimit', () => {
    expect(loadConfig({ IFLOW_RATE_LIMIT: '100000' }).rateLimit).toBe(100_000);
    expect(loadConfig({ IFLOW_RATE_LIMIT: '1' }).rateLimit).toBe(1);
  });

  it('空白视为未设置', () => {
    expect(loadConfig({ IFLOW_RATE_LIMIT: '   ' }).rateLimit).toBeUndefined();
  });

  it('非法值直接报错，而不是静默回退', () => {
    expect(() => loadConfig({ IFLOW_RATE_LIMIT: '0' })).toThrow(/IFLOW_RATE_LIMIT/);
    expect(() => loadConfig({ IFLOW_RATE_LIMIT: '-5' })).toThrow(/IFLOW_RATE_LIMIT/);
    expect(() => loadConfig({ IFLOW_RATE_LIMIT: 'abc' })).toThrow(/IFLOW_RATE_LIMIT/);
    expect(() => loadConfig({ IFLOW_RATE_LIMIT: '1.5' })).toThrow(/IFLOW_RATE_LIMIT/);
  });

  it('IFLOW_HOME 覆盖默认数据目录', () => {
    expect(resolveHome({ IFLOW_HOME: 'D:\\iflow data' })).toBe('D:\\iflow data');
    expect(resolveHome({ IFLOW_HOME: '   ' })).not.toBe('   ');
  });

  it('IFLOW_PORT 保持原有校验', () => {
    expect(loadConfig({ IFLOW_PORT: '0' }).port).toBe(0);
    expect(loadConfig({ IFLOW_PORT: '65535' }).port).toBe(65_535);
    expect(() => loadConfig({ IFLOW_PORT: '70000' })).toThrow(/IFLOW_PORT/);
    expect(() => loadConfig({ IFLOW_PORT: 'x' })).toThrow(/IFLOW_PORT/);
  });
});
