/**
 * 混沌矩阵（T7.1）。
 *
 * 每项都记录：注入方式 / 预期 / 恢复步骤 / 数据校验结果 / 是否「模拟」。
 * 做不到的故障（真断电、真实满盘、改系统时钟）用等价注入，并明确标注「模拟」；
 * 完成记录里不会写成「已通过真机故障」。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { integrityCheck, openDb, schemaVersionOf, tableCounts, vacuumInto } from './db.mjs';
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
  readBudget,
  searchMessages,
  sendMessage,
  sendMessages,
  setBudget,
  waitFor,
} from './seed.mjs';
import { api, apiOk, killService, isHealthy, pidAlive, readRuntime, startService, stopService } from './service.mjs';
import { hostInfo, printTable, removeDir, sha256File, sleep, tempDir, writeJson } from './util.mjs';
import { projectDb, projectAccounts, projectDbOfHome } from './paths.mjs';

const SLUG = 'demo';
const HIGH_LIMIT = { env: { IFLOW_RATE_LIMIT: '100000' } };

function check(list, name, ok, detail = {}) {
  list.push({ name, ok, detail });
  return ok;
}

/** 数据面一致性审计：完整性、外键、消息数与 FTS/频道计数对齐、seq 连续。 */
export function auditProject(home, slug = SLUG) {
  const root = path.join(home, 'projects', slug);
  const file = projectDb(root);
  const db = openDb(file);
  try {
    const integrity = integrityCheck(file);
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
    const channel = db.prepare('SELECT msg_count AS msgCount, next_seq AS nextSeq FROM channel LIMIT 1').get();
    const messages = db
      .prepare('SELECT COUNT(*) AS n, MIN(seq) AS minSeq, MAX(seq) AS maxSeq, COUNT(DISTINCT seq) AS uniqueSeq FROM message')
      .get();
    let ftsCount = -1;
    try {
      ftsCount = Number(db.prepare('SELECT COUNT(*) AS n FROM message_fts').get()?.n ?? -1);
    } catch {
      ftsCount = -1;
    }
    const workers = db.prepare('SELECT COUNT(*) AS n FROM worker').get();
    const usage = tableCounts(file).usage_record ?? 0;
    const budget = db.prepare('SELECT COUNT(*) AS n FROM worker_budget').get();
    return {
      ok: integrity.ok && foreignKeys.length === 0,
      integrity: integrity.messages,
      schemaVersion: schemaVersionOf(file),
      foreignKeyViolations: foreignKeys.length,
      counts: {
        message: Number(messages.n),
        msgCount: Number(channel?.msgCount ?? -1),
        nextSeq: Number(channel?.nextSeq ?? -1),
        minSeq: Number(messages.minSeq ?? 0),
        maxSeq: Number(messages.maxSeq ?? 0),
        uniqueSeq: Number(messages.uniqueSeq ?? 0),
        messageFts: ftsCount,
        worker: Number(workers.n),
        usageRecord: usage,
        workerBudget: Number(budget?.n ?? 0),
      },
    };
  } finally {
    db.close();
  }
}

/** 一致性不变式：消息行数 = 频道 msg_count = FTS 行数，seq 1..N 连续唯一。 */
export function auditInvariants(audit) {
  const c = audit.counts;
  const checks = [
    ['数据库完整（integrity_check=ok）', audit.integrity.length === 1 && audit.integrity[0] === 'ok', audit.integrity],
    ['外键无违规', audit.foreignKeyViolations === 0, { violations: audit.foreignKeyViolations }],
    ['消息行数 = 频道 msg_count', c.message === c.msgCount, { message: c.message, msgCount: c.msgCount }],
    ['消息行数 = FTS 行数（无半写索引）', c.message === c.messageFts, { message: c.message, fts: c.messageFts }],
    ['seq 连续且唯一（1..N）', c.minSeq === 1 && c.maxSeq === c.message && c.uniqueSeq === c.message, {
      minSeq: c.minSeq,
      maxSeq: c.maxSeq,
      uniqueSeq: c.uniqueSeq,
      message: c.message,
    }],
    ['next_seq = 最大 seq + 1', c.nextSeq === c.message + 1, { nextSeq: c.nextSeq, message: c.message }],
  ];
  return checks.map(([name, ok, detail]) => ({ name, ok, detail }));
}

