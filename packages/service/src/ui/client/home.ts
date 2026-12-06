const RAW_HOME = `
  /** 记住最近项目/频道，供首页「继续上次」使用（隐私模式失败则忽略）。 */
  function rememberProject(slug) {
    var previous = null;
    try { previous = localStorage.getItem('iflow.lastProject'); } catch (e) { /* ignore */ }
    try {
      localStorage.setItem('iflow.lastProject', slug);
      localStorage.setItem('iflow.lastAt', new Date().toISOString());
      // 只有真正切项目才清频道；同项目浏览看板/百科/工人不应丢掉「继续上次」。
      if (previous && previous !== slug) {
        localStorage.removeItem('iflow.lastChannelId');
        localStorage.removeItem('iflow.lastChannelName');
      }
    } catch (e) { /* ignore */ }
  }
  function homeStorage(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function homeEnc(value) { return encodeURIComponent(String(value == null ? '' : value)); }
  function homeProjectHref(slug) { return '#/projects/' + homeEnc(slug); }
  function homeChannelHref(slug, channelId) {
    return homeProjectHref(slug) + '/channels/' + homeEnc(channelId);
  }
  function homeBoardHref(slug, boardId) {
    return homeProjectHref(slug) + '/boards/' + homeEnc(boardId);
  }
  function homeWorkerHref(slug, workerId) {
    return homeProjectHref(slug) + '/workers/' + homeEnc(workerId);
  }
  function homeWikiHref(slug, pageSlug) {
    return homeProjectHref(slug) + '/wiki/' + homeEnc(pageSlug);
  }
  function homeRef(ref, key) {
    return ref && typeof ref === 'object' ? ref[key] : null;
  }
  function homeActivityHref(item) {
    var ref = item.ref || {};
    if (item.kind === 'message' && homeRef(ref, 'channelId')) {
      return homeChannelHref(item.projectSlug, homeRef(ref, 'channelId'));
    }
    if (item.kind === 'card' && homeRef(ref, 'boardId')) {
      return homeBoardHref(item.projectSlug, homeRef(ref, 'boardId'));
    }
    if (item.kind === 'worker' && homeRef(ref, 'workerId')) {
      return homeWorkerHref(item.projectSlug, homeRef(ref, 'workerId'));
    }
    if (item.kind === 'channel' && homeRef(ref, 'channelId')) {
      return homeChannelHref(item.projectSlug, homeRef(ref, 'channelId'));
    }
    if (item.kind === 'board' && homeRef(ref, 'boardId')) {
      return homeBoardHref(item.projectSlug, homeRef(ref, 'boardId'));
    }
    if (item.kind === 'wiki' && homeRef(ref, 'slug')) {
      return homeWikiHref(item.projectSlug, homeRef(ref, 'slug'));
    }
    return homeProjectHref(item.projectSlug);
  }
  function homeAlertHref(alert) {
    var ref = alert.ref || {};
    if (alert.code === 'worker_attention' || alert.code === 'budget_exhausted') {
      return homeRef(ref, 'workerId') ? homeWorkerHref(alert.projectSlug, homeRef(ref, 'workerId')) : homeProjectHref(alert.projectSlug);
    }
    if (alert.code === 'channel_overflow') {
      return homeRef(ref, 'channelId') ? homeChannelHref(alert.projectSlug, homeRef(ref, 'channelId')) : homeProjectHref(alert.projectSlug);
    }
    return null;
  }
  function homeAlertLabel(code) {
    if (code === 'worker_attention') return t('alertWorkerAttention');
    if (code === 'budget_exhausted') return t('alertBudget');
    if (code === 'channel_overflow') return t('alertOverflow');
    return t('serviceDegraded');
  }
  function homeShort(textValue, max) {
    var value = String(textValue == null ? '' : textValue);
    return value.length > max ? value.slice(0, max) : value;
  }
  /** 真空态只由接口返回 0 个项目触发；0/1/N fixture 共用这一判定。 */
  function homeIsEmpty(data) {
    return !data || !data.projects || data.projects.length === 0;
  }
  function renderHome() {
    stopAllPolls();
    state.current = null;
    state.page = null;
    state.rail = null;
    state.channel = null;
    showGlobalShell();
    renderProjects();
    var view = $('view');
    clear(view);
    var page = document.createElement('div');
    page.className = 'home';
    view.appendChild(page);

    var head = document.createElement('header');
    head.className = 'home-head';
    var titleBox = document.createElement('div');
    titleBox.className = 'home-title-box';
    var h1 = text('h1', t('homeTitle'), 'home-title');
    h1.id = 'home-title';
    titleBox.appendChild(h1);
    head.appendChild(titleBox);

    var actions = document.createElement('div');
    actions.className = 'home-actions';
    var refresh = button(t('homeRefresh'), 'ghost', function () { renderHome(); });
    refresh.id = 'home-refresh';
    var archivedLabel = document.createElement('label');
    archivedLabel.className = 'home-toggle';
    var archived = document.createElement('input');
    archived.type = 'checkbox';
    archived.id = 'home-show-archived';
    archived.checked = state.homeIncludeArchived === true;
    archived.addEventListener('change', function () {
      state.homeIncludeArchived = archived.checked;
      renderHome();
    });
    archivedLabel.appendChild(archived);
    var archivedText = text('span', archived.checked ? t('homeHideArchived') : t('homeShowArchived'));
    archivedLabel.appendChild(archivedText);
    var newProject = button(t('homeNewProject'), 'primary', function () { renderNewProject(); });
    newProject.id = 'home-new-project';
    actions.appendChild(refresh);
    actions.appendChild(archivedLabel);
    actions.appendChild(newProject);
    head.appendChild(actions);
    page.appendChild(head);

    var live = text('p', '', 'home-live');
    live.id = 'home-live';
    live.setAttribute('aria-live', 'polite');
    page.appendChild(live);

    var body = document.createElement('div');
    body.className = 'home-body';
    page.appendChild(body);
    renderHomeLoading(body);

    var token = ++state.homeToken;
    var query = state.homeIncludeArchived === true ? '?includeArchived=1' : '';
    Promise.all([
      api('/v1/overview' + query),
      api('/v1/health').then(function (health) { return { ok: true, data: health }; }).catch(function (error) { return { ok: false, error: error }; })
    ]).then(function (results) {
      if (token !== state.homeToken) return;
      state.home = results[0];
      state.health = results[1];
      clear(body);
      renderHomeContent(body, results[0], results[1]);
      live.textContent = t('generatedAt') + ' ' + formatWhen(results[0].generatedAt);
    }).catch(function (error) {
      if (token !== state.homeToken) return;
      state.home = null;
      clear(body);
      renderHomeError(body, error);
    });
  }
  function renderHomeLoading(body) {
    body.appendChild(text('p', t('homeLoading'), 'empty home-loading'));
  }
  function renderHomeError(body, error) {
    var section = document.createElement('section');
    section.className = 'home-error';
    section.appendChild(text('h2', t('homeError')));
    section.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    section.appendChild(button(t('retry'), 'primary', function () { renderHome(); }));
    body.appendChild(section);
  }
  function renderHomeEmpty(body) {
    var section = document.createElement('section');
    section.className = 'home-empty';
    section.appendChild(text('h2', t('empty')));
    section.appendChild(button(t('homeNewProject'), 'primary', function () { renderNewProject(); }));
    body.appendChild(section);
  }
  function renderHomeContent(body, data, health) {
    if (homeIsEmpty(data)) {
      renderHomeEmpty(body);
      return;
    }
    body.appendChild(renderHomeStats(data));
    var continuation = renderHomeContinue(data);
    if (continuation) body.appendChild(continuation);
    body.appendChild(renderHomeAlerts(data, health));
    var main = document.createElement('div');
    main.className = 'home-main';
    var projectSection = document.createElement('section');
    projectSection.className = 'home-block home-projects';
    projectSection.appendChild(text('h2', t('homeProjects')));
    var grid = document.createElement('div');
    grid.className = 'home-projects-grid';
    data.projects.forEach(function (project) { grid.appendChild(renderHomeProjectCard(project)); });
    projectSection.appendChild(grid);
    main.appendChild(projectSection);
    main.appendChild(renderHomeActivity(data));
    body.appendChild(main);
  }
  function renderHomeStats(data) {
    var section = document.createElement('section');
    section.className = 'home-block home-stats-block';
    section.appendChild(text('h2', t('homeStats')));
    var stats = document.createElement('div');
    stats.className = 'home-stats';
    [
      [data.stats.projects, t('homeProjects')],
      [data.stats.workers, t('homeWorkers')],
      [data.stats.openCards, t('homeOpenCards')],
      [data.stats.messagesToday, t('homeMessagesToday')]
    ].forEach(function (pair) {
      var item = document.createElement('div');
      item.className = 'home-stat';
      item.appendChild(text('strong', String(pair[0])));
      item.appendChild(text('span', pair[1]));
      stats.appendChild(item);
    });
    var archived = document.createElement('div');
    archived.className = 'home-archived-count';
    archived.appendChild(text('span', t('homeArchivedProjects')));
    archived.appendChild(text('strong', String(data.stats.archivedProjects)));
    stats.appendChild(archived);
    section.appendChild(stats);
    return section;
  }
  function renderHomeContinue(data) {
    var slug = homeStorage('iflow.lastProject');
    if (!slug) return null;
    var project = null;
    data.projects.forEach(function (item) { if (item.slug === slug) project = item; });
    if (!project) return null;
    var channelId = homeStorage('iflow.lastChannelId');
    var channelName = homeStorage('iflow.lastChannelName');
    var section = document.createElement('section');
    section.className = 'home-block home-continue-block';
    section.appendChild(text('h2', t('continueLast')));
    var link = document.createElement('a');
    link.className = 'home-continue';
    link.href = channelId ? homeChannelHref(slug, channelId) : homeProjectHref(slug);
    link.appendChild(text('span', '→', 'home-continue-arrow'));
    var body = document.createElement('span');
    body.className = 'home-continue-body';
    body.appendChild(text('strong', project.name));
    if (channelName) body.appendChild(text('span', ' · #' + channelName, 'home-continue-channel'));
    body.appendChild(text('span', t('continueLastHint'), 'home-continue-hint'));
    link.appendChild(body);
    if (channelId) {
      link.addEventListener('click', function (event) {
        event.preventDefault();
        api('/v1/projects/' + homeEnc(slug) + '/channels?includeArchived=1')
          .then(function (body) {
            var target = null;
            (body.items || []).forEach(function (channel) {
              if (channel.id === channelId) target = channel;
            });
            location.hash = target && target.status === 'active'
              ? homeChannelHref(slug, channelId)
              : homeProjectHref(slug);
          })
          .catch(function () { location.hash = homeProjectHref(slug); });
      });
    }
    section.appendChild(link);
    return section;
  }
  function renderHomeAlerts(data, health) {
    var section = document.createElement('section');
    section.className = 'home-block home-alerts-block';
    section.appendChild(text('h2', t('homeAlerts')));
    var list = document.createElement('ul');
    list.className = 'home-alerts';
    list.setAttribute('role', 'list');
    var alerts = (data.alerts || []).slice();
    if (health && health.ok === false) {
      alerts.unshift({
        id: 'service_degraded',
        code: 'service_degraded',
        projectSlug: '',
        text: t('serviceDegraded'),
        ref: null
      });
    }
    if (!alerts.length) {
      section.appendChild(text('p', t('noAlerts'), 'empty empty-compact'));
      return section;
    }
    alerts.forEach(function (alert) {
      var item = document.createElement('li');
      var href = homeAlertHref(alert);
      var content = document.createElement('span');
      content.className = 'home-alert-body';
      var label = homeAlertLabel(alert.code);
      content.appendChild(text('span', label, 'chip bad'));
      if (alert.text && alert.text !== label) content.appendChild(text('span', alert.text));
      if (alert.projectSlug) content.appendChild(text('span', alert.projectSlug, 'home-alert-project'));
      if (href) {
        var link = document.createElement('a');
        link.className = 'home-alert';
        link.href = href;
        link.appendChild(content);
        item.appendChild(link);
      } else {
        content.className += ' home-alert';
        item.appendChild(content);
      }
      list.appendChild(item);
    });
    section.appendChild(list);
    return section;
  }
  function renderHomeProjectCard(project) {
    var card = document.createElement('article');
    card.className = 'home-project' + (project.archivedAt ? ' archived' : '');
    var head = document.createElement('div');
    head.className = 'home-project-head';
    var title = document.createElement('h3');
    var nameLink = document.createElement('a');
    nameLink.href = homeProjectHref(project.slug);
    nameLink.textContent = project.name;
    title.appendChild(nameLink);
    head.appendChild(title);
    if (project.archivedAt) head.appendChild(text('span', t('archived'), 'chip chip-archived'));
    card.appendChild(head);

    var counts = document.createElement('div');
    counts.className = 'home-project-counts';
    [['running', project.workers.running], ['attention', project.workers.attention], ['paused', project.workers.paused]].forEach(function (pair) {
      if (!pair[1]) return;
      var chip = document.createElement('span');
      chip.className = 'home-worker-count';
      chip.appendChild(text('span', '', 'status-dot ' + pair[0]));
      chip.appendChild(text('span', pair[1] + ' ' + workerStatusText(pair[0])));
      counts.appendChild(chip);
    });
    if (!counts.children.length) counts.appendChild(text('span', project.workers.total + ' ' + t('homeWorkers'), 'muted'));
    card.appendChild(counts);

    var numbers = document.createElement('p');
    numbers.className = 'home-project-numbers';
    numbers.appendChild(text('span', t('homeOpenCards') + ' ' + project.cards.open));
    numbers.appendChild(text('span', t('cardDone') + ' ' + project.cards.done));
    numbers.appendChild(text('span', t('homeMessagesToday') + ' ' + project.messages.today));
    card.appendChild(numbers);

    var message = document.createElement('p');
    message.className = 'home-last-message';
    if (project.lastMessage) {
      message.appendChild(text('span', t('lastMessage') + ': ', 'muted'));
      message.appendChild(text('strong', project.lastMessage.senderName + ': '));
      message.appendChild(text('span', homeShort(project.lastMessage.preview, 80)));
    } else {
      message.appendChild(text('span', t('noMessages'), 'muted'));
    }
    card.appendChild(message);

    var foot = document.createElement('div');
    foot.className = 'home-project-foot';
    foot.appendChild(text('span', t('lastActivity') + ' ' + formatWhen(project.lastActivityAt), 'muted'));
    var links = document.createElement('div');
    links.className = 'home-project-actions';
    var open = document.createElement('a');
    open.className = 'home-action';
    open.href = homeProjectHref(project.slug);
    open.textContent = t('openProject');
    var board = document.createElement('a');
    board.className = 'home-action';
    board.href = homeProjectHref(project.slug) + '/boards';
    board.textContent = t('openBoard');
    links.appendChild(open);
    links.appendChild(board);
    foot.appendChild(links);
    card.appendChild(foot);

    if (project.alerts && project.alerts.length) {
      var alertRow = document.createElement('div');
      alertRow.className = 'home-project-alerts';
      project.alerts.forEach(function (code) {
        alertRow.appendChild(text('span', homeAlertLabel(code), 'chip bad'));
      });
      card.appendChild(alertRow);
    }
    return card;
  }
  function renderHomeActivity(data) {
    var section = document.createElement('section');
    section.className = 'home-block home-activity-block';
    section.appendChild(text('h2', t('recentActivity')));
    var list = document.createElement('ol');
    list.className = 'home-activity';
    list.setAttribute('role', 'list');
    (data.activity || []).forEach(function (item) {
      var row = document.createElement('li');
      var link = document.createElement('a');
      link.className = 'home-activity-row';
      link.href = homeActivityHref(item);
      link.appendChild(text('span', item.title, 'home-activity-title'));
      var meta = document.createElement('span');
      meta.className = 'home-activity-meta';
      meta.appendChild(text('span', item.projectName));
      meta.appendChild(text('span', formatWhen(item.at)));
      link.appendChild(meta);
      row.appendChild(link);
      list.appendChild(row);
    });
    if (!list.children.length) list.appendChild(text('li', t('noActivity'), 'empty empty-compact'));
    section.appendChild(list);
    return section;
  }
`;
/** 内联脚本只保留代码：去掉块注释与每行缩进（字符串内不含跨行前导空格）。 */
export const CLIENT_HOME = RAW_HOME.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]+/gm, '');
