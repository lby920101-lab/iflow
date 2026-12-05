/**
 * T4.8 真机验证：注入一次可重试的 LLM 失败，实测
 *   ① 同一 step 重试会让 `(turn, step)` 坐标重复；
 *   ② `sessionId + seq` 在每个会话内唯一；
 *   ③ usage 的 `totalTokens` 含 cache，必须分列计价。
 *
 * 运行: node spike/t4/run.mjs
 *
 * 隔离：临时 `DSH_HOME`（复制 iflow-dev 四文件 + 凭据 + 插件 junction），
 * `IFLOW_HOME` 也指向临时目录；不碰日用 GUI 与服务。宿主跑完即 kill。
 * 证据：docs/adr/evidence/t4.8.json。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshCliCommand, dshHome, hashDesktopProfile, profileDir } from '../../scripts/lib/dsh.mjs';
import { until } from '../lib/proc.mjs';

const here = import.meta.dirname;
// 当前进程可能带着 DSH 的 checkout 路径（DSH_INSTALL_DIR 指向 app.asar 内部）；
// spike 要的是安装目录本身，先清掉这两个覆盖项。
delete process.env.DSH_INSTALL_DIR;
delete process.env.DSH_EXE;
const port = Number(process.env.IFLOW_SPIKE_PORT ?? 6148);
const sourceHome = dshHome();
const tag = 'iflow-t4';
// 数据目录放系统临时区：工作区沙箱允许写已有目录里的文件，但不允许新建子目录。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-t48-data-'));
const workDir = path.join(dataDir, 't48-work');
const pluginEntry = path.join(here, 'plugin', 'index.js');
const evidenceFile = path.join(repoRoot, 'docs', 'adr', 'evidence-t4.8.json');
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-t48-dsh-'));

const evidence = {
  phase: 'T4.8',
  startedAt: new Date().toISOString(),
  command: 'node spike/t4/run.mjs',
  isolatedDshHome: tempHome,
  sourceDshHome: sourceHome,
  hostCommand: '',
  sessionId: null,
  checks: [],
  summary: null,
  hostStderrTail: [],
};
const results = [];

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
  return ok;
}

/**
 * 独立 DSH_HOME：只保留 bundle 列表，profile patch 置空。
 * 不复制日用 profile 的 cordis.patch.yml（它引用了 `@iflow/plugin`，临时 home 里没有
 * 该 junction），避免为了跑一个 spike 去创建符号链接。
 */
function prepareHome() {
  const sourceProfile = profileDir('iflow-dev', sourceHome);
  const targetProfile = profileDir('iflow-dev', tempHome);
  fs.mkdirSync(targetProfile, { recursive: true });
  for (const name of ['package.json', 'pnpm-workspace.yaml']) {
    const from = path.join(sourceProfile, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(targetProfile, name));
  }
  fs.writeFileSync(
    path.join(targetProfile, 'cordis.yml'),
    '# T4.8 spike 临时 profile：入口为空，组件由 package.json bundles + --patch 叠加。\n[]\n',
  );
  fs.writeFileSync(path.join(targetProfile, 'cordis.patch.yml'), '# T4.8 spike 临时 profile：无额外 patch。\n[]\n');
  const credentials = path.join(sourceHome, '.credentials.yaml');
  if (fs.existsSync(credentials)) fs.copyFileSync(credentials, path.join(tempHome, '.credentials.yaml'));
  for (const dir of ['sessions', 'storages', 'cache', 'attachments']) {
    fs.mkdirSync(path.join(tempHome, dir), { recursive: true });
  }
  return targetProfile;
}

function writePatchLayer() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  const pluginUrl = pathToFileURL(pluginEntry).href;
  const patchFile = path.join(dataDir, 'patch-t48.yml');
  const lines = [
    '# 由 spike/t4/run.mjs 生成：临时挂载 T4.8 验证插件（假 provider + 注入一次重试）。',
    '- insert:',
  ];
  if (process.env.T48_FORCE_AGENT_LOOP === '1') {
    lines.push(
      '    # 诊断用：临时 profile 里 agent-loop 没有注册 factory 时，显式再挂一次。',
      '    - id: agent-loop-t48',
      "      name: '@deepseek-ai/dsh-agent-loop'",
      '      config:',
      '        agents: []',
    );
  }
  lines.push(
    '    - id: iflow-t4-spike',
    `      name: ${JSON.stringify(pluginUrl)}`,
    '      config:',
    `        tag: ${JSON.stringify('t4')}`,
    `        scenario: ${JSON.stringify('t48')}`,
    `        cwd: ${JSON.stringify(workDir.replaceAll('\\', '/'))}`,
    '',
  );
  fs.writeFileSync(patchFile, lines.join('\n'));
  return patchFile;
}

/**
 * 宿主进程启动器：stdout/stderr **重定向到文件**，不走管道。
 *
 * 原因：受限沙箱里「父进程用 piped stdio 抓子进程输出」会 EPERM；把输出写文件、
 * 父进程轮询文件即可拿到同样的行，且不依赖命名管道。
 */
