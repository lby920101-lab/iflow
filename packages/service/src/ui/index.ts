/**
 * 工作台 SPA 壳（P1 T1.8；P5 T5.7 拆分为多模块；P11 现代化视觉/布局；P11+ 主题切换）。
 *
 * 形态不变：单个 HTML + 内联脚本/样式，无构建步骤、无外部资源（P7 便携包要求）。
 * 拆壳只为可维护：页面级模块在 `ui/client/`，按序拼进同一个 IIFE。
 */
import { bootJson, type UiModel } from './model.js';
import { STYLES } from './styles.js';
import { CLIENT_CORE } from './client/core.js';
import { CLIENT_THEME } from './client/theme.js';
import { CLIENT_PROJECTS } from './client/projects.js';
import { CLIENT_CHANNELS } from './client/channels.js';
import { CLIENT_ADMIN } from './client/admin.js';
import { CLIENT_TEMPLATES } from './client/templates.js';
import { CLIENT_HOME } from './client/home.js';
import { CLIENT_LOGS_STATUS } from './client/logs-status.js';
import { CLIENT_MARKDOWN } from './client/markdown.js';
import { CLIENT_BOARD } from './client/board.js';
import { CLIENT_WIKI } from './client/wiki.js';
import { CLIENT_BOOT } from './client/boot.js';

export type { UiModel } from './model.js';

export function renderWorkbench(model: UiModel): string {
  const compactClient = (source: string): string => source.replace(/^[ \t]+/gm, '');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta id="theme-color" name="theme-color" content="#f5f6f8">
<script>
/* 首屏主题：在页面首次绘制前写入已保存的选择，避免闪一下再切换（逻辑与 client/theme.ts 一致）。 */
(function () {
  var mode = 'system';
  try {
    var saved = localStorage.getItem('iflow.theme');
    if (saved === 'light' || saved === 'dark') mode = saved;
  } catch (e) { /* 隐私模式：跟随系统 */ }
  document.documentElement.setAttribute('data-theme', mode);
  var dark = mode === 'dark' || (mode === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.getElementById('theme-color').setAttribute('content', dark ? '#0f1115' : '#f5f6f8');
})();
</script>
<title>iflow 工作台</title>
<style>
${STYLES}
</style>
</head>
<body>
<button class="skip-link" type="button">跳到消息流</button>
<div class="app">
  <aside class="sidebar" id="project-rail" aria-label="项目">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">◆</span>
      <span class="brand-text"><strong>iflow</strong><span>多 agent 协作台</span></span>
      <button id="close-project-rail" class="icon-btn drawer-close" type="button" aria-label="关闭项目栏">×</button>
    </div>
    <button id="new-project" class="primary block"><span class="btn-label">＋ 新建项目</span></button>
    <div class="side-section">
      <span class="side-label">项目</span>
      <ul id="project-list" class="projects"></ul>
      <p id="list-state" class="muted"></p>
    </div>
    <div class="side-foot">
      <span id="health-chip" class="chip">…</span>
      <select id="locale" aria-label="language">
        <option value="zh-CN">中文</option>
        <option value="en">EN</option>
      </select>
    </div>
  </aside>
  <div class="main">
    <header class="topbar">
      <button id="open-project-rail" class="icon-btn topbar-burger" type="button" aria-label="打开项目栏" aria-expanded="false">◆</button>
      <button id="open-channel-rail" class="icon-btn topbar-burger" type="button" aria-label="打开频道栏" aria-expanded="false">☰</button>
      <nav class="row topnav" aria-label="primary">
        <a class="ghost navlink" href="#/projects" id="nav-projects">Dashboard</a>
        <a class="ghost navlink" href="#/status" id="nav-status">状态</a>
      </nav>
      <span class="spacer"></span>
      <span class="top-hint">单机 · 项目隔离</span>
      <div class="theme-switch" id="theme-switch" role="group" aria-label="主题">
        <button type="button" data-theme-value="system" aria-pressed="true">跟随系统</button>
        <button type="button" data-theme-value="light" aria-pressed="false">浅色</button>
        <button type="button" data-theme-value="dark" aria-pressed="false">深色</button>
      </div>
    </header>
    <nav class="channel-rail" id="channel-rail" aria-label="频道与项目导航"></nav>
    <main id="view"></main>
  </div>
</div>
<div class="shell-overlay" id="shell-overlay" hidden></div>
<script>
(function () {
  'use strict';
  var boot = ${bootJson(model)};
${compactClient(CLIENT_CORE)}
${compactClient(CLIENT_THEME)}
${compactClient(CLIENT_PROJECTS)}
${compactClient(CLIENT_CHANNELS)}
${compactClient(CLIENT_ADMIN)}
${compactClient(CLIENT_TEMPLATES)}
${compactClient(CLIENT_HOME)}
${compactClient(CLIENT_LOGS_STATUS)}
${compactClient(CLIENT_MARKDOWN)}
${compactClient(CLIENT_BOARD)}
${compactClient(CLIENT_WIKI)}
${compactClient(CLIENT_BOOT)}
})();
</script>
</body>
</html>
`;
}
