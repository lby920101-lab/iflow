/**
 * V4 验收：采集每个 step 的 model / token / 耗时，并核对幂等键。
 *
 * 运行: node spike/v4/run.mjs
 *
 * 复用 spike/v3/plugin/index.js（config.scenario = v4），同样通过 `--patch` 临时挂载，
 * 不改 profile 文件。插件步骤打 `[iflow-v4] {json}` 到宿主 stderr；本脚本等到
 * `"step":"done"` 后 kill 宿主、断言并写 doc/p0/evidence/v4.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshCliCommand, dshHome } from '../../scripts/lib/dsh.mjs';
import { spawnLines, until } from '../lib/proc.mjs';

const here = import.meta.dirname;
const port = Number(process.env.IFLOW_SPIKE_PORT ?? 6114);
const tag = 'v4';
const home = dshHome();
const dataDir = path.join(here, '.iflow-data');
const workDir = path.join(dataDir, 'v4-work');
const patchFile = path.join(dataDir, 'patch-v4.yml');
const evidenceFile = path.join(repoRoot, 'doc', 'p0', 'evidence', 'v4.json');
const pluginEntry = path.join(repoRoot, 'spike', 'v3', 'plugin', 'index.js');

const evidence = {
  phase: 'V4',
  startedAt: new Date().toISOString(),
  command: 'node spike/v4/run.mjs',
  hostCommand: '',
  pluginEntry,
  sessionId: null,
  checks: [],
  steps: [],
  eventTypeCounts: null,
  usage: null,
  timing: null,
  idempotency: null,
  dataSources: null,
  projection: null,
};
const results = [];

function check(id, ok, detail) {
  results.push({ id, ok, detail });
  evidence.checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? '✓' : '✗'} ${id}${detail ? ` — ${detail}` : ''}\n`);
  return ok;
}

function yamlString(value) {
  return JSON.stringify(String(value));
}

function writePatchLayer() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  const pluginUrl = pathToFileURL(pluginEntry).href;
  const lines = [
    '# 由 spike/v4/run.mjs 生成：临时把 spike 插件（V4 场景）叠加到 iflow-dev。',
    '- insert:',
    '    - id: iflow-v3-v4-spike',
    `      name: ${yamlString(pluginUrl)}`,
    '      config:',
    `        tag: ${yamlString(tag)}`,
    `        scenario: ${yamlString('v4')}`,
    `        cwd: ${yamlString(workDir.replaceAll('\\', '/'))}`,
    `        provider: ${yamlString('deepseek-account')}`,
    `        model: ${yamlString('deepseek-flash')}`,
    '',
  ];
  fs.writeFileSync(patchFile, lines.join('\n'));
  return pluginUrl;
}

async function portFree() {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(400) });
    return false;
  } catch {
    return true;
  }
}

function parseSteps(host) {
  const prefix = `[iflow-${tag}] `;
  const steps = [];
  for (const entry of host.lines) {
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

function hostStderrTail(host, count = 80) {
  return host.lines
    .filter((entry) => entry.stream === 'stderr')
    .slice(-count)
    .map((entry) => entry.line);
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

async function main() {
  process.stdout.write(`\nV4 · usage 可采\nDSH_HOME=${home}\nwork=${workDir}\n\n`);
  const pluginUrl = writePatchLayer();
  const command = dshCliCommand(
    ['--profile', 'iflow-dev', '--patch', patchFile, '--port', String(port), '--no-open'],
    { home, cwd: repoRoot },
  );
  evidence.hostCommand = `node scripts/dsh.mjs --profile iflow-dev --patch ${patchFile} --port ${port} --no-open`;
  evidence.pluginUrl = pluginUrl;
  evidence.workDir = workDir;

  const freeAtStart = await portFree();
  check('V4.0-port-free-at-start', freeAtStart, `127.0.0.1:${port} ${freeAtStart ? '空闲' : '被占用'}`);
  if (!freeAtStart) return finish();

  let host;
  let failure = null;
  let readyLine = null;
  let doneStep = null;
  const timings = {};
  try {
    const startedAt = Date.now();
    host = spawnLines(command.command, command.args, { env: command.env, cwd: command.cwd });
    readyLine = await host.waitFor(/dsh web: http:\/\/127\.0\.0\.1:\d+\/\?token=/, 120_000);
    timings.readyMs = Date.now() - startedAt;
    await host.waitFor(new RegExp(`^\\[iflow-${tag}\\] \\{"step":"done"`), 240_000);
    await until(() => parseSteps(host).some((step) => step.step === 'done'), {
      timeoutMs: 5_000,
      label: 'done step parsed',
    });
    evidence.steps = parseSteps(host);
    doneStep = evidence.steps.find((step) => step.step === 'done') ?? null;
  } catch (error) {
    failure = error;
  } finally {
    if (host) {
      const stoppedAt = Date.now();
      await host.stop();
      timings.hostStopMs = Date.now() - stoppedAt;
      try {
        await until(() => portFree(), { timeoutMs: 20_000, label: `port ${port} released` });
        evidence.portReleased = true;
      } catch {
        evidence.portReleased = false;
      }
      evidence.hostExit = host.exit ?? null;
      evidence.hostStderrTail = hostStderrTail(host);
      if (evidence.steps.length === 0) evidence.steps = parseSteps(host);
    }
  }
  evidence.timings = timings;

  if (failure) {
    process.stdout.write(`\n宿主/等待失败: ${String(failure)}\n`);
    const tail = evidence.hostStderrTail ?? [];
    process.stdout.write(`\n宿主 stderr 尾部（${tail.length} 行）:\n${tail.join('\n')}\n`);
  }

  const steps = evidence.steps;
  const byStep = (name) => steps.filter((step) => step.step === name);
  const create = byStep('create')[0] ?? null;
  const summary = byStep('v4-summary')[0] ?? null;
  const errorStep = byStep('error')[0] ?? null;
  const turnSteps = byStep('turn');

  evidence.sessionId = summary?.sessionId ?? create?.sessionId ?? null;
  evidence.eventTypeCounts = summary?.eventTypeCounts ?? null;
  evidence.stepRecords = summary?.steps ?? null;
  evidence.turns = summary?.turns ?? null;
  evidence.idempotency = summary?.idempotency ?? null;
  evidence.dataSources = summary?.dataSources ?? null;
  evidence.projection = summary?.projection ?? null;
  evidence.live = summary?.live ?? null;
  evidence.usageSum = summary?.usageSum ?? null;
  evidence.assistantMessages = summary?.assistantMessages ?? null;
  evidence.assistantMessagesWithUsage = summary?.assistantMessagesWithUsage ?? null;

  const stepRecords = summary?.steps ?? [];
  const withUsage = stepRecords.filter((step) => step.usage !== null && step.usage !== undefined);
  const withModel = stepRecords.filter((step) => typeof step.model === 'string' && step.model.length > 0);
  const withTiming = stepRecords.filter(
    (step) => isNumber(step.durationMs) && step.durationMs >= 0 && isNumber(step.llmMs) && step.llmMs >= 0,
  );
  const usageFieldsOk = withUsage.every(
    (step) => isNumber(step.usage.inputTokens) && isNumber(step.usage.outputTokens),
  );

  check(
    'V4.0-host-and-plugin',
    Boolean(readyLine) && doneStep?.ok === true,
    doneStep ? `宿主就绪 ${timings.readyMs}ms，插件跑完 totalMs=${doneStep.totalMs}` : `done=${String(doneStep?.ok)} failure=${String(failure ?? '')}`,
  );
  check(
    'V4.1-create-and-usage',
    Boolean(create?.ok) && withUsage.length >= 1 && usageFieldsOk,
    `assistant/message 带 usage=${withUsage.length} 条；usage=${JSON.stringify(withUsage.map((step) => step.usage))}`,
  );
  check(
    'V4.2-per-step-model',
    stepRecords.length >= 1 && withModel.length === stepRecords.length,
    stepRecords.map((step) => `turn${step.turn}/step${step.step}=${step.provider}/${step.model} (${step.modelSource})`).join('; ') || '无 step',
  );
  check(
    'V4.3-per-step-timing',
    stepRecords.length >= 1 && withTiming.length === stepRecords.length,
    stepRecords.map((step) => `turn${step.turn}/step${step.step} duration=${step.durationMs}ms llm=${step.llmMs}ms`).join('; ') || '无耗时',
  );
  const idem = summary?.idempotency ?? null;
  check(
    'V4.4-idempotency-keys',
    Boolean(idem) &&
      idem.maxRowsPerSeq === 1 &&
      idem.seqRows > 0 &&
      idem.uniqueTurnStepKeys === idem.stepRows &&
      isNumber(idem.llmRetryEvents),
    idem
      ? `seq 唯一 ${idem.seqRows}/${idem.seqRows}；turn+step 键 ${idem.uniqueTurnStepKeys} 个对应 ${idem.stepRows} 条 assistant/message；同 step 最大行数=${idem.maxRowsPerTurnStep}；llm/retry=${idem.llmRetryEvents}（未诱导重试）`
      : '未拿到幂等键统计',
  );
  check(
    'V4.5-live-session-events',
    (summary?.live?.distinctSeqs ?? 0) >= 1,
    summary?.live
      ? `ctx.on=${summary.live.globalRecords} 条，agent.ctx.on=${summary.live.agentRecords} 条，distinct seq=${summary.live.distinctSeqs}（与持久事件交叉校验）`
      : '无实时订阅记录',
  );
  check('V4.6-plugin-no-error', errorStep === null, errorStep ? String(errorStep.message).slice(0, 300) : '无 error 步骤');
  check(
    'V4.7-host-killed-port-released',
    evidence.portReleased === true,
    `portReleased=${String(evidence.portReleased)} hostExit=${JSON.stringify(evidence.hostExit)}`,
  );

  return finish();
}

function finish() {
  evidence.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  fs.writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\n证据: ${path.relative(repoRoot, evidenceFile)}\n`);
  process.stdout.write(`\nV4 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
