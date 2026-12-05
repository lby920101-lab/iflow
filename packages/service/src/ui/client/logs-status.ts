/**
 * 日志页与服务状态页
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；内容是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 */
export const CLIENT_LOGS_STATUS = `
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
`;
