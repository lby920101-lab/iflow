/**
 * 服务关闭状态（T2.0）。
 *
 * 关闭顺序约定（overall.md §3.4）：
 *   停 tick → 标记 closing（新请求 503、在途 claim/事件流收到 abort）→ 关 HTTP → 关库。
 * `signal` 是长轮询 claim 与 NDJSON 事件流的统一取消信号，避免关闭时被挂起连接拖死。
 */
export interface ServiceLifecycle {
  readonly closing: boolean;
  readonly signal: AbortSignal;
  beginClosing(): void;
  onClosing(listener: () => void): () => void;
}

export function createServiceLifecycle(): ServiceLifecycle {
  const controller = new AbortController();
  const listeners = new Set<() => void>();
  let closing = false;
  return {
    get closing() {
      return closing;
    },
    signal: controller.signal,
    beginClosing: () => {
      if (closing) return;
      closing = true;
      controller.abort();
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
    onClosing: (listener) => {
      if (closing) {
        listener();
        return () => undefined;
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
