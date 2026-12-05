/**
 * 前端框架体积测量（一次性 spike，不参与构建/发布）。
 *
 * 目的：在「零构建单 HTML、零外部资源」约束下，量化
 *   vanilla（现状） / Preact + htm / React 18 + react-dom / Vue 3（运行时编译 / 预编译）
 * 的运行时体积，以及同一屏样例的脚本体积。
 *
 * 用法（仓库根）：
 *   npm i --no-save --prefix .cache/fw-eval react@18.3.1 react-dom@18.3.1 preact@10 htm@3 vue@3.5
 *   node spike/fw-size/run.mjs
 *
 * 依赖装在 .cache/fw-eval（gitignored），不进 packages/，不影响运行时与便携包。
 */
import { build, transform } from 'esbuild';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const repo = path.resolve(here, '..', '..');
const fwRoot = path.join(repo, '.cache', 'fw-eval');
const nodeModules = path.join(fwRoot, 'node_modules');
const outDir = path.join(fwRoot, 'out');
fs.mkdirSync(outDir, { recursive: true });

const gzip = (buf) => gzipSync(buf, { level: 9 }).length;
const bytes = (value) => Buffer.byteLength(value, 'utf8');
const read = (relative) => fs.readFileSync(path.join(nodeModules, relative));
const stat = (label, buf) => ({ label, raw: buf.length, gzip: gzip(buf) });
const sum = (items) => items.reduce((total, item) => total + item.raw, 0);

