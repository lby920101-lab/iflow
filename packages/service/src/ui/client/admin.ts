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
  function workerStatusText(status) {
    var keys = { idle: 'statusIdle', running: 'statusRunning', waiting: 'statusWaiting', attention: 'statusAttention', paused: 'statusPaused' };
    return keys[status] ? t(keys[status]) : String(status);
  }
  function workerKindText(kind) {
    return kind === 'hr' ? t('kindHr') : t('kindNormal');
  }
  function turnReasonText(reason) {
    if (reason === 'deep_context') return t('reasonDeepContext');
    if (reason === 'cold_miss') return t('reasonColdMiss');
    if (reason === 'many_steps') return t('reasonManySteps');
    if (reason === 'output_heavy') return t('reasonOutputHeavy');
    return t('reasonNormal');
  }
  function workerSourceText(source) {
    if (source === 'template') return t('sourceTemplate');
    if (source === 'none') return t('sourceNone');
    if (source === 'worker') return t('toolsSnapshot');
    return String(source);
  }
  function workerExitText(reason) {
    if (!reason) return '-';
    var keys = {
      turn_end: 'exitTurnEnd', interrupted: 'exitInterrupted', disposed: 'exitDisposed',
      crashed: 'exitCrashed', restarted: 'exitRestarted'
    };
    return keys[reason] ? t(keys[reason]) : String(reason);
  }
  function workerCardStatusText(status) {
    if (status === 'done') return t('cardDone');
    if (status === 'open') return t('cardOpen');
    return String(status);
  }
  function workerPeriodText(period) {
    var keys = { total: 'periodTotal', day: 'periodDay', week: 'periodWeek', month: 'periodMonth' };
    return keys[period] ? t(keys[period]) : String(period);
  }
  function workerPermissionText(key) {
    var keys = {
      createWorker: 'permCreateWorker', interruptOthers: 'permInterruptOthers',
      manageTemplates: 'permManageTemplates', manageHandoffs: 'permManageHandoffs',
      archiveChannel: 'permArchiveChannel', interruptChannel: 'permInterruptChannel'
    };
    return keys[key] ? t(keys[key]) : key;
  }
  function detachModalLifecycle(state) {
    document.removeEventListener('keydown', state.onKey);
    window.removeEventListener('hashchange', state.onRoute);
    window.removeEventListener('popstate', state.onRoute);
    var app = document.querySelector('.app');
    if (app) app.inert = false;
  }
  function openSimpleConfirm(options) {
    var app = document.querySelector('.app');
    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    var dialog = document.createElement('div');
    dialog.className = 'modal-card';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'confirm-dialog-title');
    dialog.setAttribute('aria-describedby', 'confirm-dialog-body');
    var title = text('h2', options.title);
    title.id = 'confirm-dialog-title';
    dialog.appendChild(title);
    var bodyText = text('p', options.body, 'muted');
    bodyText.id = 'confirm-dialog-body';
    dialog.appendChild(bodyText);
    var errorEl = text('p', '', 'form-error');
    errorEl.hidden = true;
    errorEl.setAttribute('role', 'alert');
    dialog.appendChild(errorEl);
    var actions = document.createElement('div');
    actions.className = 'modal-actions';
    var label = options.confirmLabel || t('confirm');
    var confirmButton = button(label, 'primary' + (options.danger ? ' danger' : ''), function () { submit(); });
    confirmButton.id = 'confirm-dialog-confirm';
    var cancelButton = button(t('cancel'), 'ghost', function () { close(); });
    actions.appendChild(cancelButton);
    actions.appendChild(confirmButton);
    dialog.appendChild(actions);
    var returnFocus = document.activeElement;
    var closed = false;
    var busy = false;
    var lifecycle = { onKey: null, onRoute: null };
    function close() {
      if (closed) return;
      closed = true;
      detachModalLifecycle(lifecycle);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (returnFocus && document.body.contains(returnFocus)) returnFocus.focus();
    }
    function setBusy(next) {
      busy = next;
      confirmButton.disabled = next;
      cancelButton.disabled = next;
      confirmButton.textContent = next ? t('working') : label;
    }
    function submit() {
      if (busy) return;
      errorEl.hidden = true;
      setBusy(true);
      Promise.resolve().then(options.onConfirm).then(function () {
        close();
      }).catch(function (error) {
        errorEl.textContent = t('actionFailed') + ': ' + (error && error.message ? error.message : String(error));
        errorEl.hidden = false;
        setBusy(false);
        confirmButton.focus();
      });
    }
    lifecycle.onKey = function (event) {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
    };
    lifecycle.onRoute = function () { close(); };
    overlay.addEventListener('click', function (event) { if (event.target === overlay) close(); });
    dialog.addEventListener('keydown', function (event) { trapTab(event, dialog); });
    document.addEventListener('keydown', lifecycle.onKey);
    window.addEventListener('hashchange', lifecycle.onRoute);
    window.addEventListener('popstate', lifecycle.onRoute);
    document.body.appendChild(overlay);
    overlay.appendChild(dialog);
    if (app) app.inert = true;
    confirmButton.focus();
  }
  function adminWorkerRow(slug, item, refresh) {
    var base = '/v1/projects/' + enc(slug) + '/workers/' + enc(item.workerId);
    var row = document.createElement('div');
    row.className = 'admin-row';
    var info = document.createElement('div');
    var title = item.name + ' · ' + workerStatusText(item.status) +
      (item.attentionReason ? ' (' + item.attentionReason + ')' : '') +
      (item.waitReason ? ' (' + item.waitReason + ')' : '') +
      ' · ' + (item.model || '-');
    var detailHref = '#/projects/' + enc(slug) + '/workers/' + enc(item.workerId);
    var titleLine = document.createElement('div');
    titleLine.className = 'admin-title';
    var avatarLink = document.createElement('a');
    avatarLink.className = 'admin-avatar-link';
    avatarLink.href = detailHref;
    avatarLink.title = t('workerDetail');
    avatarLink.appendChild(avatarFor(item.name, 'md'));
    titleLine.appendChild(avatarLink);
    titleLine.appendChild(statusDot(item.status));
    titleLine.appendChild(text('span', title, 'admin-title-text'));
    info.appendChild(titleLine);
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
    var detail = document.createElement('a');
    detail.className = 'ghost';
    detail.textContent = t('details');
    detail.href = detailHref;
    actions.appendChild(detail);
    actions.appendChild(button(t('interrupt'), 'ghost', function () {
      openSimpleConfirm({
        title: t('interrupt'),
        body: t('confirmInterrupt'),
        confirmLabel: t('interrupt'),
        onConfirm: function () {
          return api(base + '/interrupt', { method: 'POST', body: JSON.stringify({}) }).then(refresh);
        }
      });
    }));
    actions.appendChild(button(t('restart'), 'ghost', function () {
      openSimpleConfirm({
        title: t('restart'),
        body: t('confirmRestart'),
        confirmLabel: t('restart'),
        onConfirm: function () {
          return api('/v1/projects/' + enc(slug) + '/admin/workers/' + enc(item.workerId) + '/restart', {
            method: 'POST',
            body: JSON.stringify({})
          }).then(refresh);
        }
      });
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
    wrap.className = 'worker-status chip status-' + worker.status;
    wrap.appendChild(text('span', '', 'status-dot ' + worker.status));
    wrap.appendChild(text('span', workerStatusText(worker.status)));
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
      var avatar = avatarFor(worker.name, 'lg');
      head.appendChild(avatar);

      var ident = document.createElement('div');
      ident.className = 'worker-ident';
      ident.appendChild(text('h1', worker.name, 'worker-title'));
      var badges = document.createElement('div');
      badges.className = 'worker-badges';
      badges.appendChild(workerStatusBadge(worker));
      badges.appendChild(text('span', t('kindLabel') + ': ' + workerKindText(worker.kind), 'chip chip-kind' + (worker.kind === 'hr' ? ' chip-kind-hr' : '')));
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
        openSimpleConfirm({
          title: t('restart'),
          body: t('confirmRestart'),
          confirmLabel: t('restart'),
          onConfirm: function () {
            return api('/v1/projects/' + enc(slug) + '/admin/workers/' + enc(workerId) + '/restart', {
              method: 'POST',
              body: JSON.stringify({})
            }).then(function () {
              renderWorkerDetail(slug, workerId);
            });
          }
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
        var app = document.querySelector('.app');
        var returnFocus = deleteButton;
        input.addEventListener('input', function () {
          confirmButton.disabled = input.value !== worker.name;
        });
        var closed = false;
        function close() {
          if (closed) return;
          closed = true;
          document.removeEventListener('keydown', onDocumentKey);
          window.removeEventListener('hashchange', onRoute);
          window.removeEventListener('popstate', onRoute);
          if (app) app.inert = false;
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (returnFocus && document.body.contains(returnFocus)) returnFocus.focus();
        }
        function onDocumentKey(event) {
          if (event.key === 'Escape') { event.preventDefault(); close(); }
        }
        function onRoute() {
          close();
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
        window.addEventListener('hashchange', onRoute);
        window.addEventListener('popstate', onRoute);
        if (app) app.inert = true;
        input.focus();
      }

      var personaSection = workerSection(t('persona'), true);
      if (worker.persona) personaSection.appendChild(text('pre', worker.persona, 'worker-pre'));
      else personaSection.appendChild(text('p', t('notConfigured'), 'empty empty-compact'));
      container.appendChild(personaSection);

      var roleplaySection = workerSection(t('roleplay'), true);
      roleplaySection.id = 'roleplay-section';
      if (!data.roleplay || typeof data.roleplay.enabled !== 'boolean') {
        roleplaySection.appendChild(text('p', t('roleplayUnsupported'), 'empty empty-compact'));
      } else {
        var roleplayState = text('span', '', 'chip chip-roleplay-off');
        roleplayState.id = 'roleplay-state';
        roleplaySection.appendChild(roleplayState);
        var roleplayForm = document.createElement('div');
        roleplayForm.className = 'roleplay-form';
        var toggleLabel = document.createElement('label');
        toggleLabel.className = 'roleplay-toggle';
        var roleplayEnabled = document.createElement('input');
        roleplayEnabled.type = 'checkbox';
        roleplayEnabled.id = 'roleplay-enabled';
        roleplayEnabled.checked = data.roleplay.enabled;
        toggleLabel.appendChild(roleplayEnabled);
        toggleLabel.appendChild(text('span', t('roleplayEnabled')));
        roleplayForm.appendChild(toggleLabel);
        var styleLabel = document.createElement('label');
        styleLabel.className = 'roleplay-style';
        styleLabel.appendChild(text('span', t('roleplayStyle')));
        var roleplayStyle = document.createElement('textarea');
        roleplayStyle.id = 'roleplay-style';
        roleplayStyle.rows = 3;
        roleplayStyle.maxLength = 4000;
        roleplayStyle.value = data.roleplay.style || '';
        styleLabel.appendChild(roleplayStyle);
        var roleplayCount = text('span', '', 'roleplay-count');
        roleplayCount.id = 'roleplay-count';
        styleLabel.appendChild(roleplayCount);
        roleplayForm.appendChild(styleLabel);
        var roleplayEmpty = text('p', t('roleplayEmptyHint'), 'worker-note');
        roleplayEmpty.id = 'roleplay-empty-hint';
        roleplayEmpty.hidden = true;
        roleplayForm.appendChild(roleplayEmpty);
        roleplayForm.appendChild(text('p', t('roleplayRuntimeHint'), 'worker-note'));
        var roleplayActions = document.createElement('div');
        roleplayActions.className = 'roleplay-actions';
        var roleplaySave = button(t('roleplaySave'), 'primary', function () { saveRoleplay(); });
        roleplaySave.id = 'roleplay-save';
        var roleplayReset = button(t('roleplayReset'), 'ghost', function () { resetRoleplay(); });
        roleplayReset.id = 'roleplay-reset';
        roleplayActions.appendChild(roleplaySave);
        roleplayActions.appendChild(roleplayReset);
        roleplayForm.appendChild(roleplayActions);
        var roleplayStatus = text('p', '', 'roleplay-status');
        roleplayStatus.id = 'roleplay-status';
        roleplayStatus.setAttribute('aria-live', 'polite');
        roleplayForm.appendChild(roleplayStatus);
        roleplaySection.appendChild(roleplayForm);

        var savedRoleplay = { enabled: data.roleplay.enabled, style: data.roleplay.style || '' };
        var roleplaySaving = false;
        function currentRoleplay() {
          return { enabled: roleplayEnabled.checked, style: roleplayStyle.value };
        }
        function roleplayDirty() {
          var current = currentRoleplay();
          return current.enabled !== savedRoleplay.enabled || current.style !== savedRoleplay.style;
        }
        function syncRoleplay() {
          roleplayStyle.disabled = !roleplayEnabled.checked || roleplaySaving;
          roleplayEnabled.disabled = roleplaySaving;
          roleplayCount.textContent = roleplayStyle.value.length + ' / 4000';
          roleplayEmpty.hidden = !(roleplayEnabled.checked && roleplayStyle.value.trim() === '');
          roleplaySave.disabled = roleplaySaving || !roleplayDirty();
          roleplayReset.disabled = roleplaySaving || !roleplayDirty();
          roleplayState.textContent = roleplayEnabled.checked ? t('roleplayOn') : t('roleplayOff');
          roleplayState.className = 'chip ' + (roleplayEnabled.checked ? 'chip-roleplay-on' : 'chip-roleplay-off');
        }
        function resetRoleplay() {
          roleplayEnabled.checked = savedRoleplay.enabled;
          roleplayStyle.value = savedRoleplay.style;
          roleplayStatus.textContent = '';
          roleplayStatus.className = 'roleplay-status';
          syncRoleplay();
        }
        function saveRoleplay() {
          if (roleplaySaving || !roleplayDirty()) return;
          roleplaySaving = true;
          roleplayStatus.textContent = t('working');
          roleplayStatus.className = 'roleplay-status';
          syncRoleplay();
          var value = roleplayStyle.value;
          api('/v1/projects/' + enc(slug) + '/workers/' + enc(workerId), {
            method: 'PATCH',
            body: JSON.stringify({
              roleplay: { enabled: roleplayEnabled.checked, style: value.trim() === '' ? null : value }
            })
          }).then(function (updated) {
            roleplaySaving = false;
            savedRoleplay.enabled = updated.roleplay.enabled;
            savedRoleplay.style = updated.roleplay.style || '';
            roleplayEnabled.checked = savedRoleplay.enabled;
            roleplayStyle.value = savedRoleplay.style;
            data.roleplay = updated.roleplay;
            roleplayStatus.textContent = t('roleplaySaved');
            roleplayStatus.className = 'roleplay-status ok';
            syncRoleplay();
          }).catch(function (error) {
            roleplaySaving = false;
            roleplayStatus.textContent = t('actionFailed') + ': ' + error.message;
            roleplayStatus.className = 'roleplay-status error';
            syncRoleplay();
          });
        }
        roleplayEnabled.addEventListener('change', syncRoleplay);
        roleplayStyle.addEventListener('input', syncRoleplay);
        syncRoleplay();
      }
      container.appendChild(roleplaySection);

      var grid = document.createElement('div');
      grid.className = 'worker-grid';
      container.appendChild(grid);

      var toolsSection = workerSection(t('tools'));
      toolsSection.appendChild(workerKv([
        [t('sourceLabel'), workerSourceText(data.tools.source)],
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
        row.appendChild(text('span', workerPermissionText(key)));
        permBox.appendChild(row);
      });
      permissionSection.appendChild(permBox);
      grid.appendChild(permissionSection);

      var skillsSection = workerSection(t('skills'));
      skillsSection.appendChild(text('p', t('selectedSkillsLabel'), 'member-section'));
      skillsSection.appendChild(workerChipList(data.skills.selected));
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
          [t('period'), workerPeriodText(data.budget.period)],
          [t('spent'), money(data.budget.spentCents)],
          [t('today'), money(data.usage.todayCents)],
          [t('week'), money(data.usage.weekCents)],
          [t('total') + ' / ' + t('usage'), money(data.usage.totalCents)]
        ]));
      } else {
        budgetSection.appendChild(text('p', t('noBudget'), 'empty empty-compact'));
        budgetSection.appendChild(workerKv([
          [t('today'), money(data.usage.todayCents)],
          [t('week'), money(data.usage.weekCents)],
          [t('total') + ' / ' + t('usage'), money(data.usage.totalCents)]
        ]));
      }
      grid.appendChild(budgetSection);

      var costSection = workerSection(t('expensiveTurns'), true);
      var costTurns = data.costTurns || [];
      if (!costTurns.length) {
        costSection.appendChild(text('p', t('noCostTurns'), 'empty empty-compact'));
      } else {
        var costList = document.createElement('div');
        costList.className = 'worker-turns';
        costTurns.forEach(function (turn) {
          var row = document.createElement('div');
          row.className = 'worker-turn';
          var head = document.createElement('div');
          head.className = 'worker-turn-head';
          head.appendChild(text('strong', '#' + turn.turn + ' · ' + money(turn.costCents)));
          head.appendChild(text('span', turnReasonText(turn.reason), 'chip'));
          row.appendChild(head);
          row.appendChild(text('p', t('contextTokens') + ' ' + turn.contextTokens +
            ' · ' + t('steps') + ' ' + turn.steps +
            ' · ' + t('coldMiss') + ' ' + turn.coldMiss, 'admin-meta'));
          costList.appendChild(row);
        });
        costSection.appendChild(costList);
      }
      grid.appendChild(costSection);

      var sessionsSection = workerSection(t('sessions'), true);
      if (!data.sessions.length) {
        sessionsSection.appendChild(text('p', t('noSessions'), 'empty empty-compact'));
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
          item.appendChild(text('div', t('started') + ' ' + formatWhen(session.startedAt) + ' · ' + t('ended') + ' ' + formatWhen(session.endedAt) + ' · ' + t('exitReason') + ' ' + workerExitText(session.exitReason), 'admin-meta'));
          sessionsList.appendChild(item);
        });
        sessionsSection.appendChild(sessionsList);
      }
      grid.appendChild(sessionsSection);

      var cardsSection = workerSection(t('cards'), true);
      if (!data.cards.length) {
        cardsSection.appendChild(text('p', t('noCards'), 'empty empty-compact'));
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
          meta.appendChild(text('span', ' · ' + workerCardStatusText(card.status), 'badge ' + (card.status === 'done' ? 'dead' : 'queued')));
          var board = boardById[card.boardId];
          if (board && board.archivedAt) meta.appendChild(text('span', t('archivedBoard'), 'chip chip-archived'));
          item.appendChild(meta);
          cardsList.appendChild(item);
        });
        cardsSection.appendChild(cardsList);
      }
      grid.appendChild(cardsSection);

      var channelsSection = workerSection(t('channels'), true);
      if (!data.channels.length) {
        channelsSection.appendChild(text('p', t('noChannels'), 'empty empty-compact'));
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
          if (channel.archivedAt) meta.appendChild(text('span', t('archivedChannel'), 'chip chip-archived'));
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
