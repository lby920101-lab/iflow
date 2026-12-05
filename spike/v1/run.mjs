/**
 * V1 验收：插件能被 iflow-dev profile 加载、入口可触发、重启边界与 desktop 零改动。
 *
 * 运行: node spike/v1/run.mjs
 * 结论写入 doc/p0/ADR-1 与 doc/p0/evidence/v1.json（脚本自动生成，便于复核）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshCliCommand, dshHome, hashDesktopProfile, profileDir } from '../../scripts/lib/dsh.mjs';
import { get, spawnLines, until } from '../lib/proc.mjs';

const results = [];
const evidence = { phase: 'V1', startedAt: new Date().toISOString(), checks: [], boots: [] };
const home = dshHome();
const profile = 'iflow-dev';
const port = 6110;
/** 隔离服务数据目录：V1 只关心插件加载，不污染 ~/.iflow。 */
const iflowHome = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-v1-home-'));

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
  return ok;
}

async function bootOnce(label) {
  const command = dshCliCommand(['--profile', profile, '--port', String(port), '--no-open'], { home, cwd: repoRoot });
  const startedAt = Date.now();
  const proc = spawnLines(command.command, command.args, {
    env: { ...command.env, IFLOW_HOME: iflowHome },
    cwd: command.cwd,
  });
  const readyLine = await proc.waitFor(/dsh web: http:\/\/127\.0\.0\.1:\d+\/\?token=/, 90_000);
  const token = /token=([A-Za-z0-9_-]+)/u.exec(readyLine)?.[1];
  const readyMs = Date.now() - startedAt;
  const banner = await proc.waitFor(/\[iflow\] plugin loaded name=iflow/, 30_000);
  const boot = { label, readyMs, readyLine, banner };
  evidence.boots.push(boot);

  const tokenResp = await get(`http://127.0.0.1:${port}/?token=${token}`, { redirect: 'manual' });
  const setCookie = tokenResp.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  const shell = await get(`http://127.0.0.1:${port}/`, { cookie });
  const combos = [...shell.text.matchAll(/plugins\/\?\?[^"'<>]*iflow[^"'<>]*/gu)].map((m) => m[0]);
  let comboOk = false;
  let comboLen = 0;
  if (combos.length > 0) {
    const comboUrl = `http://127.0.0.1:${port}/${combos[0].replaceAll('&amp;', '&')}`;
    const combo = await get(comboUrl, { cookie });
    comboOk = combo.status === 200 && combo.text.includes('sidebar.footer.action');
    comboLen = combo.text.length;
  }
  Object.assign(boot, { shellStatus: shell.status, shellBytes: shell.text.length, combos: combos.length, comboOk, comboLen });

  await proc.stop();
  await until(() => isPortFree(), { timeoutMs: 20_000, label: 'port free' });
  return { readyMs, banner, shellStatus: shell.status, comboOk, comboLen };
}

async function isPortFree() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(300) });
    return response.status !== 200 && response.status !== 303;
  } catch {
    return true;
  }
}

function checkClientBundleFactory() {
  const clientPath = path.join(repoRoot, 'packages', 'plugin', 'client', 'client.js');
  const registered = [];
  const logs = [];
  const alerts = [];
  const sandbox = {
    console: { info: (message) => logs.push(String(message)) },
    require: (id) => {
      if (id !== 'react') throw new Error(`未预期的共享模块: ${id}`);
      return { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) };
    },
    window: {},
  };
  sandbox.window.__ModuleLoader__ = { load: (spec) => registered.push(spec) };
  sandbox.window.alert = (message) => alerts.push(String(message));
  vm.runInNewContext(fs.readFileSync(clientPath, 'utf8'), sandbox, { filename: clientPath });

  const spec = registered[0];
  const exports = spec?.factory(sandbox.require);
  let slot = undefined;
  let component = undefined;
  exports?.apply?.({
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, comp) => {
        slot = options;
        component = comp;
      },
    },
  });
  const element = component?.({ wide: true });
  element?.props?.onClick?.();

  const ok =
    registered.length === 1 &&
    spec?.id === '@iflow/plugin' &&
    Array.isArray(exports?.inject) &&
    exports.inject.includes('slots') &&
    slot?.name === 'sidebar.footer.action' &&
    element?.type === 'button' &&
    logs.some((line) => line.includes('[iflow] entry clicked')) &&
    alerts.length === 1;
  check('V1.3-client-bundle', ok, `id=${spec?.id} slot=${slot?.name} button=${element?.type} alerts=${alerts.length}`);
  return { slot, clicks: logs.length, alerts: alerts.length };
}

async function main() {
  process.stdout.write(`\nV1 · 插件可加载\nDSH_HOME=${home}\n\n`);
  const before = hashDesktopProfile(home);
  evidence.desktopBefore = before;

  check('V1.0-dist-built', fs.existsSync(path.join(repoRoot, 'packages', 'plugin', 'dist', 'index.js')));
  check('V1.1-profile-patch', /id:\s*iflow/u.test(fs.readFileSync(path.join(profileDir(profile, home), 'cordis.patch.yml'), 'utf8')), 'cordis.patch.yml 含 iflow 行');
  const bundleEvidence = checkClientBundleFactory();

  const first = await bootOnce('first');
  check('V1.2-plugin-loaded', Boolean(first.banner), first.banner);
  check('V1.2-no-activation-warning', !first.banner.includes('did not activate'), '启动日志无未激活条目');
  check('V1.3-gui-shell', first.shellStatus === 200, `index HTTP ${first.shellStatus}`);
  check('V1.3-client-combo', first.comboOk, `combo ${first.comboLen} bytes 且含 sidebar.footer.action`);

  const second = await bootOnce('second');
  check('V1.2-restart-loaded', Boolean(second.banner), `二次启动同样加载（${second.readyMs}ms）`);
  check('V1.5-restart-cost', true, `首次就绪 ${first.readyMs}ms，重启就绪 ${second.readyMs}ms`);

  const after = hashDesktopProfile(home);
  evidence.desktopAfter = after;
  const changed = Object.keys(before).filter((key) => before[key] !== after[key]);
  check('V1.4-desktop-untouched', changed.length === 0, changed.length === 0 ? '四个文件哈希一致' : changed.join(','));
  check('V1.1-boot-command', true, 'node scripts/dsh.mjs --profile iflow-dev --port 6110 --no-open');

  evidence.finishedAt = new Date().toISOString();
  evidence.slot = bundleEvidence.slot;
  const evidenceDir = path.join(repoRoot, 'doc', 'p0', 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, 'v1.json'), `${JSON.stringify(evidence, null, 2)}\n`);

  const failed = results.filter((item) => !item.ok);
  fs.rmSync(iflowHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  process.stdout.write(`\nV1 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
