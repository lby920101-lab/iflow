/**
 * 验收协议端到端演练（C4 / doc/plan/acceptance-handoff.md §5）。
 *
 * 用**运行中的 iflow 服务 + 真实工人会话**走一遍：
 *   建卡 → dev 提交 → reviewer 打回 → 再派工 → dev 补证据重提 → accept
 *   → 提交人会话 ended_at 非空 / exit_reason=phase_done → 下一任务引导包无旧对话。
 *
 * 为什么需要 --yes：脚本会建卡并唤醒 dev（真花 token）。预检不会。
 *
 * 用法（在仓库根）：
 *   node scripts/e2e-acceptance.mjs --dry-run
 *   node scripts/e2e-acceptance.mjs --yes
 *   node scripts/e2e-acceptance.mjs --yes --worker dev --reviewer reviewer --timeout 300
 *
 * 前置：DSH 已重启到含 C1/C3 的新构建。/v1/health 的 pid 是**服务**进程（应与 runtime.json.pid
 *      一致），判据取它的**父进程**（DSH 宿主）的启动时间：必须晚于 plugin/service dist 下最新 .js
 *      的 mtime。只重启服务时父进程没变，会 exit 2。
 * 说明：脚本用服务 API 扮演提交人 / 评审人，不把 assignee 改派给 reviewer（避免和真实
 *      reviewer 的派工撞车）；「提交后改派仍可验收」由 C1 单测覆盖，真实 reviewer 流程按 §5 手动跑。
 *      快审返工不会新建会话；第 4 步的「首投含上次打回」由 bootstrap 端点验证，
 *      要验真实新会话，在 reject 后重启宿主 / 让工人切到别的任务再切回。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REVIEW_COLUMN_NAMES = ['待评审', '待验收'];
/** dist 树：插件 + 服务；只看 .js，排除 .map / .tsbuildinfo。 */
const DIST_TREES = [path.join('packages', 'plugin', 'dist'), path.join('packages', 'service', 'dist')];
/** 文件系统时间有秒级/时区误差，宿主比产物晚 2s 内也算新鲜。 */
const HOST_BUILD_SLACK_MS = 2_000;

export class FriendlyError extends Error {}
class ApiError extends Error {
  constructor(method, pathname, status, body) {
    super(`${method} ${pathname} → ${status} ${typeof body === 'string' ? body : JSON.stringify(body ?? '')}`);
    this.status = status;
    this.body = body;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const options = {
    home: undefined,
    slug: 'iflow',
    boardId: undefined,
    worker: 'dev',
    reviewer: 'reviewer',
    timeoutMs: 300_000,
    yes: false,
    dryRun: false,
    force: false,
    skipBuildCheck: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined) throw new FriendlyError(`${token} 缺少值`);
      index += 1;
      return value;
    };
    if (token === '--help' || token === '-h') {
      options.help = true;
      continue;
    }
    if (token === '--yes' || token === '-y') {
      options.yes = true;
      continue;
    }
    if (token === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (token === '--force') {
      options.force = true;
      continue;
    }
    if (token === '--skip-build-check') {
      options.skipBuildCheck = true;
      continue;
    }
    if (token === '--home') {
      options.home = next();
      continue;
    }
    if (token === '--slug') {
      options.slug = next();
      continue;
    }
    if (token === '--board') {
      options.boardId = next();
      continue;
    }
    if (token === '--worker') {
      options.worker = next();
      continue;
    }
    if (token === '--reviewer') {
      options.reviewer = next();
      continue;
    }
    if (token === '--timeout') {
      const value = Number(next());
      if (!Number.isFinite(value) || value < 30) throw new FriendlyError('--timeout 必须是 ≥30 的秒数');
      options.timeoutMs = value * 1000;
      continue;
    }
    throw new FriendlyError(`未知参数: ${token}`);
  }
  return options;
}

function usage() {
  process.stdout.write(`验收协议 e2e（C4）

用法:
  node scripts/e2e-acceptance.mjs --dry-run
  node scripts/e2e-acceptance.mjs --yes [选项]

选项:
  --home <dir>         IFLOW_HOME（默认 $IFLOW_HOME 或 ~/.iflow）
  --slug <slug>        项目 slug（默认 iflow）
  --board <id>         看板 id（默认自动找含「待评审」的板）
  --worker <id|name>   提交人（默认 dev）
  --reviewer <id|name> 评审人（默认 reviewer）
  --timeout <秒>       每步等待上限（默认 300）
  --yes                真跑（不传只预检，不建卡）
  --force              临时绕过：工人非 idle / 宿主构建新鲜度（留日志，不能作验收证据）
  --skip-build-check   只跳过宿主构建新鲜度检查（不推荐）
  -h, --help
`);
}