/** 基线数据（多类业务表都写一点，恢复后逐项可读）。 */
export async function seedBaseline(handle, { messages = 60, withAccount = true } = {}) {
  await createProject(handle, { slug: SLUG, name: '混沌演练', maxConcurrentWorkers: 8 });
  const alice = await createWorker(handle, { name: 'Alice' });
  await createWorker(handle, { name: 'HR' });
  const channel = await createChannel(handle, { name: 'general', createdBy: alice.id, msgLimit: 100_000 });
  await sendMessages(handle, { channelId: channel.id, count: messages, batch: 25, sender: alice.id });
  await createWikiPage(handle, { title: '混沌百科', bodyMd: '# 混沌\n\n故障注入。', author: alice.id });
  await setBudget(handle, { workerId: alice.id, totalCents: 9_000, perTaskCents: 500 });
  await ingestUsage(handle, {
    workerId: alice.id,
    samples: [{ seq: 1, inputTokens: 500_000, outputTokens: 100_000 }],
  });
  let account = null;
  if (withAccount) account = await createAccount(handle, { name: 'ops', password: '混沌密码-仅身份区分' });
  const token = await createApiToken(handle, { name: 'chaos-read', scopes: ['read'] });
  return { alice, channel, account, token, messages };
}

function icacls(args) {
  execFileSync('icacls', args, { stdio: 'pipe', windowsHide: true });
}

const userAce = () => `${process.env.USERNAME ?? process.env.USER ?? 'Everyone'}`;
function denyWrite(dir) {
  icacls([dir, '/deny', `${userAce()}:(W)`]);
}
function restoreWrite(dir) {
  icacls([dir, '/remove:d', userAce()]);
}

async function runCase(spec, run) {
  const startedAt = Date.now();
  const result = {
    id: spec.id,
    title: spec.title,
    simulated: spec.simulated === true,
    injection: spec.injection,
    expected: spec.expected,
    recovery: spec.recovery,
    checks: [],
    ok: false,
  };
  try {
    const detail = await run(result.checks);
    Object.assign(result, detail);
    result.ok = result.checks.length > 0 && result.checks.every((item) => item.ok);
  } catch (error) {
    result.checks.push({
      name: '用例执行未抛异常',
      ok: false,
      detail: { error: error instanceof Error ? (error.stack ?? error.message) : String(error) },
    });
    result.ok = false;
  }
  result.durationMs = Date.now() - startedAt;
  return result;
}

/** 1) 硬杀服务（模拟断电）：写入进行中 SIGKILL，重启后只保留已提交事务。 */
async function casePowerLoss(checks) {
  const home = tempDir('iflow-p7-chaos-kill-');
  let service = await startService({ home, ...HIGH_LIMIT });
  let restart;
  try {
    const seeded = await seedBaseline(service, { messages: 100 });
    const before = auditProject(home);
    check(checks, '注入前基线一致', auditInvariants(before).every((item) => item.ok), {
      message: before.counts.message,
      fts: before.counts.messageFts,
    });

    // 顺序写 100 条已确认，然后再挂 30 条并发写入，100ms 后硬杀。
    await sendMessages(service, {
      channelId: seeded.channel.id,
      count: 100,
      batch: 20,
      sender: seeded.alice.id,
      prefix: '断电前已确认',
    });
    const confirmed = auditProject(home).counts.message;
    const inflight = Array.from({ length: 30 }, (_value, index) =>
      sendMessage(service, {
        channelId: seeded.channel.id,
        body: `断电瞬间在途 ${index}`,
        sender: seeded.alice.id,
      }).then(
        (result) => ({ status: result.status }),
        (error) => ({ error: String(error) }),
      ),
    );
    await sleep(120);
    const killedAt = Date.now();
    await killService(service);
    const settled = await Promise.all(inflight);
    const failedInFlight = settled.filter((item) => item.error !== undefined).length;
    let runtimeStale = readRuntime(home);
    check(checks, '服务进程被硬杀', !pidAlive(service.pid), { pid: service.pid });
    check(checks, '遗留 runtime.json 的 pid 已失效', runtimeStale === undefined || !pidAlive(runtimeStale.pid), {
      stalePid: runtimeStale?.pid ?? null,
    });

    // 重启：等同断电恢复（WAL 回放 + 启动对账）。
    restart = await startService({ home, ...HIGH_LIMIT });
    check(checks, '重启后服务健康', await isHealthy(restart.port, restart.token), { port: restart.port });
    const after = auditProject(home);
    const invariants = auditInvariants(after);
    for (const item of invariants) check(checks, `恢复后：${item.name}`, item.ok, item.detail);
    check(checks, '已确认写入无丢失', after.counts.message >= confirmed, { confirmed, after: after.counts.message });
    check(checks, '在途请求全部有确定结果（无挂死）', settled.length === 30, {
      inFlight: settled.length,
      failed: failedInFlight,
      messages: after.counts.message,
    });
    const budget = await readBudget(restart, { workerId: seeded.alice.id });
    check(checks, '预算仍可读（金额未丢）', budget.totalCents === 9_000 && budget.spentCents > 0, {
      totalCents: budget.totalCents,
      spentCents: budget.spentCents,
    });
    const ext = await extRequest(restart, seeded.token.token, '/v1/ext/workers');
    check(checks, '对外 token 仍可用', ext.status === 200, { status: ext.status });
    const search = await searchMessages(restart, { channelId: seeded.channel.id, q: '断电前已确认 99' });
    check(checks, '全文索引可检索已提交消息', search.items.length === 1, { hits: search.items.length });

    return {
      killMs: Date.now() - killedAt,
      dataIntegrity: {
        before,
        after,
        inFlight: settled.length,
        inFlightFailed: failedInFlight,
      },
    };
  } finally {
    if (service) await stopService(service).catch(() => undefined);
    if (restart) await stopService(restart).catch(() => undefined);
    removeDir(home);
  }
}

