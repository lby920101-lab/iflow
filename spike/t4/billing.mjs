/**
 * 验收 1 的抽样：跑 5 个真实会话（deepseek-account / deepseek-flash），
 * 用账本同一套纯函数（`packages/shared/dist/budget.js`）折算金额，输出
 * 每会话 token/金额与「逐条取整 vs 聚合取整」的误差。
 *
 * 运行: node spike/t4/billing.mjs
 * 证据: docs/adr/evidence-billing.json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshCliCommand, dshHome, profileDir } from '../../scripts/lib/dsh.mjs';
import { until } from '../lib/proc.mjs';
import {
  DEFAULT_MODEL_PRICES,
  applyMultiplierToMicros,
  computeBaseCostMicros,
  microsToCents,
  normalizeModelName,
  selectPrice,
} from '../../packages/shared/dist/budget.js';

delete process.env.DSH_INSTALL_DIR;
delete process.env.DSH_EXE;
const port = Number(process.env.IFLOW_SPIKE_PORT ?? 6149);
const sourceHome = dshHome();
const tag = 'iflow-t4';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-billing-data-'));
const workDir = path.join(dataDir, 'billing-work');
const evidenceFile = path.join(repoRoot, 'docs', 'adr', 'evidence-billing.json');
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'iflow-billing-dsh-'));
const results = [];
const evidence = {
  phase: 'T4.8/验收1',
  startedAt: new Date().toISOString(),
  command: 'node spike/t4/billing.mjs',
  isolatedDshHome: tempHome,
  checks: [],
  sessions: [],
  totals: null,
};

/** 默认谷时窗口（与 PriceWindowService.ensureDefaults 同值）。 */
const DEFAULT_PRICE_WINDOWS = [
  { id: 'pw-weekday-early', weekdays: [1, 2, 3, 4, 5], startMin: 0, endMin: 540, multiplierBp: 5_000 },
  { id: 'pw-weekday-mid', weekdays: [1, 2, 3, 4, 5], startMin: 720, endMin: 840, multiplierBp: 5_000 },
  { id: 'pw-weekday-late', weekdays: [1, 2, 3, 4, 5], startMin: 1_080, endMin: 1_440, multiplierBp: 5_000 },
  { id: 'pw-weekend', weekdays: [6, 7], startMin: 0, endMin: 1_440, multiplierBp: 5_000 },
];

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
}

function prepareHome() {
  const sourceProfile = profileDir('iflow-dev', sourceHome);
  const targetProfile = profileDir('iflow-dev', tempHome);
  fs.mkdirSync(targetProfile, { recursive: true });
  for (const name of ['package.json', 'pnpm-workspace.yaml']) {
    const from = path.join(sourceProfile, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(targetProfile, name));
  }
  fs.writeFileSync(path.join(targetProfile, 'cordis.yml'), '# billing spike 临时 profile\n[]\n');
  fs.writeFileSync(path.join(targetProfile, 'cordis.patch.yml'), '# billing spike 临时 profile\n[]\n');
  const credentials = path.join(sourceHome, '.credentials.yaml');
  if (fs.existsSync(credentials)) fs.copyFileSync(credentials, path.join(tempHome, '.credentials.yaml'));
  for (const dir of ['sessions', 'storages', 'cache', 'attachments']) {
    fs.mkdirSync(path.join(tempHome, dir), { recursive: true });
  }
}

function writePatch() {
  fs.mkdirSync(workDir, { recursive: true });
  const patchFile = path.join(dataDir, 'patch-billing.yml');
  const pluginUrl = pathToFileURL(path.join(repoRoot, 'spike', 't4', 'plugin', 'index.js')).href;
  fs.writeFileSync(
    patchFile,
    [
      '# billing 抽样：5 个真实会话',
      '- insert:',
      '    - id: iflow-t4-billing',
      `      name: ${JSON.stringify(pluginUrl)}`,
      '      config:',
      `        tag: ${JSON.stringify('t4')}`,
      `        scenario: ${JSON.stringify('billing')}`,
      `        cwd: ${JSON.stringify(workDir.replaceAll('\\', '/'))}`,
      `        provider: ${JSON.stringify('deepseek-account')}`,
      `        model: ${JSON.stringify('deepseek-flash')}`,
      '',
    ].join('\n'),
  );
  return patchFile;
}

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
  const read = (file, stream) =>
    fs.existsSync(file)
      ? fs
          .readFileSync(file, 'utf8')
          .split(/\r?\n/)
          .filter((line) => line.length > 0)
          .map((line) => ({ stream, line }))
      : [];
  const lines = () => [...read(options.outFile, 'stdout'), ...read(options.errFile, 'stderr')];
  return {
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
    try {
      steps.push(JSON.parse(entry.line.slice(prefix.length)));
    } catch {
      steps.push({ step: 'unparsed' });
    }
  }
  return steps;
}

