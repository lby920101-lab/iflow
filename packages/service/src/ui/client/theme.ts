/**
 * 主题切换：跟随系统（默认）/ 浅色 / 深色 三态。
 *
 * 由 P11 重做后的壳扩展而来：仍是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 *
 * 约定：
 * - `<html data-theme>` 只写 `system` / `light` / `dark` 三值；
 *   `system` 时不命中任何强制选择器，样式退回 `prefers-color-scheme`（见 styles.ts）。
 * - 选择存 `localStorage['iflow.theme']`，刷新后保持；非法值一律回落到 system。
 * - 首屏防闪烁：`<head>` 里的内联脚本在绘制前写入同一份归一化结果（见 ui/index.ts）。
 */
export const CLIENT_THEME = `
  var THEME_KEY = 'iflow.theme';
  var THEME_MODES = ['system', 'light', 'dark'];
  var THEME_META = { light: '#f5f6f8', dark: '#0f1115' };
  var THEME_LABELS = { system: 'themeSystem', light: 'themeLight', dark: 'themeDark' };
  var themeState = { mode: 'system', media: null };

  function themeMedia() {
    if (!themeState.media && typeof window !== 'undefined' && window.matchMedia) {
      themeState.media = window.matchMedia('(prefers-color-scheme: dark)');
    }
    return themeState.media;
  }
  function normalizeTheme(mode) {
    return THEME_MODES.indexOf(mode) >= 0 ? mode : 'system';
  }
  function storedTheme() {
    try { return normalizeTheme(localStorage.getItem(THEME_KEY)); } catch (e) { return 'system'; }
  }
  function resolvedTheme(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    var media = themeMedia();
    return media && media.matches ? 'dark' : 'light';
  }
  function themeButtons() {
    var nodes = document.querySelectorAll('[data-theme-value]');
    var list = [];
    for (var i = 0; i < nodes.length; i += 1) list.push(nodes[i]);
    return list;
  }
  /** 把当前模式同步到 DOM：data-theme、按钮选中态与文案、浏览器主题色。 */
  function syncThemeUI() {
    var mode = themeState.mode;
    document.documentElement.setAttribute('data-theme', mode);
    var group = document.getElementById('theme-switch');
    if (group) group.setAttribute('aria-label', typeof t === 'function' ? t('theme') : 'theme');
    var buttons = themeButtons();
    for (var i = 0; i < buttons.length; i += 1) {
      var value = buttons[i].getAttribute('data-theme-value');
      buttons[i].setAttribute('aria-pressed', value === mode ? 'true' : 'false');
      var key = THEME_LABELS[value];
      if (key && typeof t === 'function') buttons[i].textContent = t(key);
    }
    var meta = document.getElementById('theme-color');
    if (meta) meta.setAttribute('content', THEME_META[resolvedTheme(mode)]);
  }
  function applyTheme(mode, persist) {
    themeState.mode = normalizeTheme(mode);
    if (persist) {
      try { localStorage.setItem(THEME_KEY, themeState.mode); } catch (e) { /* 隐私模式：只影响本次会话 */ }
    }
    syncThemeUI();
  }
  function bindThemeButton(node) {
    node.addEventListener('click', function () { applyTheme(node.getAttribute('data-theme-value'), true); });
  }
  function initTheme() {
    var buttons = themeButtons();
    for (var i = 0; i < buttons.length; i += 1) bindThemeButton(buttons[i]);
    var media = themeMedia();
    if (media && media.addEventListener) {
      media.addEventListener('change', function () { syncThemeUI(); });
    }
    applyTheme(storedTheme(), false);
  }
`;