/** 2) 宿主被杀（模拟）：陈旧 runtime + 新宿主启动 + 单实例。 */
async function caseKillHost(checks) {
  const home = tempDir('iflow-p7-chaos-host-');
  let service = await startService({ home, ...HIGH_LIMIT });
  let restarted;
  let second;
  try {
    await seedBaseline(service, { messages: 30 });
    const oldToken = service.token;
    const oldPid = service.pid;
    // 宿主随服务一起死的等价注入：硬杀服务，但不重启，模拟「宿主进程消失」。
    await killService(service);
    service = undefined;
    check(checks, '宿主消失后服务进程退出（无孤儿）', !pidAlive(oldPid), { pid: oldPid });

    // 损坏 runtime.json：新宿主启动时必须忽略并重写，而不是卡住。
    const runtimeFile = path.join(home, 'runtime.json');
    if (fs.existsSync(runtimeFile)) fs.writeFileSync(runtimeFile, '{broken json', 'utf8');
    restarted = await startService({ home, ...HIGH_LIMIT });
    check(checks, '新宿主启动时替换损坏/陈旧的 runtime.json', (await isHealthy(restarted.port, restarted.token)) === true, {
      port: restarted.port,
    });
    const oldTokenResponse = await fetch(`http://127.0.0.1:${restarted.port}/v1/health`, {
      headers: { authorization: `Bearer ${oldToken}` },
    });
    check(checks, '旧一次性 token 失效（401）', oldTokenResponse.status === 401, { status: oldTokenResponse.status });
    const audit = auditProject(home);
    for (const item of auditInvariants(audit)) check(checks, `重启后：${item.name}`, item.ok, item.detail);

    // 单实例：同一 home 起第二个实例 → 退出码 75，不影响第一个。
    let secondExit = null;
    let secondError = '';
    try {
      second = await startService({ home, ...HIGH_LIMIT });
      secondExit = 'started';
    } catch (error) {
      secondError = String(error instanceof Error ? error.message : error);
      secondExit = /exit=(\d+)/u.exec(secondError)?.[1] ?? null;
    }
    check(checks, '同 home 第二实例被拒绝（退出码 75）', secondExit === '75', { exit: secondExit, error: secondError.slice(0, 160) });
    check(checks, '第一实例仍健康', await isHealthy(restarted.port, restarted.token), { port: restarted.port });

    return { oldPid, newPid: restarted.pid, staleRuntimeTolerated: true };
  } finally {
    if (second) await stopService(second).catch(() => undefined);
    if (service) await stopService(service).catch(() => undefined);
    if (restarted) await stopService(restarted).catch(() => undefined);
    removeDir(home);
  }
}

