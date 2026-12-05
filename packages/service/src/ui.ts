/**
 * 工作台 SPA 壳（P1 T1.8）：项目列表/切换、新建/归档、服务状态、事件预览、i18n 骨架。
 * 单文件内联（无构建步骤、无外部资源），与 P7 的便携包形态一致。
 */
export interface UiModel {
  version: string;
  port: number;
  pid: number;
  schemaVersion: number;
  home: string;
}

function bootJson(model: UiModel): string {
  return JSON.stringify({
    version: model.version,
    port: model.port,
    pid: model.pid,
    schemaVersion: model.schemaVersion,
    home: model.home,
  }).replaceAll('<', '\\u003c');
}

export function renderWorkbench(model: UiModel): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>iflow 工作台</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: color-mix(in srgb, canvas 100%, transparent);
    --fg: canvastext;
    --muted: color-mix(in srgb, canvastext 60%, transparent);
    --line: color-mix(in srgb, canvastext 16%, transparent);
    --accent: #3b6ef6;
    --ok: #1a7f37;
    --bad: #b42318;
    --radius: 10px;
    --space: 12px;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.55 ui-sans-serif, system-ui, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); }
  header { display: flex; align-items: center; gap: var(--space); padding: 10px 16px; border-bottom: 1px solid var(--line); }
  header h1 { font-size: 15px; margin: 0; }
  header .spacer { flex: 1; }
  .chip { font-size: 12px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); }
  .chip.ok { color: var(--ok); border-color: currentColor; }
  .chip.bad { color: var(--bad); border-color: currentColor; }
  .layout { display: grid; grid-template-columns: 240px 1fr; min-height: calc(100vh - 53px); }
  aside { border-right: 1px solid var(--line); padding: var(--space); }
  aside button, main button, form button { font: inherit; cursor: pointer; }
  .primary { background: var(--accent); color: #fff; border: 1px solid transparent; border-radius: 8px; padding: 6px 10px; }
  .ghost { background: transparent; color: inherit; border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; }
  ul.projects { list-style: none; margin: var(--space) 0 0; padding: 0; display: grid; gap: 4px; }
  ul.projects li a { display: block; padding: 6px 10px; border-radius: 8px; color: inherit; text-decoration: none; border: 1px solid transparent; }
  ul.projects li a:hover { border-color: var(--line); }
  ul.projects li a.active { border-color: var(--accent); }
  ul.projects li a.archived { opacity: .55; }
  main { padding: calc(var(--space) * 1.5); max-width: 780px; }
  h2 { font-size: 16px; margin: 0 0 4px; }
  .muted { color: var(--muted); font-size: 12px; }
  .card { border: 1px solid var(--line); border-radius: var(--radius); padding: var(--space) calc(var(--space) * 1.2); margin-top: var(--space); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 0; }
  dt { color: var(--muted); }
  dd { margin: 0; font-variant-numeric: tabular-nums; word-break: break-all; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .events { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 2px; font: 12px/1.5 ui-monospace, "Cascadia Code", monospace; max-height: 320px; overflow: auto; }
  .events li { display: grid; grid-template-columns: 44px 1fr; gap: 8px; padding: 2px 0; border-bottom: 1px dashed var(--line); }
  .events .seq { color: var(--muted); text-align: right; }
  form.stack { display: grid; gap: 10px; max-width: 380px; margin-top: var(--space); }
  label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
  input { font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; }
  .error { color: var(--bad); }
  .empty { color: var(--muted); margin-top: var(--space); }
  .channels { list-style: none; margin: var(--space) 0 0; padding: 0; display: grid; gap: 6px; }
  .channels li a { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; color: inherit; text-decoration: none; }
  .channels li a:hover { border-color: var(--accent); }
  .channels li a.archived { opacity: .6; }
  .channels .meta { color: var(--muted); font-size: 12px; margin-left: auto; }
  .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: var(--space); }
  .banner { border: 1px solid var(--bad); color: var(--bad); border-radius: 8px; padding: 6px 10px; margin-top: var(--space); font-size: 13px; }
  .channel-layout { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: var(--space); margin-top: var(--space); }
  .msg-stream { position: relative; height: 480px; overflow: auto; border: 1px solid var(--line); border-radius: var(--radius); padding: 0 8px; }
  .msg-row { height: 64px; overflow: hidden; padding: 6px 4px; border-bottom: 1px dashed var(--line); }
  .msg-row .head { display: flex; gap: 8px; align-items: baseline; font-size: 12px; color: var(--muted); }
  .msg-row .sender { color: var(--fg); font-weight: 600; }
  .msg-row .body { margin-top: 2px; white-space: pre-wrap; word-break: break-word; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .msg-row.system .body { color: var(--bad); font-style: italic; }
  .search-hit { padding: 6px 0; border-bottom: 1px dashed var(--line); font-size: 13px; }
  .search-hit .meta { color: var(--muted); font-size: 12px; }
  .members { border: 1px solid var(--line); border-radius: var(--radius); padding: 10px; }
  .members h3 { margin: 0 0 6px; font-size: 13px; }
  .member-row { display: grid; grid-template-columns: 1fr auto; gap: 4px; align-items: center; padding: 4px 0; border-bottom: 1px dashed var(--line); font-size: 13px; }
  .member-row select { font: inherit; font-size: 12px; background: transparent; color: inherit; border: 1px solid var(--line); border-radius: 6px; }
  .sendbar { display: flex; gap: 8px; margin-top: 8px; }
  .sendbar input { flex: 1; }
  .admin-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; padding: 8px 0; border-bottom: 1px dashed var(--line); }
  .admin-meta { color: var(--muted); font-size: 12px; }
  .admin-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .queue-row { display: grid; grid-template-columns: 90px 70px 60px minmax(0, 1fr); gap: 8px; padding: 6px 0; border-bottom: 1px dashed var(--line); font-size: 13px; align-items: baseline; }
  .queue-row .mono { font: 12px ui-monospace, monospace; }
  .badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--line); }
  .badge.deferred { color: #a15c00; border-color: currentColor; }
  .badge.queued { color: var(--accent); border-color: currentColor; }
  .badge.leased, .badge.running { color: var(--ok); border-color: currentColor; }
  .badge.dead, .badge.failed { color: var(--bad); border-color: currentColor; }
  textarea { font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; min-height: 44px; }
  @media (max-width: 760px) { .channel-layout { grid-template-columns: 1fr; } .msg-stream { height: 360px; } }
  code { font: 12px ui-monospace, monospace; }
</style>
</head>
<body>
<header>
  <h1>iflow 工作台</h1>
  <span id="health-chip" class="chip">…</span>
  <span class="spacer"></span>
  <nav class="row">
    <a class="ghost" href="#/projects" id="nav-projects">项目</a>
    <a class="ghost" href="#/status" id="nav-status">状态</a>
  </nav>
  <select id="locale" aria-label="language">
    <option value="zh-CN">中文</option>
    <option value="en">EN</option>
  </select>
</header>
<div class="layout">
  <aside>
    <button id="new-project" class="primary">＋ 新建项目</button>
    <ul id="project-list" class="projects"></ul>
    <p id="list-state" class="muted"></p>
  </aside>
  <main id="view"></main>
</div>
<script>
(function () {
  'use strict';
  var boot = ${bootJson(model)};
  var I18N = {
    'zh-CN': {
      title: 'iflow 工作台', projects: '项目', status: '状态', newProject: '新建项目', slug: '标识（slug）',
      name: '名称', create: '创建', cancel: '取消', loading: '加载中…', empty: '还没有项目，先建一个。',
      error: '出错了', health: '服务健康', unknown: '未知', archive: '归档', restore: '取消归档',
      archived: '已归档', active: '进行中', root: '根目录', concurrency: '并发上限', created: '创建时间',
      events: '最近事件', noEvents: '暂无事件', version: '版本', port: '端口', pid: '进程', schema: 'schema',
      home: '数据目录', upstream: '上游服务', back: '返回', detail: '项目详情', eventStream: '事件流',
      workers: '工人管理', dispatch: '调度', logs: '日志', interrupt: '中止', restart: '重启',
      adjustBudget: '调额', dispatchNow: '立即执行一次', queue: '队列', leases: '租约', deferred: '排队原因',
      nextWindow: '下次窗口', today: '今日', total: '累计', remaining: '剩余', lastActivity: '最近活动',
      statusLabel: '状态', refresh: '刷新', account: '账户', noWorkers: '暂无工人', noQueue: '队列为空',
      confirmInterrupt: '确认中止该工人？当前 turn 会被中断，工人进入 paused。',
      confirmRestart: '确认重启该工人？', budgetPrompt: '输入总额度（分，留空=不限）', audit: '审计流水'
    },
    en: {
      title: 'iflow workbench', projects: 'Projects', status: 'Status', newProject: 'New project', slug: 'Slug',
      name: 'Name', create: 'Create', cancel: 'Cancel', loading: 'Loading…', empty: 'No projects yet.',
      error: 'Error', health: 'Health', unknown: 'unknown', archive: 'Archive', restore: 'Restore',
      archived: 'archived', active: 'active', root: 'Root', concurrency: 'Max concurrency', created: 'Created',
      events: 'Recent events', noEvents: 'No events', version: 'Version', port: 'Port', pid: 'PID', schema: 'schema',
      home: 'Data home', upstream: 'Service', back: 'Back', detail: 'Project', eventStream: 'Event stream',
      workers: 'Workers', dispatch: 'Dispatch', logs: 'Logs', interrupt: 'Interrupt', restart: 'Restart',
      adjustBudget: 'Budget', dispatchNow: 'Dispatch now', queue: 'Queue', leases: 'Leases', deferred: 'Deferred',
      nextWindow: 'Next window', today: 'Today', total: 'Total', remaining: 'Remaining', lastActivity: 'Last activity',
      statusLabel: 'Status', refresh: 'Refresh', account: 'Account', noWorkers: 'No workers', noQueue: 'Queue empty',
      confirmInterrupt: 'Interrupt this worker? The current turn is cancelled and the worker becomes paused.',
      confirmRestart: 'Restart this worker?', budgetPrompt: 'Total budget in cents (blank = unlimited)', audit: 'Audit'
    }
  };
  var state = { locale: 'zh-CN', projects: [], current: null, eventsAbort: null, channelPoll: null, channelMessages: [], channelHasOlder: false, channelLastSeq: 0, adminPoll: null, queuePoll: null };
  try {
    var saved = localStorage.getItem('iflow.locale');
    if (saved && I18N[saved]) state.locale = saved;
    else if ((navigator.language || '').toLowerCase().indexOf('zh') !== 0) state.locale = 'en';
  } catch (e) { /* localStorage 不可用时用默认 */ }

  function t(key) { return (I18N[state.locale] || I18N['zh-CN'])[key] || key; }
  function $(id) { return document.getElementById(id); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function text(tag, value, className) {
    var el = document.createElement(tag);
    if (value !== undefined) el.textContent = value;
    if (className) el.className = className;
    return el;
  }
  function button(label, className, onClick) {
    var el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.className = className;
    el.addEventListener('click', onClick);
    return el;
  }
  function applyLabels() {
    $('new-project').textContent = '＋ ' + t('newProject');
    $('nav-projects').textContent = t('projects');
    $('nav-status').textContent = t('status');
    document.title = t('title');
    $('locale').value = state.locale;
  }
  function api(path, options) {
    options = options || {};
    options.credentials = 'same-origin';
    options.headers = Object.assign({ 'content-type': 'application/json' }, options.headers || {});
    return fetch(path, options).then(function (res) {
      return res.text().then(function (body) {
        var parsed = null;
        try { parsed = body ? JSON.parse(body) : null; } catch (e) { parsed = null; }
        if (!res.ok) {
          var message = parsed && parsed.error ? parsed.error.message : ('HTTP ' + res.status);
          var error = new Error(message);
          error.payload = parsed;
          throw error;
        }
        return parsed;
      });
    });
  }
  function setHealth() {
    var chip = $('health-chip');
    chip.className = 'chip';
    chip.textContent = '…';
    api('/v1/health').then(function (health) {
      chip.textContent = t('health') + ' · ok';
      chip.className = 'chip ok';
      chip.title = 'v' + health.version + ' · ' + health.schemaVersion;
    }).catch(function (error) {
      chip.textContent = t('error') + ': ' + error.message;
      chip.className = 'chip bad';
    });
  }
  function stopEvents() {
    if (state.eventsAbort) { state.eventsAbort.abort(); state.eventsAbort = null; }
  }
  function renderProjects() {
    var list = $('project-list');
    clear(list);
    var stateEl = $('list-state');
    stateEl.textContent = state.projects.length === 0 ? t('empty') : '';
    state.projects.forEach(function (project) {
      var item = document.createElement('li');
      var link = document.createElement('a');
      link.href = '#/projects/' + encodeURIComponent(project.slug);
      link.textContent = project.name + ' (' + project.slug + ')';
      if (project.archivedAt) link.className = 'archived';
      if (state.current === project.slug) link.className = (link.className ? link.className + ' ' : '') + 'active';
      item.appendChild(link);
      list.appendChild(item);
    });
  }
  function loadProjects() {
    return api('/v1/projects?includeArchived=1').then(function (body) {
      state.projects = body.items || [];
      renderProjects();
    }).catch(function (error) {
      $('list-state').textContent = t('error') + ': ' + error.message;
    });
  }
  function card(title) {
    var section = document.createElement('section');
    section.className = 'card';
    section.appendChild(text('h2', title));
    return section;
  }
  function dl(entries) {
    var list = document.createElement('dl');
    entries.forEach(function (entry) {
      list.appendChild(text('dt', entry[0]));
      list.appendChild(text('dd', String(entry[1])));
    });
    return list;
  }
  function renderNewProject() {
    stopEvents();
    stopChannelPoll();
    state.current = null;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = card(t('newProject'));
    var form = document.createElement('form');
    form.className = 'stack';
    var slugLabel = document.createElement('label');
    slugLabel.appendChild(text('span', t('slug')));
    var slug = document.createElement('input');
    slug.name = 'slug';
    slug.pattern = '[a-z0-9][a-z0-9-]{1,62}';
    slug.required = true;
    slugLabel.appendChild(slug);
    var nameLabel = document.createElement('label');
    nameLabel.appendChild(text('span', t('name')));
    var name = document.createElement('input');
    name.name = 'name';
    name.required = true;
    nameLabel.appendChild(name);
    var row = document.createElement('div');
    row.className = 'row';
    var submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'primary';
    submit.textContent = t('create');
    var cancel = button(t('cancel'), 'ghost', function () { location.hash = '#/projects'; });
    row.appendChild(submit);
    row.appendChild(cancel);
    var errorEl = text('p', '', 'error');
    form.appendChild(slugLabel);
    form.appendChild(nameLabel);
    form.appendChild(row);
    form.appendChild(errorEl);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      errorEl.textContent = '';
      api('/v1/projects', { method: 'POST', body: JSON.stringify({ slug: slug.value.trim(), name: name.value.trim() }) })
        .then(function (project) { location.hash = '#/projects/' + encodeURIComponent(project.slug); loadProjects(); })
        .catch(function (error) { errorEl.textContent = error.message; });
    });
    section.appendChild(form);
    view.appendChild(section);
  }
  function appendEvent(line) {
    var list = $('event-list');
    if (!list) return;
    var li = document.createElement('li');
    li.appendChild(text('span', '#' + line.seq, 'seq'));
    li.appendChild(text('span', line.type));
    list.appendChild(li);
    while (list.children.length > 50) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
  }
  function subscribeEvents(slug) {
    stopEvents();
    var controller = new AbortController();
    state.eventsAbort = controller;
    fetch('/v1/projects/' + encodeURIComponent(slug) + '/events?since=0', { signal: controller.signal, credentials: 'same-origin' })
      .then(function (response) {
        var reader = response.body.getReader();
        var decoder = new TextDecoder();
        var buffer = '';
        function pump() {
          return reader.read().then(function (chunk) {
            if (chunk.done) return;
            buffer += decoder.decode(chunk.value, { stream: true });
            var index = buffer.indexOf('\\n');
            while (index >= 0) {
              var raw = buffer.slice(0, index).trim();
              buffer = buffer.slice(index + 1);
              if (raw) {
                try {
                  var line = JSON.parse(raw);
                  if (!line.heartbeat) appendEvent(line);
                } catch (e) { /* 忽略坏行 */ }
              }
              index = buffer.indexOf('\\n');
            }
            return pump();
          });
        }
        return pump();
      })
      .catch(function () { /* 导航或断线：静默 */ });
  }
  function renderDetail(slug) {
    stopChannelPoll();
    api('/v1/projects/' + encodeURIComponent(slug)).then(function (project) {
      state.current = project.slug;
      renderProjects();
      var view = $('view');
      clear(view);
      var section = card(project.name);
      section.appendChild(text('p', project.slug, 'muted'));
      section.appendChild(dl([
        [t('root'), project.rootPath],
        [t('concurrency'), project.maxConcurrentWorkers],
        [t('created'), project.createdAt],
        [t('status'), project.archivedAt ? t('archived') : t('active')]
      ]));
      var actions = document.createElement('div');
      actions.className = 'row';
      actions.style.marginTop = '10px';
      var archived = Boolean(project.archivedAt);
      actions.appendChild(button(archived ? t('restore') : t('archive'), 'ghost', function () {
        var request = archived
          ? api('/v1/projects/' + encodeURIComponent(project.slug), { method: 'PATCH', body: JSON.stringify({ archived: false }) })
          : api('/v1/projects/' + encodeURIComponent(project.slug), { method: 'DELETE' });
        request.then(function () { loadProjects(); renderDetail(project.slug); }).catch(function (error) { alert(error.message); });
      }));
      var channelLink = document.createElement('a');
      channelLink.className = 'ghost';
      channelLink.textContent = '频道';
      channelLink.href = '#/projects/' + encodeURIComponent(project.slug) + '/channels';
      actions.appendChild(channelLink);
      var workersLink = document.createElement('a');
      workersLink.className = 'ghost';
      workersLink.textContent = t('workers');
      workersLink.href = '#/projects/' + encodeURIComponent(project.slug) + '/workers';
      actions.appendChild(workersLink);
      var dispatchLink = document.createElement('a');
      dispatchLink.className = 'ghost';
      dispatchLink.textContent = t('dispatch');
      dispatchLink.href = '#/projects/' + encodeURIComponent(project.slug) + '/dispatch';
      actions.appendChild(dispatchLink);
      var logsLink = document.createElement('a');
      logsLink.className = 'ghost';
      logsLink.textContent = t('logs');
      logsLink.href = '#/projects/' + encodeURIComponent(project.slug) + '/logs';
      actions.appendChild(logsLink);
      section.appendChild(actions);
      view.appendChild(section);

      var events = card(t('events'));
      var list = document.createElement('ul');
      list.className = 'events';
      list.id = 'event-list';
      events.appendChild(list);
      events.appendChild(text('p', t('noEvents'), 'muted'));
      view.appendChild(events);
      subscribeEvents(project.slug);
      renderWorkerLogs(project.slug, view);
    }).catch(function (error) {
      var view = $('view');
      clear(view);
      view.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    });
  }
  function renderWorkerLogs(slug, view) {
    var section = card('工人与会话日志');
    var status = text('p', '加载中…', 'muted');
    section.appendChild(status);
    var list = document.createElement('div');
    list.className = 'stack';
    section.appendChild(list);
    view.appendChild(section);

    function renderSummary(worker, session, container) {
      clear(container);
      container.appendChild(text('p', '日志：' + (session.lastLogRef || '（无引用）'), 'muted'));
      api('/v1/projects/' + encodeURIComponent(slug) + '/workers/' + encodeURIComponent(worker.id) +
          '/sessions/' + encodeURIComponent(session.sessionId) + '/log')
        .then(function (summary) {
          container.appendChild(text('p', '事件 ' + summary.eventCount + ' 条 · turn ' + summary.turns.length + ' · 工具调用 ' + summary.tools.length + ' 次', 'muted'));
          summary.turns.forEach(function (turn) {
            var turnEl = document.createElement('div');
            turnEl.className = 'stack';
            turnEl.appendChild(text('h3', 'Turn ' + turn.turn + (turn.durationMs === null ? '' : ' · ' + turn.durationMs + 'ms')));
            turn.steps.forEach(function (step) {
              turnEl.appendChild(text('p', 'Step ' + step.step + ' · ' + (step.model || '-') +
                (step.durationMs === null ? '' : ' · ' + step.durationMs + 'ms') +
                (step.llmMs === null ? '' : ' · llm ' + step.llmMs + 'ms'), 'muted'));
              if (step.text) turnEl.appendChild(text('pre', step.text));
            });
            container.appendChild(turnEl);
          });
          summary.tools.forEach(function (tool) {
            var toolEl = document.createElement('div');
            toolEl.className = 'stack';
            toolEl.appendChild(text('h3', '工具 ' + tool.name + ' · ' + tool.callId +
              (tool.durationMs === null ? '' : ' · ' + tool.durationMs + 'ms')));
            toolEl.appendChild(text('p', '入参', 'muted'));
            toolEl.appendChild(text('pre', JSON.stringify(tool.arguments, null, 2)));
            toolEl.appendChild(text('p', '结果' + (tool.isError ? '（错误）' : ''), 'muted'));
            toolEl.appendChild(text('pre', tool.result === null ? '（无结果）' : tool.result));
            container.appendChild(toolEl);
          });
          if (summary.tools.length === 0) container.appendChild(text('p', '这个会话没有工具调用。', 'muted'));
        })
        .catch(function (error) {
          container.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
        });
    }

    api('/v1/projects/' + encodeURIComponent(slug) + '/workers').then(function (body) {
      status.textContent = body.items.length === 0 ? '暂无工人。' : '';
      body.items.forEach(function (worker) {
        var row = document.createElement('div');
        row.className = 'row';
        row.style.alignItems = 'center';
        row.style.justifyContent = 'space-between';
        row.appendChild(text('span', worker.name + ' · ' + worker.status + ' · ' + (worker.model || '-') + ' · ' + worker.id));
        var panel = document.createElement('div');
        panel.className = 'stack';
        panel.style.display = 'none';
        var show = button('会话', 'ghost', function () {
          if (panel.style.display !== 'none') { panel.style.display = 'none'; return; }
          panel.style.display = '';
          clear(panel);
          panel.appendChild(text('p', '加载会话…', 'muted'));
          api('/v1/projects/' + encodeURIComponent(slug) + '/workers/' + encodeURIComponent(worker.id) + '/sessions')
            .then(function (sessions) {
              clear(panel);
              if (!sessions.items.length) { panel.appendChild(text('p', '暂无会话。', 'muted')); return; }
              sessions.items.forEach(function (session) {
                var sessionRow = document.createElement('div');
                sessionRow.className = 'row';
                sessionRow.style.alignItems = 'center';
                sessionRow.style.justifyContent = 'space-between';
                sessionRow.appendChild(text('span', session.sessionId + ' · ' + session.startedAt + (session.endedAt ? ' · ended' : ' · active')));
                var detail = document.createElement('div');
                detail.className = 'stack';
                var actions = document.createElement('div');
                actions.className = 'row';
                actions.appendChild(button('日志', 'ghost', function () { renderSummary(worker, session, detail); }));
                var exportLink = document.createElement('a');
                exportLink.className = 'ghost';
                exportLink.textContent = '导出';
                exportLink.href = '/v1/projects/' + encodeURIComponent(slug) + '/workers/' + encodeURIComponent(worker.id) +
                  '/sessions/' + encodeURIComponent(session.sessionId) + '/export';
                exportLink.setAttribute('download', '');
                actions.appendChild(exportLink);
                sessionRow.appendChild(actions);
                panel.appendChild(sessionRow);
                panel.appendChild(detail);
              });
            })
            .catch(function (error) { clear(panel); panel.appendChild(text('p', t('error') + ': ' + error.message, 'error')); });
        });
        row.appendChild(show);
        row.appendChild(button('交接', 'ghost', function () {
          panel.style.display = '';
          clear(panel);
          panel.appendChild(text('p', '加载交接记录…', 'muted'));
          api('/v1/projects/' + encodeURIComponent(slug) + '/handoffs?workerId=' + encodeURIComponent(worker.id))
            .then(function (body) {
              clear(panel);
              if (!body.items.length) { panel.appendChild(text('p', '暂无交接记录。', 'muted')); return; }
              body.items.forEach(function (handoff) {
                var item = document.createElement('div');
                item.className = 'stack';
                item.appendChild(text('h3', handoff.task));
                item.appendChild(text('p', handoff.fromWorkerId + ' → ' + handoff.toWorkerId + ' · ' + handoff.createdAt, 'muted'));
                item.appendChild(text('pre', JSON.stringify({
                  contextRefs: handoff.contextRefs,
                  decisions: handoff.decisions,
                  openQuestions: handoff.openQuestions,
                  artifacts: handoff.artifacts,
                  nextActions: handoff.nextActions
                }, null, 2)));
                panel.appendChild(item);
              });
            })
            .catch(function (error) { clear(panel); panel.appendChild(text('p', t('error') + ': ' + error.message, 'error')); });
        }));
        list.appendChild(row);
        list.appendChild(panel);
      });
    }).catch(function (error) {
      status.textContent = t('error') + ': ' + error.message;
    });
  }
  function stopChannelPoll() {
    if (state.channelPoll) { clearInterval(state.channelPoll); state.channelPoll = null; }
  }
  function enc(value) { return encodeURIComponent(value); }
  function channelPath(slug, channelId, suffix) {
    return '/v1/projects/' + enc(slug) + '/channels/' + enc(channelId) + (suffix || '');
  }
  function renderChannelList(slug) {
    stopEvents();
    stopChannelPoll();
    state.current = slug;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = card('频道');
    section.appendChild(text('p', t('loading'), 'muted'));
    view.appendChild(section);
    Promise.all([
      api('/v1/projects/' + enc(slug)),
      api('/v1/projects/' + enc(slug) + '/channels?includeArchived=1')
    ]).then(function (results) {
      var project = results[0];
      var channels = results[1].items || [];
      clear(section);
      section.appendChild(text('h2', '频道 · ' + project.name));
      section.appendChild(text('p', '建立频道、查看消息流与成员级别；超限会自动中断并归档。', 'muted'));

      var toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      var name = document.createElement('input');
      name.placeholder = '新频道名（必填）';
      var topic = document.createElement('input');
      topic.placeholder = '主题（可选）';
      var limit = document.createElement('input');
      limit.type = 'number';
      limit.min = '1';
      limit.value = '500';
      limit.style.width = '90px';
      limit.title = '消息上限';
      var create = button('＋ 新建频道', 'primary', function () {
        var channelName = name.value.trim();
        if (!channelName) { alert('频道名必填'); return; }
        api('/v1/projects/' + enc(slug) + '/channels', {
          method: 'POST',
          body: JSON.stringify({
            name: channelName,
            msgLimit: Number(limit.value) || 500,
            ...(topic.value.trim() ? { topic: topic.value.trim() } : {})
          })
        }).then(function (channel) {
          location.hash = '#/projects/' + enc(slug) + '/channels/' + enc(channel.id);
        }).catch(function (error) { alert(error.message); });
      });
      toolbar.appendChild(name);
      toolbar.appendChild(topic);
      toolbar.appendChild(limit);
      toolbar.appendChild(create);
      section.appendChild(toolbar);

      if (!channels.length) {
        section.appendChild(text('p', '还没有频道，先建一个。', 'empty'));
        return;
      }
      var list = document.createElement('ul');
      list.className = 'channels';
      channels.forEach(function (channel) {
        var li = document.createElement('li');
        var link = document.createElement('a');
        link.href = '#/projects/' + enc(slug) + '/channels/' + enc(channel.id);
        if (channel.status === 'archived') link.className = 'archived';
        link.appendChild(text('span', channel.name + (channel.topic ? ' · ' + channel.topic : '')));
        link.appendChild(text('span', channel.msgCount + ' / ' + channel.msgLimit, 'meta'));
        var chip = text('span', channel.status === 'archived' ? '已归档' : '进行中', 'chip');
        if (channel.status === 'archived') chip.className = 'chip bad';
        link.appendChild(chip);
        li.appendChild(link);
        list.appendChild(li);
      });
      section.appendChild(list);
    }).catch(function (error) {
      clear(section);
      section.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    });
  }

  function channelRow(message, members, workers) {
    var row = document.createElement('div');
    row.className = 'msg-row' + (message.kind === 'system' ? ' system' : '');
    var head = document.createElement('div');
    head.className = 'head';
    var sender = message.sender;
    var label = sender === 'user' ? '用户' : sender === 'system' ? '系统' : sender;
    for (var index = 0; index < members.length; index += 1) {
      if (members[index].workerId === sender) { label = members[index].workerName; break; }
    }
    for (var workerIndex = 0; workerIndex < workers.length; workerIndex += 1) {
      if (workers[workerIndex].id === sender) { label = workers[workerIndex].name; break; }
    }
    head.appendChild(text('span', label, 'sender'));
    head.appendChild(text('span', '#' + message.seq));
    head.appendChild(text('span', new Date(message.createdAt).toLocaleTimeString()));
    var body = text('div', message.body, 'body');
    body.title = message.body;
    row.appendChild(head);
    row.appendChild(body);
    return row;
  }

  function renderChannelDetail(slug, channelId) {
    stopEvents();
    stopChannelPoll();
    state.current = slug;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = card('频道');
    section.appendChild(text('p', t('loading'), 'muted'));
    view.appendChild(section);
    var pathMessages = channelPath(slug, channelId, '/messages');
    var ROW = 64;
    var loadingOlder = false;

    Promise.all([
      api('/v1/projects/' + enc(slug)),
      api(channelPath(slug, channelId, '')),
      api(channelPath(slug, channelId, '/members')),
      api(pathMessages + '?limit=200'),
      api('/v1/projects/' + enc(slug) + '/workers')
    ]).then(function (results) {
      var channel = results[1];
      var members = results[2].items || [];
      var page = results[3];
      var workers = results[4].items || [];
      state.channelMessages = (page.items || []).slice().reverse();
      state.channelHasOlder = Boolean(page.nextCursor);
      state.channelLastSeq = state.channelMessages.length
        ? state.channelMessages[state.channelMessages.length - 1].seq
        : 0;

      clear(section);
      section.appendChild(text('h2', channel.name));
      section.appendChild(text('p', (channel.topic || '（无主题）') + ' · ' + channel.id, 'muted'));

      var toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      var back = document.createElement('a');
      back.className = 'ghost';
      back.textContent = '← 频道列表';
      back.href = '#/projects/' + enc(slug) + '/channels';
      toolbar.appendChild(back);

      var searchInput = document.createElement('input');
      searchInput.placeholder = '检索消息（至少 2 字）';
      var searchButton = button('检索', 'ghost', function () { runSearch(); });
      var clearSearch = button('清除', 'ghost', function () {
        searchInput.value = '';
        resultsBox.style.display = 'none';
        stream.style.display = '';
        renderWindow();
      });
      toolbar.appendChild(searchInput);
      toolbar.appendChild(searchButton);
      toolbar.appendChild(clearSearch);

      var interruptButton = button('中断全部成员', 'ghost', function () {
        if (!confirm('确认中断该频道内所有运行中的 turn？')) return;
        api(channelPath(slug, channelId, '/interrupt'), {
          method: 'POST',
          body: JSON.stringify({ reason: '人工中断', actorId: 'user' })
        }).then(function (response) {
          alert('已中断 ' + response.interrupted.length + ' 个运行中的成员。');
        }).catch(function (error) { alert(error.message); });
      });
      var archiveButton = button('归档频道', 'ghost', function () {
        if (!confirm('确认归档该频道？归档后只读但历史仍可检索。')) return;
        api(channelPath(slug, channelId, '/archive'), {
          method: 'POST',
          body: JSON.stringify({ actorId: 'user' })
        }).then(function () { renderChannelDetail(slug, channelId); })
          .catch(function (error) { alert(error.message); });
      });
      toolbar.appendChild(interruptButton);
      toolbar.appendChild(archiveButton);
      section.appendChild(toolbar);

      if (channel.status === 'archived') {
        var banner = text('p', '该频道已归档：只读，历史仍可检索。', 'banner');
        section.appendChild(banner);
        interruptButton.disabled = true;
        archiveButton.disabled = true;
      }

      var layout = document.createElement('div');
      layout.className = 'channel-layout';
      var main = document.createElement('div');
      var aside = document.createElement('div');

      var resultsBox = document.createElement('div');
      resultsBox.style.display = 'none';
      var stream = document.createElement('div');
      stream.className = 'msg-stream';
      stream.id = 'message-stream';
      main.appendChild(resultsBox);
      main.appendChild(stream);

      var sendbar = document.createElement('div');
      sendbar.className = 'sendbar';
      var input = document.createElement('textarea');
      input.rows = 2;
      input.placeholder = channel.status === 'archived' ? '频道已归档，不能发送。' : '发送消息（回车发送，Shift+回车换行）';
      input.disabled = channel.status === 'archived';
      var send = button('发送', 'primary', function () { doSend(); });
      send.disabled = channel.status === 'archived';
      sendbar.appendChild(input);
      sendbar.appendChild(send);
      main.appendChild(sendbar);

      function doSend() {
        var body = input.value.trim();
        if (!body || channel.status === 'archived') return;
        api(pathMessages, { method: 'POST', body: JSON.stringify({ body }) })
          .then(function () {
            input.value = '';
            searchInput.value = '';
            resultsBox.style.display = 'none';
            stream.style.display = '';
            return loadAfter();
          })
          .catch(function (error) { alert(error.message); });
      }
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); doSend(); }
      });

      function nameOf(sender, memberList, workerList) {
        if (sender === 'user') return '用户';
        if (sender === 'system') return '系统';
        for (var index = 0; index < memberList.length; index += 1) {
          if (memberList[index].workerId === sender) return memberList[index].workerName;
        }
        for (var workerIndex = 0; workerIndex < workerList.length; workerIndex += 1) {
          if (workerList[workerIndex].id === sender) return workerList[workerIndex].name;
        }
        return sender;
      }

      function scrollToBottom() {
        stream.scrollTop = stream.scrollHeight;
        renderWindow();
      }

      function renderWindow() {
        if (stream.style.display === 'none') return;
        var total = state.channelMessages.length;
        var scrollTop = stream.scrollTop;
        clear(stream);
        if (total === 0) {
          stream.appendChild(text('p', '这个频道还没有消息。', 'empty'));
          return;
        }
        var height = stream.clientHeight || 480;
        var start = Math.max(0, Math.floor(scrollTop / ROW) - 3);
        var end = Math.min(total, start + Math.ceil(height / ROW) + 6);
        var topSpacer = document.createElement('div');
        topSpacer.style.height = (start * ROW) + 'px';
        stream.appendChild(topSpacer);
        for (var index = start; index < end; index += 1) {
          stream.appendChild(channelRow(state.channelMessages[index], members, workers));
        }
        var bottomSpacer = document.createElement('div');
        bottomSpacer.style.height = (Math.max(0, total - end) * ROW) + 'px';
        stream.appendChild(bottomSpacer);
        stream.scrollTop = scrollTop;
      }

      function loadAfter() {
        var last = state.channelLastSeq;
        return api(pathMessages + '?afterSeq=' + last + '&limit=200').then(function (next) {
          var nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 80;
          (next.items || []).forEach(function (message) {
            if (state.channelMessages.some(function (item) { return item.id === message.id; })) return;
            state.channelMessages.push(message);
            state.channelLastSeq = Math.max(state.channelLastSeq, message.seq);
          });
          renderWindow();
          if (nearBottom) scrollToBottom();
        }).catch(function () { /* 轮询失败静默，下一轮重试 */ });
      }

      function loadOlder() {
        if (loadingOlder || !state.channelHasOlder || !state.channelMessages.length) return;
        loadingOlder = true;
        var oldest = state.channelMessages[0].seq;
        api(pathMessages + '?beforeSeq=' + oldest + '&limit=200').then(function (older) {
          var items = (older.items || []).slice().reverse();
          if (items.length) {
            state.channelMessages = items.concat(state.channelMessages);
            stream.scrollTop += items.length * ROW;
          }
          state.channelHasOlder = Boolean(older.nextCursor);
          renderWindow();
        }).catch(function () { /* 静默 */ }).then(function () { loadingOlder = false; });
      }

      stream.addEventListener('scroll', function () {
        if (stream.scrollTop < 80) loadOlder();
        renderWindow();
      });

      function runSearch() {
        var q = searchInput.value.trim();
        if (!q) { resultsBox.style.display = 'none'; stream.style.display = ''; renderWindow(); return; }
        api(pathMessages + '?q=' + enc(q) + '&limit=50').then(function (body) {
          clear(resultsBox);
          resultsBox.style.display = '';
          stream.style.display = 'none';
          resultsBox.appendChild(text('p', '检索 “' + q + '” · 模式 ' + body.mode + '（<3 字自动 LIKE 兜底）', 'muted'));
          if (!body.items.length) {
            resultsBox.appendChild(text('p', '没有命中。', 'empty'));
            return;
          }
          body.items.forEach(function (hit) {
            var item = document.createElement('div');
            item.className = 'search-hit';
            item.appendChild(text('div', nameOf(hit.message.sender, members, workers) + ' · #' + hit.message.seq + ' · ' + hit.message.createdAt, 'meta'));
            item.appendChild(text('div', hit.snippet, 'body'));
            resultsBox.appendChild(item);
          });
        }).catch(function (error) {
          clear(resultsBox);
          resultsBox.style.display = '';
          resultsBox.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
        });
      }

      function renderMembers() {
        clear(aside);
        aside.className = 'members';
        aside.appendChild(text('h3', '成员与监听级别（' + members.length + '）'));
        members.forEach(function (member) {
          var row = document.createElement('div');
          row.className = 'member-row';
          row.appendChild(text('span', member.workerName));
          var select = document.createElement('select');
          ['full', 'mention', 'silent'].forEach(function (level) {
            var option = document.createElement('option');
            option.value = level;
            option.textContent = level;
            if (member.listenLevel === level) option.selected = true;
            select.appendChild(option);
          });
          select.disabled = channel.status === 'archived';
          select.title = '管理员覆盖；工人 skill 也可自行调整，变更全量审计';
          select.addEventListener('change', function (event) {
            api(channelPath(slug, channelId, '/members/' + enc(member.workerId)), {
              method: 'PATCH',
              body: JSON.stringify({ listenLevel: event.target.value, updatedBy: 'user' })
            }).then(function (updated) {
              member.listenLevel = updated.listenLevel;
            }).catch(function (error) {
              alert(error.message);
              select.value = member.listenLevel;
            });
          });
          row.appendChild(select);
          var remove = button('移除', 'ghost', function () {
            if (!confirm('确认把该工人移出频道？')) return;
            api(channelPath(slug, channelId, '/members/' + enc(member.workerId)), { method: 'DELETE' })
              .then(function () { renderChannelDetail(slug, channelId); })
              .catch(function (error) { alert(error.message); });
          });
          remove.disabled = channel.status === 'archived';
          row.appendChild(remove);
          aside.appendChild(row);
        });

        var candidates = workers.filter(function (worker) {
          return !members.some(function (member) { return member.workerId === worker.id; });
        });
        if (candidates.length && channel.status !== 'archived') {
          var addRow = document.createElement('div');
          addRow.className = 'member-row';
          var picker = document.createElement('select');
          candidates.forEach(function (worker) {
            var option = document.createElement('option');
            option.value = worker.id;
            option.textContent = worker.name;
            picker.appendChild(option);
          });
          var addButton = button('加入', 'ghost', function () {
            api(channelPath(slug, channelId, '/members'), {
              method: 'POST',
              body: JSON.stringify({ workerId: picker.value, listenLevel: 'mention' })
            }).then(function () { renderChannelDetail(slug, channelId); })
              .catch(function (error) { alert(error.message); });
          });
          addRow.appendChild(picker);
          addRow.appendChild(addButton);
          aside.appendChild(addRow);
        }
        aside.appendChild(text('p', '默认建议：共享频道用 mention，噪声大的用 silent，核心协作才用 full。', 'muted'));
      }

      layout.appendChild(main);
      layout.appendChild(aside);
      section.appendChild(layout);
      renderMembers();
      renderWindow();
      scrollToBottom();

      stopChannelPoll();
      state.channelPoll = setInterval(function () {
        if (document.hidden) return;
        if (stream.style.display === 'none') return;
        loadAfter();
      }, 2000);
    }).catch(function (error) {
      clear(section);
      section.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    });
  }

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
  function renderLogs(slug) {
    stopAdminPoll();
    stopQueuePoll();
    stopChannelPoll();
    stopEvents();
    api('/v1/projects/' + enc(slug)).then(function (project) {
      state.current = project.slug;
      renderProjects();
      var view = $('view');
      clear(view);
      var section = card(t('logs') + ' · ' + project.name);
      var back = document.createElement('a');
      back.className = 'ghost';
      back.textContent = t('back');
      back.href = '#/projects/' + enc(project.slug);
      section.appendChild(back);
      view.appendChild(section);
      renderWorkerLogs(project.slug, view);
    }).catch(function (error) {
      var view = $('view');
      clear(view);
      view.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    });
  }
  function renderStatus() {
    stopEvents();
    stopChannelPoll();
    state.current = null;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = card(t('status'));
    section.appendChild(dl([
      [t('version'), boot.version],
      [t('port'), boot.port],
      [t('pid'), boot.pid],
      [t('schema'), boot.schemaVersion],
      [t('home'), boot.home]
    ]));
    var healthRow = document.createElement('div');
    healthRow.className = 'card';
    healthRow.appendChild(text('h2', t('health')));
    var pre = document.createElement('pre');
    pre.id = 'health-json';
    pre.className = 'muted';
    pre.textContent = '…';
    healthRow.appendChild(pre);
    api('/v1/health').then(function (health) { pre.textContent = JSON.stringify(health, null, 2); })
      .catch(function (error) { pre.textContent = error.message; });
    section.appendChild(healthRow);
    view.appendChild(section);
  }
  function route() {
    var hash = location.hash || '#/projects';
    var channelMatch = /^#\\/projects\\/([^/]+)\\/channels\\/([^/]+)$/.exec(hash);
    var channelsMatch = /^#\\/projects\\/([^/]+)\\/channels$/.exec(hash);
    var adminMatch = /^#\\/projects\\/([^/]+)\\/workers$/.exec(hash);
    var dispatchMatch = /^#\\/projects\\/([^/]+)\\/dispatch$/.exec(hash);
    var logsMatch = /^#\\/projects\\/([^/]+)\\/logs$/.exec(hash);
    var match = /^#\\/projects\\/([^/]+)$/.exec(hash);
    if (channelMatch) renderChannelDetail(decodeURIComponent(channelMatch[1]), decodeURIComponent(channelMatch[2]));
    else if (channelsMatch) renderChannelList(decodeURIComponent(channelsMatch[1]));
    else if (adminMatch) renderAdminWorkers(decodeURIComponent(adminMatch[1]));
    else if (dispatchMatch) renderDispatch(decodeURIComponent(dispatchMatch[1]));
    else if (logsMatch) renderLogs(decodeURIComponent(logsMatch[1]));
    else if (hash === '#/status') renderStatus();
    else if (match) renderDetail(decodeURIComponent(match[1]));
    else if (hash === '#/projects') {
      stopEvents();
      stopChannelPoll();
      stopAdminPoll();
      stopQueuePoll();
      state.current = null;
      renderProjects();
      var view = $('view');
      clear(view);
      view.appendChild(text('p', t('empty'), 'empty'));
      view.appendChild(text('p', t('detail'), 'muted'));
    } else {
      location.hash = '#/projects';
    }
  }
  $('new-project').addEventListener('click', renderNewProject);
  $('locale').addEventListener('change', function (event) {
    state.locale = event.target.value;
    try { localStorage.setItem('iflow.locale', state.locale); } catch (e) { /* ignore */ }
    applyLabels();
    route();
  });
  window.addEventListener('hashchange', route);
  applyLabels();
  loadProjects();
  setHealth();
  route();
})();
</script>
</body>
</html>
`;
}
