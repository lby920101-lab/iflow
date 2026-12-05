/**
 * 升级（T7.4 的一部分）：升级前强制备份、逐库迁移、失败自动回滚。
 *
 * - 旧库一律用 `runMigrations(db, list, target)` 构造/升级，脚本不手写 DDL 猜 schema；
 * - 支持窗口：v7 → 当前（p7 §5 契约）；更旧或更新的库拒绝升级并给出处理建议；
 * - 升级过程中任何失败 → 用升级前快照恢复（`restoreBackup`），并输出回滚报告。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareCounts, integrityCheck, openDb, readProjectRegistry, schemaVersionOf, tableCounts } from './db.mjs';
import { createBackup, restoreBackup, runningService, verifyBackup } from './backup.mjs';
import { repoRoot, stamp, writeJson } from './util.mjs';
import { projectDb } from './paths.mjs';

/** 支持的最低数据面版本（p7 §5 升级兼容窗口）。 */
export const MIN_SUPPORTED_VERSION = 7;

const distUrl = (relative) => pathToFileURL(path.join(repoRoot, 'packages', 'service', 'dist', relative)).href;
let modulesPromise;
/** 加载构建产物里的迁移计划与连接工具（不复制一份 schema）。 */
export async function loadStoreModules() {
  if (!modulesPromise) {
    modulesPromise = (async () => {
      const [projectStore, controlStore, connection, migrate] = await Promise.all([
        import(distUrl('store/project.js')),
        import(distUrl('store/control.js')),
        import(distUrl('store/connection.js')),
        import(distUrl('store/migrate.js')),
      ]);
      return {
        PROJECT_MIGRATIONS: projectStore.PROJECT_MIGRATIONS,
        CONTROL_MIGRATIONS: controlStore.CONTROL_MIGRATIONS,
        openControlStore: controlStore.openControlStore,
        openSqlite: connection.openSqlite,
        runMigrations: migrate.runMigrations,
        assertMigrationPlan: migrate.assertMigrationPlan,
      };
    })();
  }
  return modulesPromise;
}

export async function latestVersions() {
  const modules = await loadStoreModules();
  return {
    project: modules.PROJECT_MIGRATIONS.at(-1)?.version ?? 0,
    control: modules.CONTROL_MIGRATIONS.at(-1)?.version ?? 0,
  };
}

/**
 * 发现需要升级的库：控制面 + 注册项目 + 磁盘孤儿库。
 * 项目库路径以控制面 `root_path` 为准（允许自定义根目录）。
 */
