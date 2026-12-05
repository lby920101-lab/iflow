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
      home: '数据目录', upstream: '上游服务', back: '返回', detail: '项目详情', eventStream: '事件流'
    },
    en: {
      title: 'iflow workbench', projects: 'Projects', status: 'Status', newProject: 'New project', slug: 'Slug',
      name: 'Name', create: 'Create', cancel: 'Cancel', loading: 'Loading…', empty: 'No projects yet.',
      error: 'Error', health: 'Health', unknown: 'unknown', archive: 'Archive', restore: 'Restore',
      archived: 'archived', active: 'active', root: 'Root', concurrency: 'Max concurrency', created: 'Created',
      events: 'Recent events', noEvents: 'No events', version: 'Version', port: 'Port', pid: 'PID', schema: 'schema',
      home: 'Data home', upstream: 'Service', back: 'Back', detail: 'Project', eventStream: 'Event stream'
    }
  };
  var state = { locale: 'zh-CN', projects: [], current: null, eventsAbort: null };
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
  function renderStatus() {
    stopEvents();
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
    var match = /^#\\/projects\\/([^/]+)$/.exec(hash);
    if (hash === '#/status') renderStatus();
    else if (match) renderDetail(decodeURIComponent(match[1]));
    else if (hash === '#/projects') {
      stopEvents();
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