/** 3) 端口占用：绑定失败必须干净退出，不写 runtime、不损坏数据。 */
async function casePortOccupied(checks) {
  const home = tempDir('iflow-p7-chaos-port-');
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const port = blocker.address().port;
  let service;
  try {
    let exit = null;
    let error = '';
    const startedAt = Date.now();
    try {
      service = await startService({ home, port, ...HIGH_LIMIT });
      exit = 'started';
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      exit = /exit=(\d+)/u.exec(error)?.[1] ?? null;
    }
    const ms = Date.now() - startedAt;
    check(checks, '被占用端口启动失败（退出码 1）', exit === '1', { exit });
    check(checks, '错误信息包含端口占用原因', /EADDRINUSE|地址|address|listen/iu.test(error), { error: error.slice(0, 220) });
    check(checks, '失败后不留下 runtime.json', readRuntime(home) === undefined, { runtime: readRuntime(home) ?? null });
    check(checks, '失败后不留下半初始化控制面', !fs.existsSync(path.join(home, 'control.db')) || schemaVersionOf(path.join(home, 'control.db')) === 3, {
      controlDbExists: fs.existsSync(path.join(home, 'control.db')),
    });
    check(checks, '启动失败耗时 < 5s（快速失败）', ms < 5_000, { ms });

    // 释放端口后重试成功，证明失败没有污染数据目录。
    await new Promise((resolve) => blocker.close(resolve));
    service = await startService({ home, port, ...HIGH_LIMIT });
    check(checks, '释放端口后同一 home 可正常启动', await isHealthy(service.port, service.token), { port: service.port });
    const project = await createProject(service, { slug: 'after-port', name: '端口恢复' });
    check(checks, '恢复后可建项目', project.slug === 'after-port', { slug: project.slug });
    return { port, elapsedMs: ms };
  } finally {
    if (service) await stopService(service).catch(() => undefined);
    try {
      await new Promise((resolve) => blocker.close(resolve));
    } catch {
      // 已关闭。
    }
    removeDir(home);
  }
}

/** 4) 磁盘只读（模拟）：NTFS 拒绝写 → 启动失败；恢复后启动且数据完整。 */
async function caseDiskReadonly(checks) {
  const home = tempDir('iflow-p7-chaos-readonly-');
  let service = await startService({ home, ...HIGH_LIMIT });
  let restarted;
  let denied = false;
  try {
    await seedBaseline(service, { messages: 40 });
    const before = auditProject(home);
    const dbFile = projectDbOfHome(home, SLUG);
    const controlFile = path.join(home, 'control.db');
    await stopService(service);
    service = undefined;
    // 停服后再取哈希：停服本身会 checkpoint WAL，属于正常写入。
    const hashesBefore = { project: sha256File(dbFile), control: sha256File(controlFile) };

    denyWrite(home);
    denied = true;
    let exit = null;
    let error = '';
    try {
      restarted = await startService({ home, ...HIGH_LIMIT, timeoutMs: 12_000 });
      exit = 'started';
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      exit = /exit=(\d+)/u.exec(error)?.[1] ?? null;
    }
    check(checks, '只读数据目录下启动失败（退出码 1）', exit === '1', { exit, error: error.slice(0, 200) });
    check(checks, '错误信息指出不可写（readonly/access/denied）', /readonly|read-only|EACCES|EPERM|拒绝|denied|unable to open/iu.test(error), {
      error: error.slice(0, 240),
    });
    const hashesDuring = { project: sha256File(dbFile), control: sha256File(controlFile) };
    check(checks, '只读期间数据库文件字节未变（无半写）', hashesDuring.project === hashesBefore.project && hashesDuring.control === hashesBefore.control, {
      before: hashesBefore,
      during: hashesDuring,
    });

    restoreWrite(home);
    denied = false;
    restarted = await startService({ home, ...HIGH_LIMIT });
    check(checks, '恢复写权限后可正常启动', await isHealthy(restarted.port, restarted.token), { port: restarted.port });
    const after = auditProject(home);
    for (const item of auditInvariants(after)) check(checks, `恢复后：${item.name}`, item.ok, item.detail);
    const messages = await apiOk(restarted, 'GET', `/v1/projects/${SLUG}/channels`).then(async (result) => {
      const channel = result.json.items[0];
      return (await apiOk(restarted, 'GET', `/v1/projects/${SLUG}/channels/${channel.id}/messages?limit=10`)).json;
    });
    check(checks, '恢复后可读取消息', messages.items.length > 0, { hits: messages.items.length });
    return { before, hashesBefore, hashesDuring, restored: true };
  } finally {
    if (denied) {
      try {
        restoreWrite(home);
      } catch {
        // 尽力恢复 ACL。
      }
    }
    if (service) await stopService(service).catch(() => undefined);
    if (restarted) await stopService(restarted).catch(() => undefined);
    removeDir(home);
  }
}

