/**
 * 性能基线（T7.2）：对照 overall.md §7.3 的六项指标出数字。
 *
 * | 指标 | 目标 |
 * |---|---|
 * | 项目并发工人 | 默认 4、可配 8 不劣化（8 个并发 claim 全获批，第 9 个排队） |
 * | 单频道 10k 消息分页 | P95 < 150ms |
 * | 全文检索 | P95 < 300ms |
 * | 事件流 | 1k msg/min 不丢不重复（1 分钟持续写入） |
 * | 冷启动 | < 800ms |
 * | 内存 | < 150MB（空项目） |
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openDb, tableCounts } from './db.mjs';
import {
  createChannel,
  createProject,
  createWorker,
  listAllMessages,
  sendMessage,
  waitFor,
} from './seed.mjs';
import { api, apiOk, isHealthy, rssMb, serviceEntry, startService, stopService } from './service.mjs';
import { hostInfo, printTable, removeDir, sleep, stats, tempDir, writeJson } from './util.mjs';

const SLUG = 'bench';
const HIGH_LIMIT = '100000';

/** 并发 8：8 个 claim 获批、第 9 个排队；随后逐个 settle 释放名额。 */
async function measureConcurrency(handle) {
  const project = await createProject(handle, { slug: SLUG, name: '性能基线', maxConcurrentWorkers: 8 });
  const workers = [];
  for (let index = 0; index < 9; index += 1) {
    workers.push(await createWorker(handle, { slug: SLUG, name: `worker-${index + 1}` }));
  }
  for (const [index, worker] of workers.entries()) {
    await apiOk(handle, 'POST', `/v1/projects/${SLUG}/work`, {
      workerId: worker.id,
      source: 'manual',
      dedupeKey: `bench-work-${index}`,
      priority: 'interactive',
    });
  }

  const claimStarted = Date.now();
  const claims = await Promise.all(
    workers.map(async (worker) => {
      const startedAt = performance.now();
      const response = await api(handle, 'POST', `/v1/projects/${SLUG}/dispatch/claim`, { workerId: worker.id, waitMs: 0 });
      return { workerId: worker.id, status: response.status, ms: performance.now() - startedAt, json: response.json };
    }),
  );
  const claimMs = Date.now() - claimStarted;
  const granted = claims.filter((claim) => claim.status === 200);
  const queued = claims.filter((claim) => claim.status === 204);
  const latencies = granted.map((claim) => claim.ms);

  // 并发安全：8 张活动租约，requestIds 不重复。
  const requestIds = granted.flatMap((claim) => claim.json.requests.map((request) => request.id));
  const leasesGranted = new Set(granted.map((claim) => claim.json.lease.id)).size;

  // 释放名额：settle 全部租约（done）。
  for (const claim of granted) {
    await apiOk(handle, 'POST', `/v1/projects/${SLUG}/dispatch/${claim.json.lease.id}/settle`, { outcome: 'done' });
  }
  const drained = (await apiOk(handle, 'GET', `/v1/projects/${SLUG}/dispatch/queue`)).json;
  const ninth = claims.find((claim) => claim.status === 204);
  const ninthRetry = await api(handle, 'POST', `/v1/projects/${SLUG}/dispatch/claim`, {
    workerId: ninth?.workerId,
    waitMs: 0,
  });

  return {
    maxConcurrentWorkers: project.maxConcurrentWorkers,
    workers: workers.length,
    granted: granted.length,
    queued: queued.length,
    leasesGranted,
    uniqueRequestIds: new Set(requestIds).size,
    activeLeaseCountAfterDrain: drained.activeLeaseCount,
    ninthRetryStatus: ninthRetry.status,
    claimMs,
    claimLatencyMs: stats(latencies),
    ok:
      granted.length === 8 &&
      queued.length === 1 &&
      leasesGranted === 8 &&
      new Set(requestIds).size === 8 &&
      drained.activeLeaseCount === 0 &&
      ninthRetry.status === 200,
  };
}

/** 并发 8 个客户端写读：吞吐与 P95（同一服务进程，压消息扇出与 HTTP 处理）。 */
async function measureConcurrentClients(handle, { channelId, clients = 8, perClient = 30 } = {}) {
  const latencies = [];
  const startedAt = Date.now();
  let errors = 0;
  const sendOne = async (index) => {
    const begin = performance.now();
    const response = await api(handle, 'POST', `/v1/projects/${SLUG}/channels/${channelId}/messages`, {
      body: `并发客户端 ${index}`,
    });
    latencies.push(performance.now() - begin);
    if (response.status !== 201) errors += 1;
  };
  const listOne = async () => {
    const begin = performance.now();
    const response = await api(handle, 'GET', `/v1/projects/${SLUG}/channels/${channelId}/messages?limit=50`);
    latencies.push(performance.now() - begin);
    if (response.status !== 200) errors += 1;
  };
  await Promise.all(
    Array.from({ length: clients }, async (_value, client) => {
      for (let index = 0; index < perClient; index += 1) {
        await sendOne(client * perClient + index);
        if (index % 5 === 0) await listOne();
      }
    }),
  );
  const elapsedMs = Date.now() - startedAt;
  const requests = clients * perClient + Math.ceil(perClient / 5) * clients;
  return {
    clients,
    requests,
    errors,
    elapsedMs,
    throughputPerSec: (requests / elapsedMs) * 1000,
    latencyMs: stats(latencies),
    ok: errors === 0 && latencies.length === requests,
  };
}