function readRuntime(home) {
  const file = path.join(home, 'runtime.json');
  if (!fs.existsSync(file)) throw new FriendlyError(`找不到 ${file}：服务没起，或 --home 不对`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function createClient(runtime) {
  const base = `http://127.0.0.1:${runtime.port}`;
  return async function api(pathname, init = {}) {
    const response = await fetch(`${base}${pathname}`, {
      ...init,
      body:
        init.body === undefined || typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
      headers: {
        authorization: `Bearer ${runtime.token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
    });
    const text = await response.text();
    let body;
    try {
      body = text.length === 0 ? undefined : JSON.parse(text);
    } catch {
      body = text;
    }
    if (!response.ok) throw new ApiError(init.method ?? 'GET', pathname, response.status, body);
    return body;
  };
}

/**
 * 查询某个 pid 的启动时间与父 pid。
 * Windows 用 Win32_Process（ParentProcessId / CreationDate），POSIX 用 ps。
 */
function queryProcessInfo(pid) {
  const options = { encoding: 'utf8', windowsHide: true, timeout: 15_000 };
  if (process.platform === 'win32') {
    const command =
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue; ` +
      `if ($null -eq $p) { throw '进程 ${pid} 不存在' }; ` +
      '[pscustomobject]@{ StartedAt = $p.CreationDate.ToUniversalTime().ToString(\'yyyy-MM-ddTHH:mm:ss.fffZ\'); ' +
      'ParentPid = [int]$p.ParentProcessId } | ConvertTo-Json -Compress';
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options).trim();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`无法解析进程查询输出：${JSON.stringify(raw)}`);
    }
    const startedAt = new Date(parsed?.StartedAt);
    if (Number.isNaN(startedAt.getTime())) {
      throw new Error(`无法解析进程启动时间：${JSON.stringify(parsed?.StartedAt)}`);
    }
    return { startedAt, parentPid: Number(parsed?.ParentPid) };
  }
  const raw = execFileSync('ps', ['-o', 'ppid=,lstart=', '-p', String(pid)], options).trim();
  const match = /^(\d+)\s+(.+)$/u.exec(raw);
  if (!match) throw new Error(`无法解析 ps 输出：${JSON.stringify(raw)}`);
  const startedAt = new Date(match[2]);
  if (Number.isNaN(startedAt.getTime())) throw new Error(`无法解析 ps 启动时间：${JSON.stringify(match[2])}`);
  return { startedAt, parentPid: Number(match[1]) };
}

function processQueryHint(pid) {
  return process.platform === 'win32'
    ? `Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" | Select-Object ParentProcessId,CreationDate，` +
        '再对父 pid 执行 Get-Process -Id <父 pid> | Select-Object StartTime'
    : `ps -o ppid=,lstart= -p ${pid}，再对父 pid 执行 ps -o lstart= -p <父 pid>`;
}

function firstLine(error) {
  return String(error instanceof Error ? error.message : error).split(/\r?\n/u)[0];
}

function toDate(value, label) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${label} 无法解析为时间：${JSON.stringify(value)}`);
  return date;
}

/**
 * runtime.json.pid（服务进程）→ 父进程（DSH 宿主）及其启动时间。
 * servicePid 由 /v1/health 返回（活服务的自称 pid），必须与 runtime.json.pid 一致。
 * pid 缺失 / 进程不存在 / 父进程或时间取不到都抛 FriendlyError（exit 2），不静默放行。
 * 只重启服务时 pid 会变新，但父进程（宿主）的 pid 与启动时间不变。
 */
export function resolveHostProcess(runtime, { servicePid, queryProcess = queryProcessInfo } = {}) {
  if (!Number.isInteger(servicePid) || servicePid <= 0) {
    throw new FriendlyError(
      `缺少 /v1/health 返回的服务 pid（读到 ${JSON.stringify(servicePid)}），无法定位 DSH 宿主进程。` +
        `先确认服务是新构建且 /v1/health 带 pid；查询方式：${processQueryHint('<pid>')}。` +
        '不要用 --force 掩盖。',
    );
  }
  const runtimePid = runtime?.pid;
  if (runtimePid !== undefined && runtimePid !== servicePid) {
    throw new FriendlyError(
      `runtime.json.pid=${JSON.stringify(runtimePid)} 与 /v1/health 的服务 pid=${servicePid} 不一致` +
        '（runtime.json 过期或不是这个服务写的），无法确认宿主。' +
        `查询方式：${processQueryHint(servicePid)}。先重启 DSH 宿主；不要用 --force 掩盖。`,
    );
  }
  try {
    // 注入查询函数（单测 / 诊断）时跳过系统探测。
    if (queryProcess === queryProcessInfo) process.kill(servicePid, 0);
  } catch (error) {
    if (error?.code === 'ESRCH') {
      throw new FriendlyError(
        `服务 pid=${servicePid}（/v1/health）已不存在，无法定位 DSH 宿主。` +
          `查询方式：${processQueryHint(servicePid)}。先重启 DSH 宿主；不要用 --force 掩盖。`,
      );
    }
    // EPERM 等：进程可能还活着，继续尝试查父进程。
  }
  let service;
  try {
    service = queryProcess(servicePid);
  } catch (error) {
    throw new FriendlyError(
      `无法读取服务进程 pid=${servicePid} 的信息（查询方式：${processQueryHint(servicePid)}）：` +
        `${firstLine(error)}。先确认 DSH 宿主在跑；不要用 --force 掩盖。`,
    );
  }
  let serviceStartedAt;
  try {
    serviceStartedAt = toDate(service?.startedAt, `服务进程 pid=${servicePid} 的启动时间`);
  } catch (error) {
    throw new FriendlyError(`服务进程 pid=${servicePid} 的启动时间解析失败：${firstLine(error)}。`);
  }
  const hostPid = service?.parentPid;
  if (!Number.isInteger(hostPid) || hostPid <= 0 || hostPid === servicePid) {
    throw new FriendlyError(
      `无法从服务进程 pid=${servicePid} 解析出 DSH 宿主（父进程）pid（读到 ${JSON.stringify(hostPid)}）。` +
        `查询方式：${processQueryHint(servicePid)}。先重启 DSH 宿主；不要用 --force 掩盖。`,
    );
  }
  let host;
  try {
    host = queryProcess(hostPid);
  } catch (error) {
    throw new FriendlyError(
      `无法读取 DSH 宿主进程 pid=${hostPid}（服务 pid=${servicePid} 的父进程）的信息` +
        `（查询方式：${processQueryHint(servicePid)}）：${firstLine(error)}。` +
        '宿主可能已退出或 pid 被复用；先重启 DSH 宿主，不要用 --force 掩盖。',
    );
  }
  let hostStartedAt;
  try {
    hostStartedAt = toDate(host?.startedAt, `DSH 宿主 pid=${hostPid} 的启动时间`);
  } catch (error) {
    throw new FriendlyError(`DSH 宿主进程 pid=${hostPid} 的启动时间解析失败：${firstLine(error)}。`);
  }
  // 宿主是父进程，正常应早于服务启动；晚于服务说明父子关系取错或 pid 复用。
  if (hostStartedAt.getTime() > serviceStartedAt.getTime() + HOST_BUILD_SLACK_MS) {
    throw new FriendlyError(
      `DSH 宿主 pid=${hostPid} 启动于 ${hostStartedAt.toISOString()}，晚于服务 pid=${servicePid} 的 ` +
        `${serviceStartedAt.toISOString()}，父子关系可疑（可能 pid 复用）。` +
        `查询方式：${processQueryHint(servicePid)}。先重启 DSH 宿主；不要用 --force 掩盖。`,
    );
  }
  return { servicePid, serviceStartedAt, hostPid, hostStartedAt };
}

function collectJsFiles(dir, files) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // 某棵树不存在不致命，另一棵有产物即可
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, files);
    else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.js') files.push(full);
  }
}

/** plugin/service dist 树下所有 .js 的最大 mtime；不把 .map / .tsbuildinfo 算进去。 */
export function findNewestDistArtifact(root = repoRoot) {
  const files = [];
  for (const rel of DIST_TREES) collectJsFiles(path.join(root, rel), files);
  let newest;
  for (const file of files) {
    const stat = fs.statSync(file);
    if (!newest || stat.mtimeMs > newest.mtimeMs) newest = { file, mtimeMs: stat.mtimeMs };
  }
  return newest;
}

/**
 * 预检：DSH 宿主（/v1/health 返回的服务 pid 的父进程）启动时间必须晚于 dist 里最新的 .js。
 * 只重启服务时服务 pid/startedAt 会变新，但宿主没重启、插件仍是旧代码——必须 exit 2。
 * 失败时若服务启动晚于最新产物，可判定为「宿主旧 + 服务新」，给出只重启服务的提示。
 */
export function checkFreshBuild(runtime, options = {}) {
  const { skip = false, force = false, root = repoRoot, queryProcess, servicePid } = options;
  const log = options.log ?? ((line) => process.stdout.write(`${line}\n`));
  if (skip) {
    log('! --skip-build-check：跳过宿主构建新鲜度预检（不推荐；结果不能作为验收证据）');
    return;
  }
  if (force) {
    log('! --force：跳过宿主构建新鲜度预检（临时绕过；结果不能作为验收证据）');
    return;
  }
  const host = resolveHostProcess(runtime, { servicePid, queryProcess });
  const newest = findNewestDistArtifact(root);
  if (!newest) {
    throw new FriendlyError(
      '找不到构建产物：packages/plugin/dist 与 packages/service/dist 下没有 .js。' +
        '先构建（node scripts/build.mjs）并重启 DSH 宿主；不要用 --force 掩盖。',
    );
  }
  if (newest.mtimeMs > host.hostStartedAt.getTime() + HOST_BUILD_SLACK_MS) {
    const artifact = path.relative(root, newest.file);
    const serviceStartedAfterBuild = host.serviceStartedAt.getTime() > newest.mtimeMs;
    const serviceHint = serviceStartedAfterBuild
      ? `服务 pid=${host.servicePid} 启动于 ${host.serviceStartedAt.toISOString()}，晚于最新产物：` +
        '疑似只重启了服务，插件仍是旧代码。'
      : '';
    throw new FriendlyError(
      `构建产物比 DSH 宿主进程新，宿主加载的仍是旧代码。\n` +
        `  服务 pid=${host.servicePid}（/v1/health，且与 runtime.json.pid 一致）的父进程即 DSH 宿主 pid=${host.hostPid}。\n` +
        `  宿主 pid=${host.hostPid} 启动于 ${host.hostStartedAt.toISOString()}` +
        `（查询方式：${processQueryHint(host.servicePid)}）。\n` +
        `  最新 .js：${artifact} mtime=${new Date(newest.mtimeMs).toISOString()}` +
        '（取 plugin/service dist 下所有 .js 的最大值，不看 .map/.tsbuildinfo）。\n' +
        (serviceHint ? `  ${serviceHint}\n` : '') +
        '先重启 DSH 宿主再跑；--force 只能临时绕过且会留日志，不能作为验收证据。',
    );
  }
  log(
    `✓ 构建新鲜：DSH 宿主 pid=${host.hostPid}（服务 pid=${host.servicePid} 的父进程）启动于 ` +
      `${host.hostStartedAt.toISOString()}，最新 .js 是 ${path.relative(root, newest.file)}` +
      `（${new Date(newest.mtimeMs).toISOString()}）`,
  );
}

function findColumn(columns, names, label) {
  const column = columns.find((item) => names.includes(item.name));
  if (!column) {
    throw new FriendlyError(
      `看板缺少「${names.join('/')}」列（现有：${columns.map((item) => item.name).join('、')}）；` +
        `先确认 ${label} 看板，或按 plan §7 用 --board 指定。`,
    );
  }
  return column;
}

function sortByAt(items) {
  return [...items].sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  const home = path.resolve(options.home ?? process.env.IFLOW_HOME ?? path.join(os.homedir(), '.iflow'));
  const runtime = readRuntime(home);
  const api = createClient(runtime);

  process.stdout.write(`验收协议 e2e：home=${home} port=${runtime.port} project=${options.slug}\n`);
  const health = await api('/v1/health');
  if (!health || health.ok === false) throw new FriendlyError('服务 health 不正常');
  const project = await api(`/v1/projects/${encodeURIComponent(options.slug)}`);
  if (!project?.id) throw new FriendlyError(`项目 ${options.slug} 不存在`);

  const boards = await api(`/v1/projects/${encodeURIComponent(options.slug)}/boards`);
  const boardSummaries = options.boardId
    ? boards.items.filter((item) => item.id === options.boardId)
    : boards.items;
  if (boardSummaries.length === 0) throw new FriendlyError('没有可用看板');
  let board;
  let columns;
  for (const summary of boardSummaries) {
    const detail = await api(
      `/v1/projects/${encodeURIComponent(options.slug)}/boards/${encodeURIComponent(summary.id)}`,
    );
    if (REVIEW_COLUMN_NAMES.some((name) => detail.columns.some((column) => column.name === name))) {
      board = detail.board;
      columns = detail.columns;
      break;
    }
  }
  if (!board) throw new FriendlyError(`找不到含「待评审/待验收」列的看板（--board 指定）`);

  const todoColumn = findColumn(columns, ['待办'], '待办');
  const doingColumn = findColumn(columns, ['进行中'], '进行中');
  const reviewColumn = findColumn(columns, REVIEW_COLUMN_NAMES, '评审');

  const workers = (await api(`/v1/projects/${encodeURIComponent(options.slug)}/workers`)).items;
  const byRef = (ref) => workers.find((item) => item.id === ref || item.name === ref);
  const worker = byRef(options.worker);
  const reviewer = byRef(options.reviewer);
  if (!worker) throw new FriendlyError(`找不到工人 ${options.worker}`);
  if (!reviewer) throw new FriendlyError(`找不到评审人 ${options.reviewer}`);
  if (worker.id === reviewer.id) throw new FriendlyError('提交人和评审人不能是同一个工人');
  if (!worker.workspacePath) throw new FriendlyError(`工人 ${worker.name} 没有 workspacePath`);

  checkFreshBuild(runtime, {
    skip: options.skipBuildCheck,
    force: options.force,
    servicePid: health?.pid,
  });
  if (worker.status !== 'idle') {
    if (!options.force) {
      throw new FriendlyError(
        `工人 ${worker.name} 当前 status=${worker.status}，不是 idle；等它空下来，或加 --force 强制派工。`,
      );
    }
    process.stdout.write(`! --force：工人 ${worker.name} status=${worker.status}，仍然派工\n`);
  }

  process.stdout.write(
    `预检通过：board=${board.name}（${board.id}）worker=${worker.name}（${worker.id}，status=${worker.status}）` +
      ` reviewer=${reviewer.name}（${reviewer.id}）\n`,
  );

  if (options.dryRun || !options.yes) {
    process.stdout.write('\n干跑：不建卡、不派工。确认无误后加 --yes 真跑。\n');
    return;
  }

  const runId = `${new Date().toISOString().replace(/[-:]/gu, '').replace(/\..+$/u, '')}-${Math.random()
    .toString(16)
    .slice(2, 6)}`;
  const demoRel = `.iflow/e2e/${runId}.md`;
  const demoFile = path.join(worker.workspacePath, ...demoRel.split('/'));
  fs.mkdirSync(path.dirname(demoFile), { recursive: true });

  const baseDetail = [
    '## 目标',
    `在 \`${demoRel}\` 写入一行 \`ok\`，然后提交验收。`,
    '',
    '## 验收标准',
    '- [ ] 文件存在且含 `ok`',
    '- [ ] 用 board_submit_card 提交：files 含该文件，verification 含读取命令',
    '',
    '## 决策与踩坑',
    '无',
    '',
    '## 提交证据',
    '- commit：未提交（工作区）',
    '- 文件：',
    '- 验证：',
    '- 未验证：无',
  ].join('\n');

  const boardBase = `/v1/projects/${encodeURIComponent(options.slug)}/boards/${encodeURIComponent(board.id)}`;
  const card = await api(`${boardBase}/cards`, {
    method: 'POST',
    body: {
      title: `[e2e] 验收协议演练 ${runId}`,
      detail: baseDetail,
      columnId: doingColumn.id,
      assignee: worker.id,
      actor: 'user',
    },
  });
  const cardBase = `${boardBase}/cards/${encodeURIComponent(card.id)}`;
  const activityBase = `${boardBase}/activity?limit=100&cardId=${encodeURIComponent(card.id)}`;
  process.stdout.write(`✓ 1 建卡并派工：${card.id}（rev=${card.rev}）\n`);

  const getCard = () => api(cardBase);
  const getActivity = async () => (await api(activityBase)).items;
  const submitterSessions = () =>
    api(`/v1/projects/${encodeURIComponent(options.slug)}/workers/${encodeURIComponent(worker.id)}/sessions`);

  const patchCard = async (body, actor) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await getCard();
      try {
        return await api(cardBase, { method: 'PATCH', body: { ...body, rev: latest.rev, actor } });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        await sleep(500);
      }
    }
    throw new FriendlyError('改卡连续 409：有别的工人同时在改这张卡');
  };

  const waitForActivity = async (action, afterId, label) => {
    const deadline = Date.now() + options.timeoutMs;
    let lastReport = 0;
    while (Date.now() < deadline) {
      const items = sortByAt(await getActivity());
      const match = items.filter((item) => item.action === action && item.id !== afterId).at(-1);
      if (match) return match;
      if (Date.now() - lastReport > 15_000) {
        process.stdout.write(`  …等待 ${label}（${Math.round((Date.now() - (deadline - options.timeoutMs)) / 1000)}s）\n`);
        lastReport = Date.now();
      }
      await sleep(3_000);
    }
    const latest = sortByAt(await getActivity()).at(-1);
    throw new FriendlyError(
      `等待 ${label} 超时（${options.timeoutMs / 1000}s）；卡 ${card.id} 最新活动 ` +
        `${latest?.action ?? '无'}${latest?.at ? `@${latest.at}` : ''}。` +
        '常见原因：工人没走 board_submit_card（手动移列）、工人没被唤醒、或卡在别的任务。',
    );
  };

  const firstSubmit = await waitForActivity('submitted', undefined, `工人 ${worker.name} 提交`);
  let current = await getCard();
  if (current.status !== 'open' || current.columnId !== reviewColumn.id) {
    throw new FriendlyError(`提交后状态不对：status=${current.status} column=${current.columnId}（应 open/待评审）`);
  }
  const evidence = firstSubmit.detail?.evidence;
  if (!evidence || !Array.isArray(evidence.files) || evidence.files.length === 0) {
    throw new FriendlyError('submitted 活动缺少 evidence.files');
  }
  if (!Array.isArray(evidence.verification) || evidence.verification.length === 0) {
    throw new FriendlyError('submitted 活动缺少 evidence.verification');
  }
  if (!Array.isArray(evidence.unverified)) throw new FriendlyError('submitted 活动缺少显式 evidence.unverified');
  if (!fs.existsSync(demoFile)) throw new FriendlyError(`第一次提交但文件不存在：${demoFile}`);
  process.stdout.write(`✓ 2 提交：rev=${current.rev} files=${evidence.files.length} verification=${evidence.verification.length}\n`);

  // 脚本自己扮演评审人，不把 assignee 改派给 reviewer——改派会唤醒真实 reviewer，
  // 与脚本的 review 撞车。这里直接打服务门禁，验证「作者不能自验」。
  try {
    const latest = await getCard();
    await api(`${cardBase}/review`, {
      method: 'POST',
      body: { rev: latest.rev, verdict: 'rejected', note: 'self-review probe', actor: worker.id },
    });
    throw new FriendlyError('作者自验没有被拒：D3 门禁失效');
  } catch (error) {
    if (error instanceof FriendlyError) throw error;
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
  }
  process.stdout.write('✓ 3 作者自验被拒：403（D3）\n');

  const rejectNote =
    `打回：请在同一个文件补一行 \`boundary: ok\`，并在提交证据的「验证」里给出读取该行的命令。` +
    `（e2e ${runId}）`;
  const reviewOnce = async (verdict, note) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await getCard();
      try {
        return await api(`${cardBase}/review`, {
          method: 'POST',
          body: { rev: latest.rev, verdict, note, evidenceRefs: [`e2e:${runId}`], actor: reviewer.id },
        });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        await sleep(500);
      }
    }
    throw new FriendlyError('review 连续 409：有别的工人同时在改这张卡');
  };

  current = await reviewOnce('rejected', rejectNote);
  if (current.status !== 'open' || current.columnId !== doingColumn.id) {
    throw new FriendlyError(`打回后状态不对：status=${current.status} column=${current.columnId}（应 open/进行中）`);
  }
  let activities = sortByAt(await getActivity());
  let latestReview = [...activities].reverse().find((item) => item.action === 'reviewed');
  if (latestReview?.detail?.verdict !== 'rejected' || latestReview?.detail?.attempt !== 2) {
    throw new FriendlyError(`打回活动不对：${JSON.stringify(latestReview?.detail)}（应 rejected/attempt=2，即下一轮）`);
  }
  process.stdout.write('✓ 4 打回：verdict=rejected attempt=2（下一轮），卡回进行中\n');

  // 热会话返工的派工文本只带卡 detail（截断到 800 字符），把返工要求放在「提交证据」前，
  // 避免证据一长就被截掉；dev 下一次派工才看得到。
  current = await getCard();
  const reworkBlock =
    `## 上次打回（第 2 次尝试）\n- 原因：${rejectNote}\n` +
    '- 要求：补边界用例后重新 board_submit_card。\n\n';
  const evidenceHeading = current.detail.indexOf('## 提交证据');
  const reworkDetail =
    evidenceHeading >= 0
      ? `${current.detail.slice(0, evidenceHeading)}${reworkBlock}${current.detail.slice(evidenceHeading)}`
      : `${current.detail.trimEnd()}\n\n${reworkBlock}`;
  await patchCard({ assignee: null }, reviewer.id);
  await patchCard({ detail: reworkDetail, assignee: worker.id }, reviewer.id);
  process.stdout.write('✓ 5 再派工：返工要求已写进卡 detail（热会话不新建，慢审用它当首投）\n');

  const bootstrap = await api(
    `/v1/projects/${encodeURIComponent(options.slug)}/workers/${encodeURIComponent(worker.id)}/bootstrap?taskKey=${encodeURIComponent(`card:${card.id}`)}`,
  );
  if (!bootstrap?.text?.includes('## 上次打回') || !bootstrap?.sections || bootstrap.sections.rework <= 0) {
    throw new FriendlyError('reject 后引导包没有「上次打回」段（C2 未生效或取错卡）');
  }
  if (!bootstrap.text.includes('boundary: ok')) throw new FriendlyError('引导包「上次打回」段没有打回原因');
  process.stdout.write(`✓ 6 引导包含上次打回：rework=${bootstrap.sections.rework} 字符（慢审新会话首投即此段）\n`);

  const secondSubmit = await waitForActivity('submitted', firstSubmit.id, `工人 ${worker.name} 返工后再次提交`);
  current = await getCard();
  if (current.status !== 'open' || current.columnId !== reviewColumn.id) {
    throw new FriendlyError(`返工提交后状态不对：status=${current.status} column=${current.columnId}`);
  }
  const secondEvidence = secondSubmit.detail?.evidence;
  if (!secondEvidence || !Array.isArray(secondEvidence.files) || secondEvidence.files.length === 0) {
    throw new FriendlyError('返工提交活动缺少 evidence.files');
  }
  const demoText = fs.existsSync(demoFile) ? fs.readFileSync(demoFile, 'utf8') : '';
  if (!/boundary:\s*ok/iu.test(demoText)) {
    throw new FriendlyError(`返工文件没有 boundary: ok：${demoFile}`);
  }
  process.stdout.write(
    `✓ 7 补证据重提：rev=${current.rev}，files=${secondEvidence.files.length}，文件含 boundary: ok\n`,
  );

  const beforeAccept = new Date().toISOString();
  const reviewerSessionsBefore = new Set(
    (await api(`/v1/projects/${encodeURIComponent(options.slug)}/workers/${encodeURIComponent(reviewer.id)}/sessions`)).items.map(
      (session) => session.sessionId,
    ),
  );
  current = await reviewOnce('accepted', `通过：已补 boundary 用例；attempt=2，e2e ${runId}`);
  if (current.status !== 'done') throw new FriendlyError(`accept 后 status=${current.status}（应 done）`);
  const doneColumn = columns.find((column) => column.name === '已完成');
  if (doneColumn && current.columnId !== doneColumn.id) {
    throw new FriendlyError(`accept 后列=${current.columnId}（应「已完成」）`);
  }
  activities = sortByAt(await getActivity());
  latestReview = [...activities].reverse().find((item) => item.action === 'reviewed');
  if (latestReview?.detail?.verdict !== 'accepted' || latestReview?.detail?.attempt !== 2) {
    throw new FriendlyError(`accept 活动不对：${JSON.stringify(latestReview?.detail)}（应 accepted/attempt=2）`);
  }
  process.stdout.write('✓ 8 验收通过：status=done，attempt=2，已移「已完成」\n');

  const deadline = Date.now() + options.timeoutMs;
  let ended;
  while (Date.now() < deadline) {
    const sessions = (await submitterSessions()).items;
    ended = sessions
      .filter(
        (session) =>
          session.exitReason === 'phase_done' &&
          session.endedAt !== null &&
          new Date(session.endedAt).getTime() >= new Date(beforeAccept).getTime() - 2_000,
      )
      .sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt)))[0];
    if (ended) break;
    await sleep(2_000);
  }
  if (!ended) {
    const sessions = (await submitterSessions()).items.slice(0, 5);
    throw new FriendlyError(
      `accept 后等不到提交人会话 exit_reason=phase_done（${options.timeoutMs / 1000}s）。` +
        `最近会话：${JSON.stringify(sessions)}。` +
        '检查：DSH 是否新构建；插件日志是否有 skip session end / taskRef 不匹配；提交人是否就是该会话。',
    );
  }
  process.stdout.write(
    `✓ 9 提交人会话收尾：${ended.sessionId} ended_at=${ended.endedAt} exit_reason=${ended.exitReason}\n`,
  );

  const reviewerSessionsAfter = (
    await api(`/v1/projects/${encodeURIComponent(options.slug)}/workers/${encodeURIComponent(reviewer.id)}/sessions`)
  ).items;
  const reviewerEnded = reviewerSessionsAfter.filter(
    (session) =>
      !reviewerSessionsBefore.has(session.sessionId) &&
      session.exitReason === 'phase_done' &&
      session.endedAt !== null &&
      new Date(session.endedAt).getTime() >= new Date(beforeAccept).getTime() - 2_000,
  );
  if (reviewerEnded.length > 0) {
    throw new FriendlyError(`评审人被误关会话：${JSON.stringify(reviewerEnded)}（session_end 目标错）`);
  }
  process.stdout.write('✓ 10 评审人没有被 session_end 误关\n');

  // 下一步：查一张新卡的引导包，确认只有当前卡、没有上一次打回。
  const nextCard = await api(`${boardBase}/cards`, {
    method: 'POST',
    body: {
      title: `[e2e] 下一任务探针 ${runId}`,
      detail:
        '## 目标\n只用于验证下一任务的新会话引导包，不派工。\n\n## 验收标准\n- [ ] 无\n\n## 决策与踩坑\n无\n\n## 提交证据\n- commit：无\n- 文件：无\n- 验证：无\n- 未验证：无',
      columnId: todoColumn.id,
      actor: 'user',
    },
  });
  const nextBootstrap = await api(
    `/v1/projects/${encodeURIComponent(options.slug)}/workers/${encodeURIComponent(worker.id)}/bootstrap?taskKey=${encodeURIComponent(`card:${nextCard.id}`)}`,
  );
  if (!nextBootstrap?.text?.includes(nextCard.title)) {
    throw new FriendlyError('下一任务引导包不含新卡');
  }
  if (nextBootstrap.text.includes('## 上次打回') || nextBootstrap.sections?.rework > 0) {
    throw new FriendlyError('下一任务引导包仍带「上次打回」（新任务不应带）');
  }
  if (nextBootstrap.text.includes(card.title)) {
    throw new FriendlyError('下一任务引导包仍含上一张卡（应只含当前卡）');
  }
  await api(`${boardBase}/cards/${encodeURIComponent(nextCard.id)}/archive`, {
    method: 'POST',
    body: { rev: nextCard.rev, actor: 'user' },
  });
  process.stdout.write('✓ 11 下一任务引导包：只含新卡，无上次打回 / 旧卡\n');

  process.stdout.write(
    `\n通过：卡 ${card.id}（attempt=2）→ done；提交人会话 ${ended.sessionId} 已 phase_done。\n` +
      `演示文件：${demoFile}\n`,
  );
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (invokedDirectly) {
  try {
    await main();
  } catch (error) {
    if (error instanceof FriendlyError) {
      process.stderr.write(`\n✗ ${error.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`\n✗ ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