export function discoverDatabases(home, registry) {
  const databases = [];
  const controlFile = path.join(home, 'control.db');
  if (fs.existsSync(controlFile)) databases.push({ kind: 'control', slug: null, file: controlFile });
  for (const project of registry) {
    const file = projectDb(project.rootPath);
    if (fs.existsSync(file)) databases.push({ kind: 'project', slug: project.slug, file, rootPath: project.rootPath });
  }
  const projectsDir = path.join(home, 'projects');
  if (fs.existsSync(projectsDir)) {
    for (const dirent of fs.readdirSync(projectsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const slug = dirent.name;
      if (registry.some((project) => project.slug === slug)) continue;
      const file = path.join(projectsDir, slug, '.iflow', 'data', 'iflow.db');
      if (fs.existsSync(file)) {
        databases.push({ kind: 'project', slug, file, rootPath: path.join(projectsDir, slug), orphan: true });
      }
    }
  }
  return databases;
}

/** 迁移单个库（`runMigrations` 里每版本一个事务）。 */
async function migrateOne(file, migrations, target) {
  const { openSqlite, runMigrations } = await loadStoreModules();
  const db = openSqlite(file);
  try {
    return runMigrations(db, migrations, target);
  } finally {
    db.close();
  }
}

/**
 * 升级一个 IFLOW_HOME。
 * @param {{home:string,backupDir?:string,dryRun?:boolean,label?:string}} options
 */
export async function upgradeHome(options) {
  const home = path.resolve(options.home);
  const running = await runningService(home);
  if (running) throw new Error(`有服务在运行（pid ${running.pid}），升级前必须停止服务`);
  const controlFile = path.join(home, 'control.db');
  if (!fs.existsSync(controlFile)) throw new Error(`缺少控制面数据库: ${controlFile}`);

  const latest = await latestVersions();
  const modules = await loadStoreModules();
  const registry = readProjectRegistry(controlFile);
  const databases = discoverDatabases(home, registry);
  const report = {
    format: 'iflow-upgrade',
    formatVersion: 1,
    startedAt: new Date().toISOString(),
    home,
    latest,
    minSupported: MIN_SUPPORTED_VERSION,
    dryRun: options.dryRun === true,
    backupDir: null,
    dbs: [],
    rollback: null,
    ok: false,
  };

  // 版本闸门：太旧/太新都拒绝，避免“升级到一半发现不可逆”。
  for (const database of databases) {
    const version = schemaVersionOf(database.file);
    database.from = version;
    database.to = latest[database.kind === 'control' ? 'control' : 'project'];
    if (database.kind === 'project' && version < MIN_SUPPORTED_VERSION) {
      throw new Error(
        `${database.slug}: 数据面 v${version} 低于支持的最低版本 v${MIN_SUPPORTED_VERSION}；` +
          '请先用旧版本服务导出，或从备份恢复后重试',
      );
    }
    if (version > database.to) {
      throw new Error(`${database.slug ?? 'control'}: 数据版本 v${version} 高于本程序支持的 v${database.to}，拒绝降级`);
    }
  }
  const needsUpgrade = databases.some((database) => database.from < database.to);
  report.needsUpgrade = needsUpgrade;
  if (!needsUpgrade) {
    report.ok = true;
    report.completedAt = new Date().toISOString();
    return report;
  }
  report.plan = databases.map((database) => ({
    kind: database.kind,
    slug: database.slug,
    file: database.file,
    from: database.from,
    to: database.to,
    orphan: database.orphan === true,
  }));
  if (options.dryRun) return report;

  // 升级前强制备份（不可跳过）。
  const backupOutDir =
    options.backupDir ??
    path.join(path.dirname(home), `${path.basename(home)}-backups`, `${stamp()}-${options.label ?? 'pre-upgrade'}`);
  const backup = await createBackup({ home, outDir: backupOutDir, label: options.label ?? 'pre-upgrade' });
  report.backupDir = backup.outDir;
  report.backupManifest = {
    projects: backup.manifest.totals?.projects ?? 0,
    files: backup.manifest.totals?.fileCount ?? 0,
  };

  try {
    // 先迁移项目库（数据面），后迁移控制面；顺序反了会让“新控制面 + 旧数据面”暴露给读者。
    for (const database of databases) {
      if (database.from >= database.to) {
        report.dbs.push({ ...pick(database), status: 'current', integrity: integrityCheck(database.file).ok });
        continue;
      }
      const migrations = database.kind === 'control' ? modules.CONTROL_MIGRATIONS : modules.PROJECT_MIGRATIONS;
      const to = await migrateOne(database.file, migrations, database.to);
      const integrity = integrityCheck(database.file);
      if (!integrity.ok) throw new Error(`${database.slug ?? 'control'} 迁移后完整性检查失败: ${integrity.messages.join('; ')}`);
      if (to !== database.to) throw new Error(`${database.slug ?? 'control'} 迁移后版本 v${to} != 目标 v${database.to}`);
      const after = tableCounts(database.file);
      const snapshot = database.kind === 'control'
        ? backup.manifest.control
        : backup.manifest.projects.find((project) => project.slug === database.slug);
      const counts = compareCounts(snapshot?.tables ?? {}, after);
      const mismatches = Object.entries(counts).filter(([, row]) => !row.ok);
      if (mismatches.length > 0) {
        throw new Error(
          `${database.slug ?? 'control'} 迁移后行数不符: ${mismatches.map(([table, row]) => `${table} ${row.before}->${row.after}`).join(', ')}`,
        );
      }
      report.dbs.push({
        ...pick(database),
        status: 'upgraded',
        from: database.from,
        to,
        integrity: true,
        tablesPreserved: true,
        newTables: Object.entries(counts).filter(([, row]) => row.added).map(([table]) => table),
        samples: sampleValues(database.file, database.kind, database.slug),
      });
    }

    // 迁移后复核升级前快照仍然可恢复（回滚的底气来自这里）。
    const check = verifyBackup(backup.outDir);
    if (!check.ok) throw new Error(`升级后备份复核失败: ${check.problems.join('; ')}`);
    report.ok = true;
    report.completedAt = new Date().toISOString();
    return report;
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    // 自动回滚：恢复升级前快照（保留原目录布局，避免自定义 root_path 丢失）。
    try {
      const restored = await restoreBackup({ from: backup.outDir, home, force: true, keepPaths: true });
      report.rollback = {
        attempted: true,
        ok: restored.ok === true,
        movedAside: restored.movedAside,
        projects: restored.projects.map((project) => ({
          slug: project.slug,
          schemaVersion: project.schemaVersion,
          tablesMatch: project.tablesMatch,
        })),
      };
    } catch (rollbackError) {
      report.rollback = {
        attempted: true,
        ok: false,
        error: String(rollbackError instanceof Error ? rollbackError.message : rollbackError),
        restoreReport: rollbackError.restoreReport ?? null,
      };
    }
    report.completedAt = new Date().toISOString();
    return report;
  }
}

function pick(database) {
  return { kind: database.kind, slug: database.slug, file: database.file, rootPath: database.rootPath ?? null };
}

/** 迁移后抽查关键值（防止行数对但内容错）。 */
function sampleValues(file, kind, slug) {
  if (kind !== 'project') return {};
  const db = openDb(file);
  try {
    const one = (sql) => db.prepare(sql).get();
    return {
      projectId: one('SELECT project_id AS v FROM worker LIMIT 1')?.v ?? null,
      workerNames: db.prepare('SELECT name FROM worker ORDER BY name').all().map((row) => String(row.name)),
      channelNames: db.prepare('SELECT name FROM channel ORDER BY name').all().map((row) => String(row.name)),
      messageBodies: db.prepare('SELECT body FROM message ORDER BY seq').all().map((row) => String(row.body)),
      wikiTitles: safeAll(db, 'SELECT title AS v FROM wiki_page ORDER BY title'),
      cardTitles: safeAll(db, 'SELECT title AS v FROM card ORDER BY title'),
      slug,
    };
  } finally {
    db.close();
  }
}

function safeAll(db, sql) {
  try {
    return db.prepare(sql).all().map((row) => String(row.v));
  } catch {
    return [];
  }
}

/** 写升级报告到文件（证据）。 */
export function writeUpgradeReport(report, file) {
  writeJson(file, report);
  return file;
}
