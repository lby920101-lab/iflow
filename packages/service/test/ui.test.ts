import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CLIENT_MARKDOWN } from '../src/ui/client/markdown.js';
import { renderWorkbench } from '../src/ui/index.js';
import { renderMarkdown } from '@iflow/shared';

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

  it('ships the modern app shell (sidebar, brand, topbar, tokens) without external assets', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('class="app"');
    expect(html).toContain('class="sidebar"');
    expect(html).toContain('class="brand"');
    expect(html).toContain('class="topbar"');
    expect(html).toContain('--surface');
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain('.avatar');
    expect(html).toContain("'avatar'");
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

  it('ships the P5 board view: columns, CAS actions, drawer, and keyboard-reachable move buttons', () => {
    const html = renderWorkbench(model);
    expect(html).toContain("renderBoardList");
    expect(html).toContain("renderBoardDetail");
    expect(html).toContain('board-cols');
    expect(html).toContain('board-card');
    expect(html).toContain('card-drawer');
    expect(html).toContain('/boards/');
    expect(html).toContain("'/move'");
    expect(html).toContain('保存（CAS）');
    expect(html).toContain('当前 rev=');
    // 不引拖拽库：移动是按钮（原生键盘可达），没有 drag 事件绑定。
    expect(html).not.toContain('draggable');
    expect(html).not.toContain('dragstart');
  });

  it('ships the P5 wiki editor, preview, diff and history', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('renderWikiList');
    expect(html).toContain('renderWikiPage');
    expect(html).toContain("'/search?q='");
    expect(html).toContain('编辑器');
    expect(html).toContain('保存（新版本）');
    expect(html).toContain('md-diff');
    expect(html).toContain('回滚');
    expect(html).toContain('renderMarkdownSafe');
  });

  it('client-side markdown renderer matches the shared whitelist byte for byte', () => {
    const context = vm.createContext({}) as Record<string, unknown>;
    new vm.Script(CLIENT_MARKDOWN).runInContext(context);
    const render = context.renderMarkdownSafe as (source: string) => string;
    expect(typeof render).toBe('function');
    const corpus = [
      '',
      '# 标题',
      '## 二级 **粗体** 与 *斜体* 和 `code`',
      '段落一\n段落二',
      '- 一\n- 二\n  - 缩进按文本处理',
      '1. 第一\n2. 第二',
      '> 引用\n> 第二行',
      '---',
      '```ts\nconst a = 1 < 2;\n```',
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '[ok](https://example.com/a?b=1&c=2)',
      '[bad](javascript:alert(1))',
      '[rel](./docs/a.md) 与 [anchor](#x) 与 [mail](mailto:a@b.test)',
      '转义 \\*不是斜体\\* 与 a_b_c',
      '[x](https://a.test/"onmouseover=alert(1))',
      '行内 <b>标签</b> 应被转义',
      'emoji 😀 与中文标点（测试）',
    ];
    for (const source of corpus) {
      expect(render(source)).toBe(renderMarkdown(source));
    }
  });

  it('ships the P8 service restart button and 3s recovery probe', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('/v1/service/restart');
    expect(html).toContain("t('restartService')");
    expect(html).toContain('pollRestartHealth');
    expect(html).toContain('stopRestartPoll');
    expect(html).toContain('3000');
    expect(html).toContain('location.reload');
  });

  it('does not load any external resource', () => {
    const html = renderWorkbench(model);
    const withoutLocal = html.replaceAll('127.0.0.1', '');
    expect(withoutLocal).not.toMatch(/https?:\/\//u);
  });
});
