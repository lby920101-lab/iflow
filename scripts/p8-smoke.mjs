/**
 * P8 真机冒烟（T8.6）：用**构建产物**（packages/plugin/dist）+ **真实服务进程**跑完整生命周期。
 *
 * 覆盖：
 *   1) 插件加载 → 服务自动就绪；/iflow/open 路由 302 到工作台；
 *   2) /iflow init 建项目 + dev 工人 + general 频道，重复执行不重复建；
 *   3) /iflow restart → client 重建（日志两条 rebuilt）且新 token 可用；
 *   4) POST /v1/service/restart → 202、同端口 3s 级恢复、项目数据不丢；
 *   5) /iflow stop → 服务停 + `.stopped` 标记；**重新 apply（等价宿主重启）不自动拉起**；
 *   6) /iflow start → 清标记并恢复。
 *
 * 用法：
 *   node scripts/p8-smoke.mjs                     # 临时 IFLOW_HOME + 临时仓库（不碰日用数据）
 *   node scripts/p8-smoke.mjs --home <IFLOW_HOME> --repo <path>   # 真机走查（需先停掉 DSH 宿主）
 *   node scripts/p8-smoke.mjs --keep              # 保留临时目录便于排查
 *
 * 前置：npm run build（脚本用 dist，源码改动不会被读到）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distEntry = path.join(repoRoot, 'packages', 'plugin', 'dist', 'index.js');
if (!fs.existsSync(distEntry)) {
  process.stderr.write(`缺少构建产物：${distEntry}\n先执行 npm run build\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const keep = args.includes('--keep');
const leaveStopped = args.includes('--leave-stopped');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-p8-smoke-'));
const home = path.resolve(argValue('--home') ?? path.join(tempRoot, 'home'));
const repoPath = path.resolve(argValue('--repo') ?? path.join(tempRoot, 'repo'));
const slug = argValue('--slug') ?? 'p8-smoke';

const results = [];
let host;
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}\n`);
  if (!ok) throw new Error(`检查失败: ${name}${detail ? ` (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(label, fn, timeoutMs = 30_000, intervalMs = 150) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`等待超时（${label}，${timeoutMs}ms）`);
}

function readRuntimeFile() {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

async function health(port, token) {
  if (!port || !token) return undefined;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1_000),
    });
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

function apiUrl(port, pathname) {
  return `http://127.0.0.1:${port}${pathname}`;
}

async function api(port, token, pathname, init = {}) {
  const response = await fetch(apiUrl(port, pathname), {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await response.text();
  const body = text.length === 0 ? undefined : JSON.parse(text);
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} → ${response.status} ${text}`);
  return body;
}

/** 最小 cordis 上下文：只提供插件真正用到的面（含可选 webServer 动态注入）。 */
function createFakeHost(name) {
  const commands = new Map();
  const tools = new Map();
  const routes = new Map();
  const logs = [];
  const disposers = [];
  const logger = {
    debug: (format, ...rest) => void logs.push({ level: 'debug', text: String(format), rest }),
    info: (format, ...rest) => void logs.push({ level: 'info', text: String(format), rest }),
    warn: (format, ...rest) => void logs.push({ level: 'warn', text: String(format), rest }),
    error: (format, ...rest) => void logs.push({ level: 'error', text: String(format), rest }),
  };
  const loggerService = Object.assign(() => logger, logger);
  const effect = (callback) => {
    const dispose = callback();
    if (typeof dispose === 'function') disposers.push(dispose);
    return () => undefined;
  };
  const ctx = {
    logger: loggerService,
    commands: {
      register: (definition) => {
        commands.set(definition.name, definition);
        return () => commands.delete(definition.name);
      },
    },
    tools: {
      register: (definition) => {
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    },
    agents: {
      create: async () => {
        throw new Error('p8 smoke: agents.create 未使用');
      },
      resume: async () => {
        throw new Error('p8 smoke: agents.resume 未使用');
      },
    },
    effect,
    inject: (deps, callback) => {
      const child = {
        ...ctx,
        webServer: {
          register: (route) => {
            routes.set(route.path, route);
            return () => routes.delete(route.path);
          },
        },
      };
      callback(child);
      void deps;
      return () => undefined;
    },
  };
  return {
    name,
    ctx,
    commands,
    tools,
    routes,
    logs,
    dispose() {
      while (disposers.length > 0) {
        try {
          disposers.pop()();
        } catch {
          // 忽略清理错误
        }
      }
    },
    async command(rawInput) {
      const command = commands.get('iflow');
      if (!command) throw new Error('命令未注册');
      return command.handler({ rawInput });
    },
    errors() {
      return logs.filter((entry) => entry.level === 'error');
    },
    rebuiltLogs() {
      return logs.filter((entry) => entry.text.includes('service client rebuilt'));
    },
  };
}

function fakeResponse() {
  const res = {
    status: undefined,
    headers: undefined,
    body: undefined,
    writeHead(status, headers) {
      res.status = status;
      res.headers = headers;
      return res;
    },
    end(body) {
      res.body = body;
      return res;
    },
  };
  return res;
}

async function main() {
  // 0) 安全阀：不允许对已有活服务的 IFLOW_HOME 做破坏性冒烟。
  const existing = readRuntimeFile();
  if (existing && (await health(existing.port, existing.token))) {
    throw new Error(
      `${home} 已有运行中的 iflow 服务（port=${existing.port}）；先 /iflow stop 或停掉 DSH 宿主，再跑冒烟。`,
    );
  }
  fs.mkdirSync(home, { recursive: true });

  process.stdout.write(`P8 smoke: home=${home} repo=${repoPath}\n`);
  const { apply } = await import(pathToFileURL(distEntry).href);
  host = createFakeHost('first');
  apply(host.ctx, {
    logEntryTrigger: false,
    printStartupBanner: true,
    service: { home, maxAttempts: 3 },
    dispatch: { refreshMs: 500, claimWaitMs: 1_000, commandWaitMs: 1_000, projects: [] },
  });

  // 1) 服务自动就绪 + 工作台入口
  const running = await waitFor('服务就绪', async () => {
    const runtime = readRuntimeFile();
    if (!runtime) return undefined;
    return (await health(runtime.port, runtime.token)) ? runtime : undefined;
  });
  check('插件加载后服务自动就绪', true, `port=${running.port} pid=${running.pid}`);

  const route = host.routes.get('/iflow/open');
  check('注册了宿主路由 GET /iflow/open', route !== undefined);
  const redirect = fakeResponse();
  await route.handler({ headers: { host: `127.0.0.1:${running.port}` }, url: '/iflow/open' }, redirect);
  check(
    '/iflow/open 302 到工作台（no-store）',
    redirect.status === 302 &&
      String(redirect.headers?.location).includes(`/ui?token=`) &&
      redirect.headers?.['cache-control'] === 'no-store',
    String(redirect.headers?.location).replace(/token=[^&]+/u, 'token=***'),
  );
  const workbenchUrl = new URL(String(redirect.headers.location));
  const workbench = await fetch(workbenchUrl, { redirect: 'manual' });
  check('工作台首访 303（token 换 Cookie）', workbench.status === 303);

  // 2) /iflow init 幂等
  const firstInit = await host.command(`init ${slug} "${repoPath}"`);
  check('/iflow init 成功', firstInit.kind === 'success' && firstInit.text.includes('iflow init 完成'));
  const runtime1 = readRuntimeFile();
  const project = await api(runtime1.port, runtime1.token, `/v1/projects/${slug}`);
  const workers1 = (await api(runtime1.port, runtime1.token, `/v1/projects/${slug}/workers`)).items;
  const channels1 = (await api(runtime1.port, runtime1.token, `/v1/projects/${slug}/channels?includeArchived=1`)).items;
  const general1 = channels1.find((item) => item.name === 'general');
  const members1 = general1
    ? (await api(runtime1.port, runtime1.token, `/v1/projects/${slug}/channels/${general1.id}/members`)).items
    : [];
  check(
    'init 建出项目 + dev 工人 + general 频道',
    project.rootPath === repoPath &&
      workers1.length === 1 &&
      workers1[0].name === 'dev' &&
      workers1[0].workspacePath === repoPath &&
      general1 !== undefined &&
      members1.some((member) => member.workerId === workers1[0].id),
    `project=${project.slug} worker=${workers1[0]?.id} channel=${general1?.id}`,
  );

  const secondInit = await host.command(`init ${slug} "${repoPath}"`);
  const workers2 = (await api(runtime1.port, runtime1.token, `/v1/projects/${slug}/workers`)).items;
  const channels2 = (await api(runtime1.port, runtime1.token, `/v1/projects/${slug}/channels?includeArchived=1`)).items;
  check(
    '重复 init 不重复建（幂等）',
    secondInit.kind === 'success' &&
      secondInit.text.includes('复用') &&
      workers2.length === workers1.length &&
      workers2[0]?.id === workers1[0]?.id &&
      channels2.length === channels1.length &&
      channels2[0]?.id === channels1[0]?.id,
  );

  // 3) /iflow restart：client 重建（两条 rebuilt 日志），端口保持
  const beforeRestart = readRuntimeFile();
  const restartResult = await host.command('restart');
  const afterRestart = await waitFor('restart 后就绪', async () => {
    const runtime = readRuntimeFile();
    if (!runtime || runtime.token === beforeRestart.token) return undefined;
    return (await health(runtime.port, runtime.token)) ? runtime : undefined;
  });
  check(
    '/iflow restart 换新 token 并重建 client',
    afterRestart.pid !== beforeRestart.pid &&
      afterRestart.port === beforeRestart.port &&
      restartResult.text.includes('client 已重建') &&
      host.rebuiltLogs().length >= 2,
    `pid ${beforeRestart.pid}→${afterRestart.pid}, rebuilt=${host.rebuiltLogs().length}`,
  );
  const healthAfterRestart = await api(afterRestart.port, afterRestart.token, `/v1/projects/${slug}`);
  check('重启后工具侧能访问同一份数据', healthAfterRestart.id === project.id);
  check(
    '重启后日志无旧 token 401 噪音',
    !host.logs.some((entry) => entry.text.includes('401') || entry.text.includes('调度发现失败')),
    `logs=${host.logs.length}`,
  );

  // 4) 工作台「重启服务」端点：202 先回，随后同端口恢复，数据不丢
  const beforeEndpoint = readRuntimeFile();
  const accepted = await fetch(apiUrl(beforeEndpoint.port, '/v1/service/restart'), {
    method: 'POST',
    headers: { authorization: `Bearer ${beforeEndpoint.token}` },
  });
  check('POST /v1/service/restart 返回 202', accepted.status === 202 && (await accepted.text()).includes('restarting'));
  const recovered = await waitFor(
    '服务自重启动恢复',
    async () => {
      const runtime = readRuntimeFile();
      if (!runtime || runtime.token === beforeEndpoint.token) return undefined;
      return (await health(runtime.port, runtime.token)) ? runtime : undefined;
    },
    20_000,
  );
  const afterEndpoint = await api(recovered.port, recovered.token, `/v1/projects/${slug}/workers`);
  check(
    '工作台重启后同端口恢复且数据不丢',
    recovered.port === beforeEndpoint.port && afterEndpoint.items.length === 1 && afterEndpoint.items[0].id === workers1[0].id,
    `port=${recovered.port}`,
  );

  // 5) /iflow stop：写标记；重新 apply（等价宿主重启）不自动拉起
  const stopResult = await host.command('stop');
  check('/iflow stop 停止服务并写标记', stopResult.kind === 'success' && fs.existsSync(path.join(home, '.stopped')));
  await waitFor(
    '服务端口关闭',
    async () => {
      const runtime = readRuntimeFile();
      return runtime === undefined || (await health(runtime.port, runtime.token)) === undefined;
    },
    10_000,
  );

  const reloaded = createFakeHost('reloaded');
  apply(reloaded.ctx, {
    logEntryTrigger: false,
    printStartupBanner: false,
    service: { home, maxAttempts: 1 },
    dispatch: { enabled: false },
  });
  await sleep(1_500);
  const afterReloadRuntime = readRuntimeFile();
  const autoStarted = afterReloadRuntime ? await health(afterReloadRuntime.port, afterReloadRuntime.token) : undefined;
  const reloadStatus = await reloaded.command('status');
  check(
    '宿主重启后不自动拉起（.stopped 生效）',
    autoStarted === undefined && reloadStatus.text.includes('用户停止'),
    autoStarted === undefined ? 'no service' : `unexpected port ${afterReloadRuntime.port}`,
  );
  reloaded.dispose();

  // 6) /iflow start：清标记并恢复
  const startResult = await host.command('start');
  const started = await waitFor('start 后服务就绪', async () => {
    const runtime = readRuntimeFile();
    if (!runtime) return undefined;
    return (await health(runtime.port, runtime.token)) ? runtime : undefined;
  });
  check(
    '/iflow start 清标记并恢复',
    startResult.kind === 'success' && !fs.existsSync(path.join(home, '.stopped')) && started !== undefined,
    `port=${started.port}`,
  );

  // 7) 收尾：停服务；默认清标记（--leave-stopped 保留，用于验证「重启宿主不自动拉起」）
  await host.command('stop');
  if (!leaveStopped) fs.rmSync(path.join(home, '.stopped'), { force: true });
  host.dispose();
  await sleep(500);
  check(
    leaveStopped ? '冒烟结束时服务已停止且保留 .stopped（--leave-stopped）' : '冒烟结束时服务已停止且无标记残留',
    readRuntimeFile() === undefined && fs.existsSync(path.join(home, '.stopped')) === leaveStopped,
  );
}

/** 失败/中断时尽量把服务停掉、清标记，避免把真机 home 留成「用户停止」。 */
async function cleanup() {
  try {
    const runtime = readRuntimeFile();
    if (runtime) {
      await fetch(`http://127.0.0.1:${runtime.port}/v1/shutdown`, {
        method: 'POST',
        headers: { authorization: `Bearer ${runtime.token}` },
        signal: AbortSignal.timeout(2_000),
      }).catch(() => undefined);
    }
  } catch {
    // 忽略
  }
  try {
    fs.rmSync(path.join(home, '.stopped'), { force: true });
  } catch {
    // 忽略
  }
  try {
    host?.dispose();
  } catch {
    // 忽略
  }
  await sleep(300);
}

try {
  await main();
  process.stdout.write(`\nP8 smoke 通过：${results.length} 项检查\n`);
  if (!keep) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  process.exit(0);
} catch (error) {
  await cleanup();
  process.stderr.write(`\nP8 smoke 失败：${error instanceof Error ? error.message : String(error)}\n`);
  if (!keep) process.stderr.write(`临时目录：${tempRoot}（加 --keep 可保留）\n`);
  process.exit(1);
}