function priceWindowAt(instantMs) {
  // 用与账本一致的时间函数（dist/time.js），避免脚本自造一套判断。
  return import('../../packages/shared/dist/time.js').then(({ isInWorkWindow, localDateTime: _local }) => {
    let best;
    for (const window of DEFAULT_PRICE_WINDOWS) {
      if (isInWorkWindow(instantMs, window, 'Asia/Shanghai')) {
        if (best === undefined || window.multiplierBp > best.multiplierBp) best = window;
      }
    }
    return best;
  });
}

async function billSample(sample) {
  const model = normalizeModelName(sample.model ?? '');
  const atIso = new Date(sample.at).toISOString();
  const price = selectPrice(DEFAULT_MODEL_PRICES, model, atIso);
  if (price === undefined) throw new Error(`没有单价: ${model}`);
  const baseMicros = computeBaseCostMicros(sample.usage, price);
  const window = await priceWindowAt(sample.at);
  const multiplierBp = window?.multiplierBp ?? 10_000;
  const costMicros = applyMultiplierToMicros(baseMicros, multiplierBp);
  return {
    seq: sample.seq,
    turn: sample.turn,
    step: sample.step,
    model,
    at: atIso,
    usage: sample.usage,
    totalComponents:
      (sample.usage.inputTokens ?? 0) +
      (sample.usage.outputTokens ?? 0) +
      (sample.usage.cacheReadTokens ?? 0) +
      (sample.usage.cacheWriteTokens ?? 0),
    price: {
      inputPerMtokCents: price.inputPerMtokCents,
      outputPerMtokCents: price.outputPerMtokCents,
      cacheReadPerMtokCents: price.cacheReadPerMtokCents,
      effectiveFrom: price.effectiveFrom,
    },
    multiplierBp,
    priceWindowId: window?.id ?? null,
    baseMicros,
    costMicros,
    costCents: microsToCents(costMicros),
  };
}

