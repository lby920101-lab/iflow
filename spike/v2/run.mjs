/**
 * V2 验收：服务可由 ELECTRON_RUN_AS_NODE 拉起，端口/token 握手，kill 后可重启。
 *
 * 运行: node spike/v2/run.mjs
 * 关键点：用 Electron 自带 Node（process.execPath + ELECTRON_RUN_AS_NODE=1）跑 node:sqlite，
 * 而不是系统 Node —— 这正是插件在宿主里拉起服务的真实方式（overall.md D2）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshLayout } from '../../scripts/lib/dsh.mjs';
import { get, post, spawnLines, until } from '../lib/proc.mjs';

const layout = dshLayout();
const entry = path.join(repoRoot, 'packages', 'service', 'dist', 'main.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-v2-'));
const results = [];
const evidence = { phase: 'V2', electron: layout.exe, entry, home, checks: [], runs: [] };

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
}

function spawnService() {
  return spawnLines(layout.exe, [entry], {
    cwd: repoRoot,
    env: { ELECTRON_RUN_AS_NODE: '1', IFLOW_HOME: home, IFLOW_PORT: '0' },
  });
}

function parseReady(line) {
  const text = line.slice(line.indexOf('IFLOW_READY ') + 'IFLOW_READY '.length);
  return JSON.parse(text);
}

async function healthy(port, token) {
  const response = await get(`http://127.0.0.1:${port}/v1/health`, { token });
  return { status: response.status, body: response.json, version: response.headers.get('x-iflow-version') };
}

async function main() {
  process.stdout.write(`\nV2 · 服务可拉起\nhome=${home}\n\n`);
  check('V2.0-entry-built', fs.existsSync(entry), entry);

  // ---- 第一次：正常启动 + 优雅退出 ----
  const first = spawnService();
  const readyLine = await first.waitFor(/^IFLOW_READY /u, 60_000);
  const ready = parseReady(readyLine);
  check('V2.1-ready-handshake', ready.port > 0 && typeof ready.token === 'string', `port=${ready.port} pid=${ready.pid}`);
  const runtime = JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8'));
  check('V2.1-runtime-file', runtime.port === ready.port && runtime.token === ready.token && runtime.schemaVersion === 1);
  const health = await healthy(ready.port, ready.token);
  check('V2.1-health', health.status === 200 && health.body?.ok === true && health.body?.db === 'ok', `HTTP ${health.status} db=${health.body?.db}`);

  const duplicate = spawnService();
  const duplicateExit = await duplicate.waitExit(20_000).catch(async () => {
    await duplicate.stop();
    return { code: 'timeout' };
  });
  const duplicateLog = duplicate.lines.map((item) => item.line).join(' | ');
  check(
    'V2.2-single-instance',
    duplicateExit.code === 75 || /already_running/u.test(duplicateLog),
    `第二次启动退出码 ${duplicateExit.code}（期望 75）`,
  );

  const stop = await post(`http://127.0.0.1:${ready.port}/v1/shutdown`, {}, { token: ready.token });
  const firstExit = await first.waitExit(20_000).catch(async () => {
    await first.stop();
    return { code: 'timeout' };
  });
  check('V2.3-graceful-shutdown', stop.status === 202 && firstExit.code === 0, `HTTP ${stop.status} 退出码 ${firstExit.code}`);
  check('V2.3-runtime-removed', !fs.existsSync(path.join(home, 'runtime.json')), 'runtime.json 已清理');

  // ---- 第二次：被硬杀后重启 ----
  const second = spawnService();
  const secondReady = parseReady(await second.waitFor(/^IFLOW_READY /u, 60_000));
  const secondHealth = await healthy(secondReady.port, secondReady.token);
  check('V2.4-restart-health', secondHealth.status === 200, `port=${secondReady.port}`);
  await second.stop();
  await until(() => !isListening(secondReady.port), { timeoutMs: 15_000, label: '被硬杀后端口释放' }).catch(() => undefined);
  check('V2.5-hard-kill-port-released', !(await isListening(secondReady.port)), `port ${secondReady.port} 已释放`);

  // 硬杀留下的 runtime.json 不能让下次启动失败（stale pid 检测）
  const stalePid = secondReady.pid;
  fs.writeFileSync(path.join(home, 'runtime.json'), JSON.stringify({ schemaVersion: 1, port: secondReady.port, token: 'stale', pid: stalePid, version: '0.1.0', startedAt: new Date().toISOString(), home }));
  check('V2.5-stale-runtime-present', fs.existsSync(path.join(home, 'runtime.json')), `伪造 pid=${stalePid} 的残留 runtime.json`);

  const third = spawnService();
  const thirdReady = parseReady(await third.waitFor(/^IFLOW_READY /u, 60_000));
  const thirdHealth = await healthy(thirdReady.port, thirdReady.token);
  check('V2.5-restart-after-stale', thirdHealth.status === 200 && thirdReady.token !== 'stale', `新 port=${thirdReady.port}`);
  await third.stop();

  evidence.runs = [ready, secondReady, thirdReady];
  fs.mkdirSync(path.join(repoRoot, 'doc', 'p0', 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'doc', 'p0', 'evidence', 'v2.json'), `${JSON.stringify(evidence, null, 2)}\n`);

  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\nV2 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

async function isListening(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(400) });
    return true;
  } catch {
    return false;
  }
}

await main();
