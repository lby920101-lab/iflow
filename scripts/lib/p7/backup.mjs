/**
 * 在线一致快照 + 恢复（T7.4）。
 *
 * 设计约束（p7-hardening §7）：
 * - 数据库只能 `VACUUM INTO`（或停服后拷贝）——热拷 `.db` 会丢 WAL 尾部；
 * - 文件面（工作区/凭据）在 db 快照之后复制，并逐文件记录 sha256（尽力一致，manifests 可复核）；
 * - 备份先写 `backup.json`（status=in-progress），校验全部通过后才置 `ok`；
 * - 恢复先校验快照，目标非空必须 `--force`（旧目录改名保留，不直接删）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  copyFileWithHash,
  copyTree,
  dirStats,
  ensureDir,
  formatBytes,
  isInside,
  listFiles,
  readJson,
  sha256File,
  stamp,
  writeJson,
} from './util.mjs';
import {
  compareCounts,
  count,
  integrityCheck,
  openDb,
  readProjectRegistry,
  rewriteProjectRoots,
  schemaVersionOf,
  tableCounts,
  vacuumInto,
} from './db.mjs';
import { isHealthy, pidAlive, readRuntime } from './service.mjs';
import { projectDb, projectManifest } from './paths.mjs';

const FORMAT = 'iflow-backup';
const FORMAT_VERSION = 1;

/** 热拷（错误示范，仅用于演练证明会丢 WAL 尾部；正常备份请用 VACUUM INTO）。 */
export function naiveCopyDb(sourceFile, destFile) {
  ensureDir(path.dirname(destFile));
  fs.copyFileSync(sourceFile, destFile);
  return destFile;
}

/** 目标 home 当前是否真有服务在跑（runtime.json + pid 存活 + 健康检查）。 */
export async function runningService(home) {
  const runtime = readRuntime(home);
  if (!runtime || !pidAlive(runtime.pid)) return undefined;
  if (await isHealthy(runtime.port, runtime.token)) return runtime;
  return undefined;
}

function snapshotOneDb(sourceFile, destFile) {
  vacuumInto(sourceFile, destFile);
  const integrity = integrityCheck(destFile);
  if (!integrity.ok) throw new Error(`快照校验失败: ${destFile} · ${integrity.messages.join('; ')}`);
  return {
    file: path.relative(path.dirname(destFile), destFile).replaceAll('\\', '/'),
    bytes: fs.statSync(destFile).size,
    sha256: sha256File(destFile),
    schemaVersion: schemaVersionOf(destFile),
    integrity: 'ok',
    tables: tableCounts(destFile),
  };
}

/**
 * 创建备份。
 * @param {{home:string,outDir?:string,label?:string,includeFiles?:boolean}} options
 */
