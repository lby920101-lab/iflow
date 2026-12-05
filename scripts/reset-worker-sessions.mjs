/**
 * 结束仍打开的工人会话（P13）。
 *
 * 用途：DSH 会话的 `origin` 只能在创建时写入；旧工人会话不会自动从 chat 隐藏。
 * 重启 DSH 宿主后执行本脚本，把旧的 open session 结束掉，下次派工会创建
 * 带 `origin=subagent` 的新会话（chat 不再显示），并重新应用 worker 权限预设。
 *
 * 用法:
 *   node scripts/reset-worker-sessions.mjs [--home <IFLOW_HOME>] [--slug iflow] [--json]
 */
import { api, apiOk, isHealthy, readRuntime, serviceEntry } from './lib/p7/service.mjs';
import { parseArgs, printTable, resolveHome } from './lib/p7/util.mjs';

class FriendlyError extends Error {}

async function main() {
  const { options, flags } = parseArgs(process.argv.slice(2), {
    valueOptions: ['home', 'slug'],
    flags: ['json'],
  });
  const home = resolveHome(options.home);
  const runtime = readRuntime(home);
  if (!runtime) {
    throw new FriendlyError(
      `服务未运行：${home} 下没有 runtime.json。先在 DSH 里执行 /iflow，或临时启动：node ${serviceEntry()}`,
    );
  }
  if (!(await isHealthy(runtime.port, runtime.token))) {
    throw new FriendlyError(`服务无响应（pid ${runtime.pid}, port ${runtime.port}）。`);
  }
  const handle = { home, port: runtime.port, token: runtime.token, pid: runtime.pid };

  const projects = options.slug
    ? [{ slug: options.slug }]
    : (await apiOk(handle, 'GET', '/v1/projects?includeArchived=1')).json.items;
  const ended = [];
  for (const project of projects) {
    const workers = (await apiOk(handle, 'GET', `/v1/projects/${project.slug}/workers`)).json.items;
    for (const worker of workers) {
      const sessions = (await apiOk(handle, 'GET', `/v1/projects/${project.slug}/workers/${worker.id}/sessions`)).json
        .items;
      for (const session of sessions.filter((item) => item.endedAt === null)) {
        const response = await api(handle, 'POST', `/v1/projects/${project.slug}/workers/${worker.id}/sessions/${encodeURIComponent(session.sessionId)}/end`, {
          exitReason: 'restarted',
        });
        if (response.status !== 200) {
          throw new FriendlyError(`结束会话失败（${response.status}）: ${response.text.slice(0, 300)}`);
        }
        ended.push({ project: project.slug, worker: worker.name, sessionId: session.sessionId });
      }
    }
  }

  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify({ ended }, null, 2)}\n`);
  } else {
    process.stdout.write(ended.length === 0 ? '没有仍打开的工人会话。\n' : '✓ 已结束旧工人会话\n');
    if (ended.length > 0) {
      printTable(
        ended.map((item) => [item.project, item.worker, item.sessionId]),
        ['项目', '工人', '会话'],
      );
    }
    process.stdout.write(
      [
        '',
        '下次派工会创建带 origin=subagent 的新会话（chat 不再显示），并重新应用 worker 权限预设。',
        '旧的 chat 行若仍可见，可在侧栏手动归档。',
        '',
      ].join('\n'),
    );
  }
  process.exitCode = 0;
}

try {
  await main();
} catch (error) {
  if (error instanceof FriendlyError) {
    process.stderr.write(`✗ ${error.message}\n`);
  } else {
    process.stderr.write(`✗ reset-worker-sessions 失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  }
  process.exitCode = 1;
}
