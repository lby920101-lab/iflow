/**
 * 便携安装演练（T7.3 / 验收 3、6）。
 *
 * 场景：
 *  1. 打包 → 复制到含空格路径 → 新建 DSH_HOME（只有 desktop 模板）→ install.ps1 等价调用；
 *  2. 重复安装（幂等）→ patch 只有一条 iflow 行、junction 不重复；
 *  3. 从便携目录起服务 → 建项目/工人/频道 → 走完一次「工人对话」的服务端协议闭环（不调用模型）；
 *  4. 卸载（默认）→ 注册与链接移除、数据保留；重新起服务仍能读到数据；
 *  5. 重装 + `--purge --yes` → 数据目录删除。
 */
import fs from 'node:fs';
import path from 'node:path';
import { installPortable, uninstallPortable } from './install.mjs';
import { packPortable, packSummary } from './pack.mjs';
import { hashDesktopProfile, profileDir } from './profile.mjs';
import { apiOk, startService, stopService } from './service.mjs';
import {
  createChannel,
  createProject,
  createWorker,
  extRequest,
  createApiToken,
  ingestUsage,
  readBudget,
  searchMessages,
  sendMessage,
  setBudget,
} from './seed.mjs';
import { hostInfo, printTable, removeDir, tempDir, writeJson } from './util.mjs';
import { projectWorkspaces } from './paths.mjs';

const PROFILE = 'iflow-portable';
const SLUG = 'demo';

async function installTwice(root, dshHome, iflowHome) {
  const first = await installPortable({ root, profile: PROFILE, dshHome, iflowHome });
  const second = await installPortable({ root, profile: PROFILE, dshHome, iflowHome });
  return { first, second };
}

function countIflowEntries(patchFile) {
  const text = fs.readFileSync(patchFile, 'utf8');
  return [...text.matchAll(/^\s*-\s+id:\s*iflow\s*$/gmu)].length;
}

/** 协议级「工人完成一次对话」：与插件 sync 的调用序列一致，只是不真的调模型。 */
async function simulateWorkerConversation(handle) {
  const startedAt = Date.now();
  await createProject(handle, { slug: SLUG, name: '便携演练', maxConcurrentWorkers: 4 });
  const worker = await createWorker(handle, { name: 'Alice' });
  const channel = await createChannel(handle, { name: 'general', createdBy: worker.id });
  await setBudget(handle, { workerId: worker.id, totalCents: 2_000, perTaskCents: 200 });

  // 1) 会话开始（插件 WorkerSessionManager 的 sessions.start）
  const sessionId = 'portable-session-1';
  await apiOk(handle, 'POST', `/v1/projects/${SLUG}/workers/${worker.id}/sessions`, {
    sessionId,
    cwd: path.join(projectWorkspaces(path.join(handle.home, 'projects', SLUG)), worker.id),
  });
  // 2) 状态 running
  const running = (
    await apiOk(handle, 'POST', `/v1/projects/${SLUG}/workers/${worker.id}/status`, {
      status: 'running',
      statusVersion: worker.statusVersion,
    })
  ).json;
  // 3) 一轮对话：用户消息 → 工人回复
  await sendMessage(handle, { slug: SLUG, channelId: channel.id, body: '@Alice 你好，做一次自我介绍', sender: 'user' });
  await sendMessage(handle, { slug: SLUG, channelId: channel.id, body: '我是 Alice，已完成一次对话。', sender: worker.id });
  // 4) usage（模型侧 assistant/message 的 usage 由插件采集后上报）
  await ingestUsage(handle, {
    workerId: worker.id,
    sessionId,
    samples: [{ seq: 1, inputTokens: 120_000, outputTokens: 30_000, model: 'deepseek-flash' }],
  });
  // 5) 状态回到 idle → 会话结束
  const idle = (
    await apiOk(handle, 'POST', `/v1/projects/${SLUG}/workers/${worker.id}/status`, {
      status: 'idle',
      statusVersion: running.worker.statusVersion,
    })
  ).json;
  await apiOk(handle, 'POST', `/v1/projects/${SLUG}/workers/${worker.id}/sessions/${sessionId}/end`, {
    exitReason: 'turn_end',
  });
  const budget = await readBudget(handle, { workerId: worker.id });
  const search = await searchMessages(handle, { slug: SLUG, channelId: channel.id, q: '自我介绍' });
  const token = await createApiToken(handle, { slug: SLUG, name: 'portable-check', scopes: ['read'] });
  const ext = await extRequest(handle, token.token, '/v1/ext/workers');
  return {
    ms: Date.now() - startedAt,
    workerId: worker.id,
    workerStatus: idle.worker.status,
    messages: 2,
    searchHits: search.items.length,
    budget: { totalCents: budget.totalCents, spentCents: budget.spentCents },
    extStatus: ext.status,
  };
}