export async function createBackup(options) {
  const home = path.resolve(options.home);
  const label = options.label ?? 'manual';
  const outDir = path.resolve(options.outDir ?? path.join(path.dirname(home), `${path.basename(home)}-backups`, `${stamp()}-${label}`));
  const includeFiles = options.includeFiles !== false;
  if (isInside(outDir, home)) throw new Error(`备份目录不能放在数据目录内（会递归备份）: ${outDir}`);
  const controlDb = path.join(home, 'control.db');
  if (!fs.existsSync(controlDb)) {
    throw new Error(`缺少控制面数据库: ${controlDb}（先启动一次服务，或检查 --home）`);
  }
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    throw new Error(`备份目录已存在且非空: ${outDir}`);
  }
  ensureDir(outDir);

  const running = await runningService(home);
  const registry = readProjectRegistry(controlDb);
  const projects = [];
  const unregistered = [];

  const manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    status: 'in-progress',
    createdAt: new Date().toISOString(),
    label,
    sourceHome: home,
    serviceRunning: running !== undefined,
    iflowVersion: running?.version ?? readRuntime(home)?.version ?? null,
    node: process.version,
    platform: process.platform,
    control: undefined,
    projects,
    unregistered,
    totals: undefined,
    notes: [
      '数据库使用 VACUUM INTO 一致性快照；文件面在快照后复制并记录 sha256。',
      'runtime.json 不进入备份（一次性 token 随进程失效，恢复后重新握手）。',
    ],
  };
  writeJson(path.join(outDir, 'backup.json'), manifest);

  try {
    manifest.control = {
      ...snapshotOneDb(controlDb, path.join(outDir, 'control.db')),
      file: 'control.db',
      db: 'control.db',
      projectRows: registry.length,
    };

    // 已注册项目：db 在 root_path，文件在 root_path/files。
    for (const project of registry) {
      const sourceDb = projectDb(project.rootPath);
      if (!fs.existsSync(sourceDb)) {
        unregistered.push({ slug: project.slug, reason: `注册表存在但库缺失: ${sourceDb}` });
        continue;
      }
      const destDb = path.join(outDir, 'projects', project.slug, 'iflow.db');
      const snapshot = snapshotOneDb(sourceDb, destDb);
      const entry = {
        slug: project.slug,
        name: project.name,
        rootPath: project.rootPath,
        db: `projects/${project.slug}/iflow.db`,
        manifest: null,
        ...snapshot,
        files: { dir: null, fileCount: 0, bytes: 0, entries: [] },
      };
      const manifestSource = projectManifest(project.rootPath);
      if (fs.existsSync(manifestSource)) {
        const manifestDest = path.join(outDir, 'projects', project.slug, 'project.json');
        ensureDir(path.dirname(manifestDest));
        fs.copyFileSync(manifestSource, manifestDest);
        entry.manifest = `projects/${project.slug}/project.json`;
      }
      if (includeFiles) {
        // 项目文件面 = `.iflow` 下除 `data`（库单独快照）之外的全部：workspaces、accounts、清单。
        const sourceFiles = path.join(project.rootPath, '.iflow');
        if (fs.existsSync(sourceFiles)) {
          const destFiles = path.join(outDir, 'projects', project.slug, 'files');
          const entries = [];
          let bytes = 0;
          for (const dirent of fs.readdirSync(sourceFiles, { withFileTypes: true })) {
            if (dirent.name === 'data') continue;
            const from = path.join(sourceFiles, dirent.name);
            const to = path.join(destFiles, dirent.name);
            if (dirent.isDirectory()) {
              const copied = copyTree(from, to);
              for (const item of copied.files) entries.push({ ...item, path: `${dirent.name}/${item.path}` });
              bytes += copied.bytes;
            } else if (dirent.isFile()) {
              const copied = copyFileWithHash(from, to);
              entries.push({ path: dirent.name, bytes: copied.bytes, sha256: copied.sha256 });
              bytes += copied.bytes;
            }
          }
          entry.files = {
            dir: `projects/${project.slug}/files`,
            fileCount: entries.length,
            bytes,
            entries,
          };
        }
      }
      projects.push(entry);
    }

    // 未注册但磁盘上存在的库（例如手工删过 control.db）：单独列出，不静默遗漏。
    const projectsDir = path.join(home, 'projects');
    if (fs.existsSync(projectsDir)) {
      for (const dirent of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!dirent.isDirectory()) continue;
        const slug = dirent.name;
        if (registry.some((project) => project.slug === slug)) continue;
        const sourceDb = path.join(projectsDir, slug, '.iflow', 'data', 'iflow.db');
        if (!fs.existsSync(sourceDb)) continue;
        const destDb = path.join(outDir, 'projects', `${slug}.orphan`, 'iflow.db');
        const snapshot = snapshotOneDb(sourceDb, destDb);
        unregistered.push({ slug, reason: '控制面未注册（磁盘孤儿库，已单独备份）', db: `projects/${slug}.orphan/iflow.db`, ...snapshot });
      }
    }

    const fileEntries = projects.flatMap((project) => project.files?.entries ?? []);
    manifest.totals = {
      projects: projects.length,
      dbBytes: (manifest.control.bytes ?? 0) + projects.reduce((sum, project) => sum + project.bytes, 0),
      fileCount: fileEntries.length,
      fileBytes: fileEntries.reduce((sum, file) => sum + file.bytes, 0),
      unregistered: unregistered.length,
    };
    manifest.status = 'ok';
    manifest.completedAt = new Date().toISOString();
    writeJson(path.join(outDir, 'backup.json'), manifest);
    return { outDir, manifest };
  } catch (error) {
    manifest.status = 'failed';
    manifest.error = String(error instanceof Error ? error.message : error);
    writeJson(path.join(outDir, 'backup.json'), manifest);
    throw error;
  }
}

