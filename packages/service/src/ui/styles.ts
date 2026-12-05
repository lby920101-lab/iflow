/**
 * 工作台样式（P5 T5.7 从 ui.ts 拆出；P11 现代化重做；P11+ 主题切换）。
 *
 * 约束：无外部资源、无构建链；只依赖系统字体与 CSS 变量。
 * 两套 token：浅色在 `:root`，深色有「系统偏好」与「手动 data-theme="dark"」两个来源。
 * CSS 没有 mixin，所以两处深色 token 必须逐条保持一致（改一处请同步另一处）。
 */
export const STYLES = `
  :root {
    color-scheme: light dark;
    --font: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    --mono: ui-monospace, "Cascadia Code", "SFMono-Regular", Consolas, monospace;
    --bg: #f5f6f8;
    --sidebar: #fbfbfd;
    --surface: #ffffff;
    --surface-2: #f2f4f7;
    --fg: #17181c;
    --muted: #667085;
    --line: rgba(16, 24, 40, .08);
    --line-strong: rgba(16, 24, 40, .16);
    --accent: #4f6bed;
    --accent-soft: rgba(79, 107, 237, .10);
    --accent-border: rgba(79, 107, 237, .28);
    --accent-ring: rgba(79, 107, 237, .18);
    --ok: #12805c;
    --bad: #c0362c;
    --bubble: #f2f4f7;
    --shadow: 0 1px 2px rgba(16, 24, 40, .05), 0 12px 32px rgba(16, 24, 40, .06);
    --radius: 14px;
    --space: 16px;
  }
  /* 跟随系统（未手动选择，或选择「跟随系统」）。 */
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      --bg: #0f1115;
      --sidebar: #12141a;
      --surface: #171a21;
      --surface-2: #1d212a;
      --fg: #e8eaf0;
      --muted: #98a2b3;
      --line: rgba(255, 255, 255, .07);
      --line-strong: rgba(255, 255, 255, .14);
      --accent: #7c9cff;
      --accent-soft: rgba(124, 156, 255, .14);
      --accent-border: rgba(124, 156, 255, .35);
      --accent-ring: rgba(124, 156, 255, .25);
      --ok: #4ade80;
      --bad: #f87171;
      --bubble: #1d212a;
      --shadow: 0 1px 2px rgba(0, 0, 0, .4), 0 16px 40px rgba(0, 0, 0, .35);
    }
  }
  /* 手动深色：与上面的系统深色 token 保持一致。 */
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #0f1115;
    --sidebar: #12141a;
    --surface: #171a21;
    --surface-2: #1d212a;
    --fg: #e8eaf0;
    --muted: #98a2b3;
    --line: rgba(255, 255, 255, .07);
    --line-strong: rgba(255, 255, 255, .14);
    --accent: #7c9cff;
    --accent-soft: rgba(124, 156, 255, .14);
    --accent-border: rgba(124, 156, 255, .35);
    --accent-ring: rgba(124, 156, 255, .25);
    --ok: #4ade80;
    --bad: #f87171;
    --bubble: #1d212a;
    --shadow: 0 1px 2px rgba(0, 0, 0, .4), 0 16px 40px rgba(0, 0, 0, .35);
  }
  /* 手动浅色：系统是深色时也强制浅色（含 select/滚动条等原生控件）。 */
  :root[data-theme="light"] { color-scheme: light; }
  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; }
  [hidden] { display: none !important; }
  html, body { height: 100%; }
  body {
    margin: 0;
    font: 14px/1.6 var(--font);
    color: var(--fg);
    background: radial-gradient(900px 480px at 0% -10%, var(--accent-soft), transparent 70%), var(--bg);
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  h1, h2, h3, h4 { letter-spacing: -.01em; }
  a { color: var(--accent); }
  button, input, select, textarea { font: inherit; }
  button { cursor: pointer; }
  button:disabled { cursor: not-allowed; opacity: .55; }
  button:focus-visible, a:focus-visible, select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* 应用外壳：左侧栏 + 顶栏 + 内容 */
  .app { display: grid; grid-template-columns: 248px minmax(0, 1fr); min-height: 100vh; }
  .sidebar {
    position: sticky; top: 0; height: 100vh; overflow: auto;
    display: flex; flex-direction: column; gap: 18px;
    padding: 20px 14px;
    background: var(--sidebar);
    border-right: 1px solid var(--line);
  }
  .brand { display: flex; align-items: center; gap: 10px; padding: 2px 6px; }
  .brand-mark {
    width: 34px; height: 34px; border-radius: 11px;
    display: grid; place-items: center;
    color: #fff; font-size: 15px;
    background: linear-gradient(135deg, #4f6bed, #8b5cf6);
    box-shadow: 0 6px 16px rgba(79, 107, 237, .35);
  }
  .brand-text { display: flex; flex-direction: column; line-height: 1.25; }
  .brand-text strong { font-size: 16px; letter-spacing: -.02em; }
  .brand-text span { font-size: 11px; color: var(--muted); }
  .side-section { display: flex; flex-direction: column; gap: 6px; min-height: 0; }
  .side-label { font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); padding: 0 8px; }
  .side-foot { margin-top: auto; display: flex; align-items: center; gap: 8px; padding: 10px 6px 0; border-top: 1px solid var(--line); }
  .side-foot select { padding: 4px 6px; font-size: 12px; border-radius: 8px; }

  .main { min-width: 0; display: flex; flex-direction: column; }
  .topbar {
    position: sticky; top: 0; z-index: 5;
    display: flex; align-items: center; gap: 10px;
    height: 58px; padding: 0 24px;
    border-bottom: 1px solid var(--line);
    background: color-mix(in srgb, var(--bg) 86%, transparent);
    backdrop-filter: blur(10px);
  }
  .topnav { gap: 6px; }
  .navlink { border-color: transparent; background: transparent; }
  .navlink:hover { background: var(--surface-2); border-color: var(--line); }
  .top-hint { font-size: 12px; color: var(--muted); }
  .spacer { flex: 1; }

  /* 主题切换：三态分段控件（跟随系统 / 浅色 / 深色），状态由 aria-pressed 表达。 */
  .theme-switch {
    display: inline-flex; align-items: center; gap: 2px; padding: 2px;
    border: 1px solid var(--line); border-radius: 999px;
    background: var(--surface); flex: none;
  }
  .theme-switch button {
    border: 0; background: transparent; color: var(--muted);
    font-size: 12px; line-height: 1.4; padding: 4px 10px; border-radius: 999px;
    transition: background .15s ease, color .15s ease;
  }
  .theme-switch button:hover { color: var(--fg); background: var(--surface-2); }
  .theme-switch button[aria-pressed="true"] { color: var(--accent); background: var(--accent-soft); font-weight: 600; }

  #view { width: 100%; max-width: 1080px; margin: 0 auto; padding: 24px 24px 64px; }

  /* 通用控件 */
  .primary {
    background: var(--accent); color: #fff;
    border: 1px solid transparent; border-radius: 10px;
    padding: 8px 14px; font-weight: 600;
    box-shadow: 0 1px 2px rgba(16, 24, 40, .12);
    transition: filter .15s ease, transform .05s ease;
  }
  .primary:hover { filter: brightness(1.06); }
  .primary:active { transform: translateY(1px); }
  .primary.block, button.block { display: block; width: 100%; }
  .ghost {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    background: var(--surface); color: var(--fg);
    border: 1px solid var(--line-strong); border-radius: 10px;
    padding: 7px 12px; font-size: 13px; text-decoration: none;
    transition: background .15s ease, border-color .15s ease;
  }
  .ghost:hover { background: var(--surface-2); border-color: var(--line-strong); }
  input, select, textarea {
    background: var(--surface); color: var(--fg);
    border: 1px solid var(--line-strong); border-radius: 10px;
    padding: 8px 10px; outline: none;
    transition: border-color .15s ease, box-shadow .15s ease;
  }
  input::placeholder, textarea::placeholder { color: color-mix(in srgb, var(--muted) 80%, transparent); }
  input:focus, select:focus, textarea:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-ring);
  }
  .chip {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 11.5px; padding: 3px 9px; border-radius: 999px;
    border: 1px solid var(--line); color: var(--muted);
    background: var(--surface); white-space: nowrap;
  }
  .chip.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); }
  .chip.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 40%, transparent); }
  .muted { color: var(--muted); font-size: 12px; }
  .error { color: var(--bad); }
  .mono { font: 12px var(--mono); }
  code { font: 12px var(--mono); }
  pre {
    font: 12px/1.55 var(--mono);
    background: var(--surface-2); border: 1px solid var(--line);
    border-radius: 10px; padding: 10px 12px; overflow: auto;
  }

  /* 项目列表 */
  ul.projects { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; }
  ul.projects li a {
    display: flex; align-items: center; gap: 8px;
    padding: 7px 10px; border-radius: 10px;
    color: var(--muted); text-decoration: none; font-size: 13.5px;
    border: 1px solid transparent;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    transition: background .15s ease, color .15s ease;
  }
  ul.projects li a:hover { background: var(--surface-2); color: var(--fg); }
  ul.projects li a.active { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-border); font-weight: 600; }
  ul.projects li a.archived { opacity: .55; }

  /* 卡片与详情 */
  .card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 20px 22px;
    box-shadow: var(--shadow);
  }
  .card + .card { margin-top: 16px; }
  .card h2 { font-size: 18px; margin: 0 0 6px; }
  .card h3 { font-size: 14px; margin: 10px 0 6px; }
  dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 18px; margin: 12px 0 0; }
  dt { color: var(--muted); font-size: 12px; }
  dd { margin: 0; font-variant-numeric: tabular-nums; word-break: break-all; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 14px; }
  .stack { display: grid; gap: 10px; }
  form.stack { display: grid; gap: 12px; max-width: 420px; margin-top: 14px; }
  label { display: grid; gap: 6px; font-size: 12px; color: var(--muted); }
  .empty {
    color: var(--muted); margin-top: 16px;
    border: 1px dashed var(--line-strong); border-radius: 12px;
    padding: 18px; text-align: center;
  }
  .banner { border: 1px solid color-mix(in srgb, var(--bad) 45%, transparent); color: var(--bad); background: color-mix(in srgb, var(--bad) 8%, transparent); border-radius: 10px; padding: 8px 12px; margin-top: 12px; font-size: 13px; }

  /* 事件流 */
  .events {
    list-style: none; margin: 10px 0 0; padding: 8px 10px;
    display: grid; gap: 1px; font: 12px/1.6 var(--mono);
    max-height: 320px; overflow: auto;
    background: var(--surface-2); border-radius: 10px; border: 1px solid var(--line);
  }
  .events li { display: grid; grid-template-columns: 46px 1fr; gap: 10px; padding: 2px 0; border-bottom: 1px dashed var(--line); }
  .events li:last-child { border-bottom: 0; }
  .events .seq { color: var(--muted); text-align: right; }

  /* 频道列表 */
  .channels { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 8px; }
  .channels li a {
    display: flex; align-items: center; gap: 10px;
    padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px;
    color: inherit; text-decoration: none; background: var(--surface);
    transition: border-color .15s ease, transform .05s ease;
  }
  .channels li a:hover { border-color: var(--accent-border); }
  .channels li a.archived { opacity: .6; }
  .channels .meta { color: var(--muted); font-size: 12px; margin-left: auto; }
  .channel-hash { color: var(--muted); font-weight: 700; font-size: 16px; }
  .channel-main { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
  .channel-name { font-weight: 600; }
  .channel-topic { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  /* 频道详情：Slack/Teams 风格的头部 + 消息流 + composer + 成员栏 */
  .chat {
    background: var(--surface); border: 1px solid var(--line);
    border-radius: var(--radius); box-shadow: var(--shadow); overflow: hidden;
  }
  .chat-head {
    display: flex; align-items: center; gap: 10px 14px; flex-wrap: wrap;
    padding: 12px 18px; border-bottom: 1px solid var(--line);
  }
  .chat-title { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
  .chat-hash { color: var(--muted); font-weight: 700; font-size: 18px; }
  .chat-title h2 { margin: 0; font-size: 17px; }
  .chat-topic { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 320px; }
  .chat-sub { color: var(--muted); font-size: 11.5px; width: 100%; order: 9; }
  .chat-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-left: auto; }
  .chat-actions .ghost { padding: 5px 9px; font-size: 12px; }
  .chat-search {
    display: flex; gap: 8px; padding: 10px 18px;
    border-bottom: 1px solid var(--line); background: var(--surface-2);
  }
  .chat-search input { flex: 1; }
  .chat-body {
    display: grid; grid-template-columns: minmax(0, 1fr) 300px;
    height: min(720px, calc(100vh - 200px)); min-height: 420px;
  }
  .chat-main { display: flex; flex-direction: column; min-width: 0; position: relative; }
  .msg-stream { flex: 1; min-height: 0; overflow: auto; padding: 10px 18px 4px; }
  .search-results { flex: 1; min-height: 0; overflow: auto; padding: 12px 18px; }

  .msg { display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 10px; padding: 4px 4px; position: relative; border-radius: 8px; }
  .msg:hover, .msg:focus-within { background: color-mix(in srgb, var(--fg) 4%, transparent); }
  .msg-avatar {
    width: 36px; height: 36px; border-radius: 50%;
    display: grid; place-items: center;
    font-size: 13px; font-weight: 700; color: #fff;
    background: linear-gradient(135deg, var(--accent), #8b5cf6);
    user-select: none;
  }
  .msg.human .msg-avatar { background: linear-gradient(135deg, #0ea5e9, #22c55e); }
  .msg-gutter { width: 36px; display: flex; justify-content: center; align-items: flex-start; padding-top: 6px; }
  .msg-time-hover { visibility: hidden; font-size: 10.5px; color: var(--muted); white-space: nowrap; }
  .msg-cont:hover .msg-time-hover, .msg-cont:focus-within .msg-time-hover { visibility: visible; }
  .msg-body { min-width: 0; }
  .msg-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .msg-sender { font-weight: 600; font-size: 13px; }
  .msg-time { font-size: 11px; color: var(--muted); }
  .msg-seq { font-size: 11px; color: var(--muted); opacity: .6; }
  .msg-text { white-space: pre-wrap; word-break: break-word; font-size: 13.5px; line-height: 1.6; margin-top: 2px; }
  .msg-quote {
    border-left: 3px solid var(--accent-border); padding: 2px 8px; margin: 2px 0 4px;
    color: var(--muted); font-size: 12px; background: var(--surface-2); border-radius: 4px;
  }
  .msg-actions {
    position: absolute; top: 2px; right: 4px; display: none; gap: 4px;
    padding: 2px; background: var(--surface);
    border: 1px solid var(--line); border-radius: 8px; box-shadow: var(--shadow);
  }
  .msg:hover .msg-actions, .msg:focus-within .msg-actions { display: flex; }
  .msg-actions .mini { padding: 3px 7px; font-size: 11px; }
  .msg-system { text-align: center; margin: 12px 0; color: var(--muted); font-size: 12px; }
  .day-divider { display: flex; align-items: center; gap: 10px; margin: 16px 0 8px; color: var(--muted); font-size: 11.5px; }
  .day-divider::before, .day-divider::after { content: ''; height: 1px; background: var(--line); flex: 1; }

  .composer { border-top: 1px solid var(--line); padding: 10px 14px 10px; background: var(--surface); }
  .reply-bar {
    display: flex; align-items: center; gap: 8px;
    padding: 6px 10px; margin-bottom: 6px;
    background: var(--surface-2); border-left: 3px solid var(--accent);
    border-radius: 8px; font-size: 12px; color: var(--muted);
  }
  .reply-bar .reply-text { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .composer-row { display: flex; gap: 8px; align-items: flex-end; }
  .composer-identity { max-width: 160px; font-size: 11.5px; padding: 5px 6px; align-self: center; }
  .composer-row textarea { flex: 1; resize: none; min-height: 38px; max-height: 160px; border-radius: 10px; }
  .composer-hint { font-size: 10.5px; color: var(--muted); margin-top: 4px; text-align: right; }
  .jump-latest {
    position: absolute; bottom: 96px; left: 50%; transform: translateX(-50%);
    z-index: 4; font-size: 12px; padding: 6px 12px;
  }
  .toast {
    position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
    background: var(--fg); color: var(--bg); padding: 8px 14px; border-radius: 999px;
    font-size: 12px; z-index: 50; box-shadow: var(--shadow);
  }

  .chat-members { border: 0; border-left: 1px solid var(--line); border-radius: 0; box-shadow: none; overflow: auto; padding: 14px; }
  .members { border: 1px solid var(--line); border-radius: var(--radius); padding: 14px; background: var(--surface); box-shadow: var(--shadow); }
  .members h3 { margin: 0 0 8px; font-size: 13px; }
  .member-section { font-size: 10.5px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 12px 0 2px; }
  .member-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; align-items: center; padding: 7px 0; border-bottom: 1px dashed var(--line); font-size: 13px; }
  .member-row:last-child { border-bottom: 0; }
  .member-row select { font-size: 12px; padding: 4px 6px; border-radius: 8px; }
  .member-row button { padding: 4px 8px; font-size: 12px; }
  .member-row.member-add { grid-template-columns: minmax(0, 1fr) auto; }

  /* 检索 */
  .search-hit { padding: 9px 2px; border-bottom: 1px dashed var(--line); font-size: 13px; }
  .search-hit .meta { color: var(--muted); font-size: 12px; }
  .search-hit .body { margin-top: 4px; white-space: pre-wrap; }
  mark.hit { background: color-mix(in srgb, #f5c518 45%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; }

  /* 后台管理 / 队列 */
  .admin-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 10px 0; border-bottom: 1px dashed var(--line); }
  .admin-row:last-child { border-bottom: 0; }
  .admin-meta { color: var(--muted); font-size: 12px; }
  .admin-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .admin-actions button { padding: 5px 9px; font-size: 12px; }
  .queue-row { display: grid; grid-template-columns: 96px 76px 64px minmax(0, 1fr); gap: 10px; padding: 8px 2px; border-bottom: 1px dashed var(--line); font-size: 13px; align-items: baseline; }
  .queue-row:hover { background: var(--surface-2); }
  .queue-row .mono { font: 12px var(--mono); }
  .badge { font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--line); white-space: nowrap; }
  .badge.human { color: var(--accent); border-color: currentColor; }
  .badge.deferred { color: #a15c00; border-color: currentColor; }
  .badge.queued { color: var(--accent); border-color: currentColor; }
  .badge.leased, .badge.running { color: var(--ok); border-color: currentColor; }
  .badge.dead, .badge.failed { color: var(--bad); border-color: currentColor; }

  /* 看板 */
  .board { max-width: none; }
  .board-cols { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(250px, 1fr); gap: 14px; overflow-x: auto; margin-top: 14px; align-items: start; padding-bottom: 8px; }
  .board-col { background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius); padding: 12px; display: grid; gap: 9px; align-content: start; min-height: 140px; }
  .board-col h3 { margin: 0; font-size: 13px; }
  .board-col-head { display: flex; gap: 6px; align-items: center; justify-content: space-between; }
  .board-col-head button { font-size: 11px; padding: 2px 7px; }
  .board-col form.row input { min-width: 0; flex: 1; }
  .board-card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 10px 11px; display: grid; gap: 7px; transition: border-color .15s ease, transform .1s ease, box-shadow .15s ease; }
  .board-card:hover { border-color: var(--accent-border); box-shadow: var(--shadow); transform: translateY(-1px); }
  .board-card .title { font-weight: 600; line-height: 1.4; font-size: 13px; }
  .board-card .meta { display: flex; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--muted); }
  .board-card .actions { display: flex; gap: 4px; flex-wrap: wrap; }
  .board-card .actions button { font-size: 11px; padding: 2px 7px; }
  .board-card.done .title { text-decoration: line-through; opacity: .65; }
  .drawer {
    position: fixed; top: 0; right: 0; bottom: 0; width: min(460px, 96vw);
    background: var(--surface); border-left: 1px solid var(--line); padding: 22px;
    overflow: auto; z-index: 20;
    box-shadow: -24px 0 48px rgba(0, 0, 0, .22);
  }
  .drawer .close { position: absolute; top: 14px; right: 16px; }
  .drawer.open { animation: drawer-in .18s ease; }
  @keyframes drawer-in { from { transform: translateX(18px); opacity: 0; } to { transform: none; opacity: 1; } }
  .drawer h2 { margin: 0 0 6px; }
  .drawer select { padding: 7px 9px; }

  /* 百科 */
  .wiki-layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 16px; margin-top: 14px; align-items: start; }
  .wiki-body {
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    padding: 22px 26px; overflow-wrap: anywhere; line-height: 1.75;
    box-shadow: var(--shadow);
  }
  .wiki-body h1 { font-size: 22px; margin: .2em 0 .5em; }
  .wiki-body h2 { font-size: 17px; margin: 1.4em 0 .4em; padding-bottom: .2em; border-bottom: 1px solid var(--line); }
  .wiki-body h3 { font-size: 14px; margin: 1.2em 0 .3em; }
  .wiki-body pre { overflow: auto; padding: 10px 12px; border-radius: 10px; background: var(--surface-2); }
  .wiki-body code { background: var(--surface-2); padding: 1px 5px; border-radius: 5px; }
  .wiki-body pre code { padding: 0; background: transparent; }
  .wiki-body blockquote { margin: 10px 0; padding: 4px 0 4px 12px; border-left: 3px solid var(--accent-border); color: var(--muted); }
  .wiki-body a { color: var(--accent); }
  .wiki-body hr { border: 0; border-top: 1px solid var(--line); margin: 16px 0; }
  .wiki-history-row { display: grid; gap: 3px; padding: 7px 0; border-bottom: 1px dashed var(--line); font-size: 12px; }
  .md-diff { font: 12px/1.55 var(--mono); border: 1px solid var(--line); border-radius: 10px; max-height: 440px; overflow: auto; margin-top: 12px; background: var(--surface); }
  .md-diff div { padding: 0 10px; white-space: pre-wrap; }
  .md-diff .add { background: color-mix(in srgb, #1a7f37 18%, transparent); }
  .md-diff .del { background: color-mix(in srgb, #b42318 18%, transparent); }

  @media (max-width: 900px) {
    .app { grid-template-columns: 1fr; }
    .sidebar {
      position: static; height: auto; flex-direction: row; flex-wrap: wrap;
      align-items: center; gap: 10px 14px; padding: 12px 16px;
      border-right: 0; border-bottom: 1px solid var(--line);
    }
    .brand-text span { display: none; }
    .sidebar .primary { width: auto; }
    .side-section { order: 3; flex: 1 1 100%; }
    .side-label { display: none; }
    ul.projects { display: flex; overflow-x: auto; gap: 6px; padding-bottom: 2px; }
    .side-foot { order: 2; margin-left: auto; margin-top: 0; border-top: 0; padding: 0; }
    .topbar { padding: 0 16px; }
    .top-hint { display: none; }
    #view { padding: 18px 16px 56px; }
  }
  @media (max-width: 760px) {
    .wiki-layout { grid-template-columns: 1fr; }
    .chat-body { grid-template-columns: 1fr; height: calc(100vh - 230px); min-height: 360px; }
    .chat-members {
      position: fixed; top: 0; right: 0; bottom: 0; width: min(320px, 92vw);
      z-index: 30; background: var(--surface);
      box-shadow: -24px 0 48px rgba(0, 0, 0, .22);
    }
    .chat-head { padding: 10px 12px; }
    .chat-sub { display: none; }
    .msg-stream { padding: 8px 10px 4px; }
    .composer { padding: 8px 10px; }
    .composer-identity { max-width: 110px; }
    .card { padding: 16px; }
    dd { word-break: break-all; }
    .queue-row { grid-template-columns: 84px 64px 56px minmax(0, 1fr); }
  }
  @media (prefers-reduced-motion: reduce) {
    * { transition: none !important; animation: none !important; }
  }
`;
