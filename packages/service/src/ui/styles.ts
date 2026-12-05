/** 工作台样式（P5 T5.7 从 ui.ts 拆出；无外部资源，沿用 P1 的便携形态）。 */
export const STYLES = `
  :root {
    color-scheme: light dark;
    --bg: color-mix(in srgb, canvas 100%, transparent);
    --fg: canvastext;
    --muted: color-mix(in srgb, canvastext 60%, transparent);
    --line: color-mix(in srgb, canvastext 16%, transparent);
    --accent: #3b6ef6;
    --ok: #1a7f37;
    --bad: #b42318;
    --radius: 10px;
    --space: 12px;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.55 ui-sans-serif, system-ui, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); }
  header { display: flex; align-items: center; gap: var(--space); padding: 10px 16px; border-bottom: 1px solid var(--line); }
  header h1 { font-size: 15px; margin: 0; }
  header .spacer { flex: 1; }
  .chip { font-size: 12px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); }
  .chip.ok { color: var(--ok); border-color: currentColor; }
  .chip.bad { color: var(--bad); border-color: currentColor; }
  .layout { display: grid; grid-template-columns: 240px 1fr; min-height: calc(100vh - 53px); }
  aside { border-right: 1px solid var(--line); padding: var(--space); }
  aside button, main button, form button { font: inherit; cursor: pointer; }
  .primary { background: var(--accent); color: #fff; border: 1px solid transparent; border-radius: 8px; padding: 6px 10px; }
  .ghost { background: transparent; color: inherit; border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; }
  ul.projects { list-style: none; margin: var(--space) 0 0; padding: 0; display: grid; gap: 4px; }
  ul.projects li a { display: block; padding: 6px 10px; border-radius: 8px; color: inherit; text-decoration: none; border: 1px solid transparent; }
  ul.projects li a:hover { border-color: var(--line); }
  ul.projects li a.active { border-color: var(--accent); }
  ul.projects li a.archived { opacity: .55; }
  main { padding: calc(var(--space) * 1.5); max-width: 780px; }
  h2 { font-size: 16px; margin: 0 0 4px; }
  .muted { color: var(--muted); font-size: 12px; }
  .card { border: 1px solid var(--line); border-radius: var(--radius); padding: var(--space) calc(var(--space) * 1.2); margin-top: var(--space); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 0; }
  dt { color: var(--muted); }
  dd { margin: 0; font-variant-numeric: tabular-nums; word-break: break-all; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .events { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 2px; font: 12px/1.5 ui-monospace, "Cascadia Code", monospace; max-height: 320px; overflow: auto; }
  .events li { display: grid; grid-template-columns: 44px 1fr; gap: 8px; padding: 2px 0; border-bottom: 1px dashed var(--line); }
  .events .seq { color: var(--muted); text-align: right; }
  form.stack { display: grid; gap: 10px; max-width: 380px; margin-top: var(--space); }
  label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
  input { font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; }
  .error { color: var(--bad); }
  .empty { color: var(--muted); margin-top: var(--space); }
  .channels { list-style: none; margin: var(--space) 0 0; padding: 0; display: grid; gap: 6px; }
  .channels li a { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; color: inherit; text-decoration: none; }
  .channels li a:hover { border-color: var(--accent); }
  .channels li a.archived { opacity: .6; }
  .channels .meta { color: var(--muted); font-size: 12px; margin-left: auto; }
  .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: var(--space); }
  .banner { border: 1px solid var(--bad); color: var(--bad); border-radius: 8px; padding: 6px 10px; margin-top: var(--space); font-size: 13px; }
  .channel-layout { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: var(--space); margin-top: var(--space); }
  .msg-stream { position: relative; height: 480px; overflow: auto; border: 1px solid var(--line); border-radius: var(--radius); padding: 0 8px; }
  .msg-row { height: 64px; overflow: hidden; padding: 6px 4px; border-bottom: 1px dashed var(--line); }
  .msg-row .head { display: flex; gap: 8px; align-items: baseline; font-size: 12px; color: var(--muted); }
  .msg-row .sender { color: var(--fg); font-weight: 600; }
  .msg-row .body { margin-top: 2px; white-space: pre-wrap; word-break: break-word; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .msg-row.system .body { color: var(--bad); font-style: italic; }
  .search-hit { padding: 6px 0; border-bottom: 1px dashed var(--line); font-size: 13px; }
  .search-hit .meta { color: var(--muted); font-size: 12px; }
  .members { border: 1px solid var(--line); border-radius: var(--radius); padding: 10px; }
  .members h3 { margin: 0 0 6px; font-size: 13px; }
  .member-row { display: grid; grid-template-columns: 1fr auto; gap: 4px; align-items: center; padding: 4px 0; border-bottom: 1px dashed var(--line); font-size: 13px; }
  .member-row select { font: inherit; font-size: 12px; background: transparent; color: inherit; border: 1px solid var(--line); border-radius: 6px; }
  .sendbar { display: flex; gap: 8px; margin-top: 8px; }
  .sendbar input { flex: 1; }
  .admin-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; padding: 8px 0; border-bottom: 1px dashed var(--line); }
  .admin-meta { color: var(--muted); font-size: 12px; }
  .admin-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .queue-row { display: grid; grid-template-columns: 90px 70px 60px minmax(0, 1fr); gap: 8px; padding: 6px 0; border-bottom: 1px dashed var(--line); font-size: 13px; align-items: baseline; }
  .queue-row .mono { font: 12px ui-monospace, monospace; }
  .badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--line); }
  .badge.human { color: var(--accent); border-color: currentColor; }
  .msg-row.human { border-left: 2px solid var(--accent); padding-left: 6px; }
  .sendbar select { font: inherit; font-size: 12px; max-width: 190px; background: transparent; color: inherit; border: 1px solid var(--line); border-radius: 6px; }
  .badge.deferred { color: #a15c00; border-color: currentColor; }
  .badge.queued { color: var(--accent); border-color: currentColor; }
  .badge.leased, .badge.running { color: var(--ok); border-color: currentColor; }
  .badge.dead, .badge.failed { color: var(--bad); border-color: currentColor; }
  textarea { font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; min-height: 44px; }
  @media (max-width: 760px) { .channel-layout { grid-template-columns: 1fr; } .msg-stream { height: 360px; } }
  code { font: 12px ui-monospace, monospace; }

  /* P5 看板：横向列 + 卡片 + 详情抽屉；移动用按钮（键盘可达），不引拖拽库。 */
  .board { max-width: none; }
  .board-cols { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(230px, 1fr); gap: 12px; overflow-x: auto; margin-top: 12px; align-items: start; }
  .board-col { border: 1px solid var(--line); border-radius: var(--radius); padding: 10px; display: grid; gap: 8px; align-content: start; min-height: 120px; }
  .board-col h3 { margin: 0; font-size: 13px; }
  .board-col-head { display: flex; gap: 4px; align-items: center; justify-content: space-between; }
  .board-col-head button { font-size: 11px; padding: 1px 6px; }
  .board-col form.row input { min-width: 0; flex: 1; }
  .board-card { border: 1px solid var(--line); border-radius: 8px; padding: 8px; display: grid; gap: 6px; }
  .board-card .title { font-weight: 600; line-height: 1.4; }
  .board-card .meta { display: flex; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--muted); }
  .board-card .actions { display: flex; gap: 4px; flex-wrap: wrap; }
  .board-card .actions button { font-size: 11px; padding: 2px 6px; }
  .board-card.done .title { text-decoration: line-through; opacity: .7; }
  .drawer { position: fixed; top: 0; right: 0; bottom: 0; width: min(440px, 94vw); background: var(--bg); border-left: 1px solid var(--line); padding: 18px; overflow: auto; z-index: 20; box-shadow: -12px 0 32px rgba(0, 0, 0, .18); }
  .drawer .close { position: absolute; top: 12px; right: 14px; }
  .drawer h2 { margin: 0 0 4px; }
  .drawer select { font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; }
  .mono { font: 12px ui-monospace, monospace; }

  /* P5 百科：正文排版 + 版本历史 + 行级 diff。 */
  .wiki-layout { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: 12px; margin-top: 12px; align-items: start; }
  .wiki-body { border: 1px solid var(--line); border-radius: var(--radius); padding: 10px 16px; overflow-wrap: anywhere; }
  .wiki-body h1, .wiki-body h2, .wiki-body h3 { line-height: 1.3; }
  .wiki-body pre { overflow: auto; padding: 8px; border-radius: 8px; background: color-mix(in srgb, canvastext 7%, transparent); }
  .wiki-body code { background: color-mix(in srgb, canvastext 7%, transparent); padding: 1px 4px; border-radius: 4px; }
  .wiki-body pre code { padding: 0; background: transparent; }
  .wiki-body blockquote { margin: 8px 0; padding: 2px 0 2px 10px; border-left: 3px solid var(--line); color: var(--muted); }
  .wiki-body a { color: var(--accent); }
  .wiki-body hr { border: 0; border-top: 1px solid var(--line); margin: 12px 0; }
  .wiki-history-row { display: grid; gap: 2px; padding: 6px 0; border-bottom: 1px dashed var(--line); font-size: 12px; }
  .md-diff { font: 12px/1.5 ui-monospace, monospace; border: 1px solid var(--line); border-radius: 8px; max-height: 420px; overflow: auto; margin-top: 10px; }
  .md-diff div { padding: 0 8px; white-space: pre-wrap; }
  .md-diff .add { background: color-mix(in srgb, #1a7f37 20%, transparent); }
  .md-diff .del { background: color-mix(in srgb, #b42318 20%, transparent); }
  mark.hit { background: color-mix(in srgb, #f5c518 45%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; }
  @media (max-width: 760px) { .wiki-layout { grid-template-columns: 1fr; } }
`;
