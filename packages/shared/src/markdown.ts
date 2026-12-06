/**
 * Markdown 白名单渲染（P5 T5.4）——服务端与 SPA 共用同一套规则的纯函数。
 *
 * 安全约束（p5 §7 风险表）：
 * - **禁 raw HTML**：所有文本先转义，只输出固定标签集（h1–h6/p/ul/ol/li/pre/code/blockquote/hr/strong/em/del/a/table/div/input）；
 * - **链接协议白名单**：只允许 http/https/mailto 与相对路径；`javascript:`、`data:`、`vbscript:`、
 *   协议相对 `//host` 一律降级为纯文本；
 * - 不渲染图片（无图片上传，`![]()` 按文本处理）。
 *
 * 支持子集：ATX 标题、段落、围栏代码、引用、有序/无序/嵌套列表、任务列表、GFM 表格、分隔线、行内代码、粗体、斜体、删除线、链接。
 * 刻意不实现 raw HTML/脚注/嵌套列表，保持白名单可人工审计。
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

const INLINE_SPECIALS = '`[!*_~\n';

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
    if (raw.startsWith('~~', index)) {
      const end = raw.indexOf('~~', index + 2);
      if (end > index + 2) {
        out += `<del>${renderInline(raw.slice(index + 2, end))}</del>`;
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

/**
 * 切 GFM 表格行：支持有无首尾 `|`，`\|` 不当作分隔符。
 * 返回的单元格保留反斜杠，交给 renderInline 处理转义。
 */
function splitTableRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith('|')) value = value.slice(1);
  if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let index = 0;
  while (index < value.length) {
    const character = value[index] ?? '';
    if (character === '\\' && index + 1 < value.length) {
      current += character + (value[index + 1] ?? '');
      index += 2;
      continue;
    }
    if (character === '|') {
      cells.push(current.trim());
      current = '';
      index += 1;
      continue;
    }
    current += character;
    index += 1;
  }
  cells.push(current.trim());
  return cells;
}

function isTableDelimiter(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/u.test(cell));
}

function tableAlign(cell: string): string {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return '';
}

function renderTable(header: string[], aligns: string[], rows: string[][]): string {
  const cellClass = (index: number): string => (aligns[index] ? ` class="md-${aligns[index]}"` : '');
  const head = header
    .map((cell, index) => `<th${cellClass(index)}>${renderInline(cell)}</th>`)
    .join('');
  const body = rows
    .map((row) => `<tr>${header.map((_, index) => `<td${cellClass(index)}>${renderInline(row[index] ?? '')}</td>`).join('')}</tr>`)
    .join('');
  return `<div class="md-table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

interface MarkdownList {
  ordered: boolean;
  items: MarkdownListItem[];
}

interface MarkdownListItem {
  text: string;
  children: MarkdownList[];
}

interface ListItemMatch {
  indent: number;
  ordered: boolean;
  text: string;
}

function matchListItem(line: string): ListItemMatch | null {
  const match = /^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/u.exec(line);
  if (!match) return null;
  let indent = 0;
  for (const character of match[1] ?? '') indent += character === '\t' ? 4 : 1;
  return {
    indent,
    ordered: /^\d/u.test(match[2] ?? ''),
    text: match[3] ?? '',
  };
}

function parseListAt(
  lines: string[],
  start: number,
  indent: number,
  ordered: boolean,
  depth: number,
): { list: MarkdownList; next: number } {
  const list: MarkdownList = { ordered, items: [] };
  let index = start;
  while (index < lines.length) {
    const item = matchListItem(lines[index] ?? '');
    if (!item || item.indent < indent) break;
    if (item.indent === indent && item.ordered !== ordered) break;
    if (item.indent > indent) {
      if (!list.items.length || depth >= 8) break;
      const child = parseListAt(lines, index, item.indent, item.ordered, depth + 1);
      if (child.next <= index) break;
      list.items[list.items.length - 1]?.children.push(child.list);
      index = child.next;
      continue;
    }
    list.items.push({ text: item.text, children: [] });
    index += 1;
  }
  return { list, next: index };
}

function parseListBlocks(lines: string[], start: number): { lists: MarkdownList[]; next: number } {
  const first = matchListItem(lines[start] ?? '');
  if (!first) return { lists: [], next: start };
  const base = first.indent;
  const lists: MarkdownList[] = [];
  let index = start;
  while (index < lines.length) {
    const item = matchListItem(lines[index] ?? '');
    if (!item || item.indent !== base) break;
    const parsed = parseListAt(lines, index, base, item.ordered, 0);
    if (parsed.next <= index) break;
    lists.push(parsed.list);
    index = parsed.next;
  }
  return { lists, next: index };
}

function renderList(list: MarkdownList): string {
  const tag = list.ordered ? 'ol' : 'ul';
  const tasks = list.items.some((item) => /^\[([ xX])\]\s+/u.test(item.text));
  const items = list.items
    .map((item) => {
      const task = /^\[([ xX])\]\s+(.*)$/u.exec(item.text);
      const content = task
        ? `<input type="checkbox" disabled${(task[1] ?? '').toLowerCase() === 'x' ? ' checked' : ''}> ${renderInline(task[2] ?? '')}`
        : renderInline(item.text);
      const children = item.children.map(renderList).join('');
      return `<li${task ? ' class="md-task"' : ''}>${content}${children}</li>`;
    })
    .join('');
  return `<${tag}${tasks ? ' class="md-tasks"' : ''}>${items}</${tag}>`;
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

    // GFM 表格：表头行 + 分隔行（| --- | :---: |）才算，避免把普通含 | 的段落误判。
    if (line.includes('|') && index + 1 < lines.length && isTableDelimiter(lines[index + 1] ?? '')) {
      const header = splitTableRow(line);
      const delimiter = splitTableRow(lines[index + 1] ?? '');
      if (header.length > 0 && header.length === delimiter.length) {
        index += 2;
        const rows: string[][] = [];
        while (index < lines.length) {
          const rowLine = lines[index] ?? '';
          if (isBlank(rowLine) || !rowLine.includes('|')) break;
          rows.push(splitTableRow(rowLine));
          index += 1;
        }
        html.push(renderTable(header, delimiter.map(tableAlign), rows));
        continue;
      }
    }

    const listItem = matchListItem(line);
    if (listItem && listItem.indent <= 3) {
      const parsed = parseListBlocks(lines, index);
      if (parsed.lists.length > 0) {
        html.push(parsed.lists.map(renderList).join(''));
        index = parsed.next;
        continue;
      }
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