// ---------- 1. 现状基线：真实 renderWorkbench 产物 ----------
const entryPath = path.join(outDir, 'ui-entry.mjs');
const exportLines = [
  `export { renderWorkbench } from ${JSON.stringify(path.join(repo, 'packages/service/src/ui/index.ts'))};`,
  ...['core', 'theme', 'projects', 'channels', 'admin', 'logs-status', 'markdown', 'board', 'wiki', 'boot'].map(
    (name) => `export { CLIENT_${name.replace('-', '_').toUpperCase()} } from ${JSON.stringify(path.join(repo, `packages/service/src/ui/client/${name}.ts`))};`,
  ),
];
await build({
  stdin: { contents: exportLines.join('\n'), resolveDir: repo, sourcefile: 'ui-entry.ts', loader: 'ts' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: entryPath,
  logLevel: 'silent',
});
const ui = await import(pathToFileURL(entryPath).href + '?t=' + Date.now());
const html = ui.renderWorkbench({ version: '0.1.0', port: 43110, pid: 12345, schemaVersion: 7, home: 'C:\\Users\\demo\\.iflow' });
fs.writeFileSync(path.join(outDir, 'baseline.html'), html);

const scriptBlocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((match) => match[1]);
const styleBlocks = [...html.matchAll(/<style>([\s\S]*?)<\/style>/gu)].map((match) => match[1]);
const baseline = {
  html: stat('baseline html（服务端 /ui 原始响应）', Buffer.from(html)),
  scripts: stat('全部内联 <script>', Buffer.from(scriptBlocks.join(''))),
  appScript: stat('主应用 <script>（IIFE）', Buffer.from(scriptBlocks[scriptBlocks.length - 1])),
  styles: stat('内联 <style>', Buffer.from(styleBlocks.join(''))),
};

const modules = [
  ['core', 'i18n / 状态 / DOM 与 API 助手 / 项目列表与新建 / 事件流', 'CLIENT_CORE'],
  ['theme', '三态主题切换与首屏防闪烁', 'CLIENT_THEME'],
  ['projects', '项目详情 / 归档恢复 / 工人与会话日志', 'CLIENT_PROJECTS'],
  ['channels', '频道列表 / 消息流 / 搜索 / composer / 成员与监听级别', 'CLIENT_CHANNELS'],
  ['admin', '后台工人管理 / 调度队列 / 审计', 'CLIENT_ADMIN'],
  ['logs-status', '日志页 / 服务状态页 / 服务重启探测', 'CLIENT_LOGS_STATUS'],
  ['markdown', '浏览器侧 Markdown 白名单渲染（与 shared 逐字节一致）', 'CLIENT_MARKDOWN'],
  ['board', '看板列表 / 列与卡片 / 卡片抽屉（CAS）', 'CLIENT_BOARD'],
  ['wiki', '百科列表 / 检索 / 编辑器 / 版本与 diff / 回滚', 'CLIENT_WIKI'],
  ['boot', 'hash 路由与启动', 'CLIENT_BOOT'],
].map(([name, description, exportName]) => {
  const sourcePath = path.join(repo, 'packages/service/src/ui/client', `${name}.ts`);
  const source = fs.readFileSync(sourcePath, 'utf8');
  const served = ui[exportName];
  return {
    name,
    description,
    sourceFileBytes: bytes(source),
    sourceLines: source.split('\n').length - 1,
    servedBytes: bytes(served),
    servedGzip: gzip(Buffer.from(served)),
  };
});

// ---------- 2. 各框架官方生产构建 ----------
const groups = {
  'vanilla（现状基线）': [],
  'preact + htm': ['preact/dist/preact.min.umd.js', 'htm/dist/htm.umd.js'],
  'preact + htm + hooks（如需 hooks）': ['preact/dist/preact.min.umd.js', 'htm/dist/htm.umd.js', 'preact/hooks/dist/hooks.umd.js'],
  'react 18 + react-dom 18': ['react/umd/react.production.min.js', 'react-dom/umd/react-dom.production.min.js'],
  'vue 3 runtime-only（预编译 render）': ['vue/dist/vue.runtime.global.prod.js'],
  'vue 3 full（runtime + 模板编译器）': ['vue/dist/vue.global.prod.js'],
  'vue 3 esm-browser runtime-only（打包器路径）': ['vue/dist/vue.runtime.esm-browser.prod.js'],
};

const runtimes = Object.fromEntries(
  Object.entries(groups).map(([label, files]) => {
    const parts = files.map(read);
    const combined = Buffer.concat(parts.flatMap((part) => [part, Buffer.from('\n')]));
    const text = parts.map((part) => part.toString('utf8')).join('\n');
    // 上界估算：把运行时直接追加到当前页面 </body> 前（旧脚本保留），看页面变成多大。
    const page = html.replace('</body>', `<script>\n${text}\n</script>\n</body>`);
    return [
      label,
      {
        label,
        files: files.map((file, index) => stat(file, parts[index])),
        ...stat(label, combined),
        pageRaw: bytes(page),
        pageGzip: gzip(Buffer.from(page)),
        pageDeltaRaw: bytes(page) - baseline.html.raw,
        pageDeltaGzip: gzip(Buffer.from(page)) - baseline.html.gzip,
      },
    ];
  }),
);

// ---------- 3. 同屏样例：运行时 + 应用代码 ----------
const templatePath = path.join(here, 'samples', 'vue-template.html');
const vueTemplate = fs.readFileSync(templatePath, 'utf8');
const vueCompilerReq = createRequire(path.join(nodeModules, 'vue', 'package.json'));
const vueCompiler = await import(pathToFileURL(vueCompilerReq.resolve('@vue/compiler-dom')).href);
const compiledVue = vueCompiler.compile(vueTemplate, { mode: 'function', prefixIdentifiers: true, hoistStatic: true, isProd: true });

const initialData = `
  var senders = ['83584', 'dev'];
  var messages = [];
  for (var i = 1; i <= 20; i += 1) {
    messages.push({
      id: i,
      sender: senders[i % 2],
      time: '22:' + ('0' + ((i * 2) % 60)).slice(-2),
      body: '第 ' + i + ' 条消息：把 UI 重做的验收清单再过一遍。',
    });
  }
`;

const vueTemplateSample = `
(function () {
${initialData}
  Vue.createApp({
    data: function () { return { messages: messages, draft: '' }; },
    methods: {
      send: function () {
        var value = this.draft.trim();
        if (!value) return;
        this.messages.push({ id: this.messages.length + 1, sender: '83584', time: '22:59', body: value });
        this.draft = '';
      }
    },
    template: ${JSON.stringify(vueTemplate)}
  }).mount('#app');
})();
`;

const vueRenderSample = `
(function () {
${initialData}
  var render = (function () {
${compiledVue.code}
  })();
  Vue.createApp({
    data: function () { return { messages: messages, draft: '' }; },
    methods: {
      send: function () {
        var value = this.draft.trim();
        if (!value) return;
        this.messages.push({ id: this.messages.length + 1, sender: '83584', time: '22:59', body: value });
        this.draft = '';
      }
    },
    render: render
  }).mount('#app');
})();
`;

const sampleDefinitions = [
  { name: 'vanilla', runtime: [], file: path.join(here, 'samples', 'vanilla.js') },
  { name: 'preact + htm', runtime: ['preact/dist/preact.min.umd.js', 'htm/dist/htm.umd.js'], file: path.join(here, 'samples', 'preact-htm.js') },
  { name: 'react 18', runtime: ['react/umd/react.production.min.js', 'react-dom/umd/react-dom.production.min.js'], file: path.join(here, 'samples', 'react.js') },
  { name: 'vue 3 full（模板在运行时编译）', runtime: ['vue/dist/vue.global.prod.js'], code: vueTemplateSample },
  { name: 'vue 3 runtime-only（预编译 render）', runtime: ['vue/dist/vue.runtime.global.prod.js'], code: vueRenderSample },
];

const samples = [];
for (const sample of sampleDefinitions) {
  const source = sample.file ? fs.readFileSync(sample.file, 'utf8') : sample.code;
  const minified = (await transform(source, { loader: 'js', minify: true, target: 'es2020', legalComments: 'none' })).code;
  const runtimeParts = sample.runtime.map(read);
  const payload = Buffer.concat([...runtimeParts, Buffer.from('\n'), Buffer.from(minified)]);
  samples.push({
    name: sample.name,
    runtimeFiles: sample.runtime,
    appRaw: bytes(minified),
    appGzip: gzip(Buffer.from(minified)),
    payloadRaw: payload.length,
    payloadGzip: gzip(payload),
  });
}

// ---------- 4. 输出 ----------
const result = {
  measuredAt: new Date().toISOString(),
  node: process.version,
  baseline,
  modules,
  runtimes,
  samples,
  vueCompiledRenderBytes: bytes(compiledVue.code),
};
const jsonPath = path.join(outDir, 'fw-size.json');
fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2));

