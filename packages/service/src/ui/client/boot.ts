/**
 * 路由与启动
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；内容是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 */
export const CLIENT_BOOT = `
  function route() {
    var hash = location.hash || '#/projects';
    closeCardDrawer();
    stopRestartPoll();
    var channelMatch = /^#\\/projects\\/([^/]+)\\/channels\\/([^/]+)$/.exec(hash);
    var channelsMatch = /^#\\/projects\\/([^/]+)\\/channels$/.exec(hash);
    var adminMatch = /^#\\/projects\\/([^/]+)\\/workers$/.exec(hash);
    var dispatchMatch = /^#\\/projects\\/([^/]+)\\/dispatch$/.exec(hash);
    var logsMatch = /^#\\/projects\\/([^/]+)\\/logs$/.exec(hash);
    var boardsMatch = /^#\\/projects\\/([^/]+)\\/boards$/.exec(hash);
    var boardMatch = /^#\\/projects\\/([^/]+)\\/boards\\/([^/]+)$/.exec(hash);
    var wikiMatch = /^#\\/projects\\/([^/]+)\\/wiki\\/([^/]+)$/.exec(hash);
    var wikisMatch = /^#\\/projects\\/([^/]+)\\/wiki$/.exec(hash);
    var match = /^#\\/projects\\/([^/]+)$/.exec(hash);
    if (channelMatch) renderChannelDetail(decodeURIComponent(channelMatch[1]), decodeURIComponent(channelMatch[2]));
    else if (channelsMatch) renderChannelList(decodeURIComponent(channelsMatch[1]));
    else if (adminMatch) renderAdminWorkers(decodeURIComponent(adminMatch[1]));
    else if (dispatchMatch) renderDispatch(decodeURIComponent(dispatchMatch[1]));
    else if (logsMatch) renderLogs(decodeURIComponent(logsMatch[1]));
    else if (boardMatch) renderBoardDetail(decodeURIComponent(boardMatch[1]), decodeURIComponent(boardMatch[2]));
    else if (boardsMatch) renderBoardList(decodeURIComponent(boardsMatch[1]));
    else if (wikiMatch) renderWikiPage(decodeURIComponent(wikiMatch[1]), decodeURIComponent(wikiMatch[2]));
    else if (wikisMatch) renderWikiList(decodeURIComponent(wikisMatch[1]));
    else if (hash === '#/status') renderStatus();
    else if (match) renderDetail(decodeURIComponent(match[1]));
    else if (hash === '#/projects') {
      stopAllPolls();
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
    syncThemeUI();
    route();
  });
  window.addEventListener('hashchange', route);
  applyLabels();
  initTheme();
  loadProjects();
  setHealth();
  route();
`;
