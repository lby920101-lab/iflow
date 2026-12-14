/**
 * 频道列表 / 消息流 / 成员与监听级别 / 检索
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；P14 重做频道页（Slack/Teams/Discord 风格）；
 * P15 起是三栏 shell 的频道侧栏 + 单一滚动区频道页：
 * - 频道侧栏常驻（频道 / 工人 / 人工 / 项目导航），<900 变左抽屉；
 * - 右侧固定成员栏退役，成员进侧栏 + 头部「成员」抽屉；
 * - 聊天面板 = head(52) + stream(唯一滚动) + composer(固定底)；
 * - 未读先用本地 seenMsgCount（Q3 后端游标本阶段不做）。
 *
 * 仍是内联客户端脚本，由 ui/index.ts 拼进同一个 IIFE。
 */
export const CLIENT_CHANNELS = `
  function stopChannelPoll() {
    if (state.channelPoll) { clearInterval(state.channelPoll); state.channelPoll = null; }
    if (state.railPoll) { clearInterval(state.railPoll); state.railPoll = null; }
  }
  function enc(value) { return encodeURIComponent(value); }
  function channelPath(slug, channelId, suffix) {
    return '/v1/projects/' + enc(slug) + '/channels/' + enc(channelId) + (suffix || '');
  }
  function toast(message) {
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 1800);
  }
  function copyText(value) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () { toast('已复制'); }).catch(function () { window.prompt('复制', value); });
      return;
    }
    window.prompt('复制', value);
  }

  /* ---------- 本地已读 / 上次频道（Q3 前的过渡实现） ---------- */
  function seenMap(slug) {
    try {
      var raw = localStorage.getItem('iflow.read.' + slug);
      var parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) { return {}; }
  }
  function seenCount(slug, channelId) {
    return Number(seenMap(slug)[channelId] || 0);
  }
  function markSeen(slug, channelId, count) {
    try {
      var map = seenMap(slug);
      map[channelId] = Math.max(Number(map[channelId] || 0), Number(count || 0));
      localStorage.setItem('iflow.read.' + slug, JSON.stringify(map));
    } catch (e) { /* 隐私模式：本会话内不显示未读 */ }
  }
  function rememberChannel(slug, channelId, channelName) {
    try {
      localStorage.setItem('iflow.lastChannel.' + slug, channelId);
      localStorage.setItem('iflow.lastProject', slug);
      localStorage.setItem('iflow.lastChannelId', channelId);
      if (channelName) localStorage.setItem('iflow.lastChannelName', channelName);
      localStorage.setItem('iflow.lastAt', new Date().toISOString());
    } catch (e) { /* ignore */ }
  }
  function lastChannelOf(slug) {
    try { return localStorage.getItem('iflow.lastChannel.' + slug); } catch (e) { return null; }
  }

  /* ---------- 频道侧栏 ---------- */
  function statusClass(status) {
    if (status === 'running' || status === 'waiting' || status === 'attention' || status === 'paused' || status === 'idle') return status;
    return 'idle';
  }
  function statusDot(status) {
    var dot = text('span', '', 'status-dot ' + statusClass(status));
    dot.title = status || 'idle';
    return dot;
  }
  function workerDetailHref(slug, workerId) {
    return '#/projects/' + enc(slug) + '/workers/' + enc(workerId);
  }
  function projectPeople(workers, humans) {
    var list = [];
    (workers || []).forEach(function (worker) {
      list.push({ id: worker.id, kind: 'worker', name: worker.name, status: worker.status || 'idle' });
    });
    (humans || []).forEach(function (human) {
      list.push({ id: human.id, kind: 'human', name: human.name, status: 'human' });
    });
    return list;
  }
  function channelPeople(members, humanMembers, workers) {
    var list = [];
    (members || []).forEach(function (member) {
      var status = 'idle';
      (workers || []).forEach(function (worker) { if (worker.id === member.workerId) status = worker.status || 'idle'; });
      list.push({ id: member.workerId, kind: 'worker', name: member.workerName, status: status, level: member.listenLevel });
    });
    (humanMembers || []).forEach(function (member) {
      list.push({ id: member.humanId, kind: 'human', name: member.humanName, status: 'human' });
    });
    return list;
  }

  function renderRailLoading(message) {
    var rail = $('channel-rail');
    if (!rail) return;
    clear(rail);
    rail.appendChild(text('p', message || '加载中…', 'rail-loading'));
  }

  function railChannelRow(channel, slug, activeId) {
    var item = document.createElement('li');
    var link = document.createElement('a');
    link.className = 'rail-row' + (channel.status === 'archived' ? ' archived' : '');
    link.href = '#/projects/' + enc(slug) + '/channels/' + enc(channel.id);
    link.title = channel.name + ' · ' + channel.msgCount + ' / ' + channel.msgLimit + (channel.status === 'archived' ? ' · 已归档' : '');
    if (channel.id === activeId) {
      link.classList.add('active');
      link.setAttribute('aria-current', 'page');
    }
    link.appendChild(text('span', '#', 'rail-hash'));
    link.appendChild(text('span', channel.name, 'rail-name'));
    var unread = Math.max(0, Number(channel.msgCount || 0) - seenCount(slug, channel.id));
    if (unread > 0 && channel.id !== activeId) {
      link.appendChild(text('span', unread > 99 ? '99+' : String(unread), 'rail-badge'));
    }
    if (Number(channel.msgCount || 0) >= Number(channel.msgLimit || 0)) {
      var over = text('span', '', 'rail-over');
      over.title = '已达消息上限 ' + channel.msgLimit;
      link.appendChild(over);
    }
    item.appendChild(link);
    return item;
  }

  function renderRail() {
    var rail = $('channel-rail');
    var data = state.rail;
    if (!rail) return;
    // 轮询/发送后的重绘不能打断「新建频道」行内输入。
    if (rail.querySelector('.rail-new-form')) return;
    var focus = document.activeElement;
    var focusHref = focus && rail.contains(focus) && focus.getAttribute ? focus.getAttribute('href') : null;
    var focusKey = focus && rail.contains(focus) && focus.getAttribute ? focus.getAttribute('data-focus') : null;
    var scrollTop = rail.scrollTop;
    var peopleCollapsed = false;
    try { peopleCollapsed = localStorage.getItem('iflow.rail.peopleCollapsed') === '1'; } catch (e) { /* ignore */ }
    var detailsOpen = {};
    Array.prototype.forEach.call(rail.querySelectorAll('details[data-key]'), function (item) {
      detailsOpen[item.getAttribute('data-key')] = item.open;
    });
    clear(rail);
    if (!data) {
      rail.appendChild(text('p', '未选择项目', 'rail-loading'));
      return;
    }
    var slug = data.slug;
    var activeId = data.activeChannelId || null;

    var top = document.createElement('div');
    top.className = 'rail-top';
    var projectName = text('span', data.projectName || slug, 'rail-project');
    projectName.title = (data.projectName || slug) + ' · ' + slug;
    top.appendChild(projectName);
    var add = button('＋', 'icon-btn rail-add', function () { startNewChannel(); });
    add.title = '新建频道';
    add.setAttribute('aria-label', '新建频道');
    top.appendChild(add);
    var close = button('×', 'icon-btn rail-close', function () { closeShellDrawer(); });
    close.setAttribute('aria-label', '关闭频道栏');
    top.appendChild(close);
    rail.appendChild(top);

    var channels = data.channels || [];
    var activeList = channels.filter(function (channel) { return channel.status !== 'archived'; });
    var archivedList = channels.filter(function (channel) { return channel.status === 'archived'; });

    var group = document.createElement('div');
    group.className = 'rail-group';
    group.dataset.group = 'channels';
    var groupHead = document.createElement('div');
    groupHead.className = 'rail-group-head';
    groupHead.appendChild(text('span', '频道'));
    groupHead.appendChild(text('span', '(' + activeList.length + ')', 'rail-count'));
    group.appendChild(groupHead);
    if (activeList.length) {
      var list = document.createElement('ul');
      list.className = 'rail-list';
      activeList.forEach(function (channel) { list.appendChild(railChannelRow(channel, slug, activeId)); });
      group.appendChild(list);
    } else {
      group.appendChild(text('p', '还没有频道', 'empty empty-compact'));
    }
    var newRow = document.createElement('button');
    newRow.type = 'button';
    newRow.className = 'rail-new';
    newRow.textContent = '＋ 新建频道';
    newRow.addEventListener('click', function () { startNewChannel(); });
    group.appendChild(newRow);
    rail.appendChild(group);

    if (archivedList.length) {
      var details = document.createElement('details');
      details.className = 'rail-group rail-details';
      details.setAttribute('data-key', 'archived');
      var summary = document.createElement('summary');
      summary.className = 'rail-group-head';
      summary.appendChild(text('span', '已归档'));
      summary.appendChild(text('span', '(' + archivedList.length + ')', 'rail-count'));
      details.appendChild(summary);
      var archivedUl = document.createElement('ul');
      archivedUl.className = 'rail-list';
      archivedList.forEach(function (channel) { archivedUl.appendChild(railChannelRow(channel, slug, activeId)); });
      details.appendChild(archivedUl);
      rail.appendChild(details);
    }

    var people = data.people || [];
    var peopleDetails = document.createElement('details');
    peopleDetails.className = 'rail-group rail-details rail-people';
    peopleDetails.setAttribute('data-group', 'people');
    peopleDetails.setAttribute('data-key', 'people');
    peopleDetails.open = !peopleCollapsed;
    var peopleSummary = document.createElement('summary');
    peopleSummary.className = 'rail-group-head';
    peopleSummary.setAttribute('data-focus', 'people');
    peopleSummary.appendChild(text('span', data.peopleLabel || '成员'));
    peopleSummary.appendChild(text('span', '(' + people.length + ')', 'rail-count'));
    peopleDetails.appendChild(peopleSummary);
    if (!people.length) {
      peopleDetails.appendChild(text('p', '暂无成员', 'empty empty-compact'));
    } else {
      var workersShown = false;
      var humansShown = false;
      people.forEach(function (person) {
        if (person.kind === 'worker' && !workersShown) { peopleDetails.appendChild(text('div', '工人', 'rail-sub')); workersShown = true; }
        if (person.kind === 'human' && !humansShown) { peopleDetails.appendChild(text('div', '人工', 'rail-sub')); humansShown = true; }
        var row;
        if (person.kind === 'worker') {
          row = document.createElement('a');
          row.href = workerDetailHref(slug, person.id);
          row.title = person.name + ' · ' + (person.status || 'idle') + (person.level ? ' · ' + person.level : '') + ' · 查看工人详情';
        } else {
          row = document.createElement('button');
          row.type = 'button';
          row.title = person.name + ' · 人工';
          row.addEventListener('click', function () { openMembersDrawer(); });
        }
        row.className = 'rail-person';
        row.setAttribute('data-focus', 'person:' + person.kind + ':' + person.id);
        row.appendChild(avatarFor(person.name, 'sm'));
        row.appendChild(statusDot(person.kind === 'human' ? 'human' : person.status));
        row.appendChild(text('span', person.name, 'rail-name'));
        if (person.kind === 'human') row.appendChild(text('span', '人', 'badge human'));
        else if (person.level) row.appendChild(text('span', person.level, 'rail-level'));
        peopleDetails.appendChild(row);
      });
    }
    peopleDetails.addEventListener('toggle', function () {
      try {
        localStorage.setItem('iflow.rail.peopleCollapsed', peopleDetails.open ? '0' : '1');
      } catch (e) { /* 隐私模式：仅本会话生效 */ }
    });
    rail.appendChild(peopleDetails);

    var nav = document.createElement('nav');
    nav.className = 'rail-nav';
    nav.setAttribute('aria-label', '项目导航');
    [['boards', '看板'], ['wiki', '百科'], ['workers', '工人'], ['templates', '员工模板'], ['dispatch', '调度'], ['logs', '日志']].forEach(function (pair) {
      var link = document.createElement('a');
      link.href = '#/projects/' + enc(slug) + '/' + pair[0];
      link.textContent = pair[1];
      if (data.page === pair[0]) link.setAttribute('aria-current', 'page');
      nav.appendChild(link);
    });
    rail.appendChild(nav);
    Array.prototype.forEach.call(rail.querySelectorAll('details[data-key]'), function (item) {
      if (detailsOpen[item.getAttribute('data-key')]) item.open = true;
    });
    // people 以 localStorage 为唯一真相；轮询重绘不能被上一轮 DOM 的 detailsOpen 覆盖。
    if (peopleDetails) peopleDetails.open = !peopleCollapsed;
    rail.scrollTop = scrollTop;
    if (focusHref) {
      var again = rail.querySelector('a[href="' + focusHref + '"]');
      if (again) again.focus();
    } else if (focusKey) {
      var againButton = rail.querySelector('[data-focus="' + focusKey + '"]');
      if (againButton) againButton.focus();
    }
  }

  function startNewChannel() {
    var group = document.querySelector('.rail-group[data-group="channels"]');
    var data = state.rail;
    if (!group || !data) return;
    var existing = group.querySelector('.rail-new-form');
    if (existing) {
      var field = existing.querySelector('input');
      if (field) field.focus();
      return;
    }
    var form = document.createElement('div');
    form.className = 'rail-new-form';
    var input = document.createElement('input');
    input.placeholder = '频道名，回车创建';
    input.setAttribute('aria-label', '新频道名');
    var error = text('p', '', 'rail-error');
    error.hidden = true;
    function fail(message) { error.hidden = false; error.textContent = message; input.focus(); }
    function submit() {
      var name = input.value.trim();
      if (!name) { fail('频道名必填'); return; }
      input.disabled = true;
      api('/v1/projects/' + enc(data.slug) + '/channels', { method: 'POST', body: JSON.stringify({ name: name }) })
        .then(function (channel) {
          toast('已创建频道');
          location.hash = '#/projects/' + enc(data.slug) + '/channels/' + enc(channel.id);
        })
        .catch(function (err) {
          input.disabled = false;
          fail(err.message.indexOf('已存在') >= 0 ? '已存在同名频道' : '创建失败：' + err.message);
        });
    }
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); submit(); }
      else if (event.key === 'Escape') { if (form.parentNode) form.parentNode.removeChild(form); }
    });
    var row = document.createElement('div');
    row.className = 'rail-form-row';
    row.appendChild(input);
    row.appendChild(button('创建', 'primary mini', submit));
    row.appendChild(button('取消', 'ghost mini', function () { if (form.parentNode) form.parentNode.removeChild(form); }));
    form.appendChild(row);
    form.appendChild(error);
    group.appendChild(form);
    input.focus();
  }

  /**
   * 非频道路由的频道侧栏：频道 + 工人/人工（项目级）+ 项目导航。
   * 与频道页共用 renderRail；频道页自己带 channel 成员数据。
   */
  function ensureChannelRail(slug, page) {
    state.current = slug;
    state.page = page || null;
    state.channel = null;
    var rail = $('channel-rail');
    if (!rail) return;
    if (state.rail && state.rail.slug === slug) {
      state.rail.page = state.page;
      state.rail.activeChannelId = null;
      renderRail();
    } else {
      renderRailLoading('加载频道…');
    }
    var token = ++state.railToken;
    Promise.all([
      api('/v1/projects/' + enc(slug)),
      api('/v1/projects/' + enc(slug) + '/channels?includeArchived=1'),
      api('/v1/projects/' + enc(slug) + '/workers'),
      api('/v1/projects/' + enc(slug) + '/humans')
    ]).then(function (results) {
      if (token !== state.railToken) return;
      var project = results[0];
      var channels = results[1].items || [];
      var workers = results[2].items || [];
      var humans = results[3].items || [];
      state.rail = {
        slug: slug,
        projectName: project.name,
        channels: channels,
        workers: workers,
        humans: humans,
        people: projectPeople(workers, humans),
        peopleLabel: '工人 / 人工',
        activeChannelId: null,
        page: page || null
      };
      renderRail();
    }).catch(function (error) {
      if (token !== state.railToken) return;
      var railNow = $('channel-rail');
      if (!railNow) return;
      clear(railNow);
      railNow.appendChild(text('p', '频道栏加载失败：' + error.message, 'rail-loading error'));
    });
  }

  function prepareProjectPage(slug, page) {
    state.current = slug;
    state.page = page;
    rememberProject(slug);
    renderProjects();
    setShell('page', true);
    ensureChannelRail(slug, page);
  }

  /* ---------- 成员抽屉 ---------- */
  function closeMembersDrawer() {
    var drawer = $('member-drawer');
    var overlay = $('member-overlay');
    if (drawer && drawer.parentNode) drawer.parentNode.removeChild(drawer);
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    var app = document.querySelector('.app');
    if (app) app.inert = false;
    var back = state.memberReturn;
    state.memberReturn = null;
    if (back && back.focus && document.body.contains(back)) back.focus();
  }

  function openMembersDrawer() {
    if ($('member-drawer')) { closeMembersDrawer(); return; }
    var data = state.rail;
    if (!data) return;
    var chat = state.channel && state.channel.slug === data.slug ? state.channel : null;
    var count = chat ? chat.members.length + chat.humanMembers.length : (data.people || []).length;
    var overlay = document.createElement('div');
    overlay.id = 'member-overlay';
    overlay.className = 'member-overlay';
    var drawer = document.createElement('aside');
    drawer.id = 'member-drawer';
    drawer.className = 'member-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-label', '成员与监听级别');
    var head = document.createElement('div');
    head.className = 'member-drawer-head';
    head.appendChild(text('h2', '成员与监听级别（' + count + '）'));
    var close = button('×', 'icon-btn', function () { closeMembersDrawer(); });
    close.setAttribute('aria-label', '关闭成员面板');
    head.appendChild(close);
    drawer.appendChild(head);
    var bodyEl = document.createElement('div');
    bodyEl.className = 'members';
    drawer.appendChild(bodyEl);
    state.memberReturn = document.activeElement;
    overlay.addEventListener('click', function () { closeMembersDrawer(); });
    drawer.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.stopPropagation(); closeMembersDrawer(); return; }
      trapTab(event, drawer);
    });
    document.body.appendChild(overlay);
    document.body.appendChild(drawer);
    var app = document.querySelector('.app');
    if (app) app.inert = true;
    renderMemberBody(bodyEl);
    var list = focusables(drawer);
    if (list.length) list[0].focus();
  }

  function memberRow(name, status, level, canEdit, onLevel, onRemove, href) {
    var row = document.createElement('div');
    row.className = 'member-row';
    var label = document.createElement(href ? 'a' : 'span');
    label.className = 'member-name';
    if (href) {
      label.href = href;
      label.title = '查看工人详情';
    }
    label.appendChild(avatarFor(name, 'md'));
    label.appendChild(statusDot(status));
    label.appendChild(text('span', name, 'rail-name'));
    if (status === 'human') label.appendChild(text('span', '人', 'badge human'));
    row.appendChild(label);
    if (level !== null && level !== undefined) {
      var select = document.createElement('select');
      ['full', 'mention', 'silent'].forEach(function (value) {
        var option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        if (level === value) option.selected = true;
        select.appendChild(option);
      });
      select.disabled = !canEdit;
      select.title = '管理员覆盖；工人 skill 也可自行调整，变更全量审计';
      select.addEventListener('change', function (event) { onLevel(event.target.value, select); });
      row.appendChild(select);
    } else {
      row.appendChild(text('span', '', 'rail-level'));
    }
    if (onRemove) {
      var remove = button('移除', 'ghost mini', onRemove);
      remove.disabled = !canEdit;
      row.appendChild(remove);
    }
    return row;
  }

  function renderMemberBody(container) {
    clear(container);
    var data = state.rail;
    if (!data) return;
    var chat = state.channel && state.channel.slug === data.slug ? state.channel : null;
    if (!chat) {
      container.appendChild(text('p', '工人', 'member-section'));
      (data.workers || []).forEach(function (worker) {
        var row = document.createElement('div');
        row.className = 'member-row';
        var label = document.createElement('a');
        label.className = 'member-name';
        label.href = workerDetailHref(data.slug, worker.id);
        label.title = '查看工人详情';
        label.appendChild(avatarFor(worker.name, 'md'));
        label.appendChild(statusDot(worker.status));
        label.appendChild(text('span', worker.name, 'rail-name'));
        row.appendChild(label);
        row.appendChild(text('span', worker.status || 'idle', 'rail-level'));
        container.appendChild(row);
      });
      if (!(data.workers || []).length) container.appendChild(text('p', '暂无工人。', 'empty empty-compact'));
      container.appendChild(text('p', '人工', 'member-section'));
      (data.humans || []).forEach(function (human) {
        var row = document.createElement('div');
        row.className = 'member-row';
        var label = document.createElement('span');
        label.className = 'member-name';
        label.appendChild(avatarFor(human.name, 'md'));
        label.appendChild(statusDot('human'));
        label.appendChild(text('span', human.name, 'rail-name'));
        row.appendChild(label);
        row.appendChild(text('span', '人', 'badge human'));
        container.appendChild(row);
      });
      if (!(data.humans || []).length) container.appendChild(text('p', '暂无人工账号。', 'empty empty-compact'));
      container.appendChild(text('p', '打开一个频道后可调整监听级别与增删成员。', 'muted'));
      return;
    }

    var slug = chat.slug;
    var channelId = chat.channel.id;
    var archived = chat.channel.status === 'archived';

    container.appendChild(text('p', '工人', 'member-section'));
    chat.members.forEach(function (member) {
      var status = 'idle';
      chat.workers.forEach(function (worker) { if (worker.id === member.workerId) status = worker.status || 'idle'; });
      container.appendChild(memberRow(member.workerName, status, member.listenLevel, !archived,
        function (value, select) {
          var previous = member.listenLevel;
          api(channelPath(slug, channelId, '/members/' + enc(member.workerId)), {
            method: 'PATCH',
            body: JSON.stringify({ listenLevel: value, updatedBy: 'user' })
          }).then(function (updated) {
            member.listenLevel = updated.listenLevel;
            (data.people || []).forEach(function (person) {
              if (person.kind === 'worker' && person.id === member.workerId) person.level = updated.listenLevel;
            });
            renderRail();
            toast('已更新监听级别');
          }).catch(function (error) {
            select.value = previous;
            toast(error.message);
          });
        },
        function () {
          if (!confirm('确认把该工人移出频道？')) return;
          api(channelPath(slug, channelId, '/members/' + enc(member.workerId)), { method: 'DELETE' })
            .then(function () { closeMembersDrawer(); renderChannelDetail(slug, channelId); })
            .catch(function (error) { toast(error.message); });
        },
        workerDetailHref(slug, member.workerId)));
    });
    if (!chat.members.length) container.appendChild(text('p', '暂无工人成员。', 'empty empty-compact'));

    container.appendChild(text('p', '人工', 'member-section'));
    chat.humanMembers.forEach(function (member) {
      container.appendChild(memberRow(member.humanName, 'human', null, !archived, null, function () {
        if (!confirm('确认把该人工账号移出频道？')) return;
        api(channelPath(slug, channelId, '/humans/' + enc(member.humanId)), { method: 'DELETE' })
          .then(function () { closeMembersDrawer(); renderChannelDetail(slug, channelId); })
          .catch(function (error) { toast(error.message); });
      }));
    });
    if (!chat.humanMembers.length) container.appendChild(text('p', '暂无人工成员。', 'empty empty-compact'));

    if (archived) {
      container.appendChild(text('p', '频道已归档：成员操作已禁用。', 'muted'));
      return;
    }

    var workerCandidates = chat.workers.filter(function (worker) {
      return !chat.members.some(function (member) { return member.workerId === worker.id; });
    });
    if (workerCandidates.length) {
      var addRow = document.createElement('div');
      addRow.className = 'member-row member-add';
      var picker = document.createElement('select');
      workerCandidates.forEach(function (worker) {
        var option = document.createElement('option');
        option.value = worker.id;
        option.textContent = worker.name;
        picker.appendChild(option);
      });
      addRow.appendChild(picker);
      addRow.appendChild(button('加入工人', 'ghost mini', function () {
        api(channelPath(slug, channelId, '/members'), {
          method: 'POST',
          body: JSON.stringify({ workerId: picker.value, listenLevel: 'mention' })
        }).then(function () { closeMembersDrawer(); renderChannelDetail(slug, channelId); })
          .catch(function (error) { toast(error.message); });
      }));
      container.appendChild(addRow);
    }

    var humanCandidates = chat.humans.filter(function (human) {
      return !chat.humanMembers.some(function (member) { return member.humanId === human.id; });
    });
    if (humanCandidates.length) {
      var humanRow = document.createElement('div');
      humanRow.className = 'member-row member-add';
      var humanPicker = document.createElement('select');
      humanCandidates.forEach(function (human) {
        var option = document.createElement('option');
        option.value = human.id;
        option.textContent = human.name;
        humanPicker.appendChild(option);
      });
      humanRow.appendChild(humanPicker);
      humanRow.appendChild(button('加入人工', 'ghost mini', function () {
        api(channelPath(slug, channelId, '/humans'), {
          method: 'POST',
          body: JSON.stringify({ humanId: humanPicker.value })
        }).then(function () { closeMembersDrawer(); renderChannelDetail(slug, channelId); })
          .catch(function (error) { toast(error.message); });
      }));
      container.appendChild(humanRow);
    }

    if (!chat.humans.length) {
      var registerRow = document.createElement('div');
      registerRow.className = 'member-row member-add';
      var nameInput = document.createElement('input');
      nameInput.placeholder = '登记人工账号（你的名字）';
      registerRow.appendChild(nameInput);
      registerRow.appendChild(button('登记', 'ghost mini', function () {
        var value = nameInput.value.trim();
        if (!value) { toast('名字必填'); nameInput.focus(); return; }
        api('/v1/projects/' + enc(slug) + '/humans', {
          method: 'POST',
          body: JSON.stringify({ name: value })
        }).then(function (human) {
          return api(channelPath(slug, channelId, '/humans'), {
            method: 'POST',
            body: JSON.stringify({ humanId: human.id })
          });
        }).then(function () { closeMembersDrawer(); renderChannelDetail(slug, channelId); })
          .catch(function (error) { toast(error.message); });
      }));
      container.appendChild(registerRow);
    }

    container.appendChild(text('p', '默认建议：共享频道用 mention，噪声大的用 silent，核心协作才用 full。', 'muted'));
  }

  /* ---------- 头部 ⋯ 菜单 ---------- */
  function closeChatMenu() {
    var menu = $('chat-menu');
    if (menu) menu.hidden = true;
    var trigger = $('chat-more-btn');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    if (state.menuDocHandler) {
      document.removeEventListener('click', state.menuDocHandler);
      state.menuDocHandler = null;
    }
  }

  /* ---------- 频道详情（主面板） ---------- */
  function renderChannelDetail(slug, channelId) {
    stopEvents();
    stopChannelPoll();
    closeMembersDrawer();
    closeChatMenu();
    var detailToken = (state.detailToken || 0) + 1;
    state.detailToken = detailToken;
    state.current = slug;
    state.page = 'channels';
    renderProjects();
    setShell('channel', true);
    renderRailLoading('加载频道…');
    var view = $('view');
    clear(view);
    var section = document.createElement('section');
    section.className = 'chat-panel';
    section.appendChild(text('p', '加载中…', 'chat-loading'));
    view.appendChild(section);

    var pathMessages = channelPath(slug, channelId, '/messages');
    var loadingOlder = false;
    var replyTarget = null;
    var sending = false;

    Promise.all([
      api('/v1/projects/' + enc(slug)),
      api(channelPath(slug, channelId, '')),
      api(channelPath(slug, channelId, '/members')),
      api(pathMessages + '?limit=200'),
      api('/v1/projects/' + enc(slug) + '/workers'),
      api('/v1/projects/' + enc(slug) + '/humans'),
      api(channelPath(slug, channelId, '/humans')),
      api('/v1/projects/' + enc(slug) + '/channels?includeArchived=1')
    ]).then(function (results) {
      if (detailToken !== state.detailToken) return;
      var project = results[0];
      var channel = results[1];
      var members = results[2].items || [];
      var page = results[3];
      var workers = results[4].items || [];
      var humans = results[5].items || [];
      var humanMembers = results[6].items || [];
      var channels = results[7].items || [];
      state.channelMessages = (page.items || []).slice().reverse();
      state.channelHasOlder = Boolean(page.nextCursor);
      state.channelLastSeq = state.channelMessages.length
        ? state.channelMessages[state.channelMessages.length - 1].seq
        : 0;

      rememberChannel(slug, channelId, channel.name);
      var latestSeq = state.channelMessages.length
        ? state.channelMessages[state.channelMessages.length - 1].seq
        : 0;
      markSeen(slug, channelId, Math.max(Number(channel.msgCount || 0), latestSeq));
      state.channel = {
        slug: slug,
        channel: channel,
        members: members,
        humanMembers: humanMembers,
        workers: workers,
        humans: humans,
        channels: channels
      };
      state.rail = {
        slug: slug,
        projectName: project.name,
        channels: channels,
        workers: workers,
        humans: humans,
        people: channelPeople(members, humanMembers, workers),
        peopleLabel: '成员',
        activeChannelId: channelId,
        page: 'channels'
      };
      renderRail();

      function nameOf(sender) {
        if (sender === 'user') return '用户';
        if (sender === 'system') return '系统';
        for (var i = 0; i < members.length; i += 1) {
          if (members[i].workerId === sender) return members[i].workerName;
        }
        for (var j = 0; j < workers.length; j += 1) {
          if (workers[j].id === sender) return workers[j].name;
        }
        for (var k = 0; k < humans.length; k += 1) {
          if (humans[k].id === sender) return humans[k].name;
        }
        return sender;
      }
      function workerHrefOf(sender) {
        for (var i = 0; i < workers.length; i += 1) {
          if (workers[i].id === sender) return workerDetailHref(slug, sender);
        }
        return null;
      }
      var mentionTokens = (function () {
        var list = ['@all', '@ALL', '@All', '@所有人'];
        workers.forEach(function (worker) { list.push('@' + worker.name, '@' + worker.id); });
        humans.forEach(function (human) { list.push('@' + human.name, '@' + human.id); });
        list.sort(function (a, b) { return b.length - a.length; });
        return list;
      })();
      function selfMentionTokens() {
        var id = sendAs || (humans[0] && humans[0].id);
        for (var i = 0; i < humans.length; i += 1) {
          if (humans[i].id === id) return ['@' + humans[i].name, '@' + humans[i].id];
        }
        return [];
      }
      function isWordChar(ch) {
        return ch ? /[\\p{L}\\p{N}_]/u.test(ch) : false;
      }
      function decorateMentions(root) {
        if (!mentionTokens.length) return;
        var selfTokens = selfMentionTokens();
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        var nodes = [];
        var current;
        while ((current = walker.nextNode())) {
          var parent = current.parentNode;
          var skip = false;
          while (parent && parent !== root) {
            if (parent.tagName === 'CODE' || parent.tagName === 'PRE' || parent.tagName === 'A') { skip = true; break; }
            parent = parent.parentNode;
          }
          if (!skip) nodes.push(current);
        }
        nodes.forEach(function (node) {
          var text = node.nodeValue || '';
          var frag = document.createDocumentFragment();
          var i = 0;
          var plainStart = 0;
          var changed = false;
          while (i < text.length) {
            if (text.charAt(i) !== '@') { i += 1; continue; }
            if (isWordChar(text.charAt(i - 1))) { i += 1; continue; }
            var hit = null;
            for (var t = 0; t < mentionTokens.length; t += 1) {
              var token = mentionTokens[t];
              if (!text.startsWith(token, i)) continue;
              if (isWordChar(text.charAt(i + token.length))) continue;
              hit = token;
              break;
            }
            if (!hit) { i += 1; continue; }
            if (i > plainStart) frag.appendChild(document.createTextNode(text.slice(plainStart, i)));
            var span = document.createElement('span');
            span.className = 'mention' + (hit === selfTokens[0] || hit === selfTokens[1] ? ' mention-self' : '');
            span.textContent = hit;
            frag.appendChild(span);
            changed = true;
            i += hit.length;
            plainStart = i;
          }
          if (!changed) return;
          if (plainStart < text.length) frag.appendChild(document.createTextNode(text.slice(plainStart)));
          node.parentNode.replaceChild(frag, node);
        });
      }
      function ts(iso) {
        return new Date(iso).toLocaleTimeString(state.locale, { hour: '2-digit', minute: '2-digit' });
      }
      function dayKey(iso) {
        var d = new Date(iso);
        return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
      }
      function dayLabel(iso) {
        var key = dayKey(iso);
        var now = new Date();
        var yesterday = new Date(now.getTime() - 86400000);
        if (key === dayKey(now.toISOString())) return state.locale === 'en' ? 'Today' : '今天';
        if (key === dayKey(yesterday.toISOString())) return state.locale === 'en' ? 'Yesterday' : '昨天';
        return new Date(iso).toLocaleDateString(state.locale, { year: 'numeric', month: 'short', day: 'numeric' });
      }
      function messageById(id) {
        for (var i = 0; i < state.channelMessages.length; i += 1) {
          if (state.channelMessages[i].id === id) return state.channelMessages[i];
        }
        return null;
      }
      function replyPreview(message) {
        if (!message.refs || !message.refs.length) return null;
        var target = messageById(message.refs[0]);
        var label = target ? '#' + target.seq + ' ' + nameOf(target.sender) : '#' + String(message.refs[0]).slice(0, 8);
        var bodyText = target ? target.body.replace(/\\s+/g, ' ').slice(0, 90) : '';
        return '↳ 回复 ' + label + (bodyText ? '：' + bodyText : '');
      }

      // ---------- 壳：head / 搜索条 / 流 / composer ----------
      clear(section);

      var searchBar = document.createElement('div');
      searchBar.className = 'chat-search';
      searchBar.hidden = true;
      var searchInput = document.createElement('input');
      searchInput.placeholder = '检索消息（至少 2 字）';
      var resultsBox = document.createElement('div');
      resultsBox.className = 'search-results';
      resultsBox.hidden = true;
      var stream = document.createElement('div');
      stream.className = 'msg-stream';
      stream.id = 'message-stream';
      stream.tabIndex = 0;

      var head = document.createElement('header');
      head.className = 'chat-head';
      var title = document.createElement('div');
      title.className = 'chat-title';
      title.appendChild(text('span', '#', 'chat-hash'));
      var heading = text('h2', channel.name);
      heading.title = channel.name;
      title.appendChild(heading);
      title.appendChild(text('span', channel.topic || '无主题', 'chat-topic'));
      head.appendChild(title);
      var meta = text('span', channel.msgCount + ' / ' + channel.msgLimit + ' · ' + (members.length + humanMembers.length) + ' 成员', 'chat-meta');
      head.appendChild(meta);

      var actions = document.createElement('div');
      actions.className = 'chat-actions';
      actions.appendChild(button('搜索', 'ghost', function () {
        searchBar.hidden = !searchBar.hidden;
        if (!searchBar.hidden) {
          searchInput.focus();
        } else if (!resultsBox.hidden) {
          resultsBox.hidden = true;
          stream.hidden = false;
          renderMessages();
        }
      }));
      actions.appendChild(button('成员', 'ghost', function () { openMembersDrawer(); }));

      var more = document.createElement('div');
      more.className = 'chat-more';
      var moreButton = button('⋯', 'ghost chat-more-btn', function (event) {
        event.stopPropagation();
        var menuEl = $('chat-menu');
        if (!menuEl) return;
        if (menuEl.hidden) {
          menuEl.hidden = false;
          moreButton.setAttribute('aria-expanded', 'true');
          state.menuDocHandler = function (clickEvent) {
            if (more.contains(clickEvent.target)) return;
            closeChatMenu();
          };
          document.addEventListener('click', state.menuDocHandler);
        } else {
          closeChatMenu();
        }
      });
      moreButton.id = 'chat-more-btn';
      moreButton.title = '更多操作';
      moreButton.setAttribute('aria-haspopup', 'menu');
      moreButton.setAttribute('aria-expanded', 'false');
      var menu = document.createElement('div');
      menu.className = 'chat-menu';
      menu.id = 'chat-menu';
      menu.hidden = true;
      menu.setAttribute('role', 'menu');

      function menuItem(label, onClick, danger) {
        var item = button(label, 'chat-menu-item' + (danger ? ' danger' : ''), function () { closeChatMenu(); onClick(); });
        item.setAttribute('role', 'menuitem');
        return item;
      }
      menu.appendChild(menuItem('复制频道 ID', function () { copyText(channel.id); }));
      if (channel.status !== 'archived') {
        menu.appendChild(menuItem('中断全部成员', function () {
          if (!confirm('确认中断该频道内所有运行中的 turn？')) return;
          api(channelPath(slug, channelId, '/interrupt'), {
            method: 'POST',
            body: JSON.stringify({ reason: '人工中断', actorId: 'user' })
          }).then(function (response) {
            toast('已中断 ' + response.interrupted.length + ' 个运行中的成员');
          }).catch(function (error) { toast(error.message); });
        }));
        menu.appendChild(menuItem('归档频道', function () {
          if (!confirm('确认归档该频道？归档后只读但历史仍可检索。')) return;
          api(channelPath(slug, channelId, '/archive'), {
            method: 'POST',
            body: JSON.stringify({ actorId: 'user' })
          }).then(function () { renderChannelDetail(slug, channelId); })
            .catch(function (error) { toast(error.message); });
        }, true));
      }
      more.appendChild(moreButton);
      more.appendChild(menu);
      actions.appendChild(more);
      head.appendChild(actions);
      section.appendChild(head);

      var searchButton = button('检索', 'primary', function () { runSearch(); });
      var clearSearch = button('清除', 'ghost', function () {
        searchInput.value = '';
        resultsBox.hidden = true;
        stream.hidden = false;
        renderMessages();
      });
      searchBar.appendChild(searchInput);
      searchBar.appendChild(searchButton);
      searchBar.appendChild(clearSearch);
      section.appendChild(searchBar);
      searchInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); runSearch(); }
      });

      if (channel.status === 'archived') {
        section.appendChild(text('p', '该频道已归档：只读，历史仍可检索。', 'banner chat-banner'));
      }

      section.appendChild(resultsBox);
      section.appendChild(stream);
      var live = document.createElement('div');
      live.className = 'sr-only';
      live.id = 'chat-live';
      live.setAttribute('aria-live', 'polite');
      section.appendChild(live);
      var liveText = function (message) { if (live) live.textContent = message; };

      // ---------- composer（固定底栏） ----------
      var composer = document.createElement('div');
      composer.className = 'composer';
      var replyBar = document.createElement('div');
      replyBar.className = 'reply-bar';
      replyBar.hidden = true;
      composer.appendChild(replyBar);
      var composerRow = document.createElement('div');
      composerRow.className = 'composer-row';
      var sendAs = humans.length ? humans[0].id : null;
      var identity;
      if (humans.length) {
        identity = document.createElement('select');
        identity.className = 'composer-identity';
        identity.title = '发言身份（人工账号）';
        humans.forEach(function (human) {
          var option = document.createElement('option');
          option.value = human.id;
          option.textContent = '以 ' + human.name + ' 发言';
          if (human.id === sendAs) option.selected = true;
          identity.appendChild(option);
        });
        identity.addEventListener('change', function () { sendAs = identity.value; renderMessages(); });
        identity.disabled = channel.status === 'archived';
      } else {
        identity = text('span', '以「用户」发言', 'muted composer-identity');
      }
      var input = document.createElement('textarea');
      input.rows = 1;
      var narrowComposer = window.matchMedia && window.matchMedia('(max-width: 639.98px)').matches;
      input.placeholder = channel.status === 'archived'
        ? '频道已归档，不能发送。'
        : (narrowComposer ? '发消息…（Enter 发送）' : '发消息…（Enter 发送，Shift+Enter 换行）');
      input.disabled = channel.status === 'archived';
      var send = button('发送', 'primary', function () { doSend(); });
      send.disabled = channel.status === 'archived';
      composerRow.appendChild(identity);
      composerRow.appendChild(input);
      composerRow.appendChild(send);
      composer.appendChild(composerRow);
      var mentionBox = document.createElement('div');
      mentionBox.className = 'mention-pop';
      mentionBox.hidden = true;
      mentionBox.setAttribute('role', 'listbox');
      mentionBox.setAttribute('aria-label', '提及成员');
      composer.appendChild(mentionBox);
      composer.appendChild(text('div', 'Enter 发送 · Shift+Enter 换行', 'composer-hint'));
      section.appendChild(composer);

      var jump = button('↓ 有新消息', 'primary jump-latest', function () { scrollToLatest(); });
      jump.hidden = true;
      section.appendChild(jump);

      function syncComposerHeight() {
        if (composer.offsetHeight) section.style.setProperty('--composer-h', composer.offsetHeight + 'px');
      }
      if (window.ResizeObserver) {
        try { new ResizeObserver(syncComposerHeight).observe(composer); } catch (e) { /* ignore */ }
      }
      window.addEventListener('resize', syncComposerHeight);
      syncComposerHeight();

      function isNearBottom() {
        return stream.scrollHeight - stream.scrollTop - stream.clientHeight < 90;
      }
      function scrollToLatest() {
        stream.scrollTop = stream.scrollHeight;
        jump.hidden = true;
      }
      function showJump() {
        if (!isNearBottom()) jump.hidden = false;
      }

      function setReply(message) {
        replyTarget = message;
        while (replyBar.firstChild) replyBar.removeChild(replyBar.firstChild);
        replyBar.hidden = false;
        replyBar.appendChild(text('span', '回复 #' + message.seq + ' ' + nameOf(message.sender) + '：' + message.body.replace(/\\s+/g, ' ').slice(0, 80), 'reply-text'));
        replyBar.appendChild(button('×', 'ghost', function () {
          replyTarget = null;
          replyBar.hidden = true;
        }));
        input.focus();
      }

      function autosize() {
        input.style.height = 'auto';
        // textarea 的 scrollHeight 不含 2px 边框；补上边框，单行时 scrollHeight == clientHeight，
        // 这样 L5 的「全页滚动容器」扫描不会把输入框算成滚动区。
        var needed = input.scrollHeight + 2;
        input.style.height = Math.min(needed, 132) + 'px';
        input.style.overflowY = needed > 132 ? 'auto' : 'hidden';
        syncComposerHeight();
      }
      var mention = { open: false, items: [], active: 0, start: 0, end: 0 };
      function mentionCandidateList() {
        var list = [{ name: '所有人', kind: 'all', token: '@all', status: 'all' }];
        var counts = {};
        // 重名判定用全项目名单：服务端 resolveMentions 也是全项目候选，
        // 只按频道成员计数会让“频道外同名”时插入 @name 后解析失败。
        workers.forEach(function (worker) {
          counts[worker.name] = (counts[worker.name] || 0) + 1;
        });
        humans.forEach(function (human) {
          counts[human.name] = (counts[human.name] || 0) + 1;
        });
        members.forEach(function (member) {
          var status = 'idle';
          workers.forEach(function (worker) { if (worker.id === member.workerId) status = worker.status || 'idle'; });
          list.push({ name: member.workerName, kind: 'worker', id: member.workerId, status: status, token: '@' + member.workerName });
        });
        humanMembers.forEach(function (member) {
          list.push({ name: member.humanName, kind: 'human', id: member.humanId, status: 'human', token: '@' + member.humanName });
        });
        // 重名成员无法按名字解析，自动插入 @id。
        list.forEach(function (item) {
          if (item.id && counts[item.name] > 1) item.token = '@' + item.id;
        });
        return list;
      }
      function currentMention() {
        if (input.selectionStart === null || input.selectionStart !== input.selectionEnd) return null;
        var pos = input.selectionStart;
        var text = input.value.slice(0, pos);
        var at = text.lastIndexOf('@');
        if (at < 0) return null;
        var before = at === 0 ? '' : text.charAt(at - 1);
        if (before && !/[\\s(（【,，。：！？、；]/.test(before)) return null;
        var query = text.slice(at + 1);
        if (/[\\s\\n]/.test(query) || query.length > 40) return null;
        return { start: at, end: pos, query: query };
      }
      function mentionMeta(item) {
        if (item.kind === 'all') return '@all · 频道内工人';
        if (item.kind === 'human') return '人工';
        return '工人 · ' + item.status;
      }
      function renderMention() {
        while (mentionBox.firstChild) mentionBox.removeChild(mentionBox.firstChild);
        mention.items.forEach(function (item, index) {
          var row = document.createElement('button');
          row.type = 'button';
          row.className = 'mention-item' + (index === mention.active ? ' active' : '');
          row.id = 'mention-option-' + index;
          row.setAttribute('role', 'option');
          row.setAttribute('aria-selected', index === mention.active ? 'true' : 'false');
          row.appendChild(text('span', item.name, 'mention-name'));
          row.appendChild(text('span', mentionMeta(item), 'mention-meta'));
          row.addEventListener('mousedown', function (event) { event.preventDefault(); });
          row.addEventListener('click', function () { pickMention(index); });
          mentionBox.appendChild(row);
        });
      }
      function closeMention() {
        if (!mention.open && mentionBox.hidden) return;
        mention.open = false;
        mention.items = [];
        mention.active = 0;
        mentionBox.hidden = true;
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
      }
      function openMention() {
        var current = currentMention();
        if (!current) { closeMention(); return; }
        var q = current.query.toLowerCase();
        var items = mentionCandidateList().filter(function (item) {
          if (!q) return true;
          return item.name.toLowerCase().indexOf(q) >= 0 || item.token.toLowerCase().indexOf(q) >= 0;
        }).slice(0, 8);
        if (!items.length) { closeMention(); return; }
        mention.open = true;
        mention.items = items;
        mention.active = 0;
        mention.start = current.start;
        mention.end = current.end;
        renderMention();
        mentionBox.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        input.setAttribute('aria-activedescendant', 'mention-option-' + mention.active);
      }
      function syncMention() {
        if (input.disabled) { closeMention(); return; }
        if (currentMention()) openMention();
        else closeMention();
      }
      function pickMention(index) {
        var item = mention.items[index];
        if (!item) return;
        var value = input.value;
        var next = value.slice(0, mention.start) + item.token + ' ' + value.slice(mention.end);
        input.value = next;
        var caret = mention.start + item.token.length + 1;
        closeMention();
        input.focus();
        input.setSelectionRange(caret, caret);
        autosize();
      }
      input.addEventListener('input', function () { autosize(); syncMention(); });
      input.addEventListener('keyup', function (event) {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') syncMention();
      });
      input.addEventListener('click', syncMention);
      input.addEventListener('blur', function () { setTimeout(closeMention, 120); });
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-expanded', 'false');
      autosize();

      function addActions(container, message) {
        var actionsEl = document.createElement('div');
        actionsEl.className = 'msg-actions';
        actionsEl.appendChild(button('引用', 'ghost mini', function () { setReply(message); }));
        actionsEl.appendChild(button('复制', 'ghost mini', function () { copyText(message.body); }));
        container.appendChild(actionsEl);
      }

      function messageNode(message, continuation) {
        var row = document.createElement('div');
        row.className = 'msg' + (continuation ? ' msg-cont' : '') + (message.kind === 'human' ? ' human' : '');
        row.dataset.seq = String(message.seq);
        var senderHref = workerHrefOf(message.sender);
        var avatar = document.createElement(senderHref ? 'a' : 'div');
        avatar.className = 'msg-avatar';
        var label = nameOf(message.sender);
        avatar.textContent = label.charAt(0);
        avatar.title = senderHref ? label + ' · 查看工人详情' : label;
        if (senderHref) avatar.href = senderHref;
        var content = document.createElement('div');
        content.className = 'msg-body';
        var reply = replyPreview(message);
        if (reply) content.appendChild(text('div', reply, 'msg-quote'));
        if (!continuation) {
          var headRow = document.createElement('div');
          headRow.className = 'msg-head';
          var senderEl = document.createElement(senderHref ? 'a' : 'span');
          senderEl.className = 'msg-sender';
          senderEl.textContent = label;
          if (senderHref) {
            senderEl.href = senderHref;
            senderEl.title = '查看工人详情';
          }
          headRow.appendChild(senderEl);
          if (message.kind === 'human') headRow.appendChild(text('span', '人', 'badge human'));
          headRow.appendChild(text('span', ts(message.createdAt), 'msg-time'));
          headRow.appendChild(text('span', '#' + message.seq, 'msg-seq'));
          content.appendChild(headRow);
          row.appendChild(avatar);
        } else {
          var gutter = document.createElement('div');
          gutter.className = 'msg-gutter';
          gutter.appendChild(text('span', ts(message.createdAt), 'msg-time-hover'));
          row.appendChild(gutter);
        }
        var body = document.createElement('div');
        body.className = 'msg-text';
        body.innerHTML = renderMarkdownSafe(message.body);
        decorateMentions(body);
        Array.prototype.forEach.call(body.querySelectorAll('a[href]'), function (link) {
          link.target = '_blank';
          link.rel = 'noreferrer noopener';
        });
        content.appendChild(body);
        addActions(content, message);
        row.appendChild(content);
        return row;
      }

      function renderMessages() {
        var stick = isNearBottom();
        var scrollTop = stream.scrollTop;
        clear(stream);
        if (!state.channelMessages.length) {
          stream.appendChild(text('p', '这个频道还没有消息。', 'empty'));
          return;
        }
        var previous = null;
        var lastDay = '';
        state.channelMessages.forEach(function (message) {
          var day = dayKey(message.createdAt);
          if (day !== lastDay) {
            var divider = document.createElement('div');
            divider.className = 'day-divider';
            divider.appendChild(text('span', dayLabel(message.createdAt)));
            stream.appendChild(divider);
            lastDay = day;
            previous = null;
          }
          if (message.kind === 'system') {
            var system = document.createElement('div');
            system.className = 'msg-system';
            system.appendChild(text('span', message.body));
            stream.appendChild(system);
            previous = null;
            return;
          }
          var continuation = Boolean(
            previous &&
            previous.kind === message.kind &&
            previous.sender === message.sender &&
            dayKey(previous.createdAt) === day &&
            (Date.parse(message.createdAt) - Date.parse(previous.createdAt)) < 5 * 60 * 1000
          );
          stream.appendChild(messageNode(message, continuation));
          previous = message;
        });
        if (stick) scrollToLatest(); else stream.scrollTop = scrollTop;
      }

      function refreshMetaCount() {
        var count = Math.max(Number(channel.msgCount || 0), Number(state.channelLastSeq || 0));
        channel.msgCount = count;
        meta.textContent = count + ' / ' + channel.msgLimit + ' · ' + (members.length + humanMembers.length) + ' 成员';
        markSeen(slug, channelId, count);
      }

      function doSend() {
        var value = input.value.trim();
        if (!value || channel.status === 'archived' || sending) return;
        sending = true;
        send.disabled = true;
        send.textContent = '发送中';
        var payload = { body: value };
        if (sendAs) { payload.sender = sendAs; payload.kind = 'human'; }
        if (replyTarget) payload.refs = [replyTarget.id];
        api(pathMessages, { method: 'POST', body: JSON.stringify(payload) })
          .then(function () {
            input.value = '';
            autosize();
            replyTarget = null;
            replyBar.hidden = true;
            searchInput.value = '';
            resultsBox.hidden = true;
            stream.hidden = false;
            refreshMetaCount();
            renderRail();
            return loadAfter().then(scrollToLatest);
          })
          .catch(function (error) { toast('发送失败：' + error.message); })
          .then(function () {
            sending = false;
            send.disabled = channel.status === 'archived';
            send.textContent = '发送';
            input.focus();
          });
      }
      input.addEventListener('keydown', function (event) {
        if (mention.open && !event.isComposing) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            var delta = event.key === 'ArrowDown' ? 1 : -1;
            mention.active = (mention.active + delta + mention.items.length) % mention.items.length;
            renderMention();
            input.setAttribute('aria-activedescendant', 'mention-option-' + mention.active);
            return;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            pickMention(mention.active);
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            closeMention();
            return;
          }
        }
        if (event.key === 'Escape' && replyTarget) {
          event.preventDefault();
          replyTarget = null;
          replyBar.hidden = true;
          return;
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          if (event.isComposing) return;
          event.preventDefault();
          doSend();
        }
      });

      function loadAfter() {
        var last = state.channelLastSeq;
        return api(pathMessages + '?afterSeq=' + last + '&limit=200').then(function (next) {
          var near = isNearBottom();
          var added = 0;
          (next.items || []).forEach(function (message) {
            if (state.channelMessages.some(function (item) { return item.id === message.id; })) return;
            state.channelMessages.push(message);
            state.channelLastSeq = Math.max(state.channelLastSeq, message.seq);
            added += 1;
          });
          if (added > 0) {
            refreshMetaCount();
            liveText(added === 1 ? '1 条新消息' : added + ' 条新消息');
          }
          renderMessages();
          if (near) scrollToLatest(); else showJump();
        }).catch(function () { /* 轮询失败静默，下一轮重试 */ });
      }

      function loadOlder() {
        if (loadingOlder || !state.channelHasOlder || !state.channelMessages.length) return;
        loadingOlder = true;
        var oldest = state.channelMessages[0].seq;
        var beforeHeight = stream.scrollHeight;
        var beforeTop = stream.scrollTop;
        api(pathMessages + '?beforeSeq=' + oldest + '&limit=200').then(function (older) {
          var items = (older.items || []).slice().reverse();
          if (items.length) {
            state.channelMessages = items.concat(state.channelMessages);
          }
          state.channelHasOlder = Boolean(older.nextCursor);
          renderMessages();
          stream.scrollTop = beforeTop + (stream.scrollHeight - beforeHeight);
        }).catch(function () { /* 静默 */ }).then(function () { loadingOlder = false; });
      }

      stream.addEventListener('scroll', function () {
        if (stream.scrollTop < 80) loadOlder();
        if (isNearBottom()) jump.hidden = true;
      });

      function runSearch() {
        var q = searchInput.value.trim();
        if (!q) {
          resultsBox.hidden = true;
          stream.hidden = false;
          renderMessages();
          return;
        }
        api(pathMessages + '?q=' + enc(q) + '&limit=50').then(function (body) {
          clear(resultsBox);
          resultsBox.hidden = false;
          stream.hidden = true;
          resultsBox.appendChild(text('p', '检索 “' + q + '” · 模式 ' + body.mode + '（<3 字自动 LIKE 兜底） · ' + (body.items || []).length + ' 条', 'muted'));
          if (!body.items.length) {
            resultsBox.appendChild(text('p', '没有命中。', 'empty'));
            return;
          }
          body.items.forEach(function (hit) {
            var item = document.createElement('div');
            item.className = 'search-hit';
            item.appendChild(text('div', nameOf(hit.message.sender) + ' · #' + hit.message.seq + ' · ' + hit.message.createdAt, 'meta'));
            item.appendChild(text('div', hit.snippet, 'body'));
            resultsBox.appendChild(item);
          });
        }).catch(function (error) {
          clear(resultsBox);
          resultsBox.hidden = false;
          resultsBox.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
        });
      }

      renderMessages();
      scrollToLatest();

      stopChannelPoll();
      state.channelPoll = setInterval(function () {
        if (document.hidden) return;
        if (stream.hidden) return;
        loadAfter();
      }, 2000);
      state.railPoll = setInterval(function () {
        if (document.hidden || !state.rail || state.rail.slug !== slug) return;
        api('/v1/projects/' + enc(slug) + '/channels?includeArchived=1').then(function (body) {
          if (!state.rail || state.rail.slug !== slug) return;
          state.rail.channels = body.items || [];
          renderRail();
        }).catch(function () { /* 侧栏刷新失败静默，下一轮重试 */ });
      }, 15000);
    }).catch(function (error) {
      if (detailToken !== state.detailToken) return;
      clear(section);
      section.appendChild(text('p', t('error') + ': ' + error.message, 'error chat-loading'));
    });
  }

  /* ---------- 路由：/channels 重定向首个频道 ---------- */
  function renderChannelList(slug) {
    stopEvents();
    stopChannelPoll();
    state.current = slug;
    state.page = 'channels';
    renderProjects();
    setShell('page', true);
    renderRailLoading('加载频道…');
    var view = $('view');
    clear(view);
    view.appendChild(text('p', t('loading'), 'muted'));
    Promise.all([
      api('/v1/projects/' + enc(slug)),
      api('/v1/projects/' + enc(slug) + '/channels?includeArchived=1')
    ]).then(function (results) {
      var project = results[0];
      var channels = results[1].items || [];
      if (!channels.length) { renderNoChannels(project); return; }
      var first = null;
      for (var i = 0; i < channels.length; i += 1) {
        if (channels[i].status !== 'archived') { first = channels[i]; break; }
      }
      if (!first) first = channels[0];
      location.replace('#/projects/' + enc(slug) + '/channels/' + enc(first.id));
    }).catch(function (error) {
      clear(view);
      view.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    });
  }

  function renderNoChannels(project) {
    setShell('page', true);
    ensureChannelRail(project.slug, 'channels');
    var view = $('view');
    clear(view);
    var section = card('还没有频道');
    section.appendChild(text('p', '为项目 “' + project.name + '” 建第一个频道；频道名必填，消息上限默认 500。', 'muted'));
    var input = document.createElement('input');
    input.placeholder = '频道名（必填）';
    var error = text('p', '', 'error');
    error.hidden = true;
    var create = button('＋ 新建频道', 'primary', function () {
      var name = input.value.trim();
      if (!name) { error.hidden = false; error.textContent = '频道名必填'; input.focus(); return; }
      create.disabled = true;
      api('/v1/projects/' + enc(project.slug) + '/channels', {
        method: 'POST',
        body: JSON.stringify({ name: name })
      }).then(function (channel) {
        location.hash = '#/projects/' + enc(project.slug) + '/channels/' + enc(channel.id);
      }).catch(function (err) {
        create.disabled = false;
        error.hidden = false;
        error.textContent = err.message.indexOf('已存在') >= 0 ? '已存在同名频道' : '创建失败：' + err.message;
      });
    });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); create.click(); }
    });
    var row = document.createElement('div');
    row.className = 'row';
    row.style.marginTop = '12px';
    row.appendChild(input);
    row.appendChild(create);
    section.appendChild(row);
    section.appendChild(error);
    view.appendChild(section);
  }
`;
