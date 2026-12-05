/**
 * 频道列表 / 消息流 / 成员与监听级别 / 检索
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；P14 重做频道页（Slack/Teams/Discord 风格）：
 * 按天分隔、同一发件人 5 分钟内合并、悬浮操作（引用/复制）、固定 composer、
 * 未读跳动提示。仍是内联客户端脚本，由 ui/index.ts 拼进同一个 IIFE。
 */
export const CLIENT_CHANNELS = `
  function stopChannelPoll() {
    if (state.channelPoll) { clearInterval(state.channelPoll); state.channelPoll = null; }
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
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 1600);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制'); }).catch(function () { window.prompt('复制', text); });
      return;
    }
    window.prompt('复制', text);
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
        var dot = text('span', '#', 'channel-hash');
        link.appendChild(dot);
        var main = document.createElement('div');
        main.className = 'channel-main';
        main.appendChild(text('span', channel.name, 'channel-name'));
        if (channel.topic) main.appendChild(text('span', channel.topic, 'channel-topic'));
        link.appendChild(main);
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

  function renderChannelDetail(slug, channelId) {
    stopEvents();
    stopChannelPoll();
    state.current = slug;
    renderProjects();
    var view = $('view');
    clear(view);
    var section = document.createElement('section');
    section.className = 'chat';
    section.appendChild(text('p', t('loading'), 'muted'));
    view.appendChild(section);
    var pathMessages = channelPath(slug, channelId, '/messages');
    var loadingOlder = false;
    var replyTarget = null;

    Promise.all([
      api('/v1/projects/' + enc(slug)),
      api(channelPath(slug, channelId, '')),
      api(channelPath(slug, channelId, '/members')),
      api(pathMessages + '?limit=200'),
      api('/v1/projects/' + enc(slug) + '/workers'),
      api('/v1/projects/' + enc(slug) + '/humans'),
      api(channelPath(slug, channelId, '/humans'))
    ]).then(function (results) {
      var channel = results[1];
      var members = results[2].items || [];
      var page = results[3];
      var workers = results[4].items || [];
      var humans = results[5].items || [];
      var humanMembers = results[6].items || [];
      state.channelMessages = (page.items || []).slice().reverse();
      state.channelHasOlder = Boolean(page.nextCursor);
      state.channelLastSeq = state.channelMessages.length
        ? state.channelMessages[state.channelMessages.length - 1].seq
        : 0;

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
        var text = target ? target.body.replace(/\\s+/g, ' ').slice(0, 90) : '';
        return '↳ 回复 ' + label + (text ? '：' + text : '');
      }

      // ---------- 壳 ----------
      clear(section);
      var head = document.createElement('header');
      head.className = 'chat-head';
      var title = document.createElement('div');
      title.className = 'chat-title';
      title.appendChild(text('span', '#', 'chat-hash'));
      title.appendChild(text('h2', channel.name));
      title.appendChild(text('span', channel.topic || '无主题', 'chat-topic'));
      head.appendChild(title);
      var sub = text('span', channel.id + ' · ' + channel.msgCount + ' / ' + channel.msgLimit + ' · ' + (members.length + humanMembers.length) + ' 成员', 'chat-sub');
      head.appendChild(sub);
      head.appendChild(text('span', 'spacer'));
      var actions = document.createElement('div');
      actions.className = 'chat-actions';
      var back = document.createElement('a');
      back.className = 'ghost';
      back.textContent = '← 频道列表';
      back.href = '#/projects/' + enc(slug) + '/channels';
      actions.appendChild(back);
      var searchToggle = button('搜索', 'ghost', function () {
        searchBar.hidden = !searchBar.hidden;
        if (!searchBar.hidden) searchInput.focus();
      });
      actions.appendChild(searchToggle);
      actions.appendChild(button('成员', 'ghost', function () {
        aside.hidden = !aside.hidden;
      }));
      var interruptButton = button('中断全部成员', 'ghost', function () {
        if (!confirm('确认中断该频道内所有运行中的 turn？')) return;
        api(channelPath(slug, channelId, '/interrupt'), {
          method: 'POST',
          body: JSON.stringify({ reason: '人工中断', actorId: 'user' })
        }).then(function (response) {
          toast('已中断 ' + response.interrupted.length + ' 个运行中的成员');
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
      actions.appendChild(interruptButton);
      actions.appendChild(archiveButton);
      head.appendChild(actions);
      section.appendChild(head);

      // 搜索条（默认收起）
      var searchBar = document.createElement('div');
      searchBar.className = 'chat-search';
      searchBar.hidden = true;
      var searchInput = document.createElement('input');
      searchInput.placeholder = '检索消息（至少 2 字）';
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
        section.appendChild(text('p', '该频道已归档：只读，历史仍可检索。', 'banner'));
        interruptButton.disabled = true;
        archiveButton.disabled = true;
      }

      var body = document.createElement('div');
      body.className = 'chat-body';
      var main = document.createElement('div');
      main.className = 'chat-main';
      var resultsBox = document.createElement('div');
      resultsBox.className = 'search-results';
      resultsBox.hidden = true;
      var stream = document.createElement('div');
      stream.className = 'msg-stream';
      stream.id = 'message-stream';
      main.appendChild(resultsBox);
      main.appendChild(stream);
      body.appendChild(main);

      // ---------- composer ----------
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
        humans.forEach(function (h) {
          var option = document.createElement('option');
          option.value = h.id;
          option.textContent = '以 ' + h.name + ' 发言';
          if (h.id === sendAs) option.selected = true;
          identity.appendChild(option);
        });
        identity.addEventListener('change', function () { sendAs = identity.value; });
      } else {
        identity = text('span', '以「用户」发言', 'muted composer-identity');
      }
      var input = document.createElement('textarea');
      input.rows = 1;
      input.placeholder = channel.status === 'archived' ? '频道已归档，不能发送。' : '发消息…（Enter 发送，Shift+Enter 换行）';
      input.disabled = channel.status === 'archived';
      var send = button('发送', 'primary', function () { doSend(); });
      send.disabled = channel.status === 'archived';
      composerRow.appendChild(identity);
      composerRow.appendChild(input);
      composerRow.appendChild(send);
      composer.appendChild(composerRow);
      composer.appendChild(text('div', 'Enter 发送 · Shift+Enter 换行' + (channel.status === 'archived' ? '' : ''), 'composer-hint'));
      main.appendChild(composer);
      section.appendChild(body);

      // 成员栏
      var aside = document.createElement('aside');
      aside.className = 'members chat-members';
      if (window.matchMedia && window.matchMedia('(max-width: 760px)').matches) aside.hidden = true;
      body.appendChild(aside);

      // 跳到最新
      var jump = button('↓ 有新消息', 'primary jump-latest', function () { scrollToLatest(); });
      jump.hidden = true;
      main.appendChild(jump);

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
        input.style.height = Math.min(input.scrollHeight, 160) + 'px';
      }
      input.addEventListener('input', autosize);

      function addActions(container, message) {
        var actionsEl = document.createElement('div');
        actionsEl.className = 'msg-actions';
        var quote = button('引用', 'ghost mini', function () { setReply(message); });
        var copy = button('复制', 'ghost mini', function () { copyText(message.body); });
        actionsEl.appendChild(quote);
        actionsEl.appendChild(copy);
        container.appendChild(actionsEl);
      }

      function messageNode(message, continuation) {
        var row = document.createElement('div');
        row.className = 'msg' + (continuation ? ' msg-cont' : '') + (message.kind === 'human' ? ' human' : '');
        row.dataset.seq = String(message.seq);
        var avatar = document.createElement('div');
        avatar.className = 'msg-avatar';
        var label = nameOf(message.sender);
        avatar.textContent = label.charAt(0);
        avatar.title = label;
        var content = document.createElement('div');
        content.className = 'msg-body';
        var reply = replyPreview(message);
        if (reply) content.appendChild(text('div', reply, 'msg-quote'));
        if (!continuation) {
          var headRow = document.createElement('div');
          headRow.className = 'msg-head';
          headRow.appendChild(text('span', label, 'msg-sender'));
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
        content.appendChild(text('div', message.body, 'msg-text'));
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

      function doSend() {
        var value = input.value.trim();
        if (!value || channel.status === 'archived') return;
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
            return loadAfter().then(scrollToLatest);
          })
          .catch(function (error) { alert(error.message); });
      }
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); doSend(); }
      });

      function loadAfter() {
        var last = state.channelLastSeq;
        return api(pathMessages + '?afterSeq=' + last + '&limit=200').then(function (next) {
          var near = isNearBottom();
          (next.items || []).forEach(function (message) {
            if (state.channelMessages.some(function (item) { return item.id === message.id; })) return;
            state.channelMessages.push(message);
            state.channelLastSeq = Math.max(state.channelLastSeq, message.seq);
          });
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
          resultsBox.appendChild(text('p', '检索 “' + q + '” · 模式 ' + body.mode + '（<3 字自动 LIKE 兜底）', 'muted'));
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

      // ---------- 成员面板 ----------
      function renderMembers() {
        clear(aside);
        aside.className = 'members chat-members';
        aside.appendChild(text('h3', '成员与监听级别（' + (members.length + humanMembers.length) + '）'));
        aside.appendChild(text('p', '工人', 'member-section'));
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
          var remove = button('移除', 'ghost mini', function () {
            if (!confirm('确认把该工人移出频道？')) return;
            api(channelPath(slug, channelId, '/members/' + enc(member.workerId)), { method: 'DELETE' })
              .then(function () { renderChannelDetail(slug, channelId); })
              .catch(function (error) { alert(error.message); });
          });
          remove.disabled = channel.status === 'archived';
          row.appendChild(remove);
          aside.appendChild(row);
        });

        var humanCandidates = humans.filter(function (human) {
          return !humanMembers.some(function (member) { return member.humanId === human.id; });
        });
        if (humanMembers.length) {
          aside.appendChild(text('p', '人工', 'member-section'));
          humanMembers.forEach(function (member) {
            var row = document.createElement('div');
            row.className = 'member-row';
            row.appendChild(text('span', member.humanName + ' · 人'));
            var remove = button('移除', 'ghost mini', function () {
              if (!confirm('确认把该人工账号移出频道？')) return;
              api(channelPath(slug, channelId, '/humans/' + enc(member.humanId)), { method: 'DELETE' })
                .then(function () { renderChannelDetail(slug, channelId); })
                .catch(function (error) { alert(error.message); });
            });
            remove.disabled = channel.status === 'archived';
            row.appendChild(remove);
            aside.appendChild(row);
          });
        }

        var candidates = workers.filter(function (worker) {
          return !members.some(function (member) { return member.workerId === worker.id; });
        });
        if (candidates.length && channel.status !== 'archived') {
          var addRow = document.createElement('div');
          addRow.className = 'member-row member-add';
          var picker = document.createElement('select');
          candidates.forEach(function (worker) {
            var option = document.createElement('option');
            option.value = worker.id;
            option.textContent = worker.name;
            picker.appendChild(option);
          });
          var addButton = button('加入', 'ghost mini', function () {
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

        if (humanCandidates.length && channel.status !== 'archived') {
          var humanAddRow = document.createElement('div');
          humanAddRow.className = 'member-row member-add';
          var humanPicker = document.createElement('select');
          humanCandidates.forEach(function (human) {
            var option = document.createElement('option');
            option.value = human.id;
            option.textContent = human.name;
            humanPicker.appendChild(option);
          });
          var humanAddButton = button('加入人', 'ghost mini', function () {
            api(channelPath(slug, channelId, '/humans'), {
              method: 'POST',
              body: JSON.stringify({ humanId: humanPicker.value })
            }).then(function () { renderChannelDetail(slug, channelId); })
              .catch(function (error) { alert(error.message); });
          });
          humanAddRow.appendChild(humanPicker);
          humanAddRow.appendChild(humanAddButton);
          aside.appendChild(humanAddRow);
        }

        if (!humans.length && channel.status !== 'archived') {
          var registerRow = document.createElement('div');
          registerRow.className = 'member-row member-add';
          var humanNameInput = document.createElement('input');
          humanNameInput.placeholder = '登记人工账号（你的名字）';
          var registerButton = button('登记', 'ghost mini', function () {
            var value = humanNameInput.value.trim();
            if (!value) { alert('名字必填'); return; }
            api('/v1/projects/' + enc(slug) + '/humans', {
              method: 'POST',
              body: JSON.stringify({ name: value })
            }).then(function (human) {
              return api(channelPath(slug, channelId, '/humans'), {
                method: 'POST',
                body: JSON.stringify({ humanId: human.id })
              });
            }).then(function () { renderChannelDetail(slug, channelId); })
              .catch(function (error) { alert(error.message); });
          });
          registerRow.appendChild(humanNameInput);
          registerRow.appendChild(registerButton);
          aside.appendChild(registerRow);
        }
        aside.appendChild(text('p', '默认建议：共享频道用 mention，噪声大的用 silent，核心协作才用 full。', 'muted'));
      }

      renderMembers();
      renderMessages();
      scrollToLatest();

      stopChannelPoll();
      state.channelPoll = setInterval(function () {
        if (document.hidden) return;
        if (stream.hidden) return;
        loadAfter();
      }, 2000);
    }).catch(function (error) {
      clear(section);
      section.appendChild(text('p', t('error') + ': ' + error.message, 'error'));
    });
  }
`;
