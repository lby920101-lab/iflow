/**
 * V3 验收：程序化创建会话 → 投递消息 → steer → interrupt → 冷恢复。
 *
 * 运行: node spike/v3/run.mjs
 *
 * 机制：不改 profile 文件，用 launcher 的 `--patch <file>` 叠加一层 patch，
 * 把 spike/v3/plugin/index.js 以 file URL 临时挂进 iflow-dev。插件把每一步以
 * `[iflow-v3] {json}` 打到宿主 stderr；本脚本等到 `"step":"done"` 后 kill 宿主、
 * 断言并写 doc/p0/evidence/v3.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../../scripts/lib/repo.mjs';
import { dshCliCommand, dshHome } from '../../scripts/lib/dsh.mjs';
import { spawnLines, until } from '../lib/proc.mjs';

const here = import.meta.dirname;
// 默认 6113（与 V1 的 6110、父会话探针区分）；可用 IFLOW_SPIKE_PORT 覆盖。
const port = Number(process.env.IFLOW_SPIKE_PORT ?? 6113);
const tag = 'v3';
const home = dshHome();
const dataDir = path.join(here, '.iflow-data');
const workDir = path.join(dataDir, 'v3-work');
const patchFile = path.join(dataDir, 'patch-v3.yml');
const evidenceFile = path.join(repoRoot, 'doc', 'p0', 'evidence', 'v3.json');
const pluginEntry = path.join(here, 'plugin', 'index.js');

const evidence = {
  phase: 'V3',
  startedAt: new Date().toISOString(),
  command: 'node spike/v3/run.mjs',
  hostCommand: '',
  sessionId: null,
  checks: [],
  steps: [],
  eventTypeCounts: null,
  turns: null,
  history: null,
  timings: {},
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
    '# 由 spike/v3/run.mjs 生成：临时把 spike 插件叠加到 iflow-dev（不修改 profile）。',
    '- insert:',
    '    - id: iflow-v3-v4-spike',
    `      name: ${yamlString(pluginUrl)}`,
    '      config:',
    `        tag: ${yamlString(tag)}`,
    `        scenario: ${yamlString('v3')}`,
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

async function main() {
  process.stdout.write(`\nV3 · 工人会话可控\nDSH_HOME=${home}\nwork=${workDir}\n\n`);
  const pluginUrl = writePatchLayer();
  const command = dshCliCommand(
    ['--profile', 'iflow-dev', '--patch', patchFile, '--port', String(port), '--no-open'],
    { home, cwd: repoRoot },
  );
  evidence.hostCommand = `node scripts/dsh.mjs --profile iflow-dev --patch ${patchFile} --port ${port} --no-open`;
  evidence.pluginUrl = pluginUrl;
  evidence.workDir = workDir;

  const freeAtStart = await portFree();
  check('V3.0-port-free-at-start', freeAtStart, `127.0.0.1:${port} ${freeAtStart ? '空闲' : '被占用'}`);
  if (!freeAtStart) return finish();

  let host;
  let failure = null;
  let readyLine = null;
  let doneStep = null;
  try {
    const startedAt = Date.now();
    host = spawnLines(command.command, command.args, { env: command.env, cwd: command.cwd });
    readyLine = await host.waitFor(/dsh web: http:\/\/127\.0\.0\.1:\d+\/\?token=/, 120_000);
    evidence.timings.readyMs = Date.now() - startedAt;
    await host.waitFor(new RegExp(`^\\[iflow-${tag}\\] \\{"step":"done"`), 300_000);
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
      evidence.timings.hostStopMs = Date.now() - stoppedAt;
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

  if (failure) {
    process.stdout.write(`\n宿主/等待失败: ${String(failure)}\n`);
    const tail = evidence.hostStderrTail ?? [];
    process.stdout.write(`\n宿主 stderr 尾部（${tail.length} 行）:\n${tail.join('\n')}\n`);
  }

  const steps = evidence.steps;
  const byStep = (name) => steps.filter((step) => step.step === name);
  const create = byStep('create')[0] ?? null;
  const begin = byStep('begin')[0] ?? null;
  const steer = byStep('steer')[0] ?? null;
  const steerResult = byStep('steer-result')[0] ?? null;
  const interrupt = byStep('interrupt')[0] ?? null;
  const dispose = byStep('dispose')[0] ?? null;
  const resume = byStep('resume')[0] ?? null;
  const resumeFollowup = byStep('resume-followup')[0] ?? null;
  const summary = byStep('v3-summary')[0] ?? null;
  const errorStep = byStep('error')[0] ?? null;

  evidence.sessionId = summary?.sessionId ?? create?.sessionId ?? null;
  evidence.eventTypeCounts = summary?.eventTypeCounts ?? null;
  evidence.turns = summary?.turns ?? null;
  evidence.history = {
    beforeResume: dispose?.historyBeforeResume ?? resume?.historyBeforeResume ?? null,
    afterResume: resume?.historyAfterResume ?? null,
    prefixEqual: resume?.prefixEqual ?? null,
    addedAfterResume: resume?.addedAfterResume ?? null,
    afterResumeFollowup: resumeFollowup?.historyAfterFollowup ?? null,
  };

  const done = doneStep?.ok === true;
  check('V3.0-host-and-plugin', Boolean(readyLine) && done, done ? `宿主就绪 ${evidence.timings.readyMs}ms，插件跑完` : `done=${String(doneStep?.ok)} failure=${String(failure ?? '')}`);
  check(
    'V3.1-create',
    Boolean(create?.ok) &&
      create?.agentId === create?.sessionId &&
      path.resolve(String(create?.headerCwd)).toLowerCase() === workDir.toLowerCase() &&
      begin?.provider === 'deepseek-account' &&
      begin?.model === 'deepseek-flash',
    create
      ? `sessionId=${create.sessionId} agentId=${create.agentId} cwd=${create.headerCwd} route=${begin?.provider}/${begin?.model}`
      : '未拿到 create 步骤',
  );
  const firstTurn = summary?.turns?.[0] ?? null;
  const firstReply = firstTurn?.assistants?.find((item) => item.text?.length > 0) ?? null;
  check(
    'V3.2-followup',
    Boolean(create?.ok) && Boolean(firstReply),
    firstReply ? `turn=${firstTurn.turn} reply=${JSON.stringify(firstReply.text.slice(0, 40))} steps=${firstTurn.steps.length}` : '无 assistant 回复',
  );
  check(
    'V3.3-steer',
    Boolean(steer?.ok) && steer?.statusBeforeSteer === 'running' && Boolean(steerResult?.steerInSameTurn),
    steer
      ? `statusBeforeSteer=${steer.statusBeforeSteer} turn=${steerResult?.turn} steps=${steerResult?.steps} 同 turn 含 steer 消息=${String(steerResult?.steerInSameTurn)}`
      : '未调用 steer',
  );
  check(
    'V3.4-interrupt',
    Boolean(interrupt?.ok) &&
      interrupt?.statusBeforeCancel === 'running' &&
      interrupt?.turnEndReason?.kind === 'aborted' &&
      interrupt?.turnEndReason?.reason?.kind === 'user',
    interrupt
      ? `statusBeforeCancel=${interrupt.statusBeforeCancel} turnEnd.reason=${JSON.stringify(interrupt.turnEndReason)}`
      : '未拿到 interrupt 步骤',
  );
  check(
    'V3.5-resume',
    Boolean(resume?.ok) &&
      resume?.prefixEqual === true &&
      resumeFollowup?.grew === true &&
      Boolean(resumeFollowup?.reply),
    resume
      ? `history ${resume.historyBeforeResume}→${resume.historyAfterResume}（严格相等=${String(resume.historyEqual)}，前缀一致=${String(resume.prefixEqual)}，新增=${JSON.stringify(resume.addedAfterResume ?? [])}），续聊后 ${resumeFollowup?.historyAfterFollowup}，reply=${JSON.stringify(resumeFollowup?.reply?.slice(0, 20))}`
      : '未拿到 resume 步骤',
  );
  check('V3.6-plugin-no-error', errorStep === null, errorStep ? String(errorStep.message).slice(0, 300) : '无 error 步骤');
  check(
    'V3.7-host-killed-port-released',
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
  process.stdout.write(`\nV3 ${failed.length === 0 ? 'PASS' : `FAIL (${failed.map((item) => item.id).join(', ')})`}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
