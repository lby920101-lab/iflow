/**
 * 看板视图（P5 T5.7）：多板列表 / 列 + 卡片 / 按钮移动（不引拖拽库）/ 卡片详情抽屉。
 *
 * 与工具侧共用同一套 REST 与领域层；所有写操作带 rev（CAS），
 * 409 时提示最新 rev 并刷新，绝不静默覆盖。
 */
export const CLIENT_BOARD = `
  function boardPath(slug, suffix) {
    return '/v1/projects/' + enc(slug) + '/boards' + (suffix || '');
  }
  function boardCardPath(slug, boardId, cardId, suffix) {
    return boardPath(slug, '/' + enc(boardId) + '/cards/' + enc(cardId) + (suffix || ''));
  }
  function closeCardDrawer() {
    var existing = $('card-drawer');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }
  function boardWorkerLink(slug, workers, id) {
    if (!id) return text('span', '未指派');
    for (var index = 0; index < workers.length; index += 1) {
      if (workers[index].id === id) {
        var link = document.createElement('a');
        link.href = '#/projects/' + enc(slug) + '/workers/' + enc(id);
        link.textContent = workers[index].name;
        link.title = '查看工人详情';
        return link;
      }
    }
    return text('span', id);
  }
  function conflictRev(error) {
    if (error && error.payload && error.payload.error && error.payload.error.details) {
      var details = error.payload.error.details;
      if (details.expectedRev !== undefined) return details.expectedRev;
      if (details.current && details.current.rev !== undefined) return details.current.rev;
    }
    return null;
  }
  function boardCardEl(slug, boardId, item, columns, workers, reload) {
    var node = document.createElement('div');
    node.className = 'board-card' + (item.status === 'done' ? ' done' : '');
    node.appendChild(text('div', item.title, 'title'));
    var meta = document.createElement('div');
    meta.className = 'meta';
    meta.appendChild(text('span', 'rev ' + item.rev));
    meta.appendChild(text('span', item.status === 'done' ? '已完成' : '进行中'));
    meta.appendChild(boardWorkerLink(slug, workers, item.assignee));
    if (item.deps.length) meta.appendChild(text('span', '依赖 ' + item.deps.length));
    node.appendChild(meta);

    var actions = document.createElement('div');
    actions.className = 'actions';
    var index = 0;
    for (var columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
      if (columns[columnIndex].id === item.columnId) { index = columnIndex; break; }
    }
    function moveTo(targetColumn) {
      if (!targetColumn) return;
      api(boardCardPath(slug, boardId, item.id, '/move'), {
        method: 'POST',
        body: JSON.stringify({ rev: item.rev, columnId: targetColumn.id, actor: 'user' })
      }).then(reload).catch(function (error) {
        var rev = conflictRev(error);
        alert(error.message + (rev === null ? '' : '（当前 rev=' + rev + '）'));
        reload();
      });
    }
    var left = button('← ' + (index > 0 ? columns[index - 1].name : '移列'), 'ghost', function () { moveTo(columns[index - 1]); });
    left.disabled = index <= 0;
    var right = button((index < columns.length - 1 ? columns[index + 1].name : '移列') + ' →', 'ghost', function () { moveTo(columns[index + 1]); });
    right.disabled = index >= columns.length - 1;
    actions.appendChild(left);
    actions.appendChild(right);
    actions.appendChild(button(item.status === 'done' ? '重开' : '完成', 'ghost', function () {
      api(boardCardPath(slug, boardId, item.id), {
        method: 'PATCH',
        body: JSON.stringify({ rev: item.rev, status: item.status === 'done' ? 'open' : 'done', actor: 'user' })
      }).then(reload).catch(function (error) {
        var rev = conflictRev(error);
        alert(error.message + (rev === null ? '' : '（当前 rev=' + rev + '）'));
        reload();
      });
    }));
    actions.appendChild(button('详情', 'ghost', function () { openCardDrawer(slug, boardId, item, columns, workers, reload); }));
    actions.appendChild(button('归档', 'ghost', function () {
      if (!confirm('确认归档这张卡片？归档后不可再修改。')) return;
      api(boardCardPath(slug, boardId, item.id, '/archive'), {
        method: 'POST',
        body: JSON.stringify({ rev: item.rev, actor: 'user' })
      }).then(reload).catch(function (error) { alert(error.message); });
    }));
    node.appendChild(actions);
    return node;
  }
  function openCardDrawer(slug, boardId, item, columns, workers, reload) {
    closeCardDrawer();
    var drawer = document.createElement('aside');
    drawer.id = 'card-drawer';
    drawer.className = 'drawer open';
    var close = button('关闭', 'ghost', function () { closeCardDrawer(); });
    close.className = 'ghost close';
    drawer.appendChild(close);
    drawer.appendChild(text('h2', '卡片详情'));
    drawer.appendChild(text('p', 'rev ' + item.rev + ' · ' + item.id + ' · 列 ' + item.columnId, 'muted'));

    var form = document.createElement('form');
    form.className = 'stack';
    var titleLabel = document.createElement('label');
    titleLabel.appendChild(text('span', '标题'));
    var titleInput = document.createElement('input');
    titleInput.value = item.title;
    titleInput.required = true;
    titleLabel.appendChild(titleInput);
    form.appendChild(titleLabel);

    var detailLabel = document.createElement('label');
    detailLabel.appendChild(text('span', '详情（Markdown 纯文本）'));
    var detailInput = document.createElement('textarea');
    detailInput.rows = 8;
    detailInput.value = item.detail || '';
    detailLabel.appendChild(detailInput);
    form.appendChild(detailLabel);

    var assigneeLabel = document.createElement('label');
    assigneeLabel.appendChild(text('span', '负责人（指派会给对方派工）'));
    var assigneeSelect = document.createElement('select');
    var none = document.createElement('option');
    none.value = '';
    none.textContent = '未指派';
    assigneeSelect.appendChild(none);
    workers.forEach(function (worker) {
      var option = document.createElement('option');
      option.value = worker.id;
      option.textContent = worker.name;
      if (worker.id === item.assignee) option.selected = true;
      assigneeSelect.appendChild(option);
    });
    assigneeLabel.appendChild(assigneeSelect);
    form.appendChild(assigneeLabel);

    var errorEl = text('p', '', 'error');
    form.appendChild(errorEl);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      errorEl.textContent = '';
      var payload = { rev: item.rev, title: titleInput.value.trim(), detail: detailInput.value, actor: 'user' };
      var assignee = assigneeSelect.value;
      payload.assignee = assignee === '' ? null : assignee;
      api(boardCardPath(slug, boardId, item.id), { method: 'PATCH', body: JSON.stringify(payload) })
        .then(function () { closeCardDrawer(); reload(); })
        .catch(function (error) {
          var rev = conflictRev(error);
          errorEl.textContent = error.message + (rev === null ? '' : '（当前 rev=' + rev + '，已刷新，请重新编辑）');
          reload();
        });
    });
    var save = document.createElement('button');
    save.type = 'submit';
    save.className = 'primary';
    save.textContent = '保存（CAS）';
    form.appendChild(save);
    drawer.appendChild(form);

    drawer.appendChild(text('h3', '依赖（' + item.deps.length + '）'));
    if (!item.deps.length) drawer.appendChild(text('p', '没有依赖；被依赖卡未完成时不能置为 done。', 'muted'));
    item.deps.forEach(function (depId) {
      drawer.appendChild(text('p', depId, 'mono'));
    });

    drawer.appendChild(text('h3', '活动流水'));
    api(boardPath(slug, '/' + enc(boardId) + '/activity?limit=50&cardId=' + enc(item.id)))
      .then(function (body) {
        if (!body.items.length) { drawer.appendChild(text('p', '暂无活动。', 'muted')); return; }
        body.items.forEach(function (entry) {
          drawer.appendChild(text('p', entry.at + ' · ' + entry.action + ' · rev ' + entry.rev + ' · ' + entry.actor, 'admin-meta'));
        });
      })
      .catch(function () { drawer.appendChild(text('p', '活动流水加载失败。', 'muted')); });

    document.body.appendChild(drawer);
  }
  function renderBoardList(slug) {
    stopAllPolls();
    closeCardDrawer();
    state.current = slug;
    renderProjects();
    api('/v1/projects/' + enc(slug)).then(function (project) {
      var view = $('view');
      clear(view);
      var section = document.createElement('section');
      section.className = 'card';
      section.appendChild(text('h2', '看板 · ' + project.name));
      section.appendChild(text('p', '列可排序，卡片可依赖；移动/改卡都走 rev CAS，冲突会提示最新值。', 'muted'));

      var toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      var back = document.createElement('a');
      back.className = 'ghost';
      back.textContent = '← ' + t('back');
      back.href = '#/projects/' + enc(slug);
      toolbar.appendChild(back);
      var name = document.createElement('input');
      name.placeholder = '新看板名（必填）';
      var create = button('＋ 新建看板', 'primary', function () {
        var value = name.value.trim();
        if (!value) { alert('看板名必填'); return; }
        api(boardPath(slug, ''), { method: 'POST', body: JSON.stringify({ name: value, createdBy: 'user', actor: 'user' }) })
          .then(function (board) { location.hash = '#/projects/' + enc(slug) + '/boards/' + enc(board.id); })
          .catch(function (error) { alert(error.message); });
      });
      toolbar.appendChild(name);
      toolbar.appendChild(create);
      section.appendChild(toolbar);

      var list = document.createElement('ul');
      list.className = 'channels';
      section.appendChild(list);
      view.appendChild(section);
      api(boardPath(slug, '?includeArchived=1')).then(function (body) {
        if (!body.items.length) { section.appendChild(text('p', '还没有看板，先建一个。', 'empty')); return; }
        body.items.forEach(function (board) {
          var item = document.createElement('li');
          var link = document.createElement('a');
          link.href = '#/projects/' + enc(slug) + '/boards/' + enc(board.id);
          if (board.status === 'archived') link.className = 'archived';
          link.appendChild(text('span', board.name + (board.description ? ' · ' + board.description : '')));
          var chip = text('span', board.status === 'archived' ? '已归档' : '进行中', 'chip');
          if (board.status === 'archived') chip.className = 'chip bad';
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
  function renderBoardDetail(slug, boardId) {
    stopAllPolls();
    closeCardDrawer();
    state.current = slug;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = document.createElement('section');
    section.className = 'card board';
    section.appendChild(text('p', t('loading'), 'muted'));
    view.appendChild(section);

    function load() {
      return Promise.all([
        api(boardPath(slug, '/' + enc(boardId))),
        api('/v1/projects/' + enc(slug) + '/workers')
      ]).then(function (results) {
        var detail = results[0];
        var workers = results[1].items || [];
        var board = detail.board;
        var columns = detail.columns.slice().sort(function (a, b) { return a.order - b.order; });
        var archived = board.status === 'archived';
        clear(section);
        section.appendChild(text('h2', board.name + (archived ? '（已归档）' : '')));
        section.appendChild(text('p', (board.description || '（无描述）') + ' · ' + board.id, 'muted'));

        var toolbar = document.createElement('div');
        toolbar.className = 'toolbar';
        var back = document.createElement('a');
        back.className = 'ghost';
        back.textContent = '← 看板列表';
        back.href = '#/projects/' + enc(slug) + '/boards';
        toolbar.appendChild(back);
        toolbar.appendChild(button(t('refresh'), 'ghost', function () { load(); }));
        if (archived) {
          toolbar.appendChild(button('恢复看板', 'ghost', function () {
            api(boardPath(slug, '/' + enc(boardId)), { method: 'PATCH', body: JSON.stringify({ archived: false, actor: 'user' }) })
              .then(load).catch(function (error) { alert(error.message); });
          }));
        } else {
          toolbar.appendChild(button('＋ 新建列', 'ghost', function () {
            var nameValue = prompt('新列名');
            if (!nameValue) return;
            api(boardPath(slug, '/' + enc(boardId) + '/columns'), {
              method: 'POST',
              body: JSON.stringify({ name: nameValue, actor: 'user' })
            }).then(load).catch(function (error) { alert(error.message); });
          }));
          toolbar.appendChild(button('归档看板', 'ghost', function () {
            if (!confirm('确认归档该看板？归档后只读，仍可查看。')) return;
            api(boardPath(slug, '/' + enc(boardId) + '/archive'), { method: 'POST', body: JSON.stringify({ actor: 'user' }) })
              .then(load).catch(function (error) { alert(error.message); });
          }));
        }
        section.appendChild(toolbar);
        if (archived) section.appendChild(text('p', '该看板已归档：只读，历史仍可查看。', 'banner'));

        var grid = document.createElement('div');
        grid.className = 'board-cols';
        function patchColumn(column, patch, done) {
          api(boardPath(slug, '/' + enc(boardId) + '/columns/' + enc(column.id)), {
            method: 'PATCH',
            body: JSON.stringify(Object.assign({ actor: 'user' }, patch))
          }).then(done).catch(function (error) { alert(error.message); });
        }
        columns.forEach(function (column, columnIndex) {
          var columnNode = document.createElement('div');
          columnNode.className = 'board-col';
          var cards = detail.cards.filter(function (item) { return item.columnId === column.id; })
            .sort(function (a, b) { return a.order - b.order; });
          var head = document.createElement('div');
          head.className = 'board-col-head';
          head.appendChild(text('h3', column.name + ' · ' + cards.length));
          if (!archived && columns.length > 1) {
            var leftButton = button('←', 'ghost', function () {
              patchColumn(column, { beforeColumnId: columns[columnIndex - 1].id }, load);
            });
            leftButton.disabled = columnIndex === 0;
            leftButton.title = '列左移';
            var rightButton = button('→', 'ghost', function () {
              patchColumn(column, { afterColumnId: columns[columnIndex + 1].id }, load);
            });
            rightButton.disabled = columnIndex >= columns.length - 1;
            rightButton.title = '列右移';
            head.appendChild(leftButton);
            head.appendChild(rightButton);
          }
          columnNode.appendChild(head);
          cards.forEach(function (item) {
            columnNode.appendChild(boardCardEl(slug, boardId, item, columns, workers, load));
          });
          if (!archived) {
            var addForm = document.createElement('form');
            addForm.className = 'row';
            var input = document.createElement('input');
            input.placeholder = '新卡标题';
            var add = document.createElement('button');
            add.type = 'submit';
            add.className = 'ghost';
            add.textContent = '＋';
            add.title = '加到「' + column.name + '」末尾';
            addForm.appendChild(input);
            addForm.appendChild(add);
            addForm.addEventListener('submit', function (event) {
              event.preventDefault();
              var titleValue = input.value.trim();
              if (!titleValue) return;
              api(boardPath(slug, '/' + enc(boardId) + '/cards'), {
                method: 'POST',
                body: JSON.stringify({ title: titleValue, columnId: column.id, actor: 'user' })
              }).then(function () { input.value = ''; load(); }).catch(function (error) { alert(error.message); });
            });
            columnNode.appendChild(addForm);
          }
          columnNode.appendChild(button('列设置', 'ghost', function () {
            var newName = prompt('列名（留空不改）', column.name);
            if (newName === null) return;
            var patch = { actor: 'user' };
            if (newName.trim() && newName !== column.name) patch.name = newName.trim();
            if (!patch.name) return;
            api(boardPath(slug, '/' + enc(boardId) + '/columns/' + enc(column.id)), {
              method: 'PATCH',
              body: JSON.stringify(patch)
            }).then(load).catch(function (error) { alert(error.message); });
          }));
          if (!archived) {
            columnNode.appendChild(button('删除空列', 'ghost', function () {
              if (!confirm('仅空列可删；确认删除「' + column.name + '」？')) return;
              api(boardPath(slug, '/' + enc(boardId) + '/columns/' + enc(column.id)), { method: 'DELETE' })
                .then(load).catch(function (error) { alert(error.message); });
            }));
          }
          grid.appendChild(columnNode);
        });
        section.appendChild(grid);
      }).catch(function (error) {
        clear(section);
        section.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
      });
    }
    load();
  }
`;
