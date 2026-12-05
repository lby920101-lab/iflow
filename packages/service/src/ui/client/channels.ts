/**
 * 频道列表 / 消息流 / 成员与监听级别 / 检索
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；内容是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 */
export const CLIENT_CHANNELS = `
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

`;
