/**
 * iflow quickstart —— 一条命令把「项目 + 工人 + 频道」摆好（T7.5 的 5 分钟上手脚本）。
 *
 * 用法:
 *   node scripts/quickstart.mjs [--home <IFLOW_HOME>] [--slug demo] [--worker Alice] [--channel general]
 *
 * 前提：服务已在运行（DSH 里执行过 /iflow，或 `node scripts/service.mjs` 临时拉起）。
 * 只通过公开 REST 造数据，幂等：重复执行会复用同名项目/工人/频道，不重复灌欢迎消息。
 */
import { api, apiOk, isHealthy, readRuntime, serviceEntry } from './lib/p7/service.mjs';
import { parseArgs, printTable, resolveHome } from './lib/p7/util.mjs';

class FriendlyError extends Error {}

async function main() {
  const { options, flags } = parseArgs(process.argv.slice(2), {
    valueOptions: ['home', 'slug', 'worker', 'channel'],
    flags: ['json'],
  });
  const home = resolveHome(options.home);
  const slug = options.slug ?? 'demo';
  const workerName = options.worker ?? 'Alice';
  const channelName = options.channel ?? 'general';

  const runtime = readRuntime(home);
  if (!runtime) {
    throw new FriendlyError(
      `服务未运行：${home} 下没有 runtime.json。先在 DSH 里执行 /iflow，或临时启动：node ${serviceEntry()}`,
    );
  }
  if (!(await isHealthy(runtime.port, runtime.token))) {
    throw new FriendlyError(`服务无响应（pid ${runtime.pid}, port ${runtime.port}）。重新执行 /iflow 或看日志。`);
  }
  const handle = { home, port: runtime.port, token: runtime.token, pid: runtime.pid };
  const base = `http://127.0.0.1:${runtime.port}`;
  const ui = `${base}/ui?token=${encodeURIComponent(runtime.token)}`;

  const getOrCreateProject = async () => {
    const list = (await apiOk(handle, 'GET', '/v1/projects')).json;
    const existing = list.items.find((project) => project.slug === slug);
    if (existing) return { project: existing, created: false };
    const response = await api(handle, 'POST', '/v1/projects', { slug, name: `${slug}（快速开始）` });
    if (response.status === 201) return { project: response.json, created: true };
    throw new FriendlyError(`建项目失败（${response.status}）: ${response.text.slice(0, 300)}`);
  };

  const getOrCreateWorker = async () => {
    const list = (await apiOk(handle, 'GET', `/v1/projects/${slug}/workers`)).json;
    const existing = list.items.find((worker) => worker.name === workerName);
    if (existing) return { worker: existing, created: false };
    const response = await api(handle, 'POST', `/v1/projects/${slug}/workers`, { name: workerName });
    if (response.status === 201) return { worker: response.json, created: true };
    throw new FriendlyError(`建工人失败（${response.status}）: ${response.text.slice(0, 300)}`);
  };

  const getOrCreateChannel = async (workerId) => {
    const list = (await apiOk(handle, 'GET', `/v1/projects/${slug}/channels`)).json;
    const existing = list.items.find((channel) => channel.name === channelName);
    if (existing) return { channel: existing, created: false };
    const response = await api(handle, 'POST', `/v1/projects/${slug}/channels`, {
      name: channelName,
      createdBy: workerId,
      memberIds: [workerId],
    });
    if (response.status === 201) return { channel: response.json, created: true };
    throw new FriendlyError(`建频道失败（${response.status}）: ${response.text.slice(0, 300)}`);
  };

  const project = await getOrCreateProject();
  const worker = await getOrCreateWorker();
  const channel = await getOrCreateChannel(worker.worker.id);
  const messages = (await apiOk(handle, 'GET', `/v1/projects/${slug}/channels/${channel.channel.id}/messages?limit=1`)).json;
  const seeded = messages.items.length === 0;
  if (seeded) {
    const sent = await api(handle, 'POST', `/v1/projects/${slug}/channels/${channel.channel.id}/messages`, {
      body: `@${workerName} 你好，请做一次自我介绍。`,
      sender: 'user',
    });
    if (sent.status !== 201) throw new FriendlyError(`发欢迎消息失败（${sent.status}）: ${sent.text.slice(0, 300)}`);
  }

  const result = {
    home,
    slug,
    worker: worker.worker.name,
    workerId: worker.worker.id,
    channel: channel.channel.name,
    channelId: channel.channel.id,
    created: { project: project.created, worker: worker.created, channel: channel.created, welcomeMessage: seeded },
    ui,
    pages: {
      project: `${base}/ui#/projects/${slug}`,
      channel: `${base}/ui#/channels/${slug}/${channel.channel.id}`,
      admin: `${base}/ui#/admin/${slug}`,
      status: `${base}/ui#/status`,
    },
  };

  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write('✓ 快速开始已就绪\n');
    printTable(
      [
        ['项目', `${slug}${project.created ? '（新建）' : '（已存在）'}`],
        ['工人', `${worker.worker.name}${worker.created ? '（新建）' : '（已存在）'}`],
        ['频道', `${channel.channel.name}${channel.created ? '（新建）' : '（已存在）'}`],
        ['欢迎消息', seeded ? '已发送（@工人）' : '已存在消息，未重复发送'],
        ['工作台', ui],
      ],
      ['项', '值'],
    );
    process.stdout.write(
      [
        '',
        '接下来：在工作台打开频道，确认 Alice 收到 @ 提及并回复。',
        '  · 回复需要插件在宿主里 resume/followup 会话（会真正调用模型，产生费用）。',
        '  · 没反应时看工人状态：waiting（等人/时间窗）/ attention（超时或预算）；见 docs/troubleshooting.md。',
        '',
      ].join('\n'),
    );
  }
  // 用 exitCode 而不是 process.exit：避免在 undici 连接关闭途中硬退出（Node 24/Windows 断言）。
  process.exitCode = 0;
}

try {
  await main();
} catch (error) {
  if (error instanceof FriendlyError) {
    process.stderr.write(`✗ ${error.message}\n`);
  } else {
    process.stderr.write(`✗ 快速开始失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  }
  process.exitCode = 1;
}
