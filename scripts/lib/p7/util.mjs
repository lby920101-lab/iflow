/**
 * P7 通用工具：路径、哈希、统计、安全删除。
 *
 * 这一层不依赖构建产物，安装/备份/混沌/压测脚本共用。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '../repo.mjs';

export { repoRoot };

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** IFLOW_HOME：显式参数 > 环境变量 > ~/.iflow（与 packages/service/src/config.ts 一致）。 */
export function resolveHome(explicit) {
  if (explicit && explicit.trim().length > 0) return path.resolve(explicit);
  const env = process.env.IFLOW_HOME?.trim();
  if (env && env.length > 0) return path.resolve(env);
  return path.join(os.homedir(), '.iflow');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** 复制单文件并返回哈希/字节数（用于凭据、工作区文件）。 */
export function copyFileWithHash(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  const stat = fs.statSync(dest);
  return { bytes: stat.size, sha256: sha256File(dest) };
}

/** 递归列出目录内文件（相对路径，正斜杠），目录不存在返回空数组。 */
export function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) walk(absolute, relative);
      else if (entry.isFile()) out.push(relative);
    }
  };
  walk(dir, '');
  return out.sort();
}

/** 复制整棵目录并返回文件清单（含每文件哈希与总字节）。 */
export function copyTree(src, dest) {
  const files = listFiles(src);
  const entries = [];
  let bytes = 0;
  for (const relative of files) {
    const from = path.join(src, ...relative.split('/'));
    const to = path.join(dest, ...relative.split('/'));
    const copied = copyFileWithHash(from, to);
    bytes += copied.bytes;
    entries.push({ path: relative, bytes: copied.bytes, sha256: copied.sha256 });
  }
  return { files: entries, bytes };
}

export function dirStats(dir) {
  const files = listFiles(dir);
  let bytes = 0;
  for (const relative of files) {
    bytes += fs.statSync(path.join(dir, ...relative.split('/'))).size;
  }
  return { fileCount: files.length, bytes };
}

/** 是否为 parent 之内（含 parent 自身）；用于拒绝把备份写进数据目录。 */
export function isInside(child, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** 拒绝删除「根/盘符/家目录」这类明显误操作的目标。 */
export function assertSafeDeleteTarget(target) {
  const resolved = path.resolve(target);
  const parsed = path.parse(resolved);
  const forbidden = new Set([parsed.root, os.homedir(), repoRoot].map((item) => path.resolve(item)));
  if (forbidden.has(resolved) || resolved.length <= parsed.root.length + 2) {
    throw new Error(`拒绝删除疑似误操作目录: ${resolved}`);
  }
  return resolved;
}

/** 删除目录（防御性：先确认目标安全）。 */
export function removeDir(target) {
  const resolved = assertSafeDeleteTarget(target);
  fs.rmSync(resolved, { recursive: true, force: true });
}

/** 临时目录（带前缀，便于清理）；同一进程内登记，进程退出时清理。 */
const tempDirs = [];
export function tempDir(prefix = 'iflow-p7-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
export function cleanupTempDirs() {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不影响结果。
    }
  }
}
process.on('exit', cleanupTempDirs);

/** 原子写 JSON（临时文件 + rename）。 */
export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  const temp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, file);
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 分位数（0–100）；空数组返回 null。 */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

export function stats(values) {
  if (values.length === 0) return { count: 0, min: null, max: null, avg: null, p50: null, p95: null, p99: null };
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    count: values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    avg: sum / values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
  };
}

/** 时间戳 `20261205T162730`（文件名安全）。 */export function stamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return String(bytes);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

/** 环境快照（证据文件里记录，便于复现）。 */export function hostInfo() {
  return {
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    node: process.version,
    cpus: os.cpus().length,
    totalMemBytes: os.totalmem(),
    hostname: os.hostname(),
    at: new Date().toISOString(),
  };
}

/** 极简参数解析：`--name value` / `--flag`；返回 `{ options, flags, rest }`。 */
export function parseArgs(argv, { valueOptions = [], flags = [] } = {}) {
  const options = {};
  const flagSet = new Set();
  const rest = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      rest.push(token);
      continue;
    }
    const name = token.slice(2);
    if (flags.includes(name)) {
      flagSet.add(name);
    } else if (valueOptions.includes(name)) {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`参数 --${name} 缺少值`);
      options[name] = value;
      index += 1;
    } else {
      throw new Error(`未知参数: ${token}`);
    }
  }
  return { options, flags: flagSet, rest };
}

/** 简单表格输出（固定宽度，中文按 2 列宽计算）。 */
export function printTable(rows, headers) {
  const width = (text) => [...String(text)].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
  const all = [headers, ...rows];
  const widths = headers.map((_header, index) => Math.max(...all.map((row) => width(row[index] ?? ''))));
  const line = (row) =>
    row
      .map((cell, index) => {
        const text = String(cell ?? '');
        return text + ' '.repeat(Math.max(0, widths[index] - width(text)));
      })
      .join('  ');
  process.stdout.write(`${line(headers)}\n`);
  process.stdout.write(`${widths.map((value) => '-'.repeat(value)).join('  ')}\n`);
  for (const row of rows) process.stdout.write(`${line(row)}\n`);
}