/** 校验一个备份目录（完整性、哈希、行数、schema 版本）。 */
export function verifyBackup(outDir) {
  const file = path.join(outDir, 'backup.json');
  if (!fs.existsSync(file)) throw new Error(`不是备份目录（缺 backup.json）: ${outDir}`);
  const manifest = readJson(file);
  if (manifest.format !== FORMAT) throw new Error(`备份格式不匹配: ${manifest.format}`);
  if (manifest.formatVersion !== FORMAT_VERSION) throw new Error(`备份格式版本不支持: ${manifest.formatVersion}`);
  if (manifest.status !== 'ok') throw new Error(`备份不完整（status=${manifest.status}）: ${outDir}`);
  const problems = [];
  checkDbFile(path.join(outDir, ...manifest.control.db.split('/')), manifest.control, problems, 'control');
  for (const project of manifest.projects) {
    checkDbFile(path.join(outDir, ...project.db.split('/')), project, problems, project.slug);
  }
  for (const orphan of manifest.unregistered ?? []) {
    if (!orphan.db) continue;
    checkDbFile(path.join(outDir, ...orphan.db.split('/')), orphan, problems, `orphan:${orphan.slug}`);
  }
  for (const project of manifest.projects) {
    for (const entry of project.files?.entries ?? []) {
      const filePath = path.join(outDir, 'projects', project.slug, 'files', ...entry.path.split('/'));
      if (!fs.existsSync(filePath)) {
        problems.push(`${project.slug}/files/${entry.path} 缺失`);
        continue;
      }
      if (sha256File(filePath) !== entry.sha256) problems.push(`${project.slug}/files/${entry.path} 哈希不符`);
    }
  }
  return { manifest, problems, ok: problems.length === 0 };
}

function checkDbFile(snapshotFile, entry, problems, name) {
  if (!fs.existsSync(snapshotFile)) {
    problems.push(`${name}: 快照缺失 ${snapshotFile}`);
    return;
  }
  if (sha256File(snapshotFile) !== entry.sha256) problems.push(`${name}: sha256 不符`);
  const integrity = integrityCheck(snapshotFile);
  if (!integrity.ok) problems.push(`${name}: integrity_check 失败 ${integrity.messages.join('; ')}`);
  if (schemaVersionOf(snapshotFile) !== entry.schemaVersion) problems.push(`${name}: schema_version 不符`);
  const counts = tableCounts(snapshotFile);
  for (const [table, expected] of Object.entries(entry.tables ?? {})) {
    if ((counts[table] ?? 0) !== expected) problems.push(`${name}: ${table} 行数 ${counts[table]} != ${expected}`);
  }
}

/**
 * 从备份恢复。
 * @param {{from:string,home:string,force?:boolean,keepPaths?:boolean,dryRun?:boolean,allowRunning?:boolean}} options
 */