const pad = (value, width) => String(value).padStart(width);
const k = (value) => (value / 1024).toFixed(1) + ' KB';
console.log('\n== 现状基线（服务端真实 /ui HTML，未压缩；无 content-encoding）==');
for (const item of Object.values(baseline)) console.log(`${item.label}\n  raw ${k(item.raw)}  gzip ${k(item.gzip)}`);
console.log('\n== 客户端模块（内联到 HTML 的脚本片段）==');
for (const item of modules) console.log(`${item.name.padEnd(12)} 源 ${pad(item.sourceLines, 4)} 行 / ${k(item.sourceFileBytes).padStart(8)}  内联 ${k(item.servedBytes).padStart(8)}  gzip ${k(item.servedGzip).padStart(7)}`);
console.log('\n== 框架运行时（官方生产构建拼接后）==');
for (const item of Object.values(runtimes)) {
  console.log(`${item.label.padEnd(44)} raw ${k(item.raw).padStart(8)}  gzip ${k(item.gzip).padStart(8)}  | 页面 ${k(item.pageRaw).padStart(8)} (${(item.pageDeltaRaw / 1024).toFixed(1).padStart(6)} KB)  gzip ${k(item.pageGzip).padStart(7)} (+${(item.pageDeltaGzip / 1024).toFixed(1)} KB)`);
}
console.log('\n== 同屏样例（运行时 + 最小应用代码，esbuild minify）==');
for (const item of samples) console.log(`${item.name.padEnd(38)} app ${k(item.appRaw).padStart(8)}  合计 raw ${k(item.payloadRaw).padStart(8)}  gzip ${k(item.payloadGzip).padStart(8)}`);
console.log(`\nJSON: ${jsonPath}`);

if (process.argv.includes('--check')) {
  const failures = [];
  for (const item of Object.values(baseline)) {
    if (!Number.isFinite(item.raw) || item.raw <= 0) failures.push(item.label);
  }
  for (const item of modules) {
    if (!Number.isFinite(item.servedBytes) || item.servedBytes <= 0) failures.push(item.name);
  }
  for (const item of samples) {
    if (!Number.isFinite(item.payloadGzip) || item.payloadGzip <= 0) failures.push(item.name);
  }
  if (failures.length > 0) {
    console.error('FAIL: ' + failures.join(', '));
    process.exit(1);
  }
  console.log('check ok');
}