/** 10k 消息：写入吞吐 + 分页 P95 + 全文检索 P95。 */
async function measureMessages(handle, { count = 10_000, pageSize = 100 } = {}) {
  const channel = await createChannel(handle, { slug: SLUG, name: '吞吐与检索', msgLimit: 100_000 });
  const seedStartedAt = Date.now();
  const batch = 50;
  for (let index = 0; index < count; index += batch) {
    await Promise.all(
      Array.from({ length: Math.min(batch, count - index) }, (_value, offset) => {
        const number = index + offset;
        return sendMessage(handle, {
          slug: SLUG,
          channelId: channel.id,
          body: `工单 ${number} 需求：预算与频道 的协作说明 deepseek ${number % 97 === 0 ? '里程碑' : ''}`,
        });
      }),
    );
  }
  const seedMs = Date.now() - seedStartedAt;

  // 分页：从最新往前翻完整个频道。
  const pageLatencies = [];
  let beforeSeq;
  let pages = 0;
  for (;;) {
    const query = `?limit=${pageSize}${beforeSeq === undefined ? '' : `&beforeSeq=${beforeSeq}`}`;
    const startedAt = performance.now();
    const page = await apiOk(handle, 'GET', `/v1/projects/${SLUG}/channels/${channel.id}/messages${query}`);
    pageLatencies.push(performance.now() - startedAt);
    pages += 1;
    if (page.json.nextCursor === null) break;
    beforeSeq = page.json.nextCursor;
  }
  const pagination = stats(pageLatencies);

  // 检索：多查询重复采样（trigram 路径）。
  const queries = [
    '预算与频道',
    '协作说明 deepseek',
    '工单 9999',
    '里程碑',
    '需求：预算',
    'deepseek',
  ];
  const searchLatencies = [];
  for (let round = 0; round < 5; round += 1) {
    for (const q of queries) {
      const startedAt = performance.now();
      const response = await apiOk(
        handle,
        'GET',
        `/v1/projects/${SLUG}/channels/${channel.id}/messages?q=${encodeURIComponent(q)}&limit=20`,
      );
      searchLatencies.push(performance.now() - startedAt);
      if (round === 0 && response.json.items.length === 0) {
        throw new Error(`检索无命中: ${q}`);
      }
    }
  }
  const search = stats(searchLatencies);
  const total = await listAllMessages(handle, { slug: SLUG, channelId: channel.id, pageSize: 200 });
  const counts = tableCounts(path.join(handle.home, 'projects', SLUG, 'iflow.db'));

  return {
    inserted: count + 0,
    seedMs,
    seedPerSec: (count / seedMs) * 1000,
    pageSize,
    pages,
    channelMessages: counts.message ?? 0,
    paginationMs: pagination,
    searchMs: search,
    searchQueries: queries.length * 5,
    readBack: total.length,
    ok:
      counts.message >= count &&
      pagination.p95 !== null &&
      pagination.p95 < 150 &&
      search.p95 !== null &&
      search.p95 < 300,
    targets: { paginationP95Ms: 150, searchP95Ms: 300 },
  };
}

