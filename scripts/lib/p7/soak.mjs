/**
 * 长稳重载（T7.7，缩放到 1–2h）。
 *
 * 循环：持续写消息 + 随机日常操作（检索/百科/看板/预算/usage/调度）+ 定时备份 +
 * 定时重启（含硬杀恢复）+ 每分钟指标。结束后做一次最终审计与「恢复最近备份」验证。
 *
 * 明确边界：没有跑满 72h（单机日常使用会打断），完成记录会写明。
 */
import path from 'node:path';
import { createBackup, restoreBackup, verifyBackup } from './backup.mjs';
import { integrityCheck, openDb, tableCounts } from './db.mjs';
import {
  createChannel,
  createProject,
  createWorker,
  ingestUsage,
  listAllMessages,
  readBudget,
  searchMessages,
  sendMessage,
  setBudget,
} from './seed.mjs';
import { api, apiOk, isHealthy, killService, rssMb, startService, stopService } from './service.mjs';
import { hostInfo, percentile, printTable, removeDir, sleep, tempDir, writeJson } from './util.mjs';

const SLUG = 'soak';
const HIGH = { env: { IFLOW_RATE_LIMIT: '1000000' } };

/** 简单可复现随机数（mulberry32）。 */
function rng(seed) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function runSoak({
  minutes = 60,
  evidenceFile,
  home: explicitHome,
  seed = 20261205,
  backupEveryTicks = 600,
  restartEveryTicks = 1200,
  metricEveryTicks = 60,
} = {}) {
  const startedAt = Date.now();
  const totalMs = Math.max(3_000, Math.round(minutes * 60_000));
  const home = explicitHome ? path.resolve(explicitHome) : tempDir('iflow-p7-soak-home-');
  const backupRoot = tempDir('iflow-p7-soak-backups-');
  const random = rng(seed);
  const evidence = {
    format: 'iflow-p7-soak',
    formatVersion: 1,
    host: hostInfo(),
    startedAt: new Date().toISOString(),
    plannedMinutes: minutes,
    ticks: 0,
    metrics: [],
    restarts: [],
    backups: [],
    errors: [],
    operations: {},
    ok: false,
  };
  const op = (name) => {
    evidence.operations[name] = (evidence.operations[name] ?? 0) + 1;
  };
  const recordError = (phase, error) => {
    evidence.errors.push({
      at: new Date().toISOString(),
      tick: evidence.ticks,
      phase,
      error: error instanceof Error ? (error.message ?? String(error)).slice(0, 500) : String(error).slice(0, 500),
    });
  };

  let handle = await startService({ home, ...HIGH });
  let boardId;
  let columnId;
  let wikiPageId;
  let usageSeq = 0;
  let lastBackupDir;
  try {
    await createProject(handle, { slug: SLUG, name: '长稳重载', maxConcurrentWorkers: 8 });
    const workers = [];
    for (let index = 0; index < 4; index += 1) workers.push(await createWorker(handle, { slug: SLUG, name: `soak-${index}` }));
    const channel = await createChannel(handle, {
      slug: SLUG,
      name: 'soak',
      createdBy: workers[0].id,
      msgLimit: 100_000,
      memberIds: workers.map((worker) => worker.id),
    });
    await setBudget(handle, { slug: SLUG, workerId: workers[0].id, totalCents: 100_000 });
    const board = (await apiOk(handle, 'POST', `/v1/projects/${SLUG}/boards`, { name: '长稳看板', createdBy: workers[0].id })).json;
    boardId = board.id;
    const columns = (await apiOk(handle, 'GET', `/v1/projects/${SLUG}/boards/${boardId}/columns`)).json;
    columnId = columns.items[0]?.id;
    const page = (
      await apiOk(handle, 'POST', `/v1/projects/${SLUG}/wiki/pages`, {
        title: '长稳百科',
        bodyMd: '# 长稳\n\n初始版本。',
        author: workers[0].id,
      })
    ).json;
    wikiPageId = page.page.id;

    const tickScheduled = Math.max(500, Math.min(1_000, Math.floor(totalMs / 400)));
    const startedMs = Date.now();
    let lastMetricTick = -1;
    for (let tick = 0; Date.now() - startedMs < totalMs; tick += 1) {
      evidence.ticks = tick;
      try {
        // 1) 持续写消息（每秒 1 条，sender 轮换）
        const sender = workers[tick % workers.length].id;
        await sendMessage(handle, {
          slug: SLUG,
          channelId: channel.id,
          sender,
          body: `长稳消息 ${tick} 里程碑 ${tick % 17 === 0 ? 'checkpoint' : ''}`,
        });
        op('message');
      } catch (error) {
        recordError('message', error);
      }

      // 2) 每 5 秒一个随机日常操作
      if (tick % 5 === 0) {
        try {
          const roll = random();
          if (roll < 0.22) {
            await apiOk(handle, 'GET', `/v1/projects/${SLUG}/channels/${channel.id}/messages?limit=50`);
            op('list');
          } else if (roll < 0.4) {
            const search = await searchMessages(handle, { slug: SLUG, channelId: channel.id, q: 'checkpoint' });
            if (search.items.length === 0) throw new Error('检索无命中 checkpoint');
            op('search');
          } else if (roll < 0.55) {
            await apiOk(handle, 'PATCH', `/v1/projects/${SLUG}/wiki/pages/${wikiPageId}`, {
              bodyMd: `# 长稳\n\n第 ${tick} 次修订。`,
              author: workers[0].id,
            });
            op('wiki');
          } else if (roll < 0.7) {
            const created = (
              await apiOk(handle, 'POST', `/v1/projects/${SLUG}/boards/${boardId}/cards`, {
                columnId,
                title: `卡 ${tick}`,
                detail: '长稳',
                assignee: workers[0].id,
              })
            ).json;
            const card = created.card ?? created;
            await apiOk(handle, 'POST', `/v1/projects/${SLUG}/boards/${boardId}/cards/${card.id}/move`, {
              columnId,
              rev: card.rev,
            });
            op('board');
          } else if (roll < 0.82) {
            await readBudget(handle, { slug: SLUG, workerId: workers[0].id });
            op('budget');
          } else if (roll < 0.94) {
            usageSeq += 1;
            await ingestUsage(handle, {
              slug: SLUG,
              workerId: workers[0].id,
              sessionId: 'soak-session',
              samples: [{ seq: usageSeq, inputTokens: 1000, outputTokens: 200 }],
            });
            op('usage');
          } else {
            const queued = (
              await apiOk(handle, 'POST', `/v1/projects/${SLUG}/work`, {
                workerId: tick % 2 === 0 ? workers[0].id : workers[1].id,
                source: 'manual',
                dedupeKey: `soak-work-${tick}`,
              })
            ).json;
            const claim = await api(handle, 'POST', `/v1/projects/${SLUG}/dispatch/claim`, {
              workerId: queued.request.workerId,
              waitMs: 0,
            });
            if (claim.status === 200) {
              await apiOk(handle, 'POST', `/v1/projects/${SLUG}/dispatch/${claim.json.lease.id}/settle`, { outcome: 'done' });
            }
            op('dispatch');
          }
        } catch (error) {
          recordError('operation', error);
        }
      }

      // 3) 每分钟指标
      if (tick % metricEveryTicks === 0 && tick !== lastMetricTick) {
        lastMetricTick = tick;
        try {
          const counts = tableCounts(path.join(home, 'projects', SLUG, 'iflow.db'));
          const db = openDb(path.join(home, 'projects', SLUG, 'iflow.db'));
          let maxEventSeq = 0;
          try {
            maxEventSeq = Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM event_log').get().seq);
          } finally {
            db.close();
          }
          evidence.metrics.push({
            at: new Date().toISOString(),
            minute: Math.round((Date.now() - startedAt) / 60_000),
            rssMb: rssMb(handle.pid),
            messages: counts.message ?? 0,
            events: maxEventSeq,
            errors: evidence.errors.length,
          });
        } catch (error) {
          recordError('metrics', error);
        }
      }

      // 4) 每 10 分钟在线备份
      if (tick % backupEveryTicks === 0) {
        try {
          const outDir = path.join(backupRoot, `backup-${tick}`);
          const startedBackup = Date.now();
          const backup = await createBackup({ home, outDir, label: `soak-${tick}` });
          const verified = verifyBackup(outDir);
          if (!verified.ok) throw new Error(`备份校验失败: ${verified.problems.join('; ')}`);
          lastBackupDir = outDir;
          evidence.backups.push({
            at: new Date().toISOString(),
            tick,
            ms: Date.now() - startedBackup,
            messages: backup.manifest.projects[0]?.tables?.message ?? 0,
            verified: verified.ok,
          });
          op('backup');
        } catch (error) {
          recordError('backup', error);
        }
      }

      // 5) 每 20 分钟重启一次（交替优雅/硬杀）
      if (tick % restartEveryTicks === 0 && tick > 0) {
        const hard = (tick / restartEveryTicks) % 2 === 1;
        try {
          const restartStarted = Date.now();
          if (hard) await killService(handle);
          else await stopService(handle);
          handle = await startService({ home, ...HIGH });
          const healthy = await isHealthy(handle.port, handle.token);
          const audit = await verifyData(home, channel.id, handle);
          evidence.restarts.push({
            at: new Date().toISOString(),
            tick,
            mode: hard ? 'kill' : 'graceful',
            ms: Date.now() - restartStarted,
            healthy,
            messages: audit.messages,
            invariants: audit.ok,
          });
          if (!healthy || !audit.ok) throw new Error(`重启后数据/健康检查失败: ${JSON.stringify(audit)}`);
          op('restart');
        } catch (error) {
          recordError('restart', error);
          try {
            handle = await startService({ home, ...HIGH });
          } catch (startError) {
            recordError('restart-recover', startError);
            break;
          }
        }
      }

      const wait = startedMs + (tick + 1) * tickScheduled - Date.now();
      if (wait > 0) await sleep(Math.min(wait, 1_000));
    }

    // 最终审计 + 恢复最近一次备份
    evidence.durationMs = Date.now() - startedAt;
    evidence.finalAudit = await verifyData(home, channel.id, handle);
    const counts = tableCounts(path.join(home, 'projects', SLUG, 'iflow.db'));
    evidence.finalCounts = counts;
    evidence.finalRssMb = rssMb(handle.pid);
    evidence.messageCount = counts.message ?? 0;
    evidence.channelApiCount = evidence.finalAudit.messages;
    evidence.latencySamples = evidence.finalAudit.latencies;

    await stopService(handle);
    handle = undefined;

    if (lastBackupDir) {
      const restoreHome = tempDir('iflow-p7-soak-restore-');
      try {
        const restore = await restoreBackup({ from: lastBackupDir, home: restoreHome });
        const restored = await startService({ home: restoreHome, ...HIGH });
        try {
          const projects = (await apiOk(restored, 'GET', '/v1/projects')).json;
          const channels = (await apiOk(restored, 'GET', `/v1/projects/${SLUG}/channels`)).json;
          const messages = await listAllMessages(restored, {
            slug: SLUG,
            channelId: channels.items[0].id,
            pageSize: 200,
          });
          evidence.restoreCheck = {
            ok: restore.ok === true && projects.items.length >= 1 && messages.length > 0,
            restoredMessages: messages.length,
            projectCount: projects.items.length,
          };
        } finally {
          await stopService(restored);
        }
      } catch (error) {
        recordError('restore', error);
        evidence.restoreCheck = { ok: false, error: String(error) };
      } finally {
        removeDir(restoreHome);
      }
    } else {
      evidence.restoreCheck = { ok: false, error: '长稳时间太短，没有产生备份' };
    }

    evidence.ok =
      evidence.errors.length === 0 &&
      evidence.finalAudit.ok === true &&
      evidence.restoreCheck.ok === true;
    evidence.completedAt = new Date().toISOString();
    if (evidenceFile) writeJson(evidenceFile, evidence);
    return evidence;
  } finally {
    if (handle) await stopService(handle).catch(() => undefined);
    if (!explicitHome) removeDir(home);
    removeDir(backupRoot);
  }
}

