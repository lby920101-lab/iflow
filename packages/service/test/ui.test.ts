import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { renderWorkbench } from '../src/ui.js';

const model = { version: '0.1.0', port: 5000, pid: 42, schemaVersion: 2, home: 'C:/tmp/iflow' };

describe('workbench SPA', () => {
  it('emits a syntactically valid inline client script', () => {
    const html = renderWorkbench(model);
    const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
    expect(script).toBeDefined();
    expect(() => new vm.Script(String(script))).not.toThrow();
  });

  it('ships both locales and the project/status routes', () => {
    const html = renderWorkbench(model);
    expect(html).toContain("'zh-CN'");
    expect(html).toContain('en:');
    expect(html).toContain('#/status');
    expect(html).toContain('/v1/projects');
    expect(html).toContain('/events?since=0');
    expect(html).toContain('工人与会话日志');
    expect(html).toContain('/log');
    expect(html).toContain('/export');
  });

  it('ships the channel list, message stream, members drawer, and archive/interrupt actions', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('/channels');
    expect(html).toContain('message-stream');
    expect(html).toContain('中断全部成员');
    expect(html).toContain('归档频道');
    expect(html).toContain('成员与监听级别');
    expect(html).toContain('这个频道还没有消息');
    expect(html).toContain('q=');
    expect(html).toContain('LIKE 兜底');
  });

  it('ships the admin workers and dispatch views (T4.5/T4.12)', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('/admin/workers');
    expect(html).toContain('/admin/audit');
    expect(html).toContain('/dispatch/queue');
    expect(html).toContain('/dispatch-now');
    expect(html).toContain("t('interrupt')");
    expect(html).toContain("t('restart')");
    expect(html).toContain("t('adjustBudget')");
    expect(html).toContain("t('deferred')");
  });

  it('does not load any external resource', () => {
    const html = renderWorkbench(model);
    const withoutLocal = html.replaceAll('127.0.0.1', '');
    expect(withoutLocal).not.toMatch(/https?:\/\//u);
  });
});