/** 事件流：1 分钟内写 1000 条消息，NDJSON 不丢不重复。 */
async function measureEvents(handle, { total = 1_000, durationMs = 60_000 } = {}) {
  const channel = await createChannel(handle, { slug: SLUG, name: '事件流', msgLimit: 10_000 });
  const dbFile = path.join(handle.home, 'projects', SLUG, 'iflow.db');
  const db = openDb(dbFile);
  let startSeq;
  try {
    startSeq = Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM event_log').get().seq);
  } finally {
    db.close();
  }

  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${handle.port}/v1/projects/${SLUG}/events?since=${startSeq}`, {
    headers: { authorization: `Bearer ${handle.token}` },
    signal: controller.signal,
  });
  if (!response.ok || !response.body) throw new Error(`事件流订阅失败: ${response.status}`);
  const events = [];
  const heartbeats = [];
  let parseErrors = 0;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consumer = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line.length > 0) {
            try {
              const event = JSON.parse(line);
              if (event.heartbeat) heartbeats.push(event);
              else events.push(event);
            } catch {
              parseErrors += 1;
            }
          }
          newline = buffer.indexOf('\n');
        }
      }
    } catch (error) {
      if (!String(error).includes('aborted')) throw error;
    }
  })();

  const messageEvents = () => events.filter((event) => event.type === 'message.created');
  const intervalMs = durationMs / total;
  const startedAt = Date.now();
  for (let index = 0; index < total; index += 1) {
    const wait = startedAt + index * intervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    await sendMessage(handle, { slug: SLUG, channelId: channel.id, body: `事件流消息 ${index}` });
  }
  const sendMs = Date.now() - startedAt;
  await waitFor(() => messageEvents().length >= total, { timeoutMs: 30_000, label: '事件流收齐 1000 条' });
  await sleep(300);
  controller.abort();
  reader.cancel().catch(() => undefined);
  await consumer.catch(() => undefined);

  const received = messageEvents();
  const seqs = received.map((event) => event.payload.seq);
  const unique = new Set(seqs);
  const sorted = [...seqs].sort((a, b) => a - b);
  const monotonic = seqs.every((seq, index) => index === 0 || seq > seqs[index - 1]);
  const expectedStart = Math.min(...seqs);
  return {
    total,
    durationMs: Date.now() - startedAt,
    sendMs,
    targetPerMin: 1_000,
    received: received.length,
    unique: unique.size,
    heartbeats: heartbeats.length,
    parseErrors,
    monotonic,
    firstSeq: expectedStart,
    lastSeq: Math.max(...seqs),
    contiguous: sorted.length === total && sorted.at(-1) - sorted[0] + 1 === total,
    ok:
      received.length === total &&
      unique.size === total &&
      parseErrors === 0 &&
      monotonic &&
      sorted.length === total &&
      sorted.at(-1) - sorted[0] + 1 === total,
  };
}

/** 冷启动：直接 spawn 并解析 IFLOW_READY 行（毫秒级精度）。 */
async function measureColdStart(home) {
  const entry = serviceEntry();
  const results = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const startedAt = performance.now();
    const child = spawn(process.execPath, [entry], {
      env: { ...process.env, IFLOW_HOME: home, IFLOW_PORT: '0', IFLOW_RATE_LIMIT: HIGH_LIMIT, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => (stderr += chunk.toString('utf8')));
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`冷启动超时\n${stderr}`)), 20_000);
      const poll = setInterval(() => {
        const match = /IFLOW_READY (\{.*\})/u.exec(stdout);
        if (match) {
          clearInterval(poll);
          clearTimeout(timer);
          resolve(JSON.parse(match[1]));
        }
      }, 5);
      child.on('exit', (code) => {
        clearInterval(poll);
        clearTimeout(timer);
        reject(new Error(`服务退出 code=${code}\n${stderr}`));
      });
    });
    const readyMs = performance.now() - startedAt;
    const healthStartedAt = performance.now();
    const healthy = await isHealthy(ready.port, ready.token);
    const healthMs = performance.now() - healthStartedAt;
    await fetch(`http://127.0.0.1:${ready.port}/v1/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ready.token}` },
      signal: AbortSignal.timeout(2_000),
    }).catch(() => undefined);
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5_000);
      child.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    results.push({ readyMs, healthMs, port: ready.port, schemaVersion: ready.schemaVersion, healthy });
    await sleep(150);
  }
  const readyMs = results.map((result) => result.readyMs);
  return {
    runs: results,
    readyMs: stats(readyMs),
    maxMs: Math.max(...readyMs),
    targetMs: 800,
    ok: Math.max(...readyMs) < 800,
  };
}

/** 内存：空项目（新建 home，无业务库）与 10k 项目各测一次 RSS。 */
async function measureMemory({ emptyHome, loadedHome }) {
  const measure = async (home) => {
    const handle = await startService({ home, env: { IFLOW_RATE_LIMIT: HIGH_LIMIT } });
    try {
      await sleep(1_500);
      const rss = rssMb(handle.pid);
      return { rssMb: rss, port: handle.port };
    } finally {
      await stopService(handle);
    }
  };
  const empty = await measure(emptyHome);
  const loaded = await measure(loadedHome);
  return {
    emptyProjectMb: empty.rssMb,
    loadedProjectMb: loaded.rssMb,
    targetMb: 150,
    ok: empty.rssMb !== null && empty.rssMb < 150,
  };
}