/** 数据不变式 + 少量延迟采样（沿用已运行的服务句柄，避免起第二实例）。 */
async function verifyData(home, channelId, handle) {
  const file = path.join(home, 'projects', SLUG, 'iflow.db');
  const integrity = integrityCheck(file);
  const db = openDb(file);
  let counts;
  let fk;
  let channelCount;
  let latencies = [];
  try {
    counts = tableCounts(file);
    fk = db.prepare('PRAGMA foreign_key_check').all();
    channelCount = Number(db.prepare('SELECT msg_count AS n FROM channel LIMIT 1').get()?.n ?? -1);
  } finally {
    db.close();
  }
  if (handle) {
    try {
      for (let index = 0; index < 5; index += 1) {
        const begin = Date.now();
        await apiOk(handle, 'GET', `/v1/projects/${SLUG}/channels/${channelId}/messages?limit=50`);
        latencies.push(Date.now() - begin);
      }
    } catch {
      latencies = [];
    }
  }
  return {
    ok: integrity.ok && fk.length === 0 && counts.message === channelCount,
    messages: counts.message ?? 0,
    channelCount,
    fts: counts.message_fts ?? null,
    integrity: integrity.messages,
    foreignKeyViolations: fk.length,
    latencies,
    latencyP95: percentile(latencies, 95),
  };
}

