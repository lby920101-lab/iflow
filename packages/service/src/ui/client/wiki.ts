/**
 * 百科视图（P5 T5.7）：页面列表 / 全文检索 / Markdown 编辑器与预览 / 版本历史 / 对比 / 回滚。
 *
 * 渲染走白名单 `renderMarkdownSafe`（禁 raw HTML、链接协议白名单）；
 * 保存带 rev（可选 CAS），冲突时提示当前版本并刷新。
 */
export const CLIENT_WIKI = String.raw`
  function wikiPath(slug, suffix) {
    return '/v1/projects/' + enc(slug) + '/wiki' + (suffix || '');
  }
  function wikiConflictRev(error) {
    if (error && error.payload && error.payload.error && error.payload.error.details) {
      var details = error.payload.error.details;
      if (details.expectedRev !== undefined) return details.expectedRev;
      if (details.current && details.current.page && details.current.page.currentRev !== undefined) {
        return details.current.page.currentRev;
      }
    }
    return null;
  }
  function highlightNode(value, tagName) {
    var node = document.createElement(tagName || 'span');
    var parts = String(value || '').split(/(\[[^\]]*\])/g);
    parts.forEach(function (part) {
      if (part.length === 0) return;
      if (part.charAt(0) === '[' && part.charAt(part.length - 1) === ']') {
        var mark = document.createElement('mark');
        mark.className = 'hit';
        mark.textContent = part.slice(1, part.length - 1);
        node.appendChild(mark);
        return;
      }
      node.appendChild(document.createTextNode(part));
    });
    return node;
  }
  function wikiDiffLines(oldText, newText) {
    var a = String(oldText || '').split('\n');
    var b = String(newText || '').split('\n');
    var rows = [];
    if (a.length > 800 || b.length > 800) {
      a.forEach(function (line) { rows.push({ type: 'del', text: line }); });
      b.forEach(function (line) { rows.push({ type: 'add', text: line }); });
      return rows;
    }
    var dp = [];
    var i;
    var j;
    for (i = 0; i <= a.length; i += 1) {
      dp.push([]);
      for (j = 0; j <= b.length; j += 1) dp[i].push(0);
    }
    for (i = a.length - 1; i >= 0; i -= 1) {
      for (j = b.length - 1; j >= 0; j -= 1) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    i = 0;
    j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { rows.push({ type: 'same', text: a[i] }); i += 1; j += 1; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { rows.push({ type: 'del', text: a[i] }); i += 1; }
      else { rows.push({ type: 'add', text: b[j] }); j += 1; }
    }
    while (i < a.length) { rows.push({ type: 'del', text: a[i] }); i += 1; }
    while (j < b.length) { rows.push({ type: 'add', text: b[j] }); j += 1; }
    return rows;
  }
  function wikiDiffNode(oldText, newText) {
    var box = document.createElement('div');
    box.className = 'md-diff';
    wikiDiffLines(oldText, newText).forEach(function (row) {
      var line = document.createElement('div');
      line.className = row.type;
      line.textContent = (row.type === 'add' ? '+ ' : row.type === 'del' ? '- ' : '  ') + row.text;
      box.appendChild(line);
    });
    return box;
  }
  function wikiHistoryNode(slug, detail, showRevision, showDiff, reload) {
    var aside = document.createElement('aside');
    aside.className = 'members';
    aside.appendChild(text('h3', '版本历史（' + detail.history.length + '）'));
    detail.history.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'wiki-history-row';
      row.appendChild(text('div', 'r' + item.rev + ' · ' + item.author + ' · ' + item.bodyChars + ' 字', 'admin-meta'));
      row.appendChild(text('div', item.note || item.title, 'admin-meta'));
      var actions = document.createElement('div');
      actions.className = 'row';
      actions.appendChild(button('查看', 'ghost', function () { showRevision(item.rev); }));
      actions.appendChild(button('对比', 'ghost', function () { showDiff(item.rev); }));
      if (detail.page.status !== 'archived') {
        actions.appendChild(button('回滚', 'ghost', function () {
          if (!confirm('回滚到 r' + item.rev + '？会生成一个新版本，历史不丢。')) return;
          api(wikiPath(slug, '/pages/' + enc(detail.page.id) + '/rollback'), {
            method: 'POST',
            body: JSON.stringify({ rev: item.rev, author: 'user' })
          }).then(reload).catch(function (error) { alert(error.message); });
        }));
      }
      row.appendChild(actions);
      aside.appendChild(row);
    });
    return aside;
  }
  function renderWikiList(slug) {
    stopAllPolls();
    state.current = slug;
    renderProjects();
    api('/v1/projects/' + enc(slug)).then(function (project) {
      var view = $('view');
      clear(view);
      var section = document.createElement('section');
      section.className = 'card';
      section.appendChild(text('h2', '百科 · ' + project.name));
      section.appendChild(text('p', '标题与正文都可检索：3 字以上走 trigram，1–2 字自动 LIKE 兜底。', 'muted'));

      var toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      var back = document.createElement('a');
      back.className = 'ghost';
      back.textContent = '← ' + t('back');
      back.href = '#/projects/' + enc(slug);
      toolbar.appendChild(back);
      var titleInput = document.createElement('input');
      titleInput.placeholder = '新页面标题（必填）';
      toolbar.appendChild(titleInput);
      toolbar.appendChild(button('＋ 新建页面', 'primary', function () {
        var titleValue = titleInput.value.trim();
        if (!titleValue) { alert('标题必填'); return; }
        api(wikiPath(slug, '/pages'), {
          method: 'POST',
          body: JSON.stringify({ title: titleValue, author: 'user', note: '创建页面' })
        }).then(function (detail) {
          location.hash = '#/projects/' + enc(slug) + '/wiki/' + enc(detail.page.id);
        }).catch(function (error) { alert(error.message); });
      }));
      section.appendChild(toolbar);

      var searchRow = document.createElement('div');
      searchRow.className = 'toolbar';
      var searchInput = document.createElement('input');
      searchInput.placeholder = '检索标题/正文…';
      var results = document.createElement('div');
      results.hidden = true;
      searchRow.appendChild(searchInput);
      searchRow.appendChild(button('检索', 'ghost', function () { runSearch(); }));
      searchRow.appendChild(button('清除', 'ghost', function () { searchInput.value = ''; results.hidden = true; results.textContent = ''; }));
      section.appendChild(searchRow);
      section.appendChild(results);

      function runSearch() {
        var q = searchInput.value.trim();
        if (!q) return;
        api(wikiPath(slug, '/search?q=' + enc(q) + '&limit=50')).then(function (body) {
          clear(results);
          results.hidden = false;
          results.appendChild(text('p', '检索 “' + q + '” · 模式 ' + body.mode + '（<3 字自动 LIKE 兜底）', 'muted'));
          if (!body.items.length) { results.appendChild(text('p', '没有命中。', 'empty')); return; }
          body.items.forEach(function (hit) {
            var item = document.createElement('div');
            item.className = 'search-hit';
            var link = document.createElement('a');
            link.href = '#/projects/' + enc(slug) + '/wiki/' + enc(hit.page.id);
            link.appendChild(highlightNode(hit.titleSnippet, 'span'));
            item.appendChild(link);
            item.appendChild(text('div', hit.page.slug + ' · r' + hit.rev + ' · ' + hit.page.updatedAt, 'meta'));
            var snippet = highlightNode(hit.snippet, 'div');
            snippet.className = 'body';
            item.appendChild(snippet);
            results.appendChild(item);
          });
        }).catch(function (error) {
          clear(results);
          results.hidden = false;
          results.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
        });
      }
      searchInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); runSearch(); }
      });

      var list = document.createElement('ul');
      list.className = 'channels';
      section.appendChild(list);
      view.appendChild(section);
      api(wikiPath(slug, '/pages?includeArchived=1')).then(function (body) {
        if (!body.items.length) { section.appendChild(text('p', '还没有页面，先建一个。', 'empty')); return; }
        body.items.forEach(function (page) {
          var item = document.createElement('li');
          var link = document.createElement('a');
          link.href = '#/projects/' + enc(slug) + '/wiki/' + enc(page.id);
          if (page.status === 'archived') link.className = 'archived';
          link.appendChild(text('span', page.title));
          link.appendChild(text('span', 'r' + page.currentRev + (page.tags.length ? ' · ' + page.tags.join(',') : ''), 'meta'));
          var chip = text('span', page.status === 'archived' ? '已归档' : 'r' + page.currentRev, 'chip');
          if (page.status === 'archived') chip.className = 'chip bad';
          link.appendChild(chip);
          item.appendChild(link);
          list.appendChild(item);
        });
      }).catch(function (error) {
        section.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
      });
    }).catch(function (error) {
      var view = $('view');
      clear(view);
      view.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    });
  }
  function renderWikiPage(slug, pageId) {
    stopAllPolls();
    state.current = slug;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = document.createElement('section');
    section.className = 'card';
    section.appendChild(text('p', t('loading'), 'muted'));
    view.appendChild(section);

    function load() {
      return api(wikiPath(slug, '/pages/' + enc(pageId))).then(function (detail) {
        var page = detail.page;
        var archived = page.status === 'archived';
        clear(section);
        section.appendChild(text('h2', page.title));
        section.appendChild(text('p', 'r' + page.currentRev + ' · ' + page.slug + ' · ' + page.updatedAt + (page.tags.length ? ' · ' + page.tags.join(',') : ''), 'muted'));

        var toolbar = document.createElement('div');
        toolbar.className = 'toolbar';
        var back = document.createElement('a');
        back.className = 'ghost';
        back.textContent = '← 百科';
        back.href = '#/projects/' + enc(slug) + '/wiki';
        toolbar.appendChild(back);
        var historyBox = document.createElement('div');
        var bodyBox = document.createElement('div');
        var diffBox = document.createElement('div');
        var editorBox = document.createElement('div');

        if (!archived) {
          toolbar.appendChild(button('编辑', 'primary', function () { openEditor(detail); }));
          toolbar.appendChild(button('归档', 'ghost', function () {
            if (!confirm('确认归档该页面？归档后只读，历史与检索仍保留。')) return;
            api(wikiPath(slug, '/pages/' + enc(pageId) + '/archive'), {
              method: 'POST',
              body: JSON.stringify({ author: 'user' })
            }).then(load).catch(function (error) { alert(error.message); });
          }));
        } else {
          toolbar.appendChild(button('恢复', 'ghost', function () {
            api(wikiPath(slug, '/pages/' + enc(pageId)), {
              method: 'PATCH',
              body: JSON.stringify({ archived: false, author: 'user' })
            }).then(load).catch(function (error) { alert(error.message); });
          }));
        }
        section.appendChild(toolbar);
        if (archived) section.appendChild(text('p', '该页面已归档：只读，历史与检索仍可用。', 'banner'));

        var layout = document.createElement('div');
        layout.className = 'wiki-layout';
        var main = document.createElement('div');
        bodyBox.className = 'wiki-body';
        bodyBox.innerHTML = renderMarkdownSafe(detail.revision.bodyMd);
        main.appendChild(bodyBox);
        main.appendChild(diffBox);
        main.appendChild(editorBox);
        layout.appendChild(main);
        historyBox.appendChild(wikiHistoryNode(slug, detail, showRevision, showDiff, load));
        var aside = document.createElement('div');
        aside.appendChild(historyBox);
        layout.appendChild(aside);
        section.appendChild(layout);

        function showRevision(rev) {
          editorBox.textContent = '';
          api(wikiPath(slug, '/pages/' + enc(pageId) + '/revisions/' + rev)).then(function (revision) {
            diffBox.textContent = '';
            clear(bodyBox);
            bodyBox.appendChild(text('p', '正在查看历史版本 r' + revision.rev + '（当前 r' + page.currentRev + '）· ' + revision.author + ' · ' + revision.createdAt, 'banner'));
            if (revision.note) bodyBox.appendChild(text('p', revision.note, 'muted'));
            var rendered = document.createElement('div');
            rendered.innerHTML = renderMarkdownSafe(revision.bodyMd);
            bodyBox.appendChild(rendered);
            bodyBox.appendChild(button('回到当前版本', 'ghost', function () {
              bodyBox.innerHTML = renderMarkdownSafe(detail.revision.bodyMd);
            }));
          }).catch(function (error) { alert(error.message); });
        }
        function showDiff(rev) {
          api(wikiPath(slug, '/pages/' + enc(pageId) + '/revisions/' + rev)).then(function (revision) {
            clear(diffBox);
            diffBox.appendChild(text('h3', '对比 r' + revision.rev + ' → 当前 r' + page.currentRev, ''));
            diffBox.appendChild(wikiDiffNode(revision.bodyMd, detail.revision.bodyMd));
          }).catch(function (error) { alert(error.message); });
        }
        function openEditor(current) {
          clear(editorBox);
          clear(diffBox);
          var form = document.createElement('form');
          form.className = 'stack';
          var titleLabel = document.createElement('label');
          titleLabel.appendChild(text('span', '标题'));
          var titleField = document.createElement('input');
          titleField.value = current.page.title;
          titleField.required = true;
          titleLabel.appendChild(titleField);
          form.appendChild(titleLabel);
          var bodyLabel = document.createElement('label');
          bodyLabel.appendChild(text('span', '正文（Markdown；预览走白名单渲染）'));
          var bodyField = document.createElement('textarea');
          bodyField.rows = 16;
          bodyField.value = current.revision.bodyMd;
          bodyLabel.appendChild(bodyField);
          form.appendChild(bodyLabel);
          var tagsLabel = document.createElement('label');
          tagsLabel.appendChild(text('span', '标签（逗号分隔）'));
          var tagsField = document.createElement('input');
          tagsField.value = current.page.tags.join(',');
          tagsLabel.appendChild(tagsField);
          form.appendChild(tagsLabel);
          var errorEl = text('p', '', 'error');
          form.appendChild(errorEl);
          var previewBox = document.createElement('div');
          previewBox.className = 'wiki-body';
          previewBox.hidden = true;
          var row = document.createElement('div');
          row.className = 'row';
          var submit = document.createElement('button');
          submit.type = 'submit';
          submit.className = 'primary';
          submit.textContent = '保存（新版本）';
          row.appendChild(submit);
          row.appendChild(button('预览', 'ghost', function () {
            previewBox.hidden = !previewBox.hidden;
            if (!previewBox.hidden) previewBox.innerHTML = renderMarkdownSafe(bodyField.value);
          }));
          row.appendChild(button('取消', 'ghost', function () { clear(editorBox); }));
          form.appendChild(row);
          form.appendChild(previewBox);
          form.addEventListener('submit', function (event) {
            event.preventDefault();
            errorEl.textContent = '';
            var tags = tagsField.value.split(',').map(function (item) { return item.trim(); }).filter(function (item) { return item.length > 0; });
            api(wikiPath(slug, '/pages/' + enc(pageId)), {
              method: 'PATCH',
              body: JSON.stringify({
                rev: current.page.currentRev,
                title: titleField.value.trim(),
                bodyMd: bodyField.value,
                tags: tags,
                author: 'user',
                note: '编辑器保存'
              })
            }).then(function () { load(); }).catch(function (error) {
              var rev = wikiConflictRev(error);
              errorEl.textContent = error.message + (rev === null ? '' : '（当前 r' + rev + '，已刷新，请重新编辑）');
              if (rev !== null) load();
            });
          });
          editorBox.appendChild(text('h3', '编辑器'));
          editorBox.appendChild(form);
        }
      }).catch(function (error) {
        clear(section);
        section.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
      });
    }
    load();
  }
`;