function spawnHostToFiles(command, args, options) {
  const outFd = fs.openSync(options.outFile, 'w');
  const errFd = fs.openSync(options.errFile, 'w');
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', outFd, errFd],
    windowsHide: true,
  });
  fs.closeSync(outFd);
  fs.closeSync(errFd);
  let exitInfo = null;
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal, at: Date.now() };
  });
  const readFileLines = (file, stream) =>
    fs.existsSync(file)
      ? fs
          .readFileSync(file, 'utf8')
          .split(/\r?\n/)
          .filter((line) => line.length > 0)
          .map((line) => ({ stream, line }))
      : [];
  const lines = () => [...readFileLines(options.outFile, 'stdout'), ...readFileLines(options.errFile, 'stderr')];
  return {
    child,
    get exit() {
      return exitInfo;
    },
    lines,
    async waitFor(regex, timeoutMs = 60_000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = lines().find((entry) => regex.test(entry.line));
        if (hit) return hit.line;
        if (exitInfo) throw new Error(`进程已退出（code=${exitInfo.code}），未等到 ${regex}`);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      throw new Error(`等待 ${regex} 超时（${timeoutMs}ms）`);
    },
    stop() {
      if (!exitInfo) child.kill();
      return new Promise((resolve) => {
        if (exitInfo) return resolve(exitInfo);
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
    },
  };
}

function parseSteps(host) {
  const prefix = `[${tag}] `;
  const steps = [];
  for (const entry of host.lines()) {
    if (!entry.line.startsWith(prefix)) continue;
    const raw = entry.line.slice(prefix.length);
    try {
      steps.push(JSON.parse(raw));
    } catch {
      steps.push({ step: 'unparsed', raw });
    }
  }
  return steps;
}

async function portFree() {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(400) });
    return false;
  } catch {
    return true;
  }
}

function fmtCents(value) {
  return (value / 100).toFixed(4);
}

