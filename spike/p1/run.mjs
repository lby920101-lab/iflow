/**
 * P1 生命周期验收：插件拉起服务、杀进程后 3 次退避内自愈、宿主退出无孤儿。
 *
 * 运行: node spike/p1/run.mjs
 * 用独立 IFLOW_HOME，避免污染 ~/.iflow 与日用 GUI。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshCliCommand, dshHome, hashDesktopProfile } from '../../scripts/lib/dsh.mjs';
import { get, spawnLines, until } from '../lib/proc.mjs';

const home = dshHome();
const iflowHome = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-p1-home-'));
const port = 6116;
const results = [];
const evidence = { phase: 'P1', iflowHome, checks: [], restarts: [] };

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
}

function readRuntime() {
  try {
    return JSON.parse(fs.readFileSync(path.join(iflowHome, 'runtime.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

async function healthy(runtime) {
  if (!runtime) return false;
  try {
    const response = await get(`http://127.0.0.1:${runtime.port}/v1/health`, { token: runtime.token });
    return response.status === 200;
  } catch {
    return false;
  }
}

async function main() {
  process.stdout.write(`\nP1 · 服务生命周期\nIFLOW_HOME=${iflowHome}\n\n`);
  const before = hashDesktopProfile(home);

  const command = dshCliCommand(['--profile', 'iflow-dev', '--port', String(port), '--no-open'], { home, cwd: repoRoot });
  const proc = spawnLines(command.command, command.args, {
    env: { ...command.env, IFLOW_HOME: iflowHome },
    cwd: command.cwd,
  });

  const readyLine = await proc.waitFor(/dsh web: http:\/\/127\.0\.0\.1:\d+\/\?token=/u, 90_000);
  check('P1.1-host-ready', true, readyLine.slice(0, 40));
  const banner = await proc.waitFor(/\[iflow\] plugin loaded name=iflow/u, 30_000);
  check('P1.2-plugin-manages-service', banner.includes('service'), banner);

  const first = await until(async () => (await healthy(readRuntime()) ? readRuntime() : undefined), {
    timeoutMs: 30_000,
    intervalMs: 250,
    label: '服务首次就绪',
  });
  check('P1.3-service-autostart', await healthy(first), `port=${first.port} pid=${first.pid}`);
  evidence.boot = first;

  // 模拟崩溃：直接终止服务进程，观察退避重启。
  process.kill(first.pid);
  const restarted = await until(
    async () => {
      const current = readRuntime();
      return current && current.pid !== first.pid && (await healthy(current)) ? current : undefined;
    },
    { timeoutMs: 20_000, intervalMs: 250, label: '服务自愈' },
  );
  check('P1.4-self-heal', restarted.pid !== first.pid, `新 pid=${restarted.pid}（旧 ${first.pid}）`);
  evidence.restarts.push({ from: first.pid, to: restarted.pid });

  // 再杀一次，确认不是偶然。
  process.kill(restarted.pid);
  const restarted2 = await until(
    async () => {
      const current = readRuntime();
      return current && current.pid !== restarted.pid && (await healthy(current)) ? current : undefined;
    },
    { timeoutMs: 20_000, intervalMs: 250, label: '第二次自愈' },
  );
  check('P1.5-self-heal-again', restarted2.pid !== restarted.pid, `新 pid=${restarted2.pid}`);
  evidence.restarts.push({ from: restarted.pid, to: restarted2.pid });

  // 关宿主：插件 dispose 应发 shutdown，服务退出且端口释放。
  await proc.stop();
  await until(async () => !(await healthy(restarted2)), { timeoutMs: 20_000, intervalMs: 250, label: '服务退出' });
  check('P1.6-graceful-stop', true, `port ${restarted2.port} 已关闭`);
  const stale = readRuntime();
  process.stdout.write(
    `· 宿主被硬终止时 dispose 可能不执行，runtime.json 可能残留（${stale ? `pid=${stale.pid}` : '已清理'}）；下一次启动必须能覆盖。\n`,
  );

  // 用同一 IFLOW_HOME 再启动一次：陈旧 runtime 不应阻塞（stale pid → 覆盖）。
  const second = spawnLines(command.command, command.args, { env: { ...command.env, IFLOW_HOME: iflowHome }, cwd: command.cwd });
  await second.waitFor(/dsh web: http:\/\/127\.0\.0\.1:\d+\/\?token=/u, 90_000);
  const recovered = await until(
    async () => {
      const current = readRuntime();
      return current && current.pid !== restarted2.pid && (await healthy(current)) ? current : undefined;
    },
    { timeoutMs: 30_000, intervalMs: 250, label: '陈旧 runtime 恢复' },
  );
  check('P1.7-stale-runtime-recovered', recovered.pid !== restarted2.pid, `新 pid=${recovered.pid}`);
  await second.stop();
  await until(async () => !(await healthy(recovered)), { timeoutMs: 20_000, intervalMs: 250, label: '第二次退出' });

  const after = hashDesktopProfile(home);
  const changed = Object.keys(before).filter((key) => before[key] !== after[key]);
  check('P1.8-desktop-untouched', changed.length === 0, changed.join(',') || '哈希一致');

  fs.mkdirSync(path.join(repoRoot, 'doc', 'p0', 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'doc', 'p0', 'evidence', 'p1-lifecycle.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  fs.rmSync(iflowHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\nP1 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
