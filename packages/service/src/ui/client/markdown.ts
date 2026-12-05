/**
 * 浏览器侧 Markdown 白名单渲染（P5 T5.7）：与 `@iflow/shared` 的 `renderMarkdown` 同规则。
 *
 * 为什么有一份拷贝：SPA 是单文件内联脚本、没有构建步骤（P1/P7 便携形态），
 * 无法 import shared；`packages/service/test/ui.test.ts` 用同一份语料做**逐字节一致性测试**，
 * 两边任何一边改动都会被抓到。
 *
 * 注意：客户端代码里不能出现反引号（会截断外层模板），三反引号用 `String.fromCharCode(96)` 拼。
 */
export const CLIENT_MARKDOWN = String.raw`
  var MD_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  var MD_TICK = String.fromCharCode(96);
  var MD_FENCE = MD_TICK + MD_TICK + MD_TICK;
  function mdEscapeHtml(value) {
    return String(value).replace(/[&<>"']/gu, function (character) { return MD_ESCAPES[character] || character; });
  }
  function mdSanitizeLinkUrl(raw) {
    var url = String(raw).trim();
    if (url.length === 0) return null;
    if (/[\u0000-\u001f\u007f]/u.test(url)) return null;
    if (/^(?:https?:\/\/|mailto:)/iu.test(url)) return url;
    if (/^[a-z][a-z0-9+.-]*:/iu.test(url)) return null;
    if (url.indexOf('//') === 0) return null;
    return url;
  }
  function mdIsBlank(line) { return /^\s*$/u.test(line); }
  function mdIsBlockStart(line) {
    return line.indexOf(MD_FENCE) === 0 ||
      /^(#{1,6})\s+/u.test(line) ||
      /^\s*>/u.test(line) ||
      /^\s*[-*+]\s+/u.test(line) ||
      /^\s*\d+[.)]\s+/u.test(line) ||
      /^\s*([-*_])(?:\s*\1){2,}\s*$/u.test(line);
  }
  var MD_INLINE_SPECIALS = MD_TICK + '[!*_\n';
  function mdFindNextSpecial(raw, from) {
    var index = from;
    while (index < raw.length && MD_INLINE_SPECIALS.indexOf(raw.charAt(index)) < 0) index += 1;
    return index;
  }
  function mdRenderInline(raw) {
    var out = '';
    var index = 0;
    while (index < raw.length) {
      var character = raw.charAt(index);
      if (character === '\\' && index + 1 < raw.length) {
        out += mdEscapeHtml(raw.charAt(index + 1));
        index += 2;
        continue;
      }
      if (character === MD_TICK) {
        var codeEnd = raw.indexOf(MD_TICK, index + 1);
        if (codeEnd > index) {
          out += '<code>' + mdEscapeHtml(raw.slice(index + 1, codeEnd)) + '</code>';
          index = codeEnd + 1;
          continue;
        }
      }
      if (character === '!' && raw.charAt(index + 1) === '[') {
        out += mdEscapeHtml('!');
        index += 1;
        continue;
      }
      if (character === '[') {
        var link = /^\[([^\]\n]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/u.exec(raw.slice(index));
        if (link) {
          var label = link[1] || '';
          var url = mdSanitizeLinkUrl(link[2] || '');
          out += url === null
            ? mdRenderInline(label)
            : '<a href="' + mdEscapeHtml(url) + '" rel="noreferrer noopener">' + mdRenderInline(label) + '</a>';
          index += link[0].length;
          continue;
        }
      }
      if (raw.substr(index, 2) === '**' || raw.substr(index, 2) === '__') {
        var marker = raw.substr(index, 2);
        var boldEnd = raw.indexOf(marker, index + 2);
        if (boldEnd > index + 2) {
          out += '<strong>' + mdRenderInline(raw.slice(index + 2, boldEnd)) + '</strong>';
          index = boldEnd + 2;
          continue;
        }
      }
      if (character === '*' || character === '_') {
        var emEnd = raw.indexOf(character, index + 1);
        if (emEnd > index + 1) {
          out += '<em>' + mdRenderInline(raw.slice(index + 1, emEnd)) + '</em>';
          index = emEnd + 1;
          continue;
        }
      }
      if (character === '\n') {
        out += ' ';
        index += 1;
        continue;
      }
      var next = mdFindNextSpecial(raw, index);
      if (next === index) {
        out += mdEscapeHtml(character);
        index += 1;
      } else {
        out += mdEscapeHtml(raw.slice(index, next));
        index = next;
      }
    }
    return out;
  }
  function renderMarkdownSafe(source) {
    var lines = String(source || '').replace(/\r\n?/gu, '\n').split('\n');
    var html = [];
    var index = 0;
    while (index < lines.length) {
      var line = lines[index];
      if (mdIsBlank(line)) { index += 1; continue; }
      if (line.indexOf(MD_FENCE) === 0) {
        index += 1;
        var code = [];
        while (index < lines.length && lines[index].trim() !== MD_FENCE) { code.push(lines[index]); index += 1; }
        if (index < lines.length) index += 1;
        html.push('<pre><code>' + mdEscapeHtml(code.join('\n')) + '</code></pre>');
        continue;
      }
      var heading = /^(#{1,6})\s+(.*)$/u.exec(line);
      if (heading) {
        var level = heading[1].length;
        html.push('<h' + level + '>' + mdRenderInline(heading[2] || '') + '</h' + level + '>');
        index += 1;
        continue;
      }
      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/u.test(line)) { html.push('<hr>'); index += 1; continue; }
      if (/^\s*>/u.test(line)) {
        var quote = [];
        while (index < lines.length && /^\s*>/u.test(lines[index])) { quote.push(lines[index].replace(/^\s*>\s?/u, '')); index += 1; }
        html.push('<blockquote>' + renderMarkdownSafe(quote.join('\n')) + '</blockquote>');
        continue;
      }
      if (/^\s*[-*+]\s+/u.test(line)) {
        var items = [];
        while (index < lines.length && /^\s*[-*+]\s+/u.test(lines[index])) { items.push(lines[index].replace(/^\s*[-*+]\s+/u, '')); index += 1; }
        html.push('<ul>' + items.map(function (item) { return '<li>' + mdRenderInline(item) + '</li>'; }).join('') + '</ul>');
        continue;
      }
      if (/^\s*\d+[.)]\s+/u.test(line)) {
        var ordered = [];
        while (index < lines.length && /^\s*\d+[.)]\s+/u.test(lines[index])) { ordered.push(lines[index].replace(/^\s*\d+[.)]\s+/u, '')); index += 1; }
        html.push('<ol>' + ordered.map(function (item) { return '<li>' + mdRenderInline(item) + '</li>'; }).join('') + '</ol>');
        continue;
      }
      var paragraph = [line];
      index += 1;
      while (index < lines.length && !mdIsBlank(lines[index]) && !mdIsBlockStart(lines[index])) { paragraph.push(lines[index]); index += 1; }
      html.push('<p>' + mdRenderInline(paragraph.join('\n')) + '</p>');
    }
    return html.join('\n');
  }
`;
