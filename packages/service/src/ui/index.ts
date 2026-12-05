/**
 * 工作台 SPA 壳（P1 T1.8；P5 T5.7 拆分为多模块）。
 *
 * 形态不变：单个 HTML + 内联脚本/样式，无构建步骤、无外部资源（P7 便携包要求）。
 * 拆壳只为可维护：页面级模块在 `ui/client/`，按序拼进同一个 IIFE。
 * P5 新增：看板视图（按钮移动 + 卡片抽屉）、百科编辑器/版本对比。
 */
import { bootJson, type UiModel } from './model.js';
import { STYLES } from './styles.js';
import { CLIENT_CORE } from './client/core.js';
import { CLIENT_PROJECTS } from './client/projects.js';
import { CLIENT_CHANNELS } from './client/channels.js';
import { CLIENT_ADMIN } from './client/admin.js';
import { CLIENT_LOGS_STATUS } from './client/logs-status.js';
import { CLIENT_MARKDOWN } from './client/markdown.js';
import { CLIENT_BOARD } from './client/board.js';
import { CLIENT_WIKI } from './client/wiki.js';
import { CLIENT_BOOT } from './client/boot.js';

export type { UiModel } from './model.js';

export function renderWorkbench(model: UiModel): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>iflow 工作台</title>
<style>
${STYLES}
</style>
</head>
<body>
<header>
  <h1>iflow 工作台</h1>
  <span id="health-chip" class="chip">…</span>
  <span class="spacer"></span>
  <nav class="row">
    <a class="ghost" href="#/projects" id="nav-projects">项目</a>
    <a class="ghost" href="#/status" id="nav-status">状态</a>
  </nav>
  <select id="locale" aria-label="language">
    <option value="zh-CN">中文</option>
    <option value="en">EN</option>
  </select>
</header>
<div class="layout">
  <aside>
    <button id="new-project" class="primary">＋ 新建项目</button>
    <ul id="project-list" class="projects"></ul>
    <p id="list-state" class="muted"></p>
  </aside>
  <main id="view"></main>
</div>
<script>
(function () {
  'use strict';
  var boot = ${bootJson(model)};
${CLIENT_CORE}
${CLIENT_PROJECTS}
${CLIENT_CHANNELS}
${CLIENT_ADMIN}
${CLIENT_LOGS_STATUS}
${CLIENT_MARKDOWN}
${CLIENT_BOARD}
${CLIENT_WIKI}
${CLIENT_BOOT}
})();
</script>
</body>
</html>
`;
}