export function printSoakSummary(evidence) {
  const rows = evidence.metrics
    .filter((_metric, index) => index % Math.max(1, Math.floor(evidence.metrics.length / 8)) === 0)
    .map((metric) => [String(metric.minute), `${metric.messages}`, `${metric.events}`, metric.rssMb?.toFixed(1) ?? '-', String(metric.errors)]);
  printTable(rows, ['分钟', '消息', '事件 seq', 'RSS(MB)', '错误累计']);
  process.stdout.write('\n');
  printTable(
    [
      ['运行时长', `${(evidence.durationMs / 60_000).toFixed(1)} 分钟`],
      ['消息总数', String(evidence.messageCount ?? 0)],
      ['频道计数一致', String(evidence.finalAudit?.ok ?? false)],
      ['备份次数', String(evidence.backups.length)],
      ['重启次数', `${evidence.restarts.length}（kill/graceful 交替）`],
      ['错误数', String(evidence.errors.length)],
      ['恢复最近备份', String(evidence.restoreCheck?.ok ?? false)],
    ],
    ['项', '值'],
  );
  process.stdout.write(
    `\n${evidence.ok ? '✅' : '❌'} 长稳重载${evidence.ok ? '通过' : '未通过'}（${(evidence.durationMs / 60_000).toFixed(1)} 分钟；未跑满 72h）\n`,
  );
}
