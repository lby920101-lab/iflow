/**
 * 工作台样式（P5 T5.7 从 ui.ts 拆出；P11 现代化重做；P11+ 主题切换；P15 三栏 shell）。
 *
 * 约束：无外部资源、无构建链；只依赖系统字体与 CSS 变量。
 * 两套 token：浅色在 `:root`，深色有「系统偏好」与「手动 data-theme="dark"」两个来源。
 * CSS 没有 mixin，所以两处深色 token 必须逐条保持一致（改一处请同步另一处）。
 *
 * P15 布局规则：频道页由 `body[data-route="channel"]` 锁高（100dvh），
 * `.main` 内两列两行（频道侧栏 + 聊天区 / 顶栏 + 主体）；聊天面板内
 * head 固定 52、stream 唯一滚动、composer 固定底。高度不写 `calc(100vh - N)`。
 */
const RAW_STYLES = `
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
    --mention: #2563eb;
    --mention-self: #dc2626;
    --ok: #12805c;
    --bad: #c0362c;
    --bubble: #f2f4f7;
    --shadow: 0 1px 2px rgba(16, 24, 40, .05), 0 12px 32px rgba(16, 24, 40, .06);
    --radius: 14px;
    --space: 16px;
    --w-project: 248px;
    --w-project-icon: 56px;
    --w-rail: 260px;
    --h-topbar: 58px;
    --h-chat-head: 52px;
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
    --mention: #93c5fd;
    --mention-self: #f87171;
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
    --mention: #93c5fd;
    --mention-self: #f87171;
    --ok: #4ade80;
    --bad: #f87171;
    --bubble: #1d212a;
    --shadow: 0 1px 2px rgba(0, 0, 0, .4), 0 16px 40px rgba(0, 0, 0, .35);
  }
  /* 手动浅色：系统是深色时也强制浅色（含 select/滚动条等原生控件）。 */
  :root[data-theme="light"] { color-scheme: light; }
  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; }
  [hidden] { display: none !important; }
  .skip-link {
    position: fixed; left: 12px; top: -48px; z-index: 100;
    padding: 8px 12px; border: 0; border-radius: 8px;
    background: var(--accent); color: #fff; font: inherit; text-decoration: none;
    cursor: pointer; transition: top .12s ease;
  }
  .skip-link:focus { top: 12px; }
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
  button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, summary:focus-visible, [tabindex]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .sr-only {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
  }

  /* ---------- 外壳：项目栏 / 顶栏 / 频道侧栏 / 内容 ---------- */
  .app { display: grid; grid-template-columns: var(--w-project) minmax(0, 1fr); min-height: 100vh; }
  .sidebar {
    position: sticky; top: 0; height: 100vh; overflow: auto;
    display: flex; flex-direction: column; gap: 18px;
    padding: 20px 14px;
    background: var(--sidebar);
    border-right: 1px solid var(--line);
  }
  .brand { display: flex; align-items: center; gap: 10px; padding: 2px 6px; position: relative; }
  .brand-mark {
    width: 34px; height: 34px; border-radius: 11px; flex: none;
    display: grid; place-items: center;
    color: #fff; font-size: 15px;
    background: linear-gradient(135deg, #4f6bed, #8b5cf6);
    box-shadow: 0 6px 16px rgba(79, 107, 237, .35);
  }
  .brand-text { display: flex; flex-direction: column; line-height: 1.25; min-width: 0; }
  .brand-text strong { font-size: 16px; letter-spacing: -.02em; }
  .brand-text span { font-size: 11px; color: var(--muted); }
  .side-section { display: flex; flex-direction: column; gap: 6px; min-height: 0; }
  .side-label { font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); padding: 0 8px; }
  .side-foot { margin-top: auto; display: flex; align-items: center; gap: 8px; padding: 10px 6px 0; border-top: 1px solid var(--line); }
  .side-foot select { padding: 4px 6px; font-size: 12px; border-radius: 8px; }

  .main {
    min-width: 0; min-height: 0;
    display: grid;
    grid-template-columns: var(--w-rail) minmax(0, 1fr);
    grid-template-rows: var(--h-topbar) auto;
  }
  .topbar {
    grid-column: 1 / -1; grid-row: 1;
    position: sticky; top: 0; z-index: 12;
    display: flex; align-items: center; gap: 10px;
    height: var(--h-topbar); padding: 0 24px;
    border-bottom: 1px solid var(--line);
    background: color-mix(in srgb, var(--bg) 86%, transparent);
    backdrop-filter: blur(10px);
  }
  .topnav { gap: 6px; }
  .navlink { border-color: transparent; background: transparent; }
  .navlink:hover { background: var(--surface-2); border-color: var(--line); }
  .top-hint { font-size: 12px; color: var(--muted); }
  .spacer { flex: 1; }
  .icon-btn {
    width: 32px; height: 32px; flex: none; padding: 0;
    display: inline-grid; place-items: center;
    border: 1px solid var(--line-strong); border-radius: 9px;
    background: var(--surface); color: var(--fg); font-size: 14px; line-height: 1;
  }
  .icon-btn:hover { background: var(--surface-2); }
  /* 放在 .icon-btn 之后：两者同权重，汉堡默认隐藏必须后置才能赢。 */
  .topbar-burger { display: none; }
  .icon-btn.topbar-burger { display: none; }
  .drawer-close { display: none; }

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

  #view {
    grid-column: 2; grid-row: 2;
    width: 100%; max-width: 1080px; min-width: 0;
    margin: 0 auto; padding: 24px 24px 64px;
  }
  body[data-rail="off"] .main { grid-template-columns: minmax(0, 1fr); }
  body[data-rail="off"] .channel-rail { display: none; }
  body[data-rail="off"] #view { grid-column: 1; }

  /* 频道侧栏（常驻；<900 变左抽屉） */
  .channel-rail {
    grid-column: 1; grid-row: 2;
    min-width: 0; min-height: 0;
    display: flex; flex-direction: column; gap: 14px;
    padding: 10px 8px 16px;
    overflow-y: auto; overflow-x: hidden;
    background: var(--sidebar);
    border-right: 1px solid var(--line);
  }
  .rail-top { display: flex; align-items: center; gap: 6px; padding: 2px 4px; }
  .rail-project {
    flex: 1; min-width: 0; font-weight: 700; font-size: 13.5px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .rail-add { width: 28px; height: 28px; font-size: 16px; }
  .rail-close { display: none; width: 28px; height: 28px; }
  .rail-loading { padding: 8px; color: var(--muted); font-size: 12px; }
  .rail-group { display: flex; flex-direction: column; gap: 2px; }
  .rail-group-head {
    display: flex; align-items: center; gap: 6px;
    height: 26px; padding: 0 6px;
    font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase;
    color: var(--muted); cursor: default;
  }
  details.rail-details > summary { list-style: none; cursor: pointer; }
  details.rail-details > summary::-webkit-details-marker { display: none; }
  details.rail-details > summary::after { content: '▸'; margin-left: auto; font-size: 10px; }
  details.rail-details[open] > summary::after { content: '▾'; }
  /* A4：分组头是折叠命中区，触控目标 ≥44px；键盘焦点环可见。 */
  details.rail-details > summary.rail-group-head {
    height: auto; min-height: 36px; border-radius: 8px;
  }
  details.rail-details > summary.rail-group-head:hover { background: var(--surface-2); }
  details.rail-details > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .rail-count { font-weight: 400; letter-spacing: 0; }
  .rail-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 1px; }
  .rail-row {
    display: flex; align-items: center; gap: 8px;
    min-height: 34px; padding: 0 8px; border-radius: 8px;
    color: var(--fg); text-decoration: none; font-size: 13px;
    min-width: 0;
  }
  .rail-row:hover { background: var(--surface-2); }
  .rail-row.active {
    background: var(--accent-soft); color: var(--accent); font-weight: 600;
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .rail-row.archived { opacity: .7; }
  .rail-row.archived .rail-name { text-decoration: line-through; }
  .rail-hash { color: var(--muted); flex: none; }
  .rail-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rail-badge {
    flex: none; min-width: 18px; padding: 0 6px; border-radius: 999px;
    background: var(--accent); color: #fff; font-size: 10.5px; line-height: 16px; text-align: center;
  }
  .rail-over { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--bad); }
  .rail-new {
    margin-top: 4px; border: 1px dashed var(--line-strong); background: transparent;
    color: var(--muted); border-radius: 8px; padding: 5px 8px; font-size: 12px; text-align: left;
  }
  .rail-new:hover { color: var(--fg); border-color: var(--accent-border); }
  .rail-new-form { margin-top: 4px; display: grid; gap: 4px; }
  .rail-form-row { display: flex; gap: 4px; }
  .rail-form-row input { flex: 1; min-width: 0; padding: 5px 7px; font-size: 12px; border-radius: 8px; }
  .rail-form-row .mini { padding: 4px 7px; font-size: 11px; }
  .rail-error { margin: 0; color: var(--bad); font-size: 11px; }
  .rail-sub {
    padding: 4px 8px 0; font-size: 10.5px; font-weight: 600; letter-spacing: .06em;
    text-transform: uppercase; color: var(--muted);
  }
  .rail-person {
    display: flex; align-items: center; gap: 8px;
    min-height: 36px; padding: 0 8px; border: 0; border-radius: 8px;
    background: transparent; color: var(--fg); font-size: 13px; text-align: left;
    min-width: 0; width: 100%;
  }
  .rail-person:hover { background: var(--surface-2); }
  .rail-level, .rail-person .badge { flex: none; font-size: 10px; }
  .rail-level { color: var(--muted); border: 1px solid var(--line); border-radius: 6px; padding: 0 4px; }
  /* A5：五种状态点统一 8px/颜色；attention 静态强调，不做动画。 */
  .status-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--muted); }
  .status-dot.idle { background: var(--muted); }
  .status-dot.running { background: var(--ok); }
  .status-dot.waiting { background: #b35c00; }
  .status-dot.attention { background: var(--bad); box-shadow: 0 0 0 2px color-mix(in srgb, var(--bad) 22%, transparent); }
  .status-dot.paused { background: transparent; border: 1.5px solid var(--muted); }
  .status-dot.human { background: var(--accent); }
  /* A5：统一头像 24/32/48；颜色由名字哈希到固定 6 色 token。 */
  .avatar {
    display: inline-grid; place-items: center; flex: none;
    border-radius: 50%; color: #fff; font-weight: 700; line-height: 1;
    user-select: none;
  }
  .avatar-sm { width: 24px; height: 24px; font-size: 11px; }
  .avatar-md { width: 32px; height: 32px; font-size: 13px; }
  .avatar-lg { width: 48px; height: 48px; font-size: 19px; }
  .avatar-c1 { background: #3b5bdb; }
  .avatar-c2 { background: #0b7285; }
  .avatar-c3 { background: #6741d9; }
  .avatar-c4 { background: #087f5b; }
  .avatar-c5 { background: #b35c00; }
  .avatar-c6 { background: #b02a37; }
  .rail-nav {
    display: flex; flex-direction: column; gap: 1px; margin-top: auto;
    border-top: 1px solid var(--line); padding-top: 10px;
  }
  .rail-nav a {
    display: flex; align-items: center; height: 34px; padding: 0 8px; border-radius: 8px;
    color: var(--muted); text-decoration: none; font-size: 13px;
  }
  .rail-nav a:hover { background: var(--surface-2); color: var(--fg); }
  .rail-nav a[aria-current="page"] { color: var(--accent); background: var(--accent-soft); font-weight: 600; }

  /* 覆盖层与抽屉（左：项目栏 / 频道栏；右：成员） */
  .shell-overlay { position: fixed; inset: 0; z-index: 30; background: rgba(8, 12, 20, .38); }
  .member-overlay { position: fixed; inset: 0; z-index: 39; background: rgba(8, 12, 20, .38); }
  .member-drawer {
    position: fixed; top: 0; right: 0; bottom: 0; z-index: 40;
    width: min(380px, 94vw); padding: 18px;
    display: flex; flex-direction: column; gap: 12px;
    overflow-y: auto;
    background: var(--surface); border-left: 1px solid var(--line);
    box-shadow: -24px 0 48px rgba(0, 0, 0, .22);
  }
  .member-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .member-drawer-head h2 { margin: 0; font-size: 16px; }
  .members { display: flex; flex-direction: column; }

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
  .mini { padding: 4px 8px; font-size: 12px; }
  .chip {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 11.5px; padding: 3px 9px; border-radius: 999px;
    border: 1px solid var(--line); color: var(--muted);
    background: var(--surface); white-space: nowrap;
  }
  .chip.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); }
  .chip.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 40%, transparent); }
  .chip-kind { color: var(--fg); background: var(--surface-2); }
  .chip-kind-hr { color: var(--accent); border-color: var(--accent-border); background: var(--accent-soft); }
  .chip-archived { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 40%, transparent); background: color-mix(in srgb, var(--bad) 7%, transparent); }
  .chip-roleplay-on { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); }
  .chip-roleplay-off { color: var(--muted); }
  .worker-status.status-running { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); }
  .worker-status.status-attention { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 40%, transparent); }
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
    padding: 7px 10px; border-radius: 8px;
    color: var(--muted); text-decoration: none; font-size: 13.5px;
    border: 1px solid transparent;
    white-space: nowrap; overflow: hidden;
    transition: background .15s ease, color .15s ease;
  }
  ul.projects li a:hover { background: var(--surface-2); color: var(--fg); }
  ul.projects li a.active { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-border); font-weight: 600; }
  ul.projects li a.archived { opacity: .55; }
  .p-icon { display: none; flex: none; width: 22px; height: 22px; place-items: center; border-radius: 7px; background: var(--surface-2); font-size: 11px; font-weight: 700; color: var(--muted); }
  .p-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }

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
  .empty-compact { margin-top: 8px; padding: 10px 12px; border-radius: 10px; font-size: 12px; }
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

  /* 频道列表（列表页已退役，仅空态与旧深链兜底） */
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

  /* ---------- 频道页：head 52 + 唯一滚动流 + 固定 composer ---------- */
  body[data-route="channel"] { height: 100%; overflow: hidden; }
  body[data-route="channel"] .app {
    height: 100vh; height: 100dvh; min-height: 0;
    overflow: hidden;
  }
  body[data-route="channel"] .main {
    height: 100%; min-height: 0;
    grid-template-rows: var(--h-topbar) minmax(0, 1fr);
  }
  body[data-route="channel"] .topbar { position: static; }
  body[data-route="channel"] .sidebar { position: static; height: auto; min-height: 0; overflow-y: auto; }
  body[data-route="channel"] .channel-rail { min-height: 0; }
  #view.view-chat {
    grid-column: 2; grid-row: 2;
    max-width: none; margin: 0; padding: 0;
    min-height: 0; display: flex;
  }
  .chat-panel {
    position: relative;
    display: flex; flex-direction: column;
    width: 100%; height: 100%; min-width: 0; min-height: 0;
    background: var(--surface);
  }
  .chat-loading { margin: 0; padding: 16px; color: var(--muted); font-size: 13px; }
  .chat-head {
    flex: 0 0 var(--h-chat-head); height: var(--h-chat-head);
    display: flex; align-items: center; gap: 10px;
    padding: 0 16px; min-width: 0; flex-wrap: nowrap;
    border-bottom: 1px solid var(--line);
    background: var(--surface);
  }
  .chat-title { display: flex; align-items: baseline; gap: 6px; flex: 1 1 auto; min-width: 0; overflow: hidden; }
  .chat-hash { color: var(--muted); font-weight: 700; font-size: 17px; flex: none; }
  .chat-title h2 {
    margin: 0; font-size: 16px; min-width: 0;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .chat-topic {
    color: var(--muted); font-size: 12px; min-width: 0;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .chat-meta { color: var(--muted); font-size: 11.5px; white-space: nowrap; flex: none; }
  .chat-actions { display: flex; align-items: center; gap: 6px; flex: none; position: relative; }
  .chat-actions .ghost { padding: 5px 9px; font-size: 12px; }
  .chat-more { position: relative; }
  .chat-menu {
    position: absolute; right: 0; top: calc(100% + 6px); z-index: 20;
    min-width: 176px; padding: 6px;
    display: flex; flex-direction: column; gap: 2px;
    background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
    box-shadow: var(--shadow);
  }
  .chat-menu button {
    display: flex; width: 100%; padding: 7px 9px; border: 0; border-radius: 7px;
    background: transparent; color: var(--fg); font-size: 13px; text-align: left;
  }
  .chat-menu button:hover { background: var(--surface-2); }
  .chat-menu .danger { color: var(--bad); }
  .chat-search {
    flex: 0 0 auto; display: flex; align-items: center; gap: 8px;
    padding: 6px 16px; height: 44px;
    border-bottom: 1px solid var(--line); background: var(--surface-2);
  }
  .chat-search input { flex: 1; min-width: 0; }
  .chat-banner {
    flex: 0 0 auto; margin: 0; padding: 6px 16px;
    border-radius: 0; border-left: 0; border-right: 0; border-top: 0;
    font-size: 12.5px;
  }
  .msg-stream {
    flex: 1 1 auto; min-height: 0;
    overflow-y: auto; overscroll-behavior: contain;
    padding: 10px 20px 8px;
  }
  .search-results {
    flex: 1 1 auto; min-height: 0;
    overflow-y: auto; overscroll-behavior: contain;
    padding: 12px 18px;
  }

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
  .msg-text { white-space: normal; overflow-wrap: anywhere; word-break: break-word; font-size: 13.5px; line-height: 1.6; margin-top: 2px; }
  .msg-text .mention { color: var(--mention); font-weight: 700; }
  .msg-text .mention-self { color: var(--mention-self); }
  .msg-text p { margin: 0 0 6px; }
  .msg-text p:last-child { margin-bottom: 0; }
  .msg-text ul, .msg-text ol { margin: 4px 0 6px; padding-left: 20px; }
  .msg-text li { margin: 1px 0; }
  .msg-text blockquote {
    margin: 6px 0; padding: 2px 10px;
    border-left: 3px solid var(--line-strong); color: var(--muted);
  }
  .msg-text pre {
    margin: 6px 0; padding: 8px 10px;
    border: 1px solid var(--line); border-radius: 8px;
    background: var(--surface-2); overflow-x: auto;
  }
  .msg-text code {
    padding: 1px 4px; border-radius: 4px;
    background: var(--accent-soft); font: 12px var(--mono);
  }
  .msg-text pre code { padding: 0; background: transparent; font-size: 12px; }
  .msg-text h1, .msg-text h2, .msg-text h3, .msg-text h4 {
    margin: 8px 0 4px; font-size: 15px; line-height: 1.35;
  }
  .msg-text hr { border: 0; border-top: 1px solid var(--line); margin: 8px 0; }
  .msg-text a { color: var(--accent); text-decoration: underline; }
  .md-table { margin: 6px 0; max-width: 100%; overflow-x: auto; }
  .md-table table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .md-table th, .md-table td {
    padding: 4px 8px; border: 1px solid var(--line);
    text-align: left; vertical-align: top;
  }
  .md-table th { background: var(--surface-2); font-weight: 600; }
  .md-table .md-center { text-align: center; }
  .md-table .md-right { text-align: right; }
  .md-table .md-left { text-align: left; }
  .md-tasks { list-style: none; padding-left: 0; }
  .md-task { list-style: none; }
  .md-task > input { margin: 4px 6px 0 0; vertical-align: top; accent-color: var(--accent); flex: none; }
  .md-task > ul, .md-task > ol { margin-top: 2px; }
  .msg-text del { color: var(--muted); }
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

  .composer {
    position: relative;
    flex: 0 0 auto;
    border-top: 1px solid var(--line);
    padding: 8px 14px max(8px, env(safe-area-inset-bottom));
    background: var(--surface);
  }
  .reply-bar {
    display: flex; align-items: center; gap: 8px;
    padding: 6px 10px; margin-bottom: 6px;
    background: var(--surface-2); border-left: 3px solid var(--accent);
    border-radius: 8px; font-size: 12px; color: var(--muted);
  }
  .reply-bar .reply-text { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .composer-row { display: flex; gap: 8px; align-items: flex-end; }
  .composer-identity { max-width: 160px; font-size: 11.5px; padding: 5px 6px; align-self: center; }
  .mention-pop {
    position: absolute; left: 14px; right: 14px; bottom: calc(100% - 4px);
    max-height: 260px; overflow: auto; z-index: 40;
    padding: 4px; border: 1px solid var(--line); border-radius: 10px;
    background: var(--surface); box-shadow: 0 10px 30px rgba(0, 0, 0, .18);
  }
  .mention-item {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    width: 100%; min-height: 36px; padding: 6px 9px; border: 0; border-radius: 8px;
    background: transparent; color: var(--fg); text-align: left; font-size: 13px;
  }
  .mention-item:hover, .mention-item.active { background: var(--surface-2); }
  .mention-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mention-meta { flex: none; color: var(--muted); font-size: 11px; }
  .composer-row textarea { flex: 1; min-width: 0; resize: none; min-height: 38px; max-height: 132px; border-radius: 10px; overflow-y: hidden; }
  .composer-hint { font-size: 10.5px; color: var(--muted); margin-top: 4px; text-align: right; }
  .jump-latest {
    position: absolute; bottom: calc(var(--composer-h, 64px) + 10px); left: 50%;
    transform: translateX(-50%); z-index: 4;
    font-size: 12px; padding: 6px 12px;
  }
  .toast {
    position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
    background: var(--fg); color: var(--bg); padding: 8px 14px; border-radius: 999px;
    font-size: 12px; z-index: 50; box-shadow: var(--shadow);
  }

  .member-section { font-size: 10.5px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 12px 0 2px; }
  .member-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; align-items: center; min-height: 36px; padding: 1px 6px; border-bottom: 1px dashed var(--line); border-radius: 8px; font-size: 13px; }
  .member-row:last-child { border-bottom: 0; }
  .member-row:hover { background: var(--surface-2); }
  .member-row select { font-size: 12px; padding: 4px 6px; border-radius: 8px; }
  .member-row button { padding: 4px 8px; font-size: 12px; }
  .member-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .member-name .rail-name { flex: 0 1 auto; }
  .member-row.member-add { grid-template-columns: minmax(0, 1fr) auto; }

  /* 检索 */
  .search-hit { padding: 9px 2px; border-bottom: 1px dashed var(--line); font-size: 13px; }
  .search-hit .meta { color: var(--muted); font-size: 12px; }
  .search-hit .body { margin-top: 4px; white-space: pre-wrap; }
  mark.hit { background: color-mix(in srgb, #f5c518 45%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; }

  /* 工人详情（P16 A2b） */
  .worker-detail { display: grid; gap: 14px; min-width: 0; }
  .worker-title { margin: 0; font-size: 22px; line-height: 1.25; overflow-wrap: anywhere; }
  .worker-head {
    display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap;
    padding: 18px 20px; background: var(--surface);
    border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow);
  }
  .worker-ident { flex: 1 1 260px; min-width: 0; display: grid; gap: 7px; }
  .worker-badges { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .worker-status {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 12px; padding: 3px 9px; border-radius: 999px;
    border: 1px solid var(--line); background: var(--surface-2);
  }
  .worker-status-reason { color: var(--muted); }
  .worker-meta { display: flex; gap: 4px 14px; flex-wrap: wrap; color: var(--muted); font-size: 12px; }
  .worker-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
  .worker-actions .danger { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 45%, transparent); }
  .worker-actions .danger:hover { background: color-mix(in srgb, var(--bad) 8%, transparent); }
  .worker-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .worker-section {
    min-width: 0; padding: 16px 18px; background: var(--surface);
    border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow);
  }
  .worker-section-wide { grid-column: 1 / -1; }
  .worker-section h2 { margin: 0 0 8px; font-size: 14px; }
  .worker-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 14px; margin: 8px 0 0; }
  .worker-kv dt { color: var(--muted); font-size: 12px; }
  .worker-kv dd { margin: 0; overflow-wrap: anywhere; }
  .worker-chiplist { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .worker-note { color: var(--muted); font-size: 12px; margin: 8px 0 0; }
  .worker-pre {
    margin: 8px 0 0; max-height: 320px; overflow: auto; white-space: pre-wrap;
    font: 12px/1.6 var(--mono); background: var(--surface-2);
    border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px;
  }
  .worker-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .worker-list-item {
    display: grid; gap: 3px; min-width: 0; padding: 9px 11px;
    border: 1px solid var(--line); border-radius: 10px; background: var(--surface);
  }
  .worker-list-item > div:first-child { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; min-width: 0; }
  .worker-list-item a { color: var(--accent); overflow-wrap: anywhere; }
  .worker-list-item .chip { margin-left: 4px; }
  #roleplay-section > .chip { margin-bottom: 8px; }
  .worker-error { margin: 0; }
  .worker-perm { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 12px; font-size: 12px; }
  .worker-perm > div { display: flex; gap: 6px; align-items: center; min-width: 0; }
  .worker-perm .yes { color: var(--ok); }
  .worker-perm .no { color: var(--muted); }
  .worker-turns { display: grid; gap: 4px; }
  .worker-turn { border-bottom: 1px dashed var(--line); padding: 5px 0; min-width: 0; }
  .worker-turn:last-child { border-bottom: 0; }
  .worker-turn-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
  .worker-turn p { margin: 2px 0 0; }
  .roleplay-form { display: grid; gap: 10px; margin-top: 8px; }
  .roleplay-toggle { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--fg); }
  .roleplay-toggle input { width: auto; }
  .roleplay-style { display: grid; gap: 4px; }
  .roleplay-style textarea { width: 100%; min-height: 76px; max-height: 220px; resize: vertical; }
  .roleplay-style textarea:disabled { opacity: .55; }
  .roleplay-count { color: var(--muted); font-size: 11px; text-align: right; }
  .roleplay-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .roleplay-status { color: var(--muted); font-size: 12px; margin: 0; min-height: 18px; }
  .roleplay-status.ok { color: var(--ok); }
  .roleplay-status.error { color: var(--bad); }
  .primary.danger { background: var(--bad); }

  /* 删除确认对话框 */
  .modal-overlay {
    position: fixed; inset: 0; z-index: 45; padding: 16px;
    display: grid; place-items: center; background: rgba(8, 12, 20, .38);
  }
  .modal-card {
    width: min(460px, 100%); max-height: 90vh; overflow: auto;
    display: grid; gap: 10px; padding: 20px;
    background: var(--surface); border: 1px solid var(--line);
    border-radius: var(--radius); box-shadow: var(--shadow);
  }
  .modal-card h2 { margin: 0; font-size: 18px; }
  .modal-card label input { width: 100%; }
  .modal-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
  .form-error { color: var(--bad); font-size: 12px; margin: 0; }

  /* 后台管理 / 队列 */
  .admin-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: center; min-height: 36px; padding: 1px 6px; border-bottom: 1px dashed var(--line); border-radius: 8px; }
  .admin-row:last-child { border-bottom: 0; }
  .admin-row:hover { background: var(--surface-2); }
  .admin-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .admin-title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .admin-meta { color: var(--muted); font-size: 12px; }
  .admin-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .admin-actions button { padding: 5px 9px; font-size: 12px; }
  .queue-row { display: grid; grid-template-columns: 96px 76px 64px minmax(0, 1fr); gap: 10px; min-height: 36px; padding: 6px; border-bottom: 1px dashed var(--line); border-radius: 8px; font-size: 13px; align-items: center; }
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
  /* 百科树（P16 C2） */
  .wiki-shell { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 16px; align-items: start; }
  .wiki-tree-host { min-width: 0; }
  .wiki-tree-pane {
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    padding: 10px; min-width: 0;
  }
  .wiki-tree-summary {
    display: none; cursor: pointer; font-weight: 600; font-size: 13px; padding: 4px 2px;
    list-style: none;
  }
  .wiki-tree-summary::-webkit-details-marker { display: none; }
  .wiki-tree-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
  .wiki-tree-archived { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--muted); }
  .wiki-tree-archived input { width: auto; }
  .wiki-tree { list-style: none; margin: 0; padding: 0; min-width: 0; }
  .wiki-tree-children { list-style: none; margin: 0; padding-left: 12px; min-width: 0; }
  .wiki-tree-row {
    display: grid; grid-template-columns: 22px minmax(0, 1fr) auto auto; gap: 4px;
    align-items: center; min-height: 32px; border-radius: 7px; padding: 1px 2px;
  }
  .wiki-tree-row:hover { background: var(--surface-2); }
  .wiki-tree-node.active > .wiki-tree-row { background: var(--accent-soft); }
  .wiki-tree-toggle {
    width: 22px; height: 22px; padding: 0; border: 0; border-radius: 6px;
    background: transparent; color: var(--muted); font-size: 12px;
  }
  .wiki-tree-toggle:disabled { opacity: .4; }
  .wiki-tree-link {
    color: var(--fg); text-decoration: none; font-size: 12.5px;
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .wiki-tree-link.archived { color: var(--muted); text-decoration: line-through; }
  .wiki-tree-node.active > .wiki-tree-row .wiki-tree-link { color: var(--accent); font-weight: 600; }
  .wiki-tree-action { width: 24px; height: 24px; font-size: 11px; }
  .wiki-breadcrumb {
    display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
    margin: 0 0 10px; font-size: 12px; color: var(--muted); min-width: 0;
  }
  .wiki-breadcrumb a { color: var(--accent); text-decoration: none; }
  .wiki-breadcrumb a:hover { text-decoration: underline; }
  .wiki-breadcrumb [aria-current="page"] { color: var(--fg); font-weight: 600; overflow-wrap: anywhere; }
  .wiki-breadcrumb-sep { color: var(--line-strong); }
  .wiki-modal select { width: 100%; }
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

  /* P17：工人入口可点击（rail / 成员抽屉 / 消息 / 看板 / 管理列表） */
  a.rail-person { text-decoration: none; }
  a.rail-person:hover .rail-name { text-decoration: underline; }
  a.member-name { color: inherit; text-decoration: none; }
  a.member-name:hover .rail-name { text-decoration: underline; }
  a.msg-avatar { color: #fff; text-decoration: none; }
  a.msg-sender { color: inherit; text-decoration: none; }
  a.msg-sender:hover { text-decoration: underline; }
  .admin-avatar-link { display: inline-flex; flex: none; }
  .admin-actions a.ghost { padding: 5px 9px; font-size: 12px; }

  /* 员工模板 / 项目技能库（P18） */
  .templates-page { display: grid; gap: 16px; min-width: 0; }
  .templates-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .templates-title { margin: 0; font-size: 24px; line-height: 1.2; }
  .templates-subtitle { margin: 4px 0 0; color: var(--muted); font-size: 12px; max-width: 760px; }
  .template-layout { display: grid; grid-template-columns: 280px minmax(0, 1fr); gap: 16px; align-items: start; min-width: 0; }
  .template-list-pane, .template-editor-pane, .skills-library {
    background: var(--surface); border: 1px solid var(--line);
    border-radius: var(--radius); box-shadow: var(--shadow); padding: 14px; min-width: 0;
  }
  .template-list-pane { display: grid; gap: 8px; }
  .template-list-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .template-list-head h2 { margin: 0; font-size: 14px; }
  .template-list { display: grid; gap: 6px; }
  .template-card {
    display: grid; gap: 4px; width: 100%; min-width: 0; text-align: left;
    background: var(--surface); color: var(--fg);
    border: 1px solid var(--line); border-radius: 10px; padding: 9px 10px;
  }
  .template-card:hover { background: var(--surface-2); }
  .template-card[aria-current="true"] { background: var(--accent-soft); border-color: var(--accent-border); }
  .template-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
  .template-card-name { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
  .template-card-meta { display: flex; gap: 4px; flex-wrap: wrap; color: var(--muted); font-size: 11.5px; }
  .template-card-persona {
    color: var(--muted); font-size: 11.5px; overflow: hidden;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  }
  .template-editor-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 4px; }
  .template-editor-head h2 { margin: 0; font-size: 16px; }
  .template-form { display: grid; gap: 14px; min-width: 0; }
  .template-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
  .template-field.wide, .template-fieldset.wide { grid-column: 1 / -1; }
  .template-field input, .template-field select, .template-field textarea { width: 100%; }
  .template-field textarea { min-height: 92px; resize: vertical; }
  .template-fieldset {
    margin: 0; padding: 10px 12px 12px; border: 1px solid var(--line);
    border-radius: 12px; display: grid; gap: 8px; min-width: 0;
  }
  .template-fieldset > legend { padding: 0 6px; font-size: 12.5px; font-weight: 600; color: var(--fg); }
  .template-hint { margin: 0; color: var(--muted); font-size: 11.5px; line-height: 1.5; }
  .template-checkline { display: flex; align-items: center; gap: 8px; color: var(--fg); font-size: 13px; }
  .template-checkline input { width: auto; flex: none; }
  .template-section-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .template-section-head .template-hint { flex: 1 1 220px; }
  .template-skill-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; max-height: 260px; overflow: auto; padding: 2px; }
  .template-skill-option {
    display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; align-items: start;
    padding: 7px 8px; border: 1px solid var(--line); border-radius: 9px;
    background: var(--surface); color: var(--fg); cursor: pointer;
  }
  .template-skill-option:hover { background: var(--surface-2); }
  .template-skill-option.selected { border-color: var(--accent-border); background: var(--accent-soft); }
  .template-skill-option.missing { border-color: color-mix(in srgb, var(--bad) 45%, transparent); }
  .template-skill-option input { width: auto; margin-top: 2px; }
  .template-skill-info { display: grid; gap: 2px; min-width: 0; }
  .template-skill-name-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
  .template-skill-name { font-weight: 600; font-size: 12px; overflow-wrap: anywhere; }
  .template-skill-desc { color: var(--muted); font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
  .template-warning { margin: 0; color: var(--bad); font-size: 11.5px; }
  .template-tool-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 4px 10px; }
  .template-tool-option { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--fg); font: 11.5px var(--mono); }
  .template-tool-option input { width: auto; flex: none; }
  .template-tool-option span { overflow-wrap: anywhere; }
  .template-perm-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 10px; }
  .template-perm-option { display: flex; align-items: center; gap: 6px; color: var(--fg); font-size: 12px; }
  .template-perm-option input { width: auto; flex: none; }
  .template-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .template-actions .danger { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 45%, transparent); }
  .template-actions .danger:hover { background: color-mix(in srgb, var(--bad) 8%, transparent); }
  .skills-library { display: grid; gap: 12px; }
  .skills-library-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .skills-library-heading { min-width: 0; }
  .skills-library-heading h2 { margin: 0 0 4px; font-size: 16px; }
  .skills-library-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .skills-column { display: grid; gap: 8px; min-width: 0; }
  .skills-column h3 { margin: 0; font-size: 12.5px; }
  .skills-root { margin: 0; color: var(--muted); font: 11px var(--mono); overflow-wrap: anywhere; }
  .skill-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: start; padding: 9px 10px; border: 1px solid var(--line); border-radius: 10px; min-width: 0; }
  .skill-row-main { display: grid; gap: 3px; min-width: 0; }
  .skill-row-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
  .skill-row-name { font-size: 12.5px; overflow-wrap: anywhere; }
  .skill-row-desc { margin: 0; color: var(--muted); font-size: 11.5px; line-height: 1.45; overflow-wrap: anywhere; }
  .skill-row-actions { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
  .skill-row-actions button { padding: 3px 7px; font-size: 11px; }
  .modal-card.skill-modal { width: min(700px, 100%); }
  .skill-form { display: grid; gap: 10px; }
  .skill-form label { display: grid; gap: 4px; }
  .skill-form input, .skill-form textarea { width: 100%; }
  .skill-form textarea { min-height: 220px; resize: vertical; font: 12px/1.55 var(--mono); }

  /* ---------- 响应式：<1360 项目栏折图标；<900 两栏都变抽屉 ---------- */
  @media (min-width: 900px) and (max-width: 1359.98px) {
    :root { --w-rail: 240px; }
  }
  /* 首页 Dashboard（P16 B2b） */
  .home { display: grid; gap: 16px; min-width: 0; }
  .home-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .home-title { margin: 0; font-size: 24px; line-height: 1.2; }
  .home-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .home-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
  .home-toggle input { width: auto; }
  .home-live { min-height: 18px; margin: 0; color: var(--muted); font-size: 11.5px; }
  .home-body { display: grid; gap: 16px; min-width: 0; }
  .home-block {
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    padding: 14px; min-width: 0;
  }
  .home-block > h2 { margin: 0 0 10px; font-size: 13px; letter-spacing: .04em; color: var(--muted); }
  .home-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)) auto; gap: 8px; align-items: stretch; }
  .home-stat {
    display: grid; gap: 2px; padding: 8px 10px; min-width: 0;
    background: var(--surface-2); border-radius: 10px;
  }
  .home-stat strong { font-size: 22px; line-height: 1.1; }
  .home-stat span { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .home-archived-count {
    display: flex; flex-direction: column; justify-content: center; gap: 2px;
    padding: 8px 10px; min-width: 96px; border-left: 2px solid var(--line); color: var(--muted); font-size: 11px;
  }
  .home-archived-count strong { font-size: 18px; color: var(--fg); }
  .home-continue {
    display: flex; align-items: center; gap: 10px; padding: 12px;
    border: 1px dashed var(--accent-border); border-radius: 12px;
    background: var(--accent-soft); color: var(--fg); text-decoration: none; min-width: 0;
  }
  .home-continue:hover { border-style: solid; }
  .home-continue-arrow { color: var(--accent); font-size: 18px; flex: none; }
  .home-continue-body { display: grid; gap: 2px; min-width: 0; }
  .home-continue-body strong { overflow-wrap: anywhere; }
  .home-continue-hint { color: var(--muted); font-size: 12px; }
  .home-alerts { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
  .home-alert {
    display: flex; align-items: center; min-height: 34px; padding: 7px 10px;
    border-radius: 8px; background: color-mix(in srgb, var(--bad) 7%, transparent);
    color: var(--fg); text-decoration: none; min-width: 0;
  }
  .home-alert:hover { background: color-mix(in srgb, var(--bad) 12%, transparent); }
  .home-alert-body { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
  .home-alert-project { color: var(--muted); font-size: 11px; }
  .home-main { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 16px; align-items: start; min-width: 0; }
  .home-projects-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 10px; }
  .home-project {
    display: grid; gap: 8px; padding: 12px; min-width: 0;
    border: 1px solid var(--line); border-radius: 12px; background: var(--surface);
  }
  .home-project.archived { opacity: .82; }
  .home-project-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
  .home-project-head h3 { margin: 0; font-size: 14px; line-height: 1.35; min-width: 0; overflow-wrap: anywhere; }
  .home-project-head a { color: var(--fg); text-decoration: none; }
  .home-project-counts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--muted); font-size: 11.5px; }
  .home-worker-count { display: inline-flex; align-items: center; gap: 4px; }
  .home-project-numbers { display: flex; gap: 10px; flex-wrap: wrap; margin: 0; color: var(--muted); font-size: 11.5px; }
  .home-last-message { margin: 0; min-height: 34px; font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
  .home-project-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 11px; }
  .home-project-actions { display: flex; align-items: center; gap: 4px; }
  .home-action {
    display: inline-flex; align-items: center; justify-content: center;
    min-height: 30px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px;
    color: var(--accent); font-size: 11.5px; text-decoration: none;
  }
  .home-action:hover { background: var(--surface-2); }
  .home-project-alerts { display: flex; gap: 4px; flex-wrap: wrap; }
  .home-activity { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
  .home-activity-row {
    display: grid; gap: 2px; padding: 7px 8px; min-width: 0;
    border-radius: 8px; color: var(--fg); text-decoration: none;
  }
  .home-activity-row:hover { background: var(--surface-2); }
  .home-activity-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
  .home-activity-meta { display: flex; justify-content: space-between; gap: 8px; color: var(--muted); font-size: 10.5px; }
  .home-empty, .home-error {
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    padding: 32px 20px; text-align: center; display: grid; gap: 12px; justify-items: center;
  }
  .home-empty h2, .home-error h2 { margin: 0; font-size: 16px; }

  @media (max-width: 1359.98px) {
    .app { grid-template-columns: var(--w-project-icon) minmax(0, 1fr); }
    .sidebar { padding: 12px 8px; gap: 14px; }
    .brand { justify-content: center; padding: 0; }
    .brand-text { display: none; }
    #new-project { padding: 8px 0; }
    #new-project .btn-label { display: none; }
    #new-project::after { content: '＋'; font-size: 16px; }
    .side-label { display: none; }
    .p-name { display: none; }
    .p-icon { display: grid; }
    ul.projects li a { justify-content: center; padding: 5px 0; }
    .side-foot { flex-direction: column; align-items: center; gap: 6px; padding: 10px 0 0; }
    .side-foot .chip {
      font-size: 0; width: 10px; height: 10px; padding: 0;
      border: 0; border-radius: 50%; background: var(--ok);
    }
    .side-foot .chip.bad { background: var(--bad); }
    .side-foot select { display: none; }
    .chat-meta { display: none; }
  }
  @media (max-width: 1199.98px) {
    .wiki-layout { grid-template-columns: 1fr; }
    .wiki-shell { grid-template-columns: 200px minmax(0, 1fr); }
    .home-main { grid-template-columns: minmax(0, 1fr); }
    .template-layout { grid-template-columns: minmax(0, 1fr); }
    .template-list { grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
  }
  @media (max-width: 899.98px) {
    .app { grid-template-columns: minmax(0, 1fr); }
    .sidebar {
      position: fixed; top: 0; left: 0; bottom: 0; z-index: 31;
      width: min(300px, 84vw); height: auto; padding: 20px 14px; gap: 18px;
      transform: translateX(-100%); visibility: hidden;
      transition: transform .18s ease, visibility 0s linear .18s;
      box-shadow: 24px 0 48px rgba(0, 0, 0, .22);
    }
    .sidebar.open { transform: none; visibility: visible; transition: transform .18s ease; }
    /* 频道页的基础规则把项目栏设为 static；<900 必须被抽屉覆盖（同权重、后置）。 */
    body[data-route="channel"] .sidebar { position: fixed; height: auto; }
    .sidebar .brand { justify-content: flex-start; padding: 2px 6px; }
    .brand-text { display: flex; }
    #new-project { padding: 8px 14px; }
    #new-project .btn-label { display: inline; }
    #new-project::after { content: none; }
    .side-label { display: block; }
    .p-name { display: inline; }
    .p-icon { display: none; }
    ul.projects li a { justify-content: flex-start; padding: 7px 10px; }
    .side-foot { flex-direction: row; align-items: center; gap: 8px; padding: 10px 6px 0; }
    .side-foot .chip { font-size: 11.5px; width: auto; height: auto; padding: 3px 9px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); }
    .side-foot select { display: block; }
    .drawer-close { display: inline-grid; position: absolute; top: 0; right: 0; }

    .main { grid-template-columns: minmax(0, 1fr); }
    .topbar { padding: 0 12px; }
    .topbar-burger { display: inline-grid; }
    .icon-btn.topbar-burger { display: inline-grid; }
    .topnav, .top-hint { display: none; }
    #view { grid-column: 1; padding: 18px 16px 56px; }
    #view.view-chat { grid-column: 1; padding: 0; }
    .channel-rail {
      position: fixed; top: 0; left: 0; bottom: 0; z-index: 32;
      width: min(300px, 84vw);
      transform: translateX(-100%); visibility: hidden;
      transition: transform .18s ease, visibility 0s linear .18s;
      box-shadow: 24px 0 48px rgba(0, 0, 0, .22);
    }
    .channel-rail.open { transform: none; visibility: visible; transition: transform .18s ease; }
    .rail-close { display: inline-grid; }
    .chat-topic { display: none; }
    .chat-head { padding: 0 12px; }
    .msg-stream { padding: 8px 12px 4px; }
    .composer { padding-left: 10px; padding-right: 10px; }
    .worker-grid { grid-template-columns: 1fr; }
    .worker-head { padding: 16px; }
    .template-form-grid, .skills-library-grid, .template-skill-grid { grid-template-columns: minmax(0, 1fr); }
    .template-tool-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .wiki-shell { grid-template-columns: minmax(0, 1fr); }
    .wiki-tree-summary { display: block; }
    .home-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .home-archived-count { grid-column: 1 / -1; flex-direction: row; align-items: center; justify-content: space-between; border-left: 0; border-top: 1px solid var(--line); }
  }
  @media (max-width: 639.98px) {
    .chat-actions .ghost { padding: 5px 7px; font-size: 11.5px; }
    .chat-head { gap: 6px; }
    .chat-title h2 { font-size: 15px; }
    .msg { grid-template-columns: 32px minmax(0, 1fr); gap: 8px; }
    .msg-avatar { width: 32px; height: 32px; font-size: 12px; }
    .msg-gutter { width: 32px; }
    .composer-identity { max-width: 96px; font-size: 10.5px; padding: 4px; }
    .composer-hint { display: none; }
    .mention-pop { left: 8px; right: 8px; max-height: 46vh; }
    .card { padding: 16px; }
    dd { word-break: break-all; }
    .queue-row { grid-template-columns: 84px 64px 56px minmax(0, 1fr); }
    .worker-title { font-size: 18px; }
    .worker-actions { width: 100%; margin-left: 0; }
    .worker-actions .ghost, .worker-actions .primary { flex: 1 1 auto; justify-content: center; }
    .worker-head { padding: 14px; }
    .home-head { align-items: flex-start; }
    .home-actions { width: 100%; }
    .home-actions .primary { flex: 1 1 auto; }
    .home-project-foot { align-items: flex-start; flex-direction: column; }
    .home-project-actions { width: 100%; }
    .home-action { flex: 1 1 auto; }
    .template-tool-grid, .template-perm-grid { grid-template-columns: minmax(0, 1fr); }
    .template-actions .primary, .template-actions .ghost { flex: 1 1 auto; justify-content: center; }
    .modal-card { padding: 16px; }
  }
  /* A5：44px 触控目标只在粗指针 / <900 生效；桌面保持 32–36px 密度。 */
  @media (pointer: coarse), (max-width: 899.98px) {
    .rail-row, .rail-nav a, .rail-person, .member-row, .admin-row, .queue-row,
    details.rail-details > summary.rail-group-head { min-height: 44px; }
    .home-actions button, .home-action, .home-continue, .home-alert { min-height: 44px; }
    .template-card, .skill-row { min-height: 44px; }
    .wiki-tree-toggle, .wiki-tree-action { min-height: 44px; min-width: 44px; }
  }
  @media (prefers-reduced-motion: reduce) {
    * { transition: none !important; animation: none !important; }
  }
`;
/** 生成 HTML 前去掉 CSS 注释与每行缩进：零构建体积只保留规则本身。 */
export const STYLES = RAW_STYLES.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]+/gm, '');
