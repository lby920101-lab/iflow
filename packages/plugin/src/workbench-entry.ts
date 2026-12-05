/**
 * 侧栏「一键进工作台」的宿主入口（T8.4）：`GET /iflow/open` → 302 到服务工作台。
 *
 * 约束（P8 §7）：
 * - token 只出现在 `Location` 一次；`Cache-Control: no-store`；**不写日志**（避免 token 入日志）；
 * - 服务未就绪时给可操作提示（不再像 P0 那样只弹 alert）；
 * - 宿主没有 `webServer` 服务时降级为提示，**不阻断插件**（用 `ctx.inject` 子 fiber，
 *   而不是顶层 required inject——后者会让整只插件 pending）。
 */
import type { HostContext, HostHttpRequest, HostHttpResponse, HostLogger } from './host.js';
import type { ServiceStatus } from './service/supervisor.js';

/** 宿主侧入口路径（P8 §5 delta：`GET /iflow/open`）。 */
export const WORKBENCH_OPEN_PATH = '/iflow/open';

export interface WorkbenchEntryRuntime {
  managed: boolean;
  status(): ServiceStatus | undefined;
}

function fallbackHtml(status: ServiceStatus | undefined): string {
  const state = status?.state ?? 'unknown';
  const hint = status?.lastError
    ? `<p>最近错误：<code>${status.lastError.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</code></p>`
    : '';
  return `<!doctype html><meta charset="utf-8"><title>iflow</title>
<body style="font-family:system-ui,sans-serif;padding:24px;line-height:1.7;max-width:44rem">
<h1>iflow 工作台还没就绪</h1>
<p>当前服务状态：<code>${state}</code></p>
${hint}
<p>在聊天里执行 <code>/iflow start</code>（或 <code>/iflow status</code> 查看原因），然后重新点击侧栏入口。</p>
<p>如果宿主没有 webServer 服务，侧栏入口不可用；请用 <code>/iflow status</code> 给出的工作台链接打开。</p>
</body>`;
}

/** 生成 `/iflow/open` 的 handler；导出便于单测（不依赖真实 HTTP server）。 */
export function createOpenHandler(runtime: WorkbenchEntryRuntime) {
  return (_req: HostHttpRequest, res: HostHttpResponse): void => {
    const status = runtime.status();
    if (status?.state === 'running' && status.url) {
      // token 只在这里出现一次；响应不缓存、不记日志。
      res.writeHead(302, { location: status.url, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fallbackHtml(status));
  };
}

/**
 * 注册宿主路由。返回是否注册成功。
 *
 * 优先 `ctx.inject(['webServer'], ...)`：服务缺席时子 fiber 等在那里，本插件的命令/工具照常工作；
 * 老宿主没有 `inject` 时退回直接读取 `ctx.webServer`，再没有就只记一条降级提示。
 */
export function registerWorkbenchEntry(
  ctx: HostContext,
  logger: HostLogger,
  runtime: WorkbenchEntryRuntime,
): boolean {
  const route = { kind: 'exact' as const, path: WORKBENCH_OPEN_PATH, handler: createOpenHandler(runtime) };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (child) => {
      const webServer = child.webServer;
      if (!webServer) {
        logger.warn('[iflow] webServer 服务不可用，侧栏入口降级：请用 /iflow status 获取工作台链接');
        return;
      }
      child.effect(() => webServer.register(route), 'iflow: /iflow/open route');
    });
    return true;
  }
  if (ctx.webServer) {
    ctx.effect(() => ctx.webServer?.register(route), 'iflow: /iflow/open route');
    return true;
  }
  logger.warn('[iflow] 宿主没有 webServer 服务，侧栏入口降级：请用 /iflow status 获取工作台链接');
  return false;
}
