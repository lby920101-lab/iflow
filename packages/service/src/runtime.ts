import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeFile } from '@iflow/shared';
import { PROTOCOL_VERSION, RUNTIME_FILE_NAME } from '@iflow/shared';

/** 读 runtime 文件；损坏或缺失返回 undefined（调用方负责重拉服务）。 */
export function readRuntimeFile(home: string): RuntimeFile | undefined {
  const file = path.join(home, RUNTIME_FILE_NAME);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RuntimeFile>;
    if (
      typeof parsed.schemaVersion === 'number' &&
      Number.isInteger(parsed.schemaVersion) &&
      parsed.schemaVersion >= 1 &&
      typeof parsed.port === 'number' &&
      typeof parsed.token === 'string' &&
      typeof parsed.pid === 'number'
    ) {
      return parsed as RuntimeFile;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** 原子写 runtime 文件：临时文件 + rename，读者只会看到完整内容。 */
export function writeRuntimeFile(home: string, runtime: RuntimeFile): string {
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, RUNTIME_FILE_NAME);
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
  return file;
}

/** 只删除属于本次进程的 runtime 文件，避免误删新实例的文件。 */
export function removeRuntimeFile(home: string, token: string): void {
  const current = readRuntimeFile(home);
  if (!current || current.token !== token) return;
  try {
    fs.unlinkSync(path.join(home, RUNTIME_FILE_NAME));
  } catch {
    // 已被删除或不可写：退出路径不因清理失败而失败。
  }
}

/** pid 是否存活（Windows 与 POSIX 都支持 process.kill(pid, 0)）。 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function makeRuntimeFile(input: {
  port: number;
  token: string;
  version: string;
  home: string;
  /** 控制面 schema 版本（由 `control.schemaVersion` 传入，不再写死）。 */
  schemaVersion: number;
  startedAt?: string;
}): RuntimeFile {
  return {
    schemaVersion: input.schemaVersion,
    protocolVersion: PROTOCOL_VERSION,
    port: input.port,
    token: input.token,
    pid: process.pid,
    version: input.version,
    startedAt: input.startedAt ?? new Date().toISOString(),
    home: input.home,
  };
}
