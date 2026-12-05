/**
 * V5 验收：服务托管的工作台 SPA 在浏览器可用，token 通过同源 Cookie 传递。
 *
 * 运行: node spike/v5/run.mjs
 * 结论：页面 HTTP 200、CSP 无外部资源、无 token 时 401；带 token 首屏注入 Cookie 后 /v1/health 同源可用。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshLayout } from '../../scripts/lib/dsh.mjs';
import { get, spawnLines } from '../lib/proc.mjs';

const layout = dshLayout();
const entry = path.join(repoRoot, 'packages', 'service', 'dist', 'main.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-v5-'));
const results = [];
const evidence = { phase: 'V5', checks: [], home };

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
}

async function main() {
  process.stdout.write(`\nV5 · 工作台可打开\nhome=${home}\n\n`);
  const proc = spawnLines(layout.exe, [entry], {
    cwd: repoRoot,
    env: { ELECTRON_RUN_AS_NODE: '1', IFLOW_HOME: home, IFLOW_PORT: '0' },
  });
  const ready = JSON.parse((await proc.waitFor(/^IFLOW_READY /u, 60_000)).slice('IFLOW_READY '.length));
  const base = `http://127.0.0.1:${ready.port}`;

  const anonymous = await get(`${base}/ui`, { redirect: 'manual' });
  check('V5.1-ui-requires-token', anonymous.status === 401, `匿名 GET /ui = ${anonymous.status}`);

  const wrong = await get(`${base}/ui?token=wrong`, { redirect: 'manual' });
  check('V5.1-wrong-token-rejected', wrong.status === 401, `错误 token = ${wrong.status}`);

  const bootstrap = await get(`${base}/ui?token=${ready.token}`, { redirect: 'manual' });
  const setCookie = bootstrap.headers.get('set-cookie') ?? '';
  check(
    'V5.2-token-bootstrap',
    bootstrap.status === 303 && bootstrap.headers.get('location') === '/ui' && /httponly/iu.test(setCookie) && /samesite=strict/iu.test(setCookie),
    `303 -> /ui, cookie HttpOnly+SameSite=Strict`,
  );

  const cookie = setCookie.split(';')[0] ?? '';
  const page = await get(`${base}/ui`, { cookie });
  const csp = page.headers.get('content-security-policy') ?? '';
  check('V5.3-spa-served', page.status === 200 && page.text.includes('iflow 工作台'), `HTTP 200, ${page.text.length} bytes`);
  check(
    'V5.3-no-external-assets',
    !/https?:\/\//u.test(page.text.replaceAll('http://127.0.0.1', '')),
    'HTML 内无外部 http(s) 资源',
  );
  check('V5.3-csp', csp.includes("default-src 'none'") && csp.includes("connect-src 'self'"), csp.slice(0, 80));

  const health = await get(`${base}/v1/health`, { cookie });
  check('V5.4-same-origin-health', health.status === 200 && health.json?.ok === true, `cookie 直接访问 /v1/health = ${health.status}`);

  const htmlFile = path.join(repoRoot, 'doc', 'p0', 'evidence', 'v5-ui.html');
  fs.mkdirSync(path.dirname(htmlFile), { recursive: true });
  fs.writeFileSync(htmlFile, page.text);
  evidence.url = `${base}/ui?token=<redacted>`;
  evidence.port = ready.port;
  fs.writeFileSync(path.join(repoRoot, 'doc', 'p0', 'evidence', 'v5.json'), `${JSON.stringify(evidence, null, 2)}\n`);

  await proc.stop();
  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\nV5 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
