/**
 * Markdown 白名单渲染（P5 T5.4）——服务端与 SPA 共用同一套规则的纯函数。
 *
 * 安全约束（p5 §7 风险表）：
 * - **禁 raw HTML**：所有文本先转义，只输出固定标签集（h1–h6/p/ul/ol/li/pre/code/blockquote/hr/strong/em/a）；
 * - **链接协议白名单**：只允许 http/https/mailto 与相对路径；`javascript:`、`data:`、`vbscript:`、
 *   协议相对 `//host` 一律降级为纯文本；
 * - 不渲染图片（无图片上传，`![]()` 按文本处理）。
 *
 * 支持子集：ATX 标题、段落、围栏代码、引用、有序/无序列表、分隔线、行内代码、粗体、斜体、链接。
 * 刻意不实现表格/HTML/脚注，保持白名单可人工审计。
 */

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** HTML 文本/属性转义（唯一的输出出口）。 */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (character) => ESCAPES[character] ?? character);
}

/**
 * 链接协议白名单：http/https/mailto 或相对路径。
 * 返回 null 表示不安全，调用方应降级为纯文本。
 */
export function sanitizeLinkUrl(raw: string): string | null {
  const url = raw.trim();
  if (url.length === 0) return null;
  // 控制字符（含换行/制表）会让 href 解析歧义，直接拒绝。
  if (/[\u0000-\u001f\u007f]/u.test(url)) return null;
  if (/^(?:https?:\/\/|mailto:)/iu.test(url)) return url;
  // 其他任何显式协议（javascript:/data:/vbscript:/file: …）都不允许。
  if (/^[a-z][a-z0-9+.-]*:/iu.test(url)) return null;
  // `//host/path` 是协议相对外链，按外链拒绝（相对路径必须以 ./ ../ / 或 # 开头或不含 `//`）。
  if (url.startsWith('//')) return null;
  return url;
}

function isBlank(line: string): boolean {
  return /^\s*$/u.test(line);
}

function isBlockStart(line: string): boolean {
  return (
    /^```/u.test(line) ||
    /^(#{1,6})\s+/u.test(line) ||
    /^\s*>/u.test(line) ||
    /^\s*[-*+]\s+/u.test(line) ||
    /^\s*\d+[.)]\s+/u.test(line) ||
    /^\s*([-*_])(?:\s*\1){2,}\s*$/u.test(line)
  );
}

const INLINE_SPECIALS = '`[!*_\n';

function findNextSpecial(raw: string, from: number): number {
  let index = from;
  while (index < raw.length && !INLINE_SPECIALS.includes(raw[index] ?? '')) index += 1;
  return index;
}

function renderInline(raw: string): string {
  let out = '';
  let index = 0;
  while (index < raw.length) {
    const character = raw[index] ?? '';
    if (character === '\\' && index + 1 < raw.length) {
      out += escapeHtml(raw[index + 1] ?? '');
      index += 2;
      continue;
    }
    if (character === '`') {
      const end = raw.indexOf('`', index + 1);
      if (end > index) {
        out += `<code>${escapeHtml(raw.slice(index + 1, end))}</code>`;
        index = end + 1;
        continue;
      }
    }
    if (character === '!' && raw[index + 1] === '[') {
      // 图片不渲染：`!` 原样转义，后面的 `[alt](url)` 仍按普通链接处理。
      out += escapeHtml('!');
      index += 1;
      continue;
    }
    if (character === '[') {
      const match = /^\[([^\]\n]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/u.exec(raw.slice(index));
      if (match) {
        const label = match[1] ?? '';
        const url = sanitizeLinkUrl(match[2] ?? '');
        out +=
          url === null
            ? renderInline(label)
            : `<a href="${escapeHtml(url)}" rel="noreferrer noopener">${renderInline(label)}</a>`;
        index += match[0].length;
        continue;
      }
    }
    if (raw.startsWith('**', index) || raw.startsWith('__', index)) {
      const marker = raw.slice(index, index + 2);
      const end = raw.indexOf(marker, index + 2);
      if (end > index + 2) {
        out += `<strong>${renderInline(raw.slice(index + 2, end))}</strong>`;
        index = end + 2;
        continue;
      }
    }
    if (character === '*' || character === '_') {
      const end = raw.indexOf(character, index + 1);
      if (end > index + 1) {
        out += `<em>${renderInline(raw.slice(index + 1, end))}</em>`;
        index = end + 1;
        continue;
      }
    }
    if (character === '\n') {
      out += ' ';
      index += 1;
      continue;
    }
    const next = findNextSpecial(raw, index);
    if (next === index) {
      out += escapeHtml(character);
      index += 1;
    } else {
      out += escapeHtml(raw.slice(index, next));
      index = next;
    }
  }
  return out;
}

/** 白名单渲染入口：输入 Markdown，输出安全 HTML（无 raw HTML、无危险协议）。 */
export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  const html: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (isBlank(line)) {
      index += 1;
      continue;
    }

    const fence = /^```([\w+-]*)\s*$/u.exec(line);
    if (fence) {
      index += 1;
      const code: string[] = [];
      while (index < lines.length && !/^```\s*$/u.test(lines[index] ?? '')) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      if (index < lines.length) index += 1;
      html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
    if (heading) {
      const level = (heading[1] ?? '#').length;
      html.push(`<h${level}>${renderInline(heading[2] ?? '')}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/u.test(line)) {
      html.push('<hr>');
      index += 1;
      continue;
    }

    if (/^\s*>/u.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/u.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^\s*>\s?/u, ''));
        index += 1;
      }
      html.push(`<blockquote>${renderMarkdown(quote.join('\n'))}</blockquote>`);
      continue;
    }

    if (/^\s*[-*+]\s+/u.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/u.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*[-*+]\s+/u, ''));
        index += 1;
      }
      html.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ul>`);
      continue;
    }

    if (/^\s*\d+[.)]\s+/u.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/u.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*\d+[.)]\s+/u, ''));
        index += 1;
      }
      html.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ol>`);
      continue;
    }

    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] ?? '';
      if (isBlank(next) || isBlockStart(next)) break;
      paragraph.push(next);
      index += 1;
    }
    html.push(`<p>${renderInline(paragraph.join('\n'))}</p>`);
  }
  return html.join('\n');
}