export async function runPortableDrill({ evidenceFile } = {}) {
  const startedAt = Date.now();
  const evidence = {
    format: 'iflow-p7-portable-drill',
    formatVersion: 1,
    host: hostInfo(),
    startedAt: new Date().toISOString(),
    checks: [],
    steps: [],
    ok: false,
  };
  const check = (name, ok, detail = {}) => {
    evidence.checks.push({ name, ok, detail });
    return ok;
  };
  const step = (name, detail = {}) => evidence.steps.push({ name, at: new Date().toISOString(), ...detail });

  const work = tempDir('iflow-p7-portable-');
  const spaceDir = path.join(work, 'iflow portable 测试 dir');
  const portableRoot = path.join(spaceDir, 'iflow-package');
  const dshHome = path.join(work, 'dsh home with space');
  const iflowHome = path.join(work, 'iflow data 空格', 'home');
  let service;
  try {
    // 0) 打包
    const pack = await packPortable({ outDir: path.join(work, 'pack') });
    step('pack', { ...packSummary(pack) });
    check('便携包构建产物完整', pack.check.ok, pack.check);

    // 1) 复制到含空格路径
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.cpSync(pack.target, portableRoot, { recursive: true, dereference: true });
    check('便携包可复制到含空格路径', fs.existsSync(path.join(portableRoot, 'install.ps1')), { portableRoot });

    // 2) 干净 DSH_HOME：先测「没有 desktop 模板」的失败信息，再补模板
    fs.mkdirSync(path.join(dshHome, 'profiles'), { recursive: true });
    const beforeDsh = await installPortable({ root: portableRoot, profile: PROFILE, dshHome, iflowHome });
    check(
      '干净设备未初始化 desktop 时给出可操作错误',
      beforeDsh.ok === false && String(beforeDsh.error ?? '').includes('desktop'),
      { error: beforeDsh.error },
    );
    const realDesktop = profileDir('desktop');
    const templateDir = profileDir('desktop', dshHome);
    fs.mkdirSync(templateDir, { recursive: true });
    for (const file of ['package.json', 'cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml']) {
      fs.copyFileSync(path.join(realDesktop, file), path.join(templateDir, file));
    }

    // 3) 安装两次（幂等）
    const installStartedAt = Date.now();
    const { first, second } = await installTwice(portableRoot, dshHome, iflowHome);
    const installMs = Date.now() - installStartedAt;
    check('首次安装通过', first.ok, { checks: first.checks.filter((item) => !item.ok) });
    check('重复安装通过（幂等）', second.ok, { checks: second.checks.filter((item) => !item.ok) });
    // 3b) desktop 守卫：默认拒绝（避免先改 desktop、再被自己的哈希检查判失败）
    const desktopHashBefore = hashDesktopProfile(dshHome);
    const desktopAttempt = await installPortable({ root: portableRoot, profile: 'desktop', dshHome, iflowHome });
    const desktopHashAfter = hashDesktopProfile(dshHome);
    check(
      'desktop profile 默认拒绝安装',
      desktopAttempt.ok === false && desktopAttempt.checks.some((item) => item.ok === false && /desktop/.test(item.name)),
      { checks: desktopAttempt.checks.filter((item) => !item.ok) },
    );
    check(
      '被拒绝时未写入 desktop',
      JSON.stringify(desktopHashBefore) === JSON.stringify(desktopHashAfter),
      { changed: Object.keys(desktopHashBefore).filter((key) => desktopHashBefore[key] !== desktopHashAfter[key]) },
    );
    const patchFile = path.join(profileDir(PROFILE, dshHome), 'cordis.patch.yml');
    const entries = countIflowEntries(patchFile);
    check('cordis.patch.yml 只有一条 iflow 行', entries === 1, { entries });
    const patchStatus = second.steps.find((item) => item.step === 'patch')?.status;
    const linkStatus = second.steps.find((item) => item.step === 'link')?.status;
    check('重复安装不重写 patch / 不重建链接', patchStatus === 'unchanged' && linkStatus === 'unchanged', { patchStatus, linkStatus });
    check('desktop 四文件哈希未变', hashDesktopProfile(dshHome) && JSON.stringify(hashDesktopProfile(dshHome)) === JSON.stringify(first.desktopBefore), {
      before: first.desktopBefore,
      after: first.desktopAfter,
    });
    step('install', { installMs, profile: PROFILE, dshHome, iflowHome, entries });

    // 4) 从便携目录起服务，完成一次「工人对话」协议闭环
    const serviceEntryPath = path.join(portableRoot, 'packages', 'service', 'dist', 'main.js');
    service = await startService({ home: iflowHome, entry: serviceEntryPath, env: { IFLOW_RATE_LIMIT: '100000' } });
    const conversation = await simulateWorkerConversation(service);
    check('便携服务可建项目并完成工人对话闭环', conversation.searchHits > 0 && conversation.budget.spentCents > 0 && conversation.extStatus === 200, conversation);
    const readyMs = Date.now() - installStartedAt;
    check('10 分钟内跑通（安装 → 建项目 → 工人对话）', readyMs < 10 * 60 * 1000, { readyMs });
    step('conversation', { ...conversation, readyMs });
    await stopService(service);
    service = undefined;

    // 5) 卸载（默认保留数据）；先验证“服务在跑时拒绝且不做修改”
    const linkPath = path.join(profileDir(PROFILE, dshHome), 'node_modules', '@iflow', 'plugin');
    service = await startService({ home: iflowHome, entry: serviceEntryPath });
    const blocked = await uninstallPortable({ profile: PROFILE, dshHome, iflowHome });
    check('服务运行时卸载被拒绝且不改注册/链接', blocked.ok === false && countIflowEntries(patchFile) === 1 && fs.existsSync(linkPath), {
      error: blocked.error,
      entries: countIflowEntries(patchFile),
      linkExists: fs.existsSync(linkPath),
    });
    await stopService(service);
    service = undefined;

    const uninstall = await uninstallPortable({ profile: PROFILE, dshHome, iflowHome });
    check('默认卸载通过', uninstall.ok, { checks: uninstall.checks.filter((item) => !item.ok) });
    check('iflow patch 行已移除', countIflowEntries(patchFile) === 0, { entries: countIflowEntries(patchFile) });
    check('插件链接已移除', !fs.existsSync(linkPath), { linkPath });
    check(
      'packages/plugin 未被递归删除',
      fs.existsSync(path.join(portableRoot, 'packages', 'plugin', 'package.json')) &&
        fs.existsSync(path.join(portableRoot, 'packages', 'plugin', 'dist', 'index.js')),
      { packageJson: fs.existsSync(path.join(portableRoot, 'packages', 'plugin', 'package.json')) },
    );
    check('默认卸载保留 IFLOW_HOME 数据', fs.existsSync(path.join(iflowHome, 'control.db')), { iflowHome });
    step('uninstall', { dataHome: uninstall.dataHome, purge: uninstall.purge });

    // 6) 数据仍可被服务读取
    service = await startService({ home: iflowHome, entry: serviceEntryPath });
    const projects = (await apiOk(service, 'GET', '/v1/projects')).json;
    check('卸载后数据仍可读（项目列表）', projects.items?.some((item) => item.slug === SLUG) === true, {
      projects: projects.items?.map((item) => item.slug),
    });
    await stopService(service);
    service = undefined;

    // 7) 重装 + purge 删除数据
    const reinstall = await installPortable({ root: portableRoot, profile: PROFILE, dshHome, iflowHome });
    check('重装通过', reinstall.ok, { checks: reinstall.checks.filter((item) => !item.ok) });
    const noYes = await uninstallPortable({ profile: PROFILE, dshHome, iflowHome, purge: true, dryRun: true });
    check('--purge 未给 --yes 时拒绝删除', noYes.ok === false, { checks: noYes.checks.filter((item) => !item.ok) });
    const purged = await uninstallPortable({ profile: PROFILE, dshHome, iflowHome, purge: true, yes: true });
    check('--purge --yes 删除数据目录', purged.ok === true && !fs.existsSync(iflowHome), { dataHome: iflowHome });
    check('purge 后 packages/plugin 仍在', fs.existsSync(path.join(portableRoot, 'packages', 'plugin', 'package.json')), {});

    evidence.ok = evidence.checks.every((item) => item.ok);
    evidence.completedAt = new Date().toISOString();
    evidence.durationMs = Date.now() - startedAt;
    if (evidenceFile) writeJson(evidenceFile, evidence);
    return evidence;
  } finally {
    if (service) await stopService(service).catch(() => undefined);
    removeDir(work);
  }
}

export function printPortableSummary(evidence) {
  printTable(
    evidence.checks.map((item) => [item.ok ? '✓' : '✗', item.name, shortDetail(item)]),
    ['', '检查项', '数据'],
  );
  process.stdout.write(
    `\n${evidence.ok ? '✅' : '❌'} 便携安装演练${evidence.ok ? '通过' : '失败'}（${(evidence.durationMs / 1000).toFixed(1)}s）\n`,
  );
}

function shortDetail(item) {
  const clone = { ...item };
  delete clone.name;
  delete clone.ok;
  const text = JSON.stringify(clone);
  return text.length > 100 ? `${text.slice(0, 97)}...` : text;
}
