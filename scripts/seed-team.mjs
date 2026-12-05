/**
 * iflow seed-team —— 工人模板库 + HR 工人（P9 实践脚本）。
 *
 * 用法:
 *   node scripts/seed-team.mjs [--home <IFLOW_HOME>] [--slug iflow] [--update]
 *
 * 前提：服务已在运行（DSH 里执行过 /iflow）。只走公开 REST，幂等：
 * - 模板按名字复用（--update 时用内置定义覆盖，否则保留现场修改）；
 * - HR 工人按名字复用（kind=hr），从 hr 模板创建；
 * - general 频道缺失则建，并把 hr/dev 加成 mention 成员。
 */
import { api, apiOk, isHealthy, readRuntime, serviceEntry } from './lib/p7/service.mjs';
import { parseArgs, printTable, resolveHome } from './lib/p7/util.mjs';

class FriendlyError extends Error {}

/** 内置模板：名称、kind、persona、监听级别与默认预算。 */
const TEMPLATES = [
  {
    name: 'dev',
    kind: 'normal',
    presetId: 'standard',
    model: 'deepseek-flash',
    listenPolicy: { level: 'mention' },
    persona: [
      '你是一名资深软件工程师，在 iflow 仓库里做小步、可验证的改动。',
      '工作方式：先读相关代码与文档；改动尽量小；每步跑对应测试；提交信息用 conventional commits（如 feat(P9): ...）。',
      '遇到不确定的设计先写清楚取舍再动手；不要改与本任务无关的文件；不要动 dist/ 或用户数据。',
      '汇报：改了什么、验证命令与结果、剩余风险。',
    ].join('\n'),
  },
  {
    name: 'reviewer',
    kind: 'normal',
    presetId: 'standard',
    model: 'deepseek-flash',
    listenPolicy: { level: 'mention' },
    persona: [
      '你是代码评审者。只做审查，不直接改代码。',
      '检查：需求是否被满足、边界与错误路径、测试是否覆盖、是否破坏契约（doc/plan/overall.md）、是否有无关改动。',
      '输出：阻塞项（必须改）、建议项（可选）、结论（通过/打回）。结论要引用文件与行号。',
    ].join('\n'),
  },
  {
    name: 'ui',
    kind: 'normal',
    presetId: 'standard',
    model: 'deepseek-flash',
    listenPolicy: { level: 'mention' },
    persona: [
      '你负责 iflow 工作台的「现代化 UI」：保持零构建形态（单 HTML + 内联脚本/样式，无外部资源），只改结构与 CSS。',
      '原则：信息层级清楚、留白与对齐稳定、深浅色都可用、移动端不断裂；不引入构建链、不加载外部字体/图标。',
      '先读 packages/service/src/ui/ 下的 index/styles/client，改完用 npm run check 验证；界面类改动附截图或明确的手动走查步骤。',
      '汇报：改了哪些页面、键盘/移动端路径、回滚方式。',
    ].join('\n'),
  },
  {
    name: 'hr',
    kind: 'hr',
    presetId: 'standard',
    model: 'deepseek-flash',
    listenPolicy: { level: 'mention' },
    defaultBudget: { totalCents: 5000, perTaskCents: 500, period: 'week' },
    persona: [
      '你是 iflow 项目的 HR 工人，负责分析需求、维护工人模板库、从模板招人。',
      '可选工具：template_list / template_get / template_create / template_update / template_from_worker / worker_create / worker_list / worker_budget_set / channel_list / channel_add_member / message_send / message_subscribe。',
      '招人规则：',
      '1) 先 template_list 看现有模板；优先复用，不重复造模板。',
      '2) worker_create 时传 templateId；只有模板不合适才显式写 persona/presetId/model。',
      '3) 新工人入职：channel_add_member 把工人加入 general（listenLevel=mention）；不要替它发言。',
      '4) 预算：worker_budget_set 设 perTaskCents（默认 ≤ 500 分）与 totalCents；先小额验证再追加。',
      '5) 汇报：worker 名、模板、预算、下一步任务；用 message_send 在 general 里回复 @你的人。',
      '不要替工人干活；不确定时先问，不要猜。',
    ].join('\n'),
  },
];

