/**
 * 后台工人管理 / 调度队列 / 审计
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；内容是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 */
export const CLIENT_ADMIN = `
  function stopAdminPoll() {
    if (state.adminPoll) { clearInterval(state.adminPoll); state.adminPoll = null; }
  }
  function stopQueuePoll() {
    if (state.queuePoll) { clearInterval(state.queuePoll); state.queuePoll = null; }
  }
  function money(cents) { return '¥' + (cents / 100).toFixed(2); }
  function decodeDefer(raw) {
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.code === 'string') return parsed;
    } catch (e) { /* 纯文本原因 */ }
    return { code: raw };
  }
  function adminWorkerRow(slug, item, refresh) {
    var base = '/v1/projects/' + enc(slug) + '/workers/' + enc(item.workerId);
    var row = document.createElement('div');
    row.className = 'admin-row';
    var info = document.createElement('div');
    var title = item.name + ' · ' + item.status +
      (item.attentionReason ? ' (' + item.attentionReason + ')' : '') +
      (item.waitReason ? ' (' + item.waitReason + ')' : '') +
      ' · ' + (item.model || '-');
    info.appendChild(text('div', title));
    var meta = t('today') + ' ' + money(item.todayCostCents) +
      ' · ' + t('total') + ' ' + money(item.totalCostCents) +
      (item.remainingCents === null ? '' : ' · ' + t('remaining') + ' ' + money(item.remainingCents)) +
      ' · ' + t('account') + ' ' + (item.accountName || '-') +
      ' · ' + t('lastActivity') + ' ' + (item.lastActivityAt || '-');
    info.appendChild(text('div', meta, 'admin-meta'));
    if (item.queuedRequests || item.deferredRequests) {
      info.appendChild(text('div',
        t('queue') + ' ' + item.queuedRequests + ' · ' + t('deferred') + ' ' + item.deferredRequests +
        (item.nextDeferredAt ? ' · ' + t('nextWindow') + ' ' + item.nextDeferredAt : ''), 'admin-meta'));
    }
    if (item.deferReason) info.appendChild(text('div', t('deferred') + ': ' + decodeDefer(item.deferReason).code, 'admin-meta'));
    row.appendChild(info);

    var actions = document.createElement('div');
    actions.className = 'admin-actions';
    actions.appendChild(button(t('interrupt'), 'ghost', function () {
      if (!confirm(t('confirmInterrupt'))) return;
      api(base + '/interrupt', { method: 'POST', body: JSON.stringify({}) })
        .then(refresh).catch(function (error) { alert(error.message); });
    }));
    actions.appendChild(button(t('restart'), 'ghost', function () {
      if (!confirm(t('confirmRestart'))) return;
      api('/v1/projects/' + enc(slug) + '/admin/workers/' + enc(item.workerId) + '/restart', { method: 'POST', body: JSON.stringify({}) })
        .then(refresh).catch(function (error) { alert(error.message); });
    }));
    actions.appendChild(button(t('adjustBudget'), 'ghost', function () {
      var raw = prompt(t('budgetPrompt'), item.budgetTotalCents === null ? '' : String(item.budgetTotalCents));
      if (raw === null) return;
      var cents = raw.trim() === '' ? null : Number(raw);
      if (cents !== null && (!isFinite(cents) || cents < 0 || Math.floor(cents) !== cents)) { alert('invalid cents'); return; }
      api(base + '/budget', { method: 'PATCH', body: JSON.stringify({ totalCents: cents }) })
        .then(refresh).catch(function (error) { alert(error.message); });
    }));
    var logs = document.createElement('a');
    logs.className = 'ghost';
    logs.textContent = t('logs');
    logs.href = '#/projects/' + enc(slug) + '/logs';
    actions.appendChild(logs);
    row.appendChild(actions);
    return row;
  }
  function formatWhen(iso) {
    if (!iso) return '-';
    try { return new Date(iso).toLocaleString(state.locale); } catch (e) { return iso; }
  }
  function workerStatusBadge(worker) {
    var wrap = document.createElement('span');
    wrap.className = 'worker-status status-' + worker.status;
    wrap.appendChild(text('span', '', 'status-dot ' + worker.status));
    wrap.appendChild(text('span', worker.status));
    var reason = worker.attentionReason || worker.waitReason;
    if (reason) wrap.appendChild(text('span', '· ' + reason, 'worker-status-reason'));
    return wrap;
  }
  function workerSection(title, wide) {
    var section = document.createElement('section');
    section.className = 'worker-section' + (wide ? ' worker-section-wide' : '');
    section.appendChild(text('h2', title));
    return section;
  }
  function workerKv(entries) {
    var dl = document.createElement('dl');
    dl.className = 'worker-kv';
    entries.forEach(function (entry) {
      dl.appendChild(text('dt', entry[0]));
      var dd = document.createElement('dd');
      if (entry[1] && entry[1].nodeType) dd.appendChild(entry[1]);
      else dd.textContent = String(entry[1]);
      dl.appendChild(dd);
    });
    return dl;
  }
  function workerChipList(values, emptyLabel) {
    var box = document.createElement('div');
    box.className = 'worker-chiplist';
    if (!values || !values.length) {
      box.appendChild(text('span', emptyLabel || t('notConfigured'), 'muted'));
      return box;
    }
    values.forEach(function (value) { box.appendChild(text('span', value, 'chip')); });
    return box;
  }
  function workerBackLink(slug) {
    var link = document.createElement('a');
    link.className = 'ghost';
    link.textContent = '← ' + t('workers');
    link.href = '#/projects/' + enc(slug) + '/workers';
    return link;
  }
  function renderWorkerDetail(slug, workerId) {
    stopEvents();
    stopChannelPoll();
    stopAdminPoll();
    stopQueuePoll();
    state.current = slug;
    state.page = 'workers';
    renderProjects();
    var view = $('view');
    clear(view);
    var container = document.createElement('section');
    container.className = 'worker-detail';
    container.setAttribute('aria-busy', 'true');
    container.appendChild(text('p', t('loading'), 'muted'));
    view.appendChild(container);

    function showError(error) {
      clear(container);
      container.setAttribute('aria-busy', 'false');
      var is404 = Boolean(error && error.payload && error.payload.error && error.payload.error.code === 'not_found');
      var h1 = text('h1', t('workerDetail'), 'worker-title');
      container.appendChild(h1);
      var toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      toolbar.appendChild(workerBackLink(slug));
      if (!is404) toolbar.appendChild(button(t('retry'), 'ghost', function () { renderWorkerDetail(slug, workerId); }));
      container.appendChild(toolbar);
      container.appendChild(text('p', is404 ? t('workerNotFound') : t('actionFailed') + ': ' + error.message, is404 ? 'empty' : 'error'));
    }

    Promise.all([
      api('/v1/projects/' + enc(slug) + '/workers/' + enc(workerId) + '/overview'),
      api('/v1/projects/' + enc(slug) + '/boards?includeArchived=1').catch(function () { return { items: [] }; })
    ]).then(function (results) {
      var data = results[0];
      var boards = results[1].items || [];
      var boardById = {};
      boards.forEach(function (board) { boardById[board.id] = board; });
      var worker = data.worker;

      clear(container);
      container.setAttribute('aria-busy', 'false');
      var toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      toolbar.appendChild(workerBackLink(slug));
      container.appendChild(toolbar);

      var head = document.createElement('header');
      head.className = 'worker-head';
      var avatar = text('div', (worker.name || '?').charAt(0).toUpperCase(), 'worker-avatar');
      avatar.setAttribute('aria-hidden', 'true');
      head.appendChild(avatar);

      var ident = document.createElement('div');
      ident.className = 'worker-ident';
      ident.appendChild(text('h1', worker.name, 'worker-title'));
      var badges = document.createElement('div');
      badges.className = 'worker-badges';
      badges.appendChild(workerStatusBadge(worker));
      badges.appendChild(text('span', t('kindLabel') + ': ' + worker.kind, 'chip'));
      badges.appendChild(text('span', t('presetLabel') + ': ' + (worker.presetId || '-'), 'chip'));
      badges.appendChild(text('span', t('modelLabel') + ': ' + (worker.model || '-'), 'chip'));
      ident.appendChild(badges);
      var meta = document.createElement('div');
      meta.className = 'worker-meta';
      meta.appendChild(text('span', t('created') + ' ' + formatWhen(worker.createdAt)));
      meta.appendChild(text('span', t('lastActivity') + ' ' + formatWhen(worker.lastActivityAt)));
      meta.appendChild(text('span', t('listenLevel') + ' ' + ((worker.listenPolicy && worker.listenPolicy.level) || '-')));
      ident.appendChild(meta);
      head.appendChild(ident);

      var actionError = text('p', '', 'form-error worker-error');
      actionError.hidden = true;
      actionError.setAttribute('role', 'alert');
      var actions = document.createElement('div');
      actions.className = 'worker-actions';
      function showActionError(error) {
        actionError.hidden = false;
        actionError.textContent = t('actionFailed') + ': ' + error.message;
      }
      function clearActionError() {
        actionError.hidden = true;
        actionError.textContent = '';
      }
      function runAction(buttonEl, request) {
        var previous = buttonEl.textContent;
        buttonEl.disabled = true;
        buttonEl.textContent = t('working');
        clearActionError();
        request().then(function () {
          renderWorkerDetail(slug, workerId);
        }).catch(function (error) {
          showActionError(error);
          buttonEl.disabled = false;
          buttonEl.textContent = previous;
        });
      }

      if (worker.status === 'paused') {
        var resumeButton = button(t('resume'), 'ghost', function () {
          runAction(resumeButton, function () {
            return api('/v1/projects/' + enc(slug) + '/workers/' + enc(workerId) + '/status', {
              method: 'POST',
              body: JSON.stringify({ status: 'idle', statusVersion: worker.statusVersion })
            });
          });
        });
        resumeButton.setAttribute('aria-label', t('resume') + ' ' + worker.name);
        actions.appendChild(resumeButton);
      } else {
        var pauseButton = button(t('pause'), 'ghost', function () {
          runAction(pauseButton, function () {
            return api('/v1/projects/' + enc(slug) + '/workers/' + enc(workerId) + '/status', {
              method: 'POST',
              body: JSON.stringify({ status: 'paused', statusVersion: worker.statusVersion })
            });
          });
        });
        pauseButton.setAttribute('aria-label', t('pause') + ' ' + worker.name);
        actions.appendChild(pauseButton);
      }
      var restartButton = button(t('restart'), 'ghost', function () {
        if (!confirm(t('confirmRestart'))) return;
        runAction(restartButton, function () {
          return api('/v1/projects/' + enc(slug) + '/admin/workers/' + enc(workerId) + '/restart', {
            method: 'POST',
            body: JSON.stringify({})
          });
        });
      });
      restartButton.setAttribute('aria-label', t('restart') + ' ' + worker.name);
      actions.appendChild(restartButton);
      var deleteButton = button(t('deleteWorker'), 'ghost danger', function () { openDeleteDialog(); });
      deleteButton.setAttribute('aria-label', t('deleteWorker') + ' ' + worker.name);
      actions.appendChild(deleteButton);
      head.appendChild(actions);
      container.appendChild(head);
      container.appendChild(actionError);

      function openDeleteDialog() {
        var overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.id = 'delete-worker-overlay';
        var dialog = document.createElement('div');
        dialog.className = 'modal-card';
        dialog.id = 'delete-worker-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'delete-worker-title');
        dialog.setAttribute('aria-describedby', 'delete-worker-body');
        var title = text('h2', t('deleteWorkerTitle'));
        title.id = 'delete-worker-title';
        dialog.appendChild(title);
        var bodyText = text('p', t('deleteWorkerBody'), 'muted');
        bodyText.id = 'delete-worker-body';
        dialog.appendChild(bodyText);
        var label = document.createElement('label');
        label.appendChild(text('span', t('deleteWorkerHint').replace('{name}', worker.name)));
        var input = document.createElement('input');
        input.id = 'delete-worker-name';
        input.autocomplete = 'off';
        input.placeholder = worker.name;
        input.setAttribute('aria-describedby', 'delete-worker-body');
        label.appendChild(input);
        dialog.appendChild(label);
        var errorEl = text('p', '', 'form-error');
        errorEl.hidden = true;
        errorEl.setAttribute('role', 'alert');
        dialog.appendChild(errorEl);
        var dialogActions = document.createElement('div');
        dialogActions.className = 'modal-actions';
        var confirmButton = button(t('confirm'), 'primary', function () { submit(); });
        confirmButton.id = 'delete-worker-confirm';
        confirmButton.disabled = true;
        var cancelButton = button(t('cancel'), 'ghost', function () { close(); });
        dialogActions.appendChild(cancelButton);
        dialogActions.appendChild(confirmButton);
        dialog.appendChild(dialogActions);
        document.body.appendChild(overlay);
        overlay.appendChild(dialog);
        input.addEventListener('input', function () {
          confirmButton.disabled = input.value !== worker.name;
        });
        var closed = false;
        function close() {
          if (closed) return;
          closed = true;
          document.removeEventListener('keydown', onDocumentKey);
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          deleteButton.focus();
        }
        function onDocumentKey(event) {
          if (event.key === 'Escape') { event.preventDefault(); close(); }
        }
        function setBusy(busy) {
          confirmButton.disabled = busy || input.value !== worker.name;
          cancelButton.disabled = busy;
          input.disabled = busy;
          confirmButton.textContent = busy ? t('working') : t('confirm');
        }
        function submit() {
          if (confirmButton.disabled) return;
          errorEl.hidden = true;
          setBusy(true);
          api('/v1/projects/' + enc(slug) + '/admin/workers/' + enc(workerId), {
            method: 'DELETE',
            body: JSON.stringify({ confirmName: worker.name })
          }).then(function () {
            close();
            toast(t('deleteSuccess'));
            location.hash = '#/projects/' + enc(slug) + '/workers';
          }).catch(function (error) {
            var details = error && error.payload && error.payload.error ? error.payload.error.details : null;
            if (details && details.code === 'worker_busy') {
              errorEl.textContent = t('deleteWorkerBusy') + (details.reason ? ' (' + details.reason + ')' : '') + '。' + t('deleteWorkerBusyHint');
            } else {
              errorEl.textContent = t('actionFailed') + ': ' + error.message;
            }
            errorEl.hidden = false;
            setBusy(false);
            input.focus();
          });
        }
        overlay.addEventListener('click', function (event) {
          if (event.target === overlay) close();
        });
        dialog.addEventListener('keydown', function (event) {
          trapTab(event, dialog);
        });
        document.addEventListener('keydown', onDocumentKey);
        input.focus();
      }

      var personaSection = workerSection(t('persona'), true);
      if (worker.persona) personaSection.appendChild(text('pre', worker.persona, 'worker-pre'));
      else personaSection.appendChild(text('p', t('notConfigured'), 'worker-empty'));
      container.appendChild(personaSection);

      var grid = document.createElement('div');
      grid.className = 'worker-grid';
      container.appendChild(grid);

      var toolsSection = workerSection(t('tools'));
      toolsSection.appendChild(workerKv([
        [t('sourceLabel'), data.tools.source === 'worker' ? t('toolsSnapshot') : data.tools.source],
        ['allow', workerChipList(data.tools.allow)],
        ['deny', workerChipList(data.tools.deny)]
      ]));
      if (data.tools.source === 'worker') toolsSection.appendChild(text('p', t('toolsSnapshotNote'), 'worker-note'));
      toolsSection.appendChild(text('p', t('toolsNote'), 'worker-note'));
      grid.appendChild(toolsSection);

      var permissionSection = workerSection(t('permissions'));
      var permBox = document.createElement('div');
      permBox.className = 'worker-perm';
      Object.keys(data.permissions).forEach(function (key) {
        var row = document.createElement('div');
        row.appendChild(text('span', data.permissions[key] ? '✓' : '✗', data.permissions[key] ? 'yes' : 'no'));
        row.appendChild(text('span', key));
        permBox.appendChild(row);
      });
      permissionSection.appendChild(permBox);
      grid.appendChild(permissionSection);

      var skillsSection = workerSection(t('skills'));
      skillsSection.appendChild(text('p', t('declaredSkills'), 'member-section'));
      skillsSection.appendChild(workerChipList(data.skills.declared));
      skillsSection.appendChild(text('p', t('availableSkills'), 'member-section'));
      skillsSection.appendChild(workerChipList(data.skills.available));
      skillsSection.appendChild(text('p', t('derivationLabel') + ': ' + data.skills.derivation, 'worker-note'));
      grid.appendChild(skillsSection);

      var budgetSection = workerSection(t('budget') + ' / ' + t('usage'));
      if (data.budget) {
        budgetSection.appendChild(workerKv([
          [t('total'), data.budget.totalCents === null ? '-' : money(data.budget.totalCents)],
          [t('remaining'), data.budget.remainingCents === null ? '-' : money(data.budget.remainingCents)],
          [t('perTask'), data.budget.perTaskCents === null ? '-' : money(data.budget.perTaskCents)],
          [t('period'), data.budget.period],
          [t('spent'), money(data.budget.spentCents)],
          [t('today'), money(data.usage.todayCents)],
          [t('week'), money(data.usage.weekCents)],
          [t('total') + ' / ' + t('usage'), money(data.usage.totalCents)]
        ]));
      } else {
        budgetSection.appendChild(text('p', t('noBudget'), 'worker-empty'));
        budgetSection.appendChild(workerKv([
          [t('today'), money(data.usage.todayCents)],
          [t('week'), money(data.usage.weekCents)],
          [t('total') + ' / ' + t('usage'), money(data.usage.totalCents)]
        ]));
      }
      grid.appendChild(budgetSection);

      var sessionsSection = workerSection(t('sessions'), true);
      if (!data.sessions.length) {
        sessionsSection.appendChild(text('p', t('noSessions'), 'worker-empty'));
      } else {
        var sessionsList = document.createElement('ul');
        sessionsList.className = 'worker-list';
        data.sessions.forEach(function (session) {
          var item = document.createElement('li');
          item.className = 'worker-list-item';
          var top = document.createElement('div');
          top.appendChild(text('span', session.sessionId, 'mono'));
          top.appendChild(text('span', session.endedAt ? t('sessionEnded') : t('sessionOpen'), 'badge ' + (session.endedAt ? 'dead' : 'running')));
          item.appendChild(top);
          item.appendChild(text('div', 'started ' + formatWhen(session.startedAt) + ' · ended ' + formatWhen(session.endedAt) + ' · exit ' + (session.exitReason || '-'), 'admin-meta'));
          sessionsList.appendChild(item);
        });
        sessionsSection.appendChild(sessionsList);
      }
      grid.appendChild(sessionsSection);

      var cardsSection = workerSection(t('cards'), true);
      if (!data.cards.length) {
        cardsSection.appendChild(text('p', t('noCards'), 'worker-empty'));
      } else {
        var cardsList = document.createElement('ul');
        cardsList.className = 'worker-list';
        data.cards.forEach(function (card) {
          var item = document.createElement('li');
          item.className = 'worker-list-item';
          var link = document.createElement('a');
          link.href = '#/projects/' + enc(slug) + '/boards/' + enc(card.boardId);
          link.textContent = card.title;
          item.appendChild(link);
          var meta = document.createElement('div');
          meta.className = 'admin-meta';
          meta.appendChild(text('span', card.boardName + ' · ' + card.columnName));
          meta.appendChild(text('span', ' · ' + card.status, 'badge ' + (card.status === 'done' ? 'dead' : 'queued')));
          var board = boardById[card.boardId];
          if (board && board.archivedAt) meta.appendChild(text('span', ' · ' + t('archivedBoard'), 'badge dead'));
          item.appendChild(meta);
          cardsList.appendChild(item);
        });
        cardsSection.appendChild(cardsList);
      }
      grid.appendChild(cardsSection);

      var channelsSection = workerSection(t('channels'), true);
      if (!data.channels.length) {
        channelsSection.appendChild(text('p', t('noChannels'), 'worker-empty'));
      } else {
        var channelsList = document.createElement('ul');
        channelsList.className = 'worker-list';
        data.channels.forEach(function (channel) {
          var item = document.createElement('li');
          item.className = 'worker-list-item';
          var link = document.createElement('a');
          link.href = '#/projects/' + enc(slug) + '/channels/' + enc(channel.channelId);
          link.textContent = '#' + channel.name;
          item.appendChild(link);
          var meta = document.createElement('div');
          meta.className = 'admin-meta';
          meta.appendChild(text('span', t('listenLevel') + ': ' + channel.listenLevel));
          if (channel.archivedAt) meta.appendChild(text('span', ' · ' + t('archivedChannel'), 'badge dead'));
          item.appendChild(meta);
          channelsList.appendChild(item);
        });
        channelsSection.appendChild(channelsList);
      }
      grid.appendChild(channelsSection);
    }).catch(showError);
  }

  function renderAdminWorkers(slug) {
    stopEvents();
    stopChannelPoll();
    stopQueuePoll();
    stopAdminPoll();
    state.current = slug;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = card(t('workers') + ' · ' + slug);
    var list = document.createElement('div');
    list.id = 'admin-list';
    list.appendChild(text('p', t('loading'), 'muted'));
    section.appendChild(list);
    var toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    var back = document.createElement('a');
    back.className = 'ghost';
    back.textContent = t('back');
    back.href = '#/projects/' + enc(slug);
    toolbar.appendChild(back);
    var dispatchLink = document.createElement('a');
    dispatchLink.className = 'ghost';
    dispatchLink.textContent = t('dispatch');
    dispatchLink.href = '#/projects/' + enc(slug) + '/dispatch';
    toolbar.appendChild(dispatchLink);
    toolbar.appendChild(button(t('refresh'), 'ghost', function () { load(); }));
    section.appendChild(toolbar);
    var auditBox = document.createElement('div');
    auditBox.id = 'audit-box';
    section.appendChild(auditBox);
    view.appendChild(section);

    function load() {
      api('/v1/projects/' + enc(slug) + '/admin/workers').then(function (body) {
        var box = $('admin-list');
        if (!box) return;
        clear(box);
        if (!body.items.length) { box.appendChild(text('p', t('noWorkers'), 'empty')); }
        body.items.forEach(function (item) { box.appendChild(adminWorkerRow(slug, item, load)); });
      }).catch(function (error) {
        var box = $('admin-list');
        if (box) { clear(box); box.appendChild(text('p', t('error') + ': ' + error.message, 'error')); }
      });
      api('/v1/projects/' + enc(slug) + '/admin/audit?limit=20').then(function (body) {
        var box = $('audit-box');
        if (!box) return;
        clear(box);
        if (!body.items.length) return;
        box.appendChild(text('h3', t('audit')));
        var ul = document.createElement('ul');
        ul.className = 'events';
        body.items.forEach(function (entry) {
          var li = document.createElement('li');
          li.appendChild(text('span', '#' + entry.seq, 'seq'));
          li.appendChild(text('span', entry.type + ' · ' + entry.at));
          ul.appendChild(li);
        });
        box.appendChild(ul);
      }).catch(function () { /* 审计拉取失败不遮挡主列表 */ });
    }
    load();
    state.adminPoll = setInterval(load, 3000);
  }
  function dispatchRow(request) {
    var row = document.createElement('div');
    row.className = 'queue-row';
    var badge = document.createElement('span');
    badge.className = 'badge ' + request.status;
    badge.textContent = request.status;
    row.appendChild(badge);
    row.appendChild(text('span', request.priority, 'mono'));
    row.appendChild(text('span', '#' + request.attempts, 'mono'));
    var detail = document.createElement('div');
    detail.appendChild(text('div', request.id + ' · ' + request.source + ' · ' + request.createdAt, 'mono'));
    var defer = decodeDefer(request.deferReason);
    if (defer) {
      detail.appendChild(text('div', t('deferred') + ': ' + defer.code + (defer.nextAt ? ' · ' + t('nextWindow') + ' ' + defer.nextAt : ''), 'admin-meta'));
    }
    row.appendChild(detail);
    return row;
  }
  function renderDispatch(slug) {
    stopEvents();
    stopChannelPoll();
    stopAdminPoll();
    stopQueuePoll();
    state.current = slug;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = card(t('dispatch') + ' · ' + slug);
    var toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    var back = document.createElement('a');
    back.className = 'ghost';
    back.textContent = t('back');
    back.href = '#/projects/' + enc(slug);
    toolbar.appendChild(back);
    toolbar.appendChild(button(t('refresh'), 'ghost', function () { load(); }));
    section.appendChild(toolbar);
    var summary = text('p', t('loading'), 'muted');
    section.appendChild(summary);
    var queueBox = document.createElement('div');
    queueBox.id = 'queue-box';
    section.appendChild(queueBox);
    var leaseBox = document.createElement('div');
    leaseBox.id = 'lease-box';
    section.appendChild(leaseBox);
    var releaseBox = document.createElement('div');
    releaseBox.id = 'release-box';
    section.appendChild(releaseBox);
    view.appendChild(section);

    function load() {
      api('/v1/projects/' + enc(slug) + '/dispatch/queue').then(function (body) {
        var summaryEl = section.querySelector('p.muted');
        if (summaryEl) {
          summaryEl.textContent = t('queue') + ' ' + body.requests.length + ' · ' + t('leases') + ' ' + body.leases.length +
            ' · ' + t('concurrency') + ' ' + body.activeLeaseCount + '/' + body.maxConcurrentWorkers;
        }
        var queue = $('queue-box');
        if (queue) {
          clear(queue);
          if (!body.requests.length) queue.appendChild(text('p', t('noQueue'), 'empty'));
          body.requests.forEach(function (request) { queue.appendChild(dispatchRow(request)); });
        }
        var leases = $('lease-box');
        if (leases) {
          clear(leases);
          if (body.leases.length) {
            leases.appendChild(text('h3', t('leases')));
            body.leases.forEach(function (lease) {
              leases.appendChild(text('p', lease.workerId + ' · requests ' + lease.requestIds.length + ' · expires ' + lease.expiresAt, 'admin-meta'));
            });
          }
        }
        var release = $('release-box');
        if (release) {
          clear(release);
          var deferred = body.requests.filter(function (request) { return request.status === 'deferred'; });
          var workerIds = [];
          deferred.forEach(function (request) { if (workerIds.indexOf(request.workerId) < 0) workerIds.push(request.workerId); });
          workerIds.forEach(function (workerId) {
            release.appendChild(button(t('dispatchNow') + ' · ' + workerId, 'ghost', function () {
              api('/v1/projects/' + enc(slug) + '/admin/workers/' + enc(workerId) + '/dispatch-now', { method: 'POST', body: JSON.stringify({}) })
                .then(function (result) { alert(t('dispatchNow') + ': ' + result.released); load(); })
                .catch(function (error) { alert(error.message); });
            }));
          });
        }
      }).catch(function (error) {
        var queue = $('queue-box');
        if (queue) { clear(queue); queue.appendChild(text('p', t('error') + ': ' + error.message, 'error')); }
      });
    }
    load();
    state.queuePoll = setInterval(load, 2000);
  }
`;