export async function restoreBackup(options) {
  const home = path.resolve(options.home);
  const from = path.resolve(options.from);
  const { manifest, problems, ok } = verifyBackup(from);
  if (!ok) throw new Error(`备份校验失败，拒绝恢复:\n- ${problems.join('\n- ')}`);
  const running = await runningService(home);
  if (running && options.allowRunning !== true) {
    throw new Error(`目标 home 有服务在运行（pid ${running.pid}），请先停止服务再恢复（或显式 --allow-running）`);
  }
  const targetControl = path.join(home, 'control.db');
  const nonEmpty = fs.existsSync(targetControl);
  const plan = {
    home,
    from,
    keepPaths: options.keepPaths === true,
    projects: manifest.projects.map((project) => ({
      slug: project.slug,
      source: path.join(from, ...project.db.split('/')),
      targetRoot: options.keepPaths === true ? project.rootPath : path.join(home, 'projects', project.slug),
      files: project.files?.dir ? path.join(from, ...project.files.dir.split('/')) : null,
      manifest: project.manifest ? path.join(from, ...project.manifest.split('/')) : null,
      fileCount: project.files?.fileCount ?? 0,
      tables: project.tables,
      schemaVersion: project.schemaVersion,
    })),
  };
  // 预演只看计划：不因「目标非空」报错（加 --force 前先看清楚会发生什么）。
  if (options.dryRun) return { dryRun: true, plan, manifest };
  if (nonEmpty && options.force !== true) {
    throw new Error(`目标 home 已有数据（${targetControl}），恢复会覆盖；确认后加 --force（旧目录会改名保留）`);
  }

  let movedAside;
  const report = {
    format: 'iflow-restore',
    formatVersion: 1,
    restoredAt: new Date().toISOString(),
    from,
    home,
    keepPaths: options.keepPaths === true,
    movedAside: null,
    control: null,
    projects: [],
    warnings: [],
    ok: false,
  };

  // 目标非空：改名保留（不删除），失败时可回滚。
  if (nonEmpty) {
    movedAside = `${home}.pre-restore-${stamp()}`;
    fs.renameSync(home, movedAside);
    report.movedAside = movedAside;
  }
  ensureDir(home);
  try {
    // 1) 控制面
    copyFileWithHash(path.join(from, 'control.db'), targetControl);
    report.control = verifyRestoredDb(targetControl, manifest.control);

    // 2) 每个项目库 + 文件面
    for (const project of plan.projects) {
      ensureDir(project.targetRoot);
      const targetDb = projectDb(project.targetRoot);
      copyFileWithHash(project.source, targetDb);
      const restored = verifyRestoredDb(targetDb, { schemaVersion: project.schemaVersion, tables: project.tables });
      let filesRestored = 0;
      if (project.manifest && fs.existsSync(project.manifest)) {
        const targetManifest = projectManifest(project.targetRoot);
        ensureDir(path.dirname(targetManifest));
        fs.copyFileSync(project.manifest, targetManifest);
      }
      if (project.files && fs.existsSync(project.files)) {
        copyTree(project.files, path.join(project.targetRoot, '.iflow'));
        filesRestored = listFiles(path.join(project.targetRoot, '.iflow')).length;
      }
      report.projects.push({
        slug: project.slug,
        rootPath: project.targetRoot,
        schemaVersion: restored.schemaVersion,
        tablesMatch: restored.tablesMatch,
        tokenRows: restored.tokenRows,
        budgetRows: restored.budgetRows,
        filesRestored,
      });
    }

    // 3) 便携迁移：把控制面里的绝对 root_path 改到新 home
    if (!plan.keepPaths) {
      const mapping = Object.fromEntries(
        plan.projects.map((project) => [project.slug, path.join(home, 'projects', project.slug)]),
      );
      rewriteProjectRoots(targetControl, mapping);
      report.rewrittenRoots = mapping;
    }
    if ((manifest.unregistered ?? []).length > 0) {
      report.warnings.push(
        `备份含 ${manifest.unregistered.length} 个未注册/孤儿库，未自动恢复（见 backup.json 的 unregistered）`,
      );
    }
    report.ok = true;
    return report;
  } catch (error) {
    // 回滚：把改名保存的旧 home 还原。
    if (movedAside) {
      try {
        fs.rmSync(home, { recursive: true, force: true });
        fs.renameSync(movedAside, home);
        report.rollback = '已还原恢复前的旧目录';
        report.movedAside = null;
      } catch (rollbackError) {
        report.rollback = `回滚失败: ${String(rollbackError)}（旧目录仍在 ${movedAside}）`;
      }
    }
    report.error = String(error instanceof Error ? error.message : error);
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { restoreReport: report });
  }
}

function verifyRestoredDb(file, expected) {
  const integrity = integrityCheck(file);
  if (!integrity.ok) throw new Error(`恢复后完整性校验失败: ${file} · ${integrity.messages.join('; ')}`);
  const schemaVersion = schemaVersionOf(file);
  if (expected.schemaVersion !== undefined && schemaVersion !== expected.schemaVersion) {
    throw new Error(`恢复后 schema 版本不符: ${file} v${schemaVersion} != v${expected.schemaVersion}`);
  }
  const counts = tableCounts(file);
  const diff = compareCounts(expected.tables ?? counts, counts);
  const mismatch = Object.entries(diff).filter(([, row]) => !row.ok);
  if (mismatch.length > 0) {
    throw new Error(`恢复后行数不符: ${mismatch.map(([table, row]) => `${table} ${row.before}->${row.after}`).join(', ')}`);
  }
  const hasTable = (table) => {
    const db = openDb(file);
    try {
      db.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get();
      return true;
    } catch {
      return false;
    } finally {
      db.close();
    }
  };
  return {
    schemaVersion,
    tablesMatch: true,
    tokenRows: hasTable('api_token') ? count(file, 'api_token') : 0,
    budgetRows: hasTable('worker_budget') ? count(file, 'worker_budget') : 0,
  };
}

/** 备份目录体积（文档/报告用）。 */
export function backupSize(outDir) {
  const stats = dirStats(outDir);
  return `${stats.fileCount} 个文件 / ${formatBytes(stats.bytes)}`;
}
