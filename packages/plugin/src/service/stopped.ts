/**
 * 用户停止标记（T8.2）：`<IFLOW_HOME>/.stopped`。
 *
 * 语义（P8 §7）：**只有用户命令 `/iflow stop` 写**；崩溃、dispose、宿主退出都不写。
 * 插件加载时发现标记就跳过自动启动——否则用户「停了服务」后重启宿主又会被拉起来，
 * 会被当成故障。标记是内部状态，不进契约（不写进 runtime.json / 不对外暴露）。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 标记文件名（位于 IFLOW_HOME）。 */
export const STOPPED_MARKER = '.stopped';

export interface StoppedMarker {
  /** ISO-8601；写标记的时刻。 */
  stoppedAt: string;
  /** 写标记的宿主进程 id（诊断用）。 */
  pid?: number;
  /** 固定为 `user`：只有用户命令会写。 */
  by: 'user';
}

export function stoppedMarkerPath(home: string): string {
  return path.join(home, STOPPED_MARKER);
}

/** 是否被用户停止过（标记存在即视为「用户要求服务保持停止」）。 */
export function isStoppedByUser(home: string): boolean {
  return fs.existsSync(stoppedMarkerPath(home));
}

/** 读标记内容（诊断/状态文案）；缺失或损坏返回 undefined。 */
export function readStoppedMarker(home: string): StoppedMarker | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(stoppedMarkerPath(home), 'utf8')) as Partial<StoppedMarker>;
    if (typeof parsed.stoppedAt !== 'string') return undefined;
    return { stoppedAt: parsed.stoppedAt, by: 'user', ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {}) };
  } catch {
    return undefined;
  }
}

/** 写标记（用户 stop 时调用）。临时文件 + rename，避免读到半个文件。 */
export function markStopped(home: string, detail: { at?: string; pid?: number } = {}): StoppedMarker {
  const marker: StoppedMarker = {
    stoppedAt: detail.at ?? new Date().toISOString(),
    by: 'user',
    ...(detail.pid === undefined ? { pid: process.pid } : { pid: detail.pid }),
  };
  fs.mkdirSync(home, { recursive: true });
  const file = stoppedMarkerPath(home);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(marker, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, file);
  return marker;
}

/** 清标记（用户 start/restart 时调用）；不存在时静默。 */
export function clearStopped(home: string): void {
  fs.rmSync(stoppedMarkerPath(home), { force: true });
}
