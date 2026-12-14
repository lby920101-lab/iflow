/**
 * 路由与启动
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；内容是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 * P15：项目详情 → 上次频道；/channels → 首个频道；项目页保留频道侧栏，
 * 只有频道页设置 body[data-route="channel"] 锁高。
 */
export const CLIENT_BOOT = `
  function showGlobalShell() {
    state.page = null;
    state.rail = null;
    state.channel = null;
    setShell('global', false);
    var rail = $('channel-rail');
    if (rail) clear(rail);
  }
  function route() {
    var hash = location.hash || '#/projects';
    closeCardDrawer();
    closeShellDrawer(false);
    closeMembersDrawer();
    closeChatMenu();
    stopRestartPoll();
    var channelMatch = /^#\\/projects\\/([^/]+)\\/channels\\/([^/]+)$/.exec(hash);
    var channelsMatch = /^#\\/projects\\/([^/]+)\\/channels$/.exec(hash);
    var workerDetailMatch = /^#\\/projects\\/([^/]+)\\/workers\\/([^/]+)$/.exec(hash);
    var adminMatch = /^#\\/projects\\/([^/]+)\\/workers$/.exec(hash);
    var dispatchMatch = /^#\\/projects\\/([^/]+)\\/dispatch$/.exec(hash);
    var logsMatch = /^#\\/projects\\/([^/]+)\\/logs$/.exec(hash);
    var templatesMatch = /^#\\/projects\\/([^/]+)\\/templates$/.exec(hash);
    var boardsMatch = /^#\\/projects\\/([^/]+)\\/boards$/.exec(hash);
    var boardMatch = /^#\\/projects\\/([^/]+)\\/boards\\/([^/]+)$/.exec(hash);
    var wikiMatch = /^#\\/projects\\/([^/]+)\\/wiki\\/([^/]+)$/.exec(hash);
    var wikisMatch = /^#\\/projects\\/([^/]+)\\/wiki$/.exec(hash);
    var match = /^#\\/projects\\/([^/]+)$/.exec(hash);
    if (channelMatch) {
      renderChannelDetail(decodeURIComponent(channelMatch[1]), decodeURIComponent(channelMatch[2]));
    } else if (channelsMatch) {
      renderChannelList(decodeURIComponent(channelsMatch[1]));
    } else if (workerDetailMatch) {
      var workerSlug = decodeURIComponent(workerDetailMatch[1]);
      prepareProjectPage(workerSlug, 'workers');
      renderWorkerDetail(workerSlug, decodeURIComponent(workerDetailMatch[2]));
    } else if (adminMatch) {
      var adminSlug = decodeURIComponent(adminMatch[1]);
      prepareProjectPage(adminSlug, 'workers');
      renderAdminWorkers(adminSlug);
    } else if (dispatchMatch) {
      var dispatchSlug = decodeURIComponent(dispatchMatch[1]);
      prepareProjectPage(dispatchSlug, 'dispatch');
      renderDispatch(dispatchSlug);
    } else if (logsMatch) {
      var logsSlug = decodeURIComponent(logsMatch[1]);
      prepareProjectPage(logsSlug, 'logs');
      renderLogs(logsSlug);
    } else if (templatesMatch) {
      var templatesSlug = decodeURIComponent(templatesMatch[1]);
      prepareProjectPage(templatesSlug, 'templates');
      renderTemplates(templatesSlug);
    } else if (boardMatch) {
      var boardSlug = decodeURIComponent(boardMatch[1]);
      prepareProjectPage(boardSlug, 'boards');
      renderBoardDetail(boardSlug, decodeURIComponent(boardMatch[2]));
    } else if (boardsMatch) {
      var boardsSlug = decodeURIComponent(boardsMatch[1]);
      prepareProjectPage(boardsSlug, 'boards');
      renderBoardList(boardsSlug);
    } else if (wikiMatch) {
      var wikiSlug = decodeURIComponent(wikiMatch[1]);
      prepareProjectPage(wikiSlug, 'wiki');
      renderWikiPage(wikiSlug, decodeURIComponent(wikiMatch[2]));
    } else if (wikisMatch) {
      var wikisSlug = decodeURIComponent(wikisMatch[1]);
      prepareProjectPage(wikisSlug, 'wiki');
      renderWikiList(wikisSlug);
    } else if (hash === '#/status') {
      showGlobalShell();
      renderStatus();
    } else if (match) {
      renderDetail(decodeURIComponent(match[1]));
    } else if (hash === '#/projects') {
      renderHome();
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