export async function runBench({ evidenceFile } = {}) {
  const startedAt = Date.now();
  const home = tempDir('iflow-p7-bench-');
  const emptyHome = tempDir('iflow-p7-bench-empty-');
  const evidence = {
    format: 'iflow-p7-bench',
    formatVersion: 1,
    host: hostInfo(),
    startedAt: new Date().toISOString(),
    targets: {
      concurrency: 8,
      paginationP95Ms: 150,
      searchP95Ms: 300,
      eventsPerMin: 1_000,
      coldStartMs: 800,
      memoryMb: 150,
    },
    results: {},
    verdicts: [],
    ok: false,
  };
  let handle = await startService({ home, env: { IFLOW_RATE_LIMIT: HIGH_LIMIT } });
  try {
    evidence.results.concurrency = await measureConcurrency(handle);
    process.stdout.write(`· 并发 8：${evidence.results.concurrency.granted}/8 获批\n`);

    const concurrencyChannel = await createChannel(handle, { slug: SLUG, name: '并发' });
    evidence.results.concurrentClients = await measureConcurrentClients(handle, { channelId: concurrencyChannel.id });
    process.stdout.write(`· 并发客户端：${Math.round(evidence.results.concurrentClients.throughputPerSec)} req/s\n`);

    evidence.results.messages = await measureMessages(handle, { count: 10_000 });
    process.stdout.write(
      `· 10k 消息：分页 P95 ${evidence.results.messages.paginationMs.p95.toFixed(1)}ms / 检索 P95 ${evidence.results.messages.searchMs.p95.toFixed(1)}ms\n`,
    );

    evidence.results.events = await measureEvents(handle);
    process.stdout.write(`· 事件流：${evidence.results.events.received}/1000（60s）\n`);

    const dbPath = path.join(home, 'projects', SLUG, 'iflow.db');
    evidence.results.messages.dbBytes = fs.statSync(dbPath).size;

    await stopService(handle);
    handle = undefined;
    evidence.results.coldStart = await measureColdStart(home);
    process.stdout.write(`· 冷启动：max ${evidence.results.coldStart.maxMs.toFixed(0)}ms\n`);
    evidence.results.memory = await measureMemory({ emptyHome, loadedHome: home });
    process.stdout.write(`· 内存：空项目 ${evidence.results.memory.emptyProjectMb?.toFixed(1)}MB\n`);

    const verdict = (metric, target, actual, ok, note) =>
      evidence.verdicts.push({ metric, target, actual, ok, ...(note ? { note } : {}) });
    verdict('并发工人', '8 并发获批、第 9 个排队', `${evidence.results.concurrency.granted} 获批 / ${evidence.results.concurrency.queued} 排队`, evidence.results.concurrency.ok);
    verdict(
      '10k 消息分页 P95',
      '< 150ms',
      `${evidence.results.messages.paginationMs.p95?.toFixed(1)}ms（${evidence.results.messages.pages} 页）`,
      evidence.results.messages.paginationMs.p95 < 150,
    );
    verdict(
      '10k 消息检索 P95',
      '< 300ms',
      `${evidence.results.messages.searchMs.p95?.toFixed(1)}ms（${evidence.results.messages.searchQueries} 次）`,
      evidence.results.messages.searchMs.p95 < 300,
    );
    verdict(
      '事件流 1k/min',
      '不丢不重复（1000 条/60s）',
      `${evidence.results.events.received} 条、去重 ${evidence.results.events.unique}、连续 ${evidence.results.events.contiguous}`,
      evidence.results.events.ok,
    );
    verdict('冷启动', '< 800ms', `${evidence.results.coldStart.maxMs.toFixed(0)}ms（3 次最大）`, evidence.results.coldStart.ok);
    verdict('内存（空项目）', '< 150MB', `${evidence.results.memory.emptyProjectMb?.toFixed(1)}MB`, evidence.results.memory.ok);
    verdict('并发客户端（8 客户端读写）', '错误率 0', `${evidence.results.concurrentClients.errors} 错误`, evidence.results.concurrentClients.ok);

    evidence.ok = evidence.verdicts.every((item) => item.ok);
    evidence.completedAt = new Date().toISOString();
    evidence.durationMs = Date.now() - startedAt;
    if (evidenceFile) writeJson(evidenceFile, evidence);
    return evidence;
  } finally {
    if (handle) await stopService(handle).catch(() => undefined);
    removeDir(home);
    removeDir(emptyHome);
  }
}

export function printBenchSummary(evidence) {
  printTable(
    evidence.verdicts.map((item) => [item.ok ? '✓' : '✗', item.metric, item.target, item.actual]),
    ['', '指标', '目标', '实测'],
  );
  process.stdout.write(
    `\n${evidence.ok ? '✅' : '❌'} 性能基线${evidence.ok ? '达标' : '未全部达标'}（${(evidence.durationMs / 1000).toFixed(1)}s）\n`,
  );
}