/** 5) 满盘（模拟）：文件面 ACL 拒绝写 + SQLite max_page_count 触发 SQLITE_FULL。 */
async function caseDiskFull(checks) {
  const home = tempDir('iflow-p7-chaos-full-');
  const copyDir = tempDir('iflow-p7-chaos-full-copy-');
  let service = await startService({ home, ...HIGH_LIMIT });
  let deniedDir = null;
  try {
    await seedBaseline(service, { messages: 25, withAccount: false });
    const rootPath = (await apiOk(service, 'GET', `/v1/projects/${SLUG}`)).json.rootPath;
    const accountsDir = projectAccounts(rootPath);
    fs.mkdirSync(accountsDir, { recursive: true });
    const accountsBefore = (await listAccounts(service)).items.length;
    denyWrite(accountsDir);
    deniedDir = accountsDir;
    const response = await api(service, 'POST', `/v1/projects/${SLUG}/accounts`, {
      name: 'full-disk',
      password: '写不进去',
    });
    check(checks, '文件面写满/不可写时请求失败（5xx）', response.status >= 500, { status: response.status });
    const accountsAfter = (await listAccounts(service)).items.length;
    check(checks, '失败的账户创建不留库内脏行', accountsAfter === accountsBefore, { before: accountsBefore, after: accountsAfter });
    restoreWrite(accountsDir);
    deniedDir = null;
    const secretFiles = fs.readdirSync(accountsDir).filter((name) => name.endsWith('.secret'));
    check(checks, '失败的账户创建不留半成品密钥文件', secretFiles.length === 0, { secretFiles });
    const retry = await createAccount(service, { name: 'full-disk', password: '写不进去' });
    check(checks, '恢复写权限后可创建账户', retry.hasPassword === true, { accountId: retry.id });

    // SQLite 层 SQLITE_FULL：对项目库副本压低 max_page_count，验证事务回滚。
    const sourceDb = projectDb(rootPath);
    const copyDb = path.join(copyDir, 'iflow.db');
    vacuumInto(sourceDb, copyDb);
    const db = new DatabaseSync(copyDb);
    let limitError = '';
    let countsBefore;
    let countsAfter;
    let countsAfterRaise;
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const pageCount = Number(db.prepare('PRAGMA page_count').get().page_count);
      countsBefore = Number(db.prepare('SELECT COUNT(*) AS n FROM event_log').get().n);
      db.exec(`PRAGMA max_page_count = ${pageCount}`);
      try {
        db.exec('BEGIN IMMEDIATE');
        db.prepare(`INSERT INTO event_log (project_id, type, payload_json, at) VALUES (?, ?, ?, ?)`).run(
          'p7',
          'chaos/full',
          JSON.stringify({ padding: 'x'.repeat(200_000) }),
          new Date().toISOString(),
        );
        db.exec('COMMIT');
      } catch (error) {
        limitError = error instanceof Error ? error.message : String(error);
        try {
          db.exec('ROLLBACK');
        } catch {
          // 事务已被 SQLite 回滚。
        }
      }
      countsAfter = Number(db.prepare('SELECT COUNT(*) AS n FROM event_log').get().n);
      db.exec('PRAGMA max_page_count = 4294967294');
      db.prepare(`INSERT INTO event_log (project_id, type, payload_json, at) VALUES (?, ?, ?, ?)`).run(
        'p7',
        'chaos/recovered',
        '{}',
        new Date().toISOString(),
      );
      countsAfterRaise = Number(db.prepare('SELECT COUNT(*) AS n FROM event_log').get().n);
    } finally {
      db.close();
    }
    check(checks, 'SQLITE_FULL 被触发（database or disk is full）', /full|disk/iu.test(limitError), { error: limitError });
    check(checks, 'SQLITE_FULL 时事务回滚，无半条写入', countsAfter === countsBefore, { before: countsBefore, after: countsAfter });
    check(checks, '提高页上限后写入恢复', countsAfterRaise === countsBefore + 1, { after: countsAfterRaise });
    return { fileWriteFailure: response.status, sqliteFullError: limitError, copyChecked: true };
  } finally {
    if (deniedDir) {
      try {
        restoreWrite(deniedDir);
      } catch {
        // 尽力恢复 ACL。
      }
    }
    if (service) await stopService(service).catch(() => undefined);
    removeDir(home);
    removeDir(copyDir);
  }
}

