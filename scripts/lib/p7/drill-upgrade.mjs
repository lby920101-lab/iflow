/**
 * 升级演练（T7.4 验收）：v7/v10/v13 → 当前，外加「迁移失败 → 自动回滚 → 修复重试」。
 *
 * 旧库由 `runMigrations(db, PROJECT_MIGRATIONS, target)` 构造，不手写 DDL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { openDb, schemaVersionOf, tableCounts } from './db.mjs';
import { createLegacyHome, assertLegacyShape } from './legacy.mjs';
import { upgradeHome, latestVersions } from './upgrade.mjs';
import { apiOk, startService, stopService } from './service.mjs';
import { extRequest, searchMessages, sendMessage } from './seed.mjs';
import { hostInfo, printTable, removeDir, tempDir, writeJson } from './util.mjs';

const PROJECT = '/v1/projects';
const SLUG = 'demo';

/** 端到端校验升级后的旧数据（起真实服务，走公开 API）。 */
async function verifyThroughService(handle, { version }) {
  const checks = [];
  const check = (name, ok, detail = {}) => checks.push({ name, ok, detail });

  const projects = (await apiOk(handle, 'GET', PROJECT)).json;
  check('项目仍可列出', projects.items?.length >= 1, { count: projects.items?.length });
  const workers = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/workers`)).json;
  const names = workers.items.map((worker) => worker.name).sort();
  check('工人名字保留', names.join(',') === 'Alice,HR', { names });

  const channels = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/channels`)).json;
  const channel = channels.items.find((item) => item.name === 'general');
  check('频道保留', channel !== undefined, { channels: channels.items.map((item) => item.name) });

  if (channel) {
    const messages = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/channels/${channel.id}/messages?limit=50`)).json;
    check('旧消息保留（3 条）', messages.items.length === 3, { count: messages.items.length });
    const search = await searchMessages(handle, { channelId: channel.id, q: '协作频道' });
    check('旧消息全文检索命中（FTS 数据保留）', search.mode === 'trigram' && search.items.length === 1, {
      mode: search.mode,
      hits: search.items.length,
    });
    // 升级后写路径仍正常：新消息能写、能检索。
    const created = await sendMessage(handle, { channelId: channel.id, body: `升级后新消息 v${version}` });
    check('升级后可写入新消息', created.status === 201, { status: created.status });
    const newSearch = await searchMessages(handle, { channelId: channel.id, q: `升级后新消息 v${version}` });
    check('升级后新消息可检索', newSearch.items.length === 1, { hits: newSearch.items.length });
  }

  const workersList = workers.items;
  const alice = workersList.find((worker) => worker.name === 'Alice');
  if (alice && version >= 10) {
    const budget = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/workers/${alice.id}/budget`)).json;
    check('预算配置保留', budget.totalCents === 5_000, { totalCents: budget.totalCents });
    check('账本花费保留（12 分）', budget.spentCents === 12, { spentCents: budget.spentCents });
  }

  if (version >= 10) {
    const accounts = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/accounts`)).json;
    check('账户与凭据引用保留', accounts.items.some((item) => item.name === 'ops' && item.hasPassword), {
      accounts: accounts.items.map((item) => ({ name: item.name, hasPassword: item.hasPassword })),
    });
  }

  if (version >= 13) {
    const wiki = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/wiki/pages`)).json;
    check('百科页保留', wiki.items.some((item) => item.title === '旧百科页'), {
      pages: wiki.items.map((item) => item.title),
    });
    const page = wiki.items.find((item) => item.title === '旧百科页');
    if (page) {
      const revisions = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/wiki/pages/${page.id}/revisions`)).json;
      check('百科版本保留（2 版）', revisions.items.length === 2, { revisions: revisions.items.length });
    }
    const boards = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/boards`)).json;
    check('看板保留', boards.items.some((item) => item.name === '旧看板'), {
      boards: boards.items.map((item) => item.name),
    });
    const board = boards.items.find((item) => item.name === '旧看板');
    if (board) {
      const cards = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/boards/${board.id}/cards`)).json;
      check('卡片保留', cards.items.some((item) => item.title === '旧卡片'), {
        cards: cards.items.map((item) => item.title),
      });
    }
    const schedules = (await apiOk(handle, 'GET', `${PROJECT}/${SLUG}/schedules`)).json;
    check('定时保留', schedules.items.length === 1, { schedules: schedules.items.length });
  }

  // token 是 v14 新表：建一个 ext token 并调用，证明迁移出来的新表可用。
  const token = (await apiOk(handle, 'POST', `${PROJECT}/${SLUG}/admin/tokens`, { name: 'upgrade-check', scopes: ['read'] })).json;
  const ext = await extRequest(handle, token.token, '/v1/ext/workers');
  check('升级后新建对外 token 可用', ext.status === 200, { status: ext.status });

  return { checks, ok: checks.every((item) => item.ok) };
}

async function runScenario({ version, evidence }) {
  const home = tempDir(`iflow-p7-upgrade-v${version}-`);
  const backupRoot = tempDir(`iflow-p7-upgrade-v${version}-backup-`);
  const latest = await latestVersions();
  const legacy = await createLegacyHome({ home, version });
  const shape = assertLegacyShape(path.join(legacy.rootPath, 'iflow.db'), version);
  const beforeCounts = tableCounts(path.join(legacy.rootPath, 'iflow.db'));
  const scenario = {
    version,
    home,
    latest,
    shape,
    before: { schemaVersion: schemaVersionOf(path.join(legacy.rootPath, 'iflow.db')), tables: beforeCounts },
  };
  let handle;
  try {
    const report = await upgradeHome({
      home,
      label: `upgrade-v${version}`,
      backupDir: path.join(backupRoot, `pre-upgrade-v${version}`),
    });
    scenario.report = {
      ok: report.ok,
      needsUpgrade: report.needsUpgrade,
      backupDir: report.backupDir,
      dbs: report.dbs.map((database) => ({
        kind: database.kind,
        slug: database.slug,
        status: database.status,
        from: database.from,
        to: database.to,
        integrity: database.integrity,
        tablesPreserved: database.tablesPreserved,
        newTables: database.newTables,
      })),
      rollback: report.rollback,
      error: report.error,
    };
    scenario.after = {
      schemaVersion: schemaVersionOf(path.join(legacy.rootPath, 'iflow.db')),
      tables: tableCounts(path.join(legacy.rootPath, 'iflow.db')),
    };
    const backupManifest = JSON.parse(fs.readFileSync(path.join(report.backupDir, 'backup.json'), 'utf8'));
    scenario.backup = {
      status: backupManifest.status,
      projects: backupManifest.totals?.projects,
      serviceRunning: backupManifest.serviceRunning,
    };

    handle = await startService({ home });
    scenario.api = await verifyThroughService(handle, { version });
    await stopService(handle);
    handle = undefined;
  } finally {
    if (handle) await stopService(handle).catch(() => undefined);
    scenario.ok =
      scenario.report?.ok === true &&
      scenario.after?.schemaVersion === latest.project &&
      scenario.api?.ok === true &&
      scenario.backup?.status === 'ok';
    if (!scenario.ok) evidence.failures.push(`v${version} 升级/校验失败`);
    try {
      removeDir(home);
      removeDir(backupRoot);
    } catch {
      // 清理失败不影响结论。
    }
  }
  return scenario;
}

/** v13 + 注入失败：`_meta` 上的 BEFORE UPDATE 触发器让 v14 的版本号更新 ABORT。 */
async function runRollbackScenario({ evidence }) {
  const home = tempDir('iflow-p7-upgrade-rollback-');
  const backupRoot = tempDir('iflow-p7-upgrade-rollback-backup-');
  const latest = await latestVersions();
  const legacy = await createLegacyHome({ home, version: 13 });
  const dbFile = path.join(legacy.rootPath, 'iflow.db');
  const countsBefore = tableCounts(dbFile);
  const db = openDb(dbFile);
  try {
    db.exec(
      `CREATE TRIGGER p7_block_meta BEFORE UPDATE ON _meta BEGIN SELECT RAISE(ABORT, 'p7-injected-migration-failure'); END`,
    );
  } finally {
    db.close();
  }
  const scenario = {
    version: 13,
    home,
    injected: 'BEFORE UPDATE ON _meta RAISE(ABORT)',
    before: { schemaVersion: schemaVersionOf(dbFile), tables: countsBefore },
    checks: [],
  };
  const check = (name, ok, detail = {}) => scenario.checks.push({ name, ok, detail });
  let handle;
  try {
    const report = await upgradeHome({
      home,
      label: 'upgrade-rollback',
      backupDir: path.join(backupRoot, 'pre-upgrade'),
    });
    scenario.report = {
      ok: report.ok,
      error: report.error,
      rollback: report.rollback,
      backupDir: report.backupDir,
      dbs: report.dbs,
    };
    check('升级按预期失败', report.ok === false, { error: report.error });
    check('失败后自动回滚成功', report.rollback?.ok === true, report.rollback ?? {});
    const afterDb = path.join(home, 'projects', 'demo', 'iflow.db');
    const afterCounts = tableCounts(afterDb);
    check('回滚后 schema 仍是 v13', schemaVersionOf(afterDb) === 13, { schemaVersion: schemaVersionOf(afterDb) });
    check(
      '回滚后消息/看板/百科行数不变',
      afterCounts.message === countsBefore.message &&
        afterCounts.card === countsBefore.card &&
        afterCounts.wiki_page === countsBefore.wiki_page,
      {
        before: { message: countsBefore.message, card: countsBefore.card, wiki_page: countsBefore.wiki_page },
        after: { message: afterCounts.message, card: afterCounts.card, wiki_page: afterCounts.wiki_page },
      },
    );

    // 注入的触发器属于「人为故障」，先移除再验证服务可读（它本身也被回滚保留在库里）。
    const fixDb = openDb(afterDb);
    try {
      fixDb.exec('DROP TRIGGER p7_block_meta');
    } finally {
      fixDb.close();
    }
    check(
      '回滚后数据可被服务读取',
      await (async () => {
        const probe = await startService({ home });
        try {
          const channels = (await apiOk(probe, 'GET', `/v1/projects/${SLUG}/channels`)).json;
          const channel = channels.items[0];
          const page = (await apiOk(probe, 'GET', `/v1/projects/${SLUG}/channels/${channel.id}/messages?limit=10`)).json;
          return page.items.length === 3;
        } catch {
          return false;
        } finally {
          await stopService(probe);
        }
      })(),
    );

    // 修复注入点后重试：证明「回滚 → 修复 → 再升级」闭环。
    const retry = await upgradeHome({
      home,
      label: 'upgrade-retry',
      backupDir: path.join(backupRoot, 'pre-upgrade-retry'),
    });
    check('修复后重试升级成功', retry.ok === true, { error: retry.error });
    check('重试后 schema 到 v14', schemaVersionOf(path.join(home, 'projects', 'demo', 'iflow.db')) === latest.project, {
      schemaVersion: schemaVersionOf(path.join(home, 'projects', 'demo', 'iflow.db')),
    });
    handle = await startService({ home });
    const api = await verifyThroughService(handle, { version: 13 });
    check('重试后关键数据全部可读', api.ok, { checks: api.checks.filter((item) => !item.ok) });
    scenario.retry = { ok: retry.ok, dbs: retry.dbs.map((database) => ({ from: database.from, to: database.to })) };
  } finally {
    if (handle) await stopService(handle).catch(() => undefined);
    try {
      removeDir(home);
      removeDir(backupRoot);
    } catch {
      // 清理失败不影响结论。
    }
  }
  scenario.ok = scenario.checks.every((item) => item.ok);
  if (!scenario.ok) evidence.failures.push('回滚演练失败');
  return scenario;
}

/** 已是最新版本时不应重复备份/迁移。 */
async function runNoopScenario() {
  const home = tempDir('iflow-p7-upgrade-noop-');
  try {
    const latest = await latestVersions();
    const legacy = await createLegacyHome({ home, version: latest.project });
    const report = await upgradeHome({ home, label: 'noop' });
    return {
      ok: report.ok === true && report.needsUpgrade === false && report.backupDir === null,
      needsUpgrade: report.needsUpgrade,
      backupDir: report.backupDir,
      schemaVersion: schemaVersionOf(path.join(legacy.rootPath, 'iflow.db')),
    };
  } finally {
    removeDir(home);
  }
}

export async function runUpgradeDrill({ evidenceFile } = {}) {
  const startedAt = Date.now();
  const evidence = {
    format: 'iflow-p7-upgrade-drill',
    formatVersion: 1,
    host: hostInfo(),
    startedAt: new Date().toISOString(),
    latest: await latestVersions(),
    scenarios: [],
    failures: [],
    ok: false,
  };
  evidence.scenarios.push(await runScenario({ version: 7, evidence }));
  evidence.scenarios.push(await runScenario({ version: 10, evidence }));
  evidence.scenarios.push(await runScenario({ version: 13, evidence }));
  evidence.scenarios.push(await runRollbackScenario({ evidence }));
  evidence.scenarios.push(await runNoopScenario());
  evidence.ok = evidence.failures.length === 0 && evidence.scenarios.every((scenario) => scenario.ok);
  evidence.completedAt = new Date().toISOString();
  evidence.durationMs = Date.now() - startedAt;
  if (evidenceFile) writeJson(evidenceFile, evidence);
  return evidence;
}

export function printUpgradeSummary(evidence) {
  const rows = evidence.scenarios.map((scenario) => [
    scenario.version === undefined ? 'noop' : `v${scenario.version}`,
    scenario.injected ? '失败注入→回滚→重试' : '升级',
    scenario.ok ? '✓' : '✗',
    scenario.report?.error
      ? `error: ${String(scenario.report.error).slice(0, 48)}`
      : `v${scenario.before?.schemaVersion ?? '?'} → v${scenario.after?.schemaVersion ?? scenario.retry?.dbs?.at(-1)?.to ?? '?'}`,
  ]);
  printTable(rows, ['场景', '类型', '结果', '版本']);
  process.stdout.write(
    `\n${evidence.ok ? '✅' : '❌'} 升级演练${evidence.ok ? '通过' : '失败'}（${(evidence.durationMs / 1000).toFixed(1)}s）\n`,
  );
  if (!evidence.ok) {
    for (const failure of evidence.failures) process.stdout.write(`  - ${failure}\n`);
  }
}