async function main() {
  process.stdout.write(`\nT4.8 · LLM 重试与账本幂等键实测\nDSH_HOME=${tempHome}\nwork=${workDir}\n\n`);
  const before = hashDesktopProfile(sourceHome);
  prepareHome();
  const patchFile = writePatchLayer();
  const iflowHome = path.join(tempHome, 'iflow-home');
  const command = dshCliCommand(
    ['--profile', 'iflow-dev', '--patch', patchFile, '--port', String(port), '--no-open'],
    { home: tempHome, cwd: repoRoot, env: { IFLOW_HOME: iflowHome } },
  );
  evidence.hostCommand = `DSH_HOME=${tempHome} node scripts/dsh.mjs --profile iflow-dev --patch ${patchFile} --port ${port} --no-open`;

  const freeAtStart = await portFree();
  check('T4.8.0-port-free-at-start', freeAtStart, `127.0.0.1:${port} ${freeAtStart ? '空闲' : '被占用'}`);
  if (!freeAtStart) return finish();

  let host;
  let failure = null;
  let readyLine = null;
  try {
    host = spawnHostToFiles(command.command, command.args, {
      env: command.env,
      cwd: command.cwd,
      outFile: path.join(dataDir, 'host.out.log'),
      errFile: path.join(dataDir, 'host.err.log'),
    });
    readyLine = await host.waitFor(/dsh web: http:\/\/127\.0\.0\.1:\d+\/\?token=/, 120_000);
    await host.waitFor(new RegExp(`^\\[${tag}\\] \\{"step":"done"`), 120_000);
    await until(
      () => parseSteps(host).some((step) => step.step === 't48-summary'),
      { timeoutMs: 5_000, intervalMs: 100, label: 't48-summary parsed' },
    );
  } catch (error) {
    failure = error;
  } finally {
    if (host) {
      await host.stop();
      try {
        await until(() => portFree(), { timeoutMs: 20_000, intervalMs: 200, label: `port ${port} released` });
        evidence.portReleased = true;
      } catch {
        evidence.portReleased = false;
      }
      evidence.hostExit = host.exit ?? null;
      evidence.hostStderrTail = host
        .lines()
        .filter((entry) => entry.stream === 'stderr')
        .slice(-40)
        .map((entry) => entry.line);
    }
  }

  const steps = host ? parseSteps(host) : [];
  const summary = steps.find((step) => step.step === 't48-summary') ?? null;
  const errorStep = steps.find((step) => step.step === 'error') ?? null;
  evidence.summary = summary;
  evidence.sessionId = summary?.sessionId ?? null;

  if (failure) {
    process.stdout.write(`\n宿主/等待失败: ${String(failure)}\n`);
    process.stdout.write(`\n宿主 stderr 尾部:\n${evidence.hostStderrTail.join('\n')}\n`);
  }

  const retryEvents = summary?.retryEvents ?? [];
  const retryStarted = summary?.retryStartedEvents ?? [];
  const coordinates = summary?.coordinates ?? [];
  const maxCoordinateRows = coordinates.reduce((max, item) => Math.max(max, item.kinds.length), 0);
  const bothKinds = coordinates.some(
    (item) => item.kinds.includes('assistant/attempt') && item.kinds.includes('assistant/message'),
  );
  const usageMessages = summary?.usageMessages ?? [];
  const ledgerIds = summary?.ledgerIds ?? [];
  const cacheSplit = summary?.cacheSplit ?? null;

  check(
    'T4.8.1-host-and-plugin',
    Boolean(readyLine) && summary !== null && errorStep === null,
    summary ? `宿主就绪；会话 ${summary.sessionId}；事件 ${summary.totalEvents} 条` : `failure=${String(failure ?? '')}`,
  );
  check(
    'T4.8.2-retry-induced',
    retryEvents.length >= 1 && retryStarted.length >= 1 && summary?.llmCalls === 2,
    `llm 调用 ${summary?.llmCalls} 次；llm/retry=${retryEvents.length}（retry=${retryEvents[0]?.retry} code=${retryEvents[0]?.code} delay=${retryEvents[0]?.delayMs}ms）；llm/retry-started=${retryStarted.length}；坐标 turn=${retryEvents[0]?.turn}/step=${retryEvents[0]?.step}`,
  );
  check(
    'T4.8.3-turn-step-repeats',
    maxCoordinateRows >= 2 && bothKinds,
    coordinates
      .map((item) => `turn${item.turn}/step${item.step}: ${item.kinds.join('+')} seq=[${item.seqs.join(',')}]`)
      .join('；') || '无 assistant 事件',
  );
  check(
    'T4.8.4-session-seq-unique',
    summary?.seqUnique === true && summary.distinctSeqs === summary.totalEvents,
    `seq 唯一 ${summary?.distinctSeqs}/${summary?.totalEvents}；usage 行 ${usageMessages.length} 条，账本 id 去重后 ${new Set(ledgerIds.map((item) => item.ledgerId)).size} 个`,
  );
  check(
    'T4.8.5-usage-columns',
    cacheSplit !== null && cacheSplit.sumsToTotal === true && cacheSplit.totalMinusUncachedInput > 0,
    cacheSplit
      ? `input=${cacheSplit.inputTokens} output=${cacheSplit.outputTokens} cacheRead=${cacheSplit.cacheReadTokens} cacheWrite=${cacheSplit.cacheWriteTokens} total=${cacheSplit.totalTokens}；total-(input+output)=${cacheSplit.totalMinusUncachedInput}（即 cache 部分）`
      : '未采到 usage',
  );

  // 同一 usage 样本按「分列单价」与「把 totalTokens 当 input+output」两种口径各算一次，展示系统性偏差。
  // 单条样本金额常小于 1 分，用「微-分」（1e-6 分）比较，避免两次取整把差异抹平。
  let billing = null;
  if (cacheSplit) {
    const rate = { input: 200, output: 800, cacheRead: 4 }; // deepseek-flash 高峰价（分/百万 tokens）
    const numerator =
      cacheSplit.inputTokens * rate.input +
      cacheSplit.cacheWriteTokens * rate.input +
      cacheSplit.cacheReadTokens * rate.cacheRead +
      cacheSplit.outputTokens * rate.output;
    const wrongNumerator = cacheSplit.totalTokens * rate.input + cacheSplit.outputTokens * rate.output;
    billing = {
      rate,
      rule: 'cost_micros = (input+cacheWrite)*input + cacheRead*cacheRead + output*output（单位 1e-6 分）；cents = round_half_up(micros/1e6)',
      correctMicros: numerator,
      wrongMicros: wrongNumerator,
      ratio: Number((wrongNumerator / numerator).toFixed(3)),
      correctCents: Math.floor((numerator + 500_000) / 1_000_000),
      wrongCents: Math.floor((wrongNumerator + 500_000) / 1_000_000),
      correctYuan: (numerator / 1_000_000 / 100).toFixed(6),
      wrongYuan: (wrongNumerator / 1_000_000 / 100).toFixed(6),
    };
  }
  evidence.billing = billing;
  check(
    'T4.8.6-billing-split',
    billing !== null && billing.correctMicros < billing.wrongMicros,
    billing
      ? `分列口径 ${billing.correctMicros} 微-分（¥${billing.correctYuan}） < 误用 totalTokens 口径 ${billing.wrongMicros} 微-分（¥${billing.wrongYuan}），放大 ${billing.ratio}×；单条折算 ${billing.correctCents} 分（分以下用 cost_micros 记账，聚合时统一取整）`
      : '无 usage',
  );
  check(
    'T4.8.7-host-killed-port-released',
    evidence.portReleased === true,
    `portReleased=${String(evidence.portReleased)} hostExit=${JSON.stringify(evidence.hostExit)}`,
  );

  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  fs.writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
  const after = hashDesktopProfile(sourceHome);
  const changed = Object.keys(before).filter((key) => before[key] !== after[key]);
  check('T4.8.8-daily-profile-untouched', changed.length === 0, changed.join(',') || 'desktop profile 哈希一致');

  process.stdout.write(`\n证据: ${path.relative(repoRoot, evidenceFile)}\n`);
  return finish();
}

function finish() {
  evidence.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  fs.writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
  try {
    fs.rmSync(tempHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    // 临时目录清理失败不影响结论；路径已写入证据。
  }
  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\nT4.8 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
