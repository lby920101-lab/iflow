/** 工作台占位页：P0 只证明「服务托管页面 + token 同源」可行，不含业务 UI。 */
export interface UiModel {
  version: string;
  port: number;
  pid: number;
  schemaVersion: number;
  home: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderWorkbench(model: UiModel): string {
  const data = JSON.stringify({
    version: model.version,
    port: model.port,
    pid: model.pid,
    schemaVersion: model.schemaVersion,
    home: model.home,
  }).replaceAll('<', '\\u003c');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>iflow 工作台</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: ui-sans-serif, system-ui, "Segoe UI", sans-serif; margin: 0; padding: 2.5rem; line-height: 1.6; }
  main { max-width: 46rem; margin: 0 auto; }
  h1 { font-size: 1.4rem; margin: 0 0 .25rem; }
  .muted { opacity: .65; font-size: .9rem; }
  .card { border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: .6rem; padding: 1rem 1.25rem; margin-top: 1.25rem; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .3rem 1rem; margin: 0; }
  dt { opacity: .7; }
  dd { margin: 0; font-variant-numeric: tabular-nums; }
  button { font: inherit; padding: .35rem .9rem; border-radius: .45rem; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); background: transparent; cursor: pointer; }
  #status { font-weight: 600; }
  #status.ok { color: #1a7f37; }
  #status.bad { color: #b42318; }
  pre { overflow: auto; font-size: .82rem; }
</style>
</head>
<body>
<main>
  <h1>iflow 工作台</h1>
  <p class="muted">P0 占位页：验证「服务托管的 SPA + 同源 token」这条链路。业务 UI 在 P5 落地。</p>
  <div class="card">
    <dl>
      <dt>服务版本</dt><dd id="version">${escapeHtml(model.version)}</dd>
      <dt>监听</dt><dd>127.0.0.1:${model.port}</dd>
      <dt>进程</dt><dd>pid ${model.pid}</dd>
      <dt>schema</dt><dd>v${model.schemaVersion}</dd>
      <dt>数据目录</dt><dd>${escapeHtml(model.home)}</dd>
    </dl>
  </div>
  <div class="card">
    <dl>
      <dt>健康检查</dt><dd><span id="status">检查中…</span></dd>
      <dt>最近响应</dt><dd><span id="latency" class="muted">—</span></dd>
    </dl>
    <p><button id="refresh" type="button">重新检查</button></p>
    <pre id="payload" class="muted"></pre>
  </div>
</main>
<script>
const boot = ${data};
const statusEl = document.getElementById('status');
const latencyEl = document.getElementById('latency');
const payloadEl = document.getElementById('payload');
statusEl.textContent = '检查中…';
async function check() {
  const started = performance.now();
  try {
    const res = await fetch('/v1/health', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    const body = await res.json().catch(() => ({}));
    latencyEl.textContent = Math.round(performance.now() - started) + ' ms';
    payloadEl.textContent = JSON.stringify(body, null, 2);
    statusEl.textContent = res.ok ? 'ok' : 'HTTP ' + res.status;
    statusEl.className = res.ok ? 'ok' : 'bad';
  } catch (error) {
    statusEl.textContent = '不可达: ' + (error && error.message ? error.message : String(error));
    statusEl.className = 'bad';
    latencyEl.textContent = '—';
  }
}
document.getElementById('refresh').addEventListener('click', check);
check();
</script>
</body>
</html>
`;
}