/** 6) 时钟跳变（模拟）：直接改库里的时间戳，不改系统时钟。 */
async function caseClockJump(checks) {
  const home = tempDir('iflow-p7-chaos-clock-');
  let service = await startService({ home, ...HIGH_LIMIT });
  let restarted;
  try {
    await seedBaseline(service, { messages: 20 });
    const worker = (await apiOk(service, 'GET', `/v1/projects/${SLUG}/workers`)).json.items[0];
    // 一个「应在 2 小时前触发」的 once 定时（catchup=once）。
    const due = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const past = await apiOk(service, 'POST', `/v1/projects/${SLUG}/schedules`, {
      workerId: worker.id,
      kind: 'once',
      expr: due,
      timezone: 'Asia/Shanghai',
      catchup: 'once',
      payload: { task: '时钟跳变后补跑' },
    });
    const future = await apiOk(service, 'POST', `/v1/projects/${SLUG}/schedules`, {
      workerId: worker.id,
      kind: 'once',
      expr: '2030-01-01T00:00:00.000Z',
      timezone: 'Asia/Shanghai',
      catchup: 'once',
    });
    await stopService(service);
    service = undefined;

    // 模拟时钟前跳 2h：库里的 next_run_at 已过；再做一次租约过期。
    const root = path.join(home, 'projects', SLUG);
    const dbFile = projectDb(root);
    const db = openDb(dbFile);
    try {
      db.prepare(`UPDATE schedule SET next_run_at = ? WHERE id = ?`).run(due, past.json.id);
      db.prepare(`UPDATE dispatch_lease SET expires_at = ? WHERE status = 'active'`).run(
        new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      );
    } finally {
      db.close();
    }

    restarted = await startService({ home, ...HIGH_LIMIT });
    const queue = (await apiOk(restarted, 'GET', `/v1/projects/${SLUG}/dispatch/queue`)).json;
    const dueRequests = queue.requests.filter((request) => request.dedupeKey?.includes(past.json.id) || request.sourceRef === past.json.id);
    const futureRequests = queue.requests.filter((request) => request.dedupeKey?.includes(future.json.id) || request.sourceRef === future.json.id);
    check(checks, '时钟前跳后过期定时被补跑一次', dueRequests.length === 1, {
      requestIds: queue.requests.map((request) => request.id),
      dueSchedule: past.json.id,
    });
    check(checks, '未来定时未被提前触发', futureRequests.length === 0, { futureSchedule: future.json.id });
    const lease = queue.leases.find((item) => item.status === 'expired' || item.status === 'active');
    check(checks, '过期租约被启动扫描回收/标记', queue.activeLeaseCount === 0 || lease?.status === 'expired', {
      activeLeaseCount: queue.activeLeaseCount,
      leases: queue.leases.map((item) => ({ id: item.id, status: item.status })),
    });
    const after = auditProject(home);
    for (const item of auditInvariants(after)) check(checks, `时钟跳变后：${item.name}`, item.ok, item.detail);

    // 再重启一次：幂等，不重复补跑。
    await stopService(restarted);
    restarted = await startService({ home, ...HIGH_LIMIT });
    const queue2 = (await apiOk(restarted, 'GET', `/v1/projects/${SLUG}/dispatch/queue`)).json;
    const dueRequests2 = queue2.requests.filter((request) => request.dedupeKey?.includes(past.json.id) || request.sourceRef === past.json.id);
    check(checks, '再次启动不重复补跑（幂等）', dueRequests2.length === 1, { count: dueRequests2.length });
    return {
      simulatedSystemClock: true,
      dueSchedule: past.json.id,
      futureSchedule: future.json.id,
      requests: queue.requests.length,
      dueRequests: dueRequests.length,
    };
  } finally {
    if (service) await stopService(service).catch(() => undefined);
    if (restarted) await stopService(restarted).catch(() => undefined);
    removeDir(home);
  }
}

