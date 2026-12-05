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