async function main() {
  process.stdout.write(`\n验收 1 · 5 个真实会话的账本折算\nDSH_HOME=${tempHome}\n\n`);
  prepareHome();
  const patchFile = writePatch();
  const command = dshCliCommand(['--profile', 'iflow-dev', '--patch', patchFile, '--port', String(port), '--no-open'], {
    home: tempHome,
    cwd: repoRoot,
    env: { IFLOW_HOME: path.join(tempHome, 'iflow-home') },
  });
  evidence.hostCommand = `DSH_HOME=${tempHome} node scripts/dsh.mjs --profile iflow-dev --patch ${patchFile} --port ${port} --no-open`;

  let host;
  let summary = null;
  try {
    host = spawnHostToFiles(command.command, command.args, {
      env: command.env,
      cwd: command.cwd,
      outFile: path.join(dataDir, 'host.out.log'),
      errFile: path.join(dataDir, 'host.err.log'),
    });
    await host.waitFor(/dsh web: http:\/\/127\.0\.0\.1:\d+\/\?token=/, 120_000);
    await host.waitFor(new RegExp(`^\\[${tag}\\] \\{"step":"done"`), 300_000);
    await until(() => parseSteps(host).some((step) => step.step === 'billing-summary'), {
      timeoutMs: 5_000,
      intervalMs: 100,
      label: 'billing-summary',
    });
    summary = parseSteps(host).find((step) => step.step === 'billing-summary') ?? null;
  } catch (error) {
    process.stdout.write(`宿主/等待失败: ${String(error)}\n`);
  } finally {
    if (host) {
      await host.stop();
      evidence.hostStderrTail = host
        .lines()
        .filter((entry) => entry.stream === 'stderr')
        .slice(-20)
        .map((entry) => entry.line);
    }
  }

  if (summary === null) {
    check('billing.0-host', false, '未拿到 billing-summary');
    return finish();
  }

  let aggregateMicros = 0;
  let perRecordCents = 0;
  let records = 0;
  for (const session of summary.sessions) {
    const samples = [];
    for (const sample of session.samples) samples.push(await billSample(sample));
    const sessionMicros = samples.reduce((sum, sample) => sum + sample.costMicros, 0);
    aggregateMicros += sessionMicros;
    perRecordCents += samples.reduce((sum, sample) => sum + sample.costCents, 0);
    records += samples.length;
    evidence.sessions.push({
      index: session.index,
      sessionId: session.sessionId,
      samples,
      costMicros: sessionMicros,
      costCents: microsToCents(sessionMicros),
      costYuan: (sessionMicros / 1_000_000 / 100).toFixed(6),
    });
    seedReason(samples);
  }

  function seedReason(samples) {
    for (const sample of samples) {
      if (sample.usage.totalTokens !== undefined && sample.usage.totalTokens !== sample.totalComponents) {
        evidence.totalTokenMismatch = { seq: sample.seq, totalTokens: sample.usage.totalTokens, components: sample.totalComponents };
      }
    }
  }

  const aggregateCents = microsToCents(aggregateMicros);
  evidence.totals = {
    sessions: summary.sessions.length,
    records,
    aggregateMicros,
    aggregateCents,
    aggregateYuan: (aggregateMicros / 1_000_000 / 100).toFixed(6),
    perRecordCents,
    roundingErrorCents: aggregateCents - perRecordCents,
  };

  process.stdout.write('\n会话明细（单价：分/百万 tokens；金额为人民币元）：\n');
  process.stdout.write('| # | sessionId | 记录 | input | cacheRead | output | 倍率 | 金额(¥) |\n');
  process.stdout.write('|---|---|---|---|---|---|---|---|\n');
  for (const session of evidence.sessions) {
    const input = session.samples.reduce((sum, sample) => sum + (sample.usage.inputTokens ?? 0), 0);
    const read = session.samples.reduce((sum, sample) => sum + (sample.usage.cacheReadTokens ?? 0), 0);
    const output = session.samples.reduce((sum, sample) => sum + (sample.usage.outputTokens ?? 0), 0);
    process.stdout.write(
      `| ${session.index} | ${session.sessionId.slice(0, 8)}… | ${session.samples.length} | ${input} | ${read} | ${output} | ${session.samples.map((sample) => sample.multiplierBp).join('/')} | ${session.costYuan} |\n`,
    );
  }
  process.stdout.write(
    `\n合计：${records} 条记录，${aggregateCents} 分（¥${evidence.totals.aggregateYuan}）；逐条取整合计 ${perRecordCents} 分；差异 ${evidence.totals.roundingErrorCents} 分（单条 <1 分取整误差的累积）。\n`,
  );

  check(
    'billing.1-five-sessions',
    summary.sessions.length === 5 && summary.sessions.every((session) => session.samples.length > 0),
    `会话 ${summary.sessions.length} 个，usage 记录 ${records} 条`,
  );
  check(
    'billing.2-total-tokens-includes-cache',
    evidence.totalTokenMismatch === undefined,
    evidence.totalTokenMismatch === undefined
      ? '每条 usage 的 totalTokens = input+output+cacheRead+cacheWrite'
      : JSON.stringify(evidence.totalTokenMismatch),
  );
  check(
    'billing.3-column-pricing',
    evidence.sessions.every((session) =>
      session.samples.every((sample) => sample.price.inputPerMtokCents === 200 && sample.price.cacheReadPerMtokCents === 4),
    ),
    `deepseek-flash 单价 input=200 / cacheRead=4 / output=800（分/百万 tokens），effectiveFrom=${
      evidence.sessions[0]?.samples[0]?.price.effectiveFrom ?? '-'
    }`,
  );
  check(
    'billing.4-rounding-note',
    Math.abs(evidence.totals.roundingErrorCents) <= records,
    `聚合 ${aggregateCents} 分 vs 逐条 ${perRecordCents} 分，差 ${evidence.totals.roundingErrorCents} 分（≤ 记录数 ${records}）`,
  );

  return finish();
}

function finish() {
  evidence.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  fs.writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
  try {
    fs.rmSync(tempHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    // 清理失败不影响结论。
  }
  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\n证据: ${path.relative(repoRoot, evidenceFile)}\n`);
  process.stdout.write(`\n验收 1 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
