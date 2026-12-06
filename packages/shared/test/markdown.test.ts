import { describe, expect, it } from 'vitest';
import { renderMarkdown, sanitizeLinkUrl, slugifyTitle } from '../src/index.js';

describe('Markdown 白名单渲染（T5.4）', () => {
  it('渲染标题/粗体/斜体/行内代码/列表/引用/代码块', () => {
    const html = renderMarkdown(
      ['# 标题', '', '普通 **粗** *斜* `code`', '', '- 一', '- 二', '', '> 引用', '', '```ts', 'const a = 1;', '```'].join(
        '\n',
      ),
    );
    expect(html).toContain('<h1>标题</h1>');
    expect(html).toContain('<strong>粗</strong>');
    expect(html).toContain('<em>斜</em>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<ul><li>一</li><li>二</li></ul>');
    expect(html).toContain('<blockquote><p>引用</p></blockquote>');
    expect(html).toContain('<pre><code>const a = 1;</code></pre>');
  });

  it('渲染 GFM 表格与任务列表', () => {
    const table = renderMarkdown(['| 名称 | 状态 |', '| :--- | ---: |', '| dev | 空闲 |', '| qa | 运行 |'].join('\n'));
    expect(table).toContain('<div class="md-table"><table>');
    expect(table).toContain('<th class="md-left">名称</th>');
    expect(table).toContain('<th class="md-right">状态</th>');
    expect(table).toContain('<td class="md-left">dev</td>');
    expect(table).toContain('<td class="md-right">空闲</td>');

    const tasks = renderMarkdown('- [ ] 未做\n- [x] 已做');
    expect(tasks).toContain('<ul class="md-tasks">');
    expect(tasks).toContain('type="checkbox" disabled');
    expect(tasks).toContain('checked');
    expect(tasks).toContain('未做');
    expect(tasks).toContain('已做');

    const unsafe = renderMarkdown('| a |\n| --- |\n| <script>alert(1)</script> |');
    expect(unsafe).not.toContain('<script>');
    expect(unsafe).toContain('&lt;script&gt;');
  });

  it('渲染嵌套列表、任务子项与删除线', () => {
    const nested = renderMarkdown(
      ['- 一', '  - 1.1', '  - 1.2', '    - 1.2.1', '- 二', '', '1. 甲', '   1. 甲一', '2. 乙'].join('\n'),
    );
    expect(nested).toContain('<ul><li>一<ul><li>1.1</li><li>1.2<ul><li>1.2.1</li></ul></li></ul></li><li>二</li></ul>');
    expect(nested).toContain('<ol><li>甲<ol><li>甲一</li></ol></li><li>乙</li></ol>');

    const tasks = renderMarkdown('- [ ] 父任务\n  - [x] 子任务');
    expect(tasks).toContain('父任务');
    expect(tasks).toContain('<ul class="md-tasks">');
    expect(tasks).toContain('子任务');
    expect(tasks).toContain('checked');

    const del = renderMarkdown('~~删除~~ 与 **粗体里的 ~~删除~~**');
    expect(del).toContain('<del>删除</del>');
    expect(del).toContain('<strong>粗体里的 <del>删除</del></strong>');
  });

  it('禁 raw HTML：标签原样转义，不产生可执行节点', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img');
  });

  it('链接只允许 http/https/mailto 与相对路径', () => {
    expect(renderMarkdown('[a](https://example.com/x)')).toContain('<a href="https://example.com/x"');
    expect(renderMarkdown('[a](http://example.com)')).toContain('href="http://example.com"');
    expect(renderMarkdown('[a](mailto:x@example.com)')).toContain('href="mailto:x@example.com"');
    expect(renderMarkdown('[a](./docs/a.md)')).toContain('href="./docs/a.md"');
    expect(renderMarkdown('[a](#section)')).toContain('href="#section"');

    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html;base64,xx', 'vbscript:x', '//evil.test/x']) {
      const html = renderMarkdown(`[点我](${bad})`);
      expect(html).not.toContain('href=');
      expect(html).toContain('点我');
    }
  });

  it('链接属性注入被转义', () => {
    // 带空白的“URL”不是合法链接，整段降级为文本。
    const spaced = renderMarkdown('[x](https://a.test/" onmouseover="alert(1))');
    expect(spaced).not.toContain('<a href');
    // 无空白时是链接，但属性里的引号被转义，无法闭合 href 注入新属性。
    const inline = renderMarkdown('[x](https://a.test/"onmouseover=alert(1))');
    expect(inline).toContain('href="https://a.test/&quot;onmouseover=alert(1"');
    expect(inline).not.toContain('"onmouseover=');
  });

  it('不渲染图片，按文本降级', () => {
    const html = renderMarkdown('![替换](https://a.test/x.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('!');
  });

  it('sanitizeLinkUrl 直接判定', () => {
    expect(sanitizeLinkUrl('https://a.test')).toBe('https://a.test');
    expect(sanitizeLinkUrl('/wiki/a')).toBe('/wiki/a');
    expect(sanitizeLinkUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeLinkUrl('//a.test')).toBeNull();
    expect(sanitizeLinkUrl('')).toBeNull();
  });

  it('标题转 slug：中文可读、唯一后缀由服务层补', () => {
    expect(slugifyTitle('频道 预算（2026）')).toBe('频道-预算-2026');
    expect(slugifyTitle('!!!')).toBe('page');
    expect(slugifyTitle('Hello World')).toBe('hello-world');
  });
});