const CASES = [
  {
    id: 'power-loss',
    title: '硬杀服务（模拟断电）',
    simulated: true,
    injection: '写入进行中 SIGKILL 服务进程（TerminateProcess），不执行 dispose / 不 checkpoint',
    expected: '已提交事务全部保留；在途请求失败但不产生半条消息；重启后 seq 连续、FTS 与频道计数一致、WAL 可回放',
    recovery: '重新启动服务（插件 supervisor 或 install 后启动）；必要时 restore 备份',
    run: casePowerLoss,
  },
  {
    id: 'kill-host',
    title: '宿主进程消失（模拟）',
    simulated: true,
    injection: '硬杀服务并保持不重启，模拟宿主随服务一起消失；随后写坏 runtime.json 再启动新宿主；最后并发起第二实例',
    expected: '陈旧/损坏 runtime.json 不阻塞启动；旧 token 失效；同 home 第二实例退出码 75；数据完整',
    recovery: '重新启动 DSH（插件自动拉起服务）；陈旧 runtime 由新实例覆盖',
    run: caseKillHost,
  },
  {
    id: 'port-occupied',
    title: '端口占用',
    injection: '先占用固定端口，再让服务 IFLOW_PORT 指向该端口',
    expected: '启动失败并快速退出（退出码 1，错误含 EADDRINUSE/address）；不写 runtime、不半初始化；释放端口后可正常启动',
    recovery: '释放占用端口的进程，或让服务继续用 IFLOW_PORT=0（默认随机端口）',
    run: casePortOccupied,
  },
  {
    id: 'disk-readonly',
    title: '磁盘只读（模拟）',
    simulated: true,
    injection: '用 NTFS 拒绝当前用户写权限模拟只读盘（未使用真实只读介质/写保护）',
    expected: '启动失败并指出不可写；数据未被破坏；恢复写权限后正常启动且消息可读',
    recovery: '恢复目录写权限（icacls /remove:d），再启动服务',
    run: caseDiskReadonly,
  },
  {
    id: 'disk-full',
    title: '满盘（等价注入）',
    simulated: true,
    injection:
      '两段等价注入：① 凭据目录拒绝写（真实文件 I/O 失败）；② 项目库副本 PRAGMA max_page_count 触发 SQLITE_FULL（未写满系统盘）',
    expected: '请求失败但不留库内脏行/半成品密钥文件；SQLITE_FULL 时事务回滚无半条写入；恢复后写入正常',
    recovery: '清理磁盘或恢复 ACL；SQLite 上限在连接关闭后自动恢复（生产需要真实扩容）',
    run: caseDiskFull,
  },
  {
    id: 'clock-jump',
    title: '时钟跳变（模拟）',
    simulated: true,
    injection: '直接改库内 next_run_at / expires_at 到过去（未改系统时钟，也未改 NTP）',
    expected: '过期 once 定时补跑且只跑一次；未来定时不提前触发；过期租约被启动扫描回收；数据一致',
    recovery: '无需人工步骤：重启服务即完成补跑与回收；重复启动幂等',
    run: caseClockJump,
  },
];

export async function runChaosMatrix({ only = [], evidenceFile, keep = false } = {}) {
  const startedAt = Date.now();
  const evidence = {
    format: 'iflow-p7-chaos-matrix',
    formatVersion: 1,
    host: hostInfo(),
    startedAt: new Date().toISOString(),
    cases: [],
    ok: false,
  };
  for (const spec of CASES) {
    if (only.length > 0 && !only.includes(spec.id)) continue;
    const result = await runCase(spec, spec.run);
    evidence.cases.push(result);
    process.stdout.write(`${result.ok ? '✓' : '✗'} ${spec.id} ${spec.title} (${result.durationMs}ms)\n`);
  }
  evidence.ok = evidence.cases.length > 0 && evidence.cases.every((item) => item.ok);
  evidence.completedAt = new Date().toISOString();
  evidence.durationMs = Date.now() - startedAt;
  if (!keep) {
    // 每个用例自己清理目录；这里只保留证据。
  }
  if (evidenceFile) writeJson(evidenceFile, evidence);
  return evidence;
}

export function printChaosSummary(evidence) {
  printTable(
    evidence.cases.map((item) => [
      item.ok ? '✓' : '✗',
      item.id,
      item.title,
      item.simulated ? '模拟' : '真机',
      String(item.checks.filter((checkItem) => checkItem.ok).length) + `/${item.checks.length}`,
      `${(item.durationMs / 1000).toFixed(1)}s`,
    ]),
    ['', '用例', '标题', '类型', '检查', '耗时'],
  );
  process.stdout.write(
    `\n${evidence.ok ? '✅' : '❌'} 混沌矩阵${evidence.ok ? '通过' : '失败'}（${(evidence.durationMs / 1000).toFixed(1)}s）\n`,
  );
}

export { waitFor };
