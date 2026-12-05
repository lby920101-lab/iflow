/**
 * 备份/恢复演练（T7.4 验收脚本）。
 *
 * 步骤：起服务 → 造数据（含凭据/预算/百科/1200 条消息）→ 服务运行中备份 →
 * 证明裸拷 .db 会丢 WAL → 停服 → 恢复到新 home → 起服务校验
 * 行数 / 消息 seq / 检索 / 预算 / 凭据 / 对外 token 可用性 → 强制覆盖恢复。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createBackup, naiveCopyDb, restoreBackup, verifyBackup } from './backup.mjs';
import { tableCounts } from './db.mjs';
import {
  createAccount,
  createApiToken,
  createChannel,
  createProject,
  createWikiPage,
  createWorker,
  extRequest,
  ingestUsage,
  listAccounts,
  listAllMessages,
  readBudget,
  searchMessages,
  sendMessages,
  setBudget,
} from './seed.mjs';
import { apiOk, startService, stopService } from './service.mjs';
import { formatBytes, hostInfo, printTable, readJson, removeDir, tempDir, writeJson } from './util.mjs';
import { projectDb, projectDbOfHome } from './paths.mjs';

async function projectRoot(handle, slug = 'demo') {
  const project = (await apiOk(handle, 'GET', `/v1/projects/${slug}`)).json;
  return project.rootPath;
}

export async function runBackupDrill({ evidenceFile, keep = false } = {}) {
  const startedAt = Date.now();
  const homeA = tempDir('iflow-p7-backup-a-');
  const homeB = tempDir('iflow-p7-backup-b-');
  const backupRoot = tempDir('iflow-p7-backup-out-');
  const outDir = path.join(backupRoot, 'snapshot');
  const evidence = {
    format: 'iflow-p7-backup-drill',
    formatVersion: 1,
    host: hostInfo(),
    startedAt: new Date().toISOString(),
    steps: [],
    checks: [],
    ok: false,
  };
  const step = (name, detail = {}) => evidence.steps.push({ name, at: new Date().toISOString(), ...detail });
  const check = (name, ok, detail = {}) => {
    evidence.checks.push({ name, ok, ...detail });
    return ok;
  };

  let serviceA;
  let serviceB;
  try {
    // 1) 造数据（压测/演练把全局限流调高，默认 1200/min 不变）
    serviceA = await startService({ home: homeA, env: { IFLOW_RATE_LIMIT: '100000' } });
    await createProject(serviceA, { slug: 'demo', name: '备份演练', maxConcurrentWorkers: 8 });
    const alice = await createWorker(serviceA, { name: 'Alice' });
    const hr = await createWorker(serviceA, { name: 'HR', presetId: 'standard' });
    const channel = await createChannel(serviceA, { name: 'general', createdBy: alice.id, msgLimit: 5_000 });
    const sent = await sendMessages(serviceA, {
      channelId: channel.id,
      count: 1_200,
      batch: 25,
      sender: alice.id,
    });
    await createWikiPage(serviceA, {
      title: '迁移手册草稿',
      bodyMd: '# 迁移\n\n备份与恢复。',
      author: alice.id,
      tags: ['backup'],
    });
    const account = await createAccount(serviceA, {
      name: 'ops',
      password: '演练密码-仅身份区分',
      note: '备份演练账户',
    });
    const budget = await setBudget(serviceA, { workerId: alice.id, totalCents: 5_000, perTaskCents: 500 });
    const usage = await ingestUsage(serviceA, {
      workerId: alice.id,
      samples: [
        { seq: 1, inputTokens: 500_000, outputTokens: 100_000 },
        { seq: 2, inputTokens: 250_000, outputTokens: 50_000 },
      ],
    });
    const extToken = await createApiToken(serviceA, { name: 'drill-read', scopes: ['read'] });
    step('seed', {
      messages: sent.count,
      seedMs: sent.ms,
      workerIds: [alice.id, hr.id],
      accountId: account.id,
      budgetTotalCents: budget.totalCents,
      usageRecords: usage.records?.length ?? usage.recordCount ?? null,
    });

    const root = await projectRoot(serviceA);
    const liveDb = projectDb(root);
    const liveCounts = tableCounts(liveDb);
    const liveBudget = await readBudget(serviceA, { workerId: alice.id });
    const liveMessages = await listAllMessages(serviceA, { channelId: channel.id, pageSize: 200 });

    // 2) 运行中备份（VACUUM INTO）
    const backupStartedAt = Date.now();
    const backup = await createBackup({ home: homeA, outDir, label: 'drill-live' });
    const backupMs = Date.now() - backupStartedAt;
    check('备份期间服务在运行', backup.manifest.serviceRunning === true, {
      serviceRunning: backup.manifest.serviceRunning,
    });
    check('备份状态 ok', backup.manifest.status === 'ok', { status: backup.manifest.status });
    check('备份 manifest 记录行数', Object.keys(backup.manifest.control.tables ?? {}).length > 0, {
      tables: Object.keys(backup.manifest.control.tables ?? {}).length,
    });
    const verified = verifyBackup(outDir);
    check('备份自校验通过', verified.ok, { problems: verified.problems });
    step('backup', {
      outDir,
      backupMs,
      projects: backup.manifest.totals.projects,
      dbBytes: backup.manifest.totals.dbBytes,
      fileCount: backup.manifest.totals.fileCount,
    });

    // 3) 裸拷对照：证明热拷 .db 会丢 WAL 尾部
    const naivePath = path.join(backupRoot, 'naive-copy.db');
    naiveCopyDb(liveDb, naivePath);
    let naiveCounts = null;
    let naiveError = null;
    try {
      naiveCounts = tableCounts(naivePath);
    } catch (error) {
      naiveError = error instanceof Error ? error.message : String(error);
    }
    const naiveMessages = naiveCounts?.message ?? null;
    const vacuumMessages = backup.manifest.projects[0]?.tables?.message ?? null;
    check('VACUUM INTO 快照包含全部消息', vacuumMessages === 1_200, { vacuumMessages });
    check('裸拷 .db 丢失 WAL 尾部（对照）', naiveError !== null || naiveMessages < 1_200, {
      naiveMessages,
      vacuumMessages,
      naiveError,
      note: '裸拷结果取决于自动 checkpoint，此检查只证明风险存在；备份实现一律用 VACUUM INTO。',
    });
    step('naive-copy', { naiveMessages, vacuumMessages, naiveError, naiveBytes: fs.statSync(naivePath).size });

    // 4) 停服 → 恢复到新 home
    await stopService(serviceA);
    serviceA = undefined;
    const restoreStartedAt = Date.now();
    const restore = await restoreBackup({ from: outDir, home: homeB });
    const restoreMs = Date.now() - restoreStartedAt;
    check('恢复到新 home 成功', restore.ok === true, { ok: restore.ok });
    check(
      '恢复后控制面 root_path 已重写',
      Object.values(restore.rewrittenRoots ?? {}).every((value) => value.startsWith(homeB)),
      { roots: restore.rewrittenRoots },
    );
    step('restore', {
      home: homeB,
      restoreMs,
      projects: restore.projects,
      movedAside: restore.movedAside,
    });

    // 5) 起服务校验关键数据
    serviceB = await startService({ home: homeB, env: { IFLOW_RATE_LIMIT: '100000' } });
    const restoredBudget = await readBudget(serviceB, { workerId: alice.id });
    const messages = await listAllMessages(serviceB, { channelId: channel.id, pageSize: 200 });
    const search = await searchMessages(serviceB, { channelId: channel.id, q: '压测消息 1199' });
    const wiki = await apiOk(serviceB, 'GET', `/v1/projects/demo/wiki/pages/by-slug/${encodeURIComponent('迁移手册草稿')}`);
    const accounts = await listAccounts(serviceB);
    const ext = await extRequest(serviceB, extToken.token, '/v1/ext/workers');

    check('消息条数一致', messages.length === liveMessages.length, { live: liveMessages.length, restored: messages.length });
    const seqs = messages.map((message) => message.seq).sort((a, b) => a - b);
    check(
      '消息 seq 连续无重复',
      seqs.length === 1_200 && seqs[0] === 1 && seqs.at(-1) === 1_200 && new Set(seqs).size === 1_200,
      { first: seqs[0], last: seqs.at(-1), unique: new Set(seqs).size },
    );
    check('全文检索可命中恢复后的消息', search.mode === 'trigram' && search.items.length > 0, {
      mode: search.mode,
      hits: search.items.length,
    });
    check(
      '预算可读且与备份前一致',
      restoredBudget.totalCents === liveBudget.totalCents &&
        restoredBudget.spentCents === liveBudget.spentCents &&
        restoredBudget.spentCents > 0,
      {
        before: { totalCents: liveBudget.totalCents, spentCents: liveBudget.spentCents },
        after: { totalCents: restoredBudget.totalCents, spentCents: restoredBudget.spentCents },
      },
    );
    check('百科页与版本恢复', wiki.json.page.title === '迁移手册草稿' && wiki.json.page.currentRev >= 1, {
      title: wiki.json.page.title,
      currentRev: wiki.json.page.currentRev,
    });
    check(
      '账户引用恢复（密码文件存在）',
      accounts.items.some((item) => item.name === 'ops' && item.hasPassword === true),
      { accounts: accounts.items.map((item) => ({ name: item.name, hasPassword: item.hasPassword })) },
    );
    check('对外 token 恢复后仍可用（sha256/前缀一致）', ext.status === 200, { status: ext.status });

    const restoredCounts = tableCounts(projectDbOfHome(homeB, 'demo'));
    const countDiff = Object.entries(liveCounts)
      .filter(([table]) => table !== 'event_log')
      .filter(([table, value]) => (restoredCounts[table] ?? 0) !== value)
      .map(([table, value]) => ({ table, before: value, after: restoredCounts[table] }));
    check('关键表行数一致（event_log 除外，日志不参与业务计数）', countDiff.length === 0, { countDiff });

    // 6) 覆盖恢复语义：未加 --force 拒绝；加了才覆盖并保留旧目录
    await stopService(serviceB);
    serviceB = undefined;
    let refused = false;
    let refusedMessage = '';
    try {
      await restoreBackup({ from: outDir, home: homeB });
    } catch (error) {
      refused = true;
      refusedMessage = error instanceof Error ? error.message : String(error);
    }
    check('目标非空且未 --force 时拒绝恢复', refused, { message: refusedMessage });

    const forced = await restoreBackup({ from: outDir, home: homeB, force: true });
    check(
      '--force 覆盖恢复成功且旧目录保留',
      forced.ok === true && typeof forced.movedAside === 'string' && fs.existsSync(forced.movedAside),
      { movedAside: forced.movedAside },
    );
    step('restore-force', {
      movedAside: forced.movedAside,
      backupSize: formatBytes(backup.manifest.totals.dbBytes),
    });

    evidence.ok = evidence.checks.every((item) => item.ok);
    evidence.completedAt = new Date().toISOString();
    evidence.durationMs = Date.now() - startedAt;
    if (evidenceFile) {
      writeJson(evidenceFile, evidence);
      evidence.evidenceFile = evidenceFile;
    }
    return evidence;
  } finally {
    if (serviceA) await stopService(serviceA).catch(() => undefined);
    if (serviceB) await stopService(serviceB).catch(() => undefined);
    if (!keep) {
      for (const dir of [homeA, homeB, backupRoot]) {
        try {
          removeDir(dir);
        } catch {
          // 清理失败不影响结论；目录留在 %TEMP%。
        }
      }
    }
  }
}

/** 打印演练摘要（CLI 用）。 */
export function printDrillSummary(evidence) {
  const rows = evidence.checks.map((item) => [item.ok ? '✓' : '✗', item.name, shortDetail(item)]);
  printTable(rows, ['', '检查项', '数据']);
  process.stdout.write(
    `\n${evidence.ok ? '✅' : '❌'} 备份/恢复演练${evidence.ok ? '通过' : '失败'}（${(evidence.durationMs / 1000).toFixed(1)}s）\n`,
  );
}

function shortDetail(item) {
  const clone = { ...item };
  delete clone.name;
  delete clone.ok;
  const text = JSON.stringify(clone);
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/** 读取已有证据（报告脚本用）。 */
export function readEvidence(file) {
  return readJson(file);
}
