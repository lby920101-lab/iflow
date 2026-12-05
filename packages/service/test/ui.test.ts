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

  it('does not load any external resource', () => {
    const html = renderWorkbench(model);
    const withoutLocal = html.replaceAll('127.0.0.1', '');
    expect(withoutLocal).not.toMatch(/https?:\/\//u);
  });
});
