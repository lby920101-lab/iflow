/**
 * 项目详情与工人/会话日志
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；内容是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 */
export const CLIENT_PROJECTS = `
  /**
   * 项目入口（P15）：不再渲染项目详情页，直接跳到「上次访问的频道」；
   * 没有频道时显示空态 + 新建。项目信息/看板/百科等入口在频道侧栏。
   */
  function renderDetail(slug) {
    stopEvents();
    stopChannelPoll();
    state.current = slug;
    state.page = 'channels';
    rememberProject(slug);
    renderProjects();
    setShell('page', true);
    renderRailLoading('加载频道…');
    Promise.all([
      api('/v1/projects/' + encodeURIComponent(slug)),
      api('/v1/projects/' + encodeURIComponent(slug) + '/channels?includeArchived=1')
    ]).then(function (results) {
      var project = results[0];
      var channels = results[1].items || [];
      if (!channels.length) { renderNoChannels(project); return; }
      var saved = lastChannelOf(slug);
      var picked = null;
      var i;
      for (i = 0; i < channels.length; i += 1) {
        if (channels[i].id === saved) { picked = channels[i]; break; }
      }
      if (!picked) {
        for (i = 0; i < channels.length; i += 1) {
          if (channels[i].status !== 'archived') { picked = channels[i]; break; }
        }
      }
      if (!picked) picked = channels[0];
      location.replace('#/projects/' + encodeURIComponent(slug) + '/channels/' + encodeURIComponent(picked.id));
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
`;