async function main() {
  const { options, flags } = parseArgs(process.argv.slice(2), {
    valueOptions: ['home', 'slug'],
    flags: ['update', 'json'],
  });
  const home = resolveHome(options.home);
  const slug = options.slug ?? 'iflow';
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

  const project = (await apiOk(handle, 'GET', `/v1/projects/${slug}`)).json;

  // 1) 模板：按名字复用；--update 时覆盖内置定义。
  const existingTemplates = (await apiOk(handle, 'GET', `/v1/projects/${slug}/templates`)).json.items;
  const templates = [];
  for (const spec of TEMPLATES) {
    const existing = existingTemplates.find((item) => item.name === spec.name);
    if (existing && !flags.has('update')) {
      templates.push({ spec, template: existing, action: 'reused' });
      continue;
    }
    const response = existing
      ? await api(handle, 'PATCH', `/v1/projects/${slug}/templates/${existing.id}`, spec)
      : await api(handle, 'POST', `/v1/projects/${slug}/templates`, spec);
    if (response.status !== (existing ? 200 : 201)) {
      throw new FriendlyError(`写模板 ${spec.name} 失败（${response.status}）: ${response.text.slice(0, 300)}`);
    }
    templates.push({ spec, template: response.json, action: existing ? 'updated' : 'created' });
  }
  const hrTemplate = templates.find((item) => item.spec.name === 'hr').template;

  // 2) HR 工人：按名字复用；没有就从 hr 模板招。
  const workers = (await apiOk(handle, 'GET', `/v1/projects/${slug}/workers`)).json.items;
  let hrWorker = workers.find((worker) => worker.kind === 'hr');
  let hrAction = 'reused';
  if (!hrWorker) {
    const response = await api(handle, 'POST', `/v1/projects/${slug}/workers`, { name: 'hr', templateId: hrTemplate.id });
    if (response.status !== 201) {
      throw new FriendlyError(`招 HR 失败（${response.status}）: ${response.text.slice(0, 300)}`);
    }
    hrWorker = response.json;
    hrAction = 'created';
  }

  // 3) general 频道 + hr/dev 成员（mention）。
  const channels = (await apiOk(handle, 'GET', `/v1/projects/${slug}/channels?includeArchived=1`)).json.items;
  let channel = channels.find((item) => item.name === 'general');
  let channelAction = 'reused';
  if (!channel) {
    const response = await api(handle, 'POST', `/v1/projects/${slug}/channels`, {
      name: 'general',
      topic: '项目默认协作频道',
      createdBy: 'user',
    });
    if (response.status !== 201) {
      throw new FriendlyError(`建 general 失败（${response.status}）: ${response.text.slice(0, 300)}`);
    }
    channel = response.json;
    channelAction = 'created';
  }
  const members = (await apiOk(handle, 'GET', `/v1/projects/${slug}/channels/${channel.id}/members`)).json.items;
  const toJoin = [hrWorker, ...workers.filter((worker) => worker.name === 'dev')];
  for (const worker of toJoin) {
    if (!worker || members.some((member) => member.workerId === worker.id)) continue;
    const response = await api(handle, 'POST', `/v1/projects/${slug}/channels/${channel.id}/members`, {
      workerId: worker.id,
      listenLevel: 'mention',
    });
    if (response.status !== 201) {
      throw new FriendlyError(`把 ${worker.name} 加入 general 失败（${response.status}）: ${response.text.slice(0, 300)}`);
    }
  }

  const result = {
    home,
    slug,
    project: project.name,
    templates: templates.map((item) => ({ name: item.spec.name, kind: item.spec.kind, id: item.template.id, action: item.action })),
    hr: { id: hrWorker.id, name: hrWorker.name, status: hrWorker.status, action: hrAction },
    channel: { id: channel.id, name: channel.name, action: channelAction },
    ui: `${base}/ui?token=${encodeURIComponent(runtime.token)}`,
  };

  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write('✓ 模板库与 HR 已就绪\n');
    printTable(
      [
        ['项目', `${slug}（${project.name}）`],
        ...templates.map((item) => [`模板 ${item.spec.name}`, `${item.template.id}（${item.action}）`]),
        ['HR 工人', `${hrWorker.name} ${hrWorker.id}（${hrAction}）`],
        ['频道', `#${channel.name} ${channel.id}（${channelAction}）`],
        ['工作台', result.ui],
      ],
      ['项', '值'],
    );
    process.stdout.write(
      [
        '',
        '接下来：在工作台 general 频道 @hr，例如：',
        '  「@hr 用 reviewer 模板招一个评审工人，加入 general，预算单任务 300 分。」',
        '会真正 resume HR 会话并调用模型（产生费用）；状态异常看 docs/troubleshooting.md。',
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
    process.stderr.write(`✗ seed-team 失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  }
  process.exitCode = 1;
}
