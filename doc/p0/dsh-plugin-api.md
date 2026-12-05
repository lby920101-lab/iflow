# DSH 0.2.1-rc.2 宿主侧 cordis 插件 API 速查

路径约定：`$X` = `.dsh-extract/pkgs/@deepseek-ai/`（相对仓库根）。行号即证据。

## 1. 最小插件

`package.json` 只需标准 npm 字段；**普通插件不需要 `dsh` 字段**（只有 bundle 才要 `dsh.bundle.patch`，`$X/dsh-app-boot/lib/index.js:518-520`）。
唯一硬约束是入口可被 ESM `import`：`type: "module"` + `main`/`exports["."]`（loader 直接 `tree.import(name)`，`$X/cordis-plugin-loader/lib/index.js:453`）。
兼容性检查在导入前读 manifest：声明了 `engines.dsh` 就只看它，否则所有 `@deepseek-ai/dsh` / `dsh-*` peer 必须匹配运行时版本；两者都不声明 = 无约束（`$X/dsh-app-boot/lib/index.js:279-299`，README:52）。

```json
{
  "name": "iflow-hello",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "lib/index.js",
  "exports": { ".": "./lib/index.js" }
}
```

入口有两种等价形态：
1. **具名导出**（`apply` + 可选的 `name` / `inject` / `Config`）——`cordis` 把「对象带 `apply` 函数」识别为对象插件（`$X/cordis/lib/index.js:1446-1448,1533-1538`）。真实样例见 `$X/dsh-tool-todo/lib/index.js:11-20,78,196`：`export { Config, apply, inject, name }`。
2. **默认导出** function / class —— loader 的 `unwrapExports` 取 `exports.default ?? exports`（`$X/cordis-plugin-loader/lib/index.js:667-672`）；class 形态用 `static inject` / `static Config`（`$X/dsh-experimental-agent-team/lib/index.js:1430-1443,1640`）。

最小可用 `lib/index.js`（不引任何依赖，工具 + 命令各一个）：

```js
export const name = 'iflow-hello'
export const inject = ['tools', 'commands']

export function apply(ctx, config) {
  ctx.tools.register({
    name: 'iflow_hello',
    description: 'Say hello.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { who: { type: 'string', description: 'Name' } },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute(args) {
      return `hello, ${args.who ?? 'world'}`
    },
  })

  ctx.commands.register({
    name: 'hello',
    description: 'Say hello in the GUI',
    input: { hint: '<name>' },
    handler: ({ rawInput }) => ({ kind: 'success', text: `hello, ${rawInput.trim() || 'world'}` }),
  })

  ctx.on('app-boot/config-reload', () => ctx.logger.info('profile reloaded'))
}
```

`apply` 可 `async`；返回 disposer 或什么都不返回都行（清理见 §2）。`config` 是 patch 行里的 `config:`；要校验/补默认值就导出 `Config`（schemastery，`$X/dsh-tool-todo/lib/index.js:20`）或 class 的 `static Config`。

## 2. 生命周期与日志

- **cordis 4.0.5 没有 `'ready'` / `'dispose'` 事件**。`Events` 接口只声明 `internal/plugin`、`internal/status`、`internal/config`、`internal/update`、`internal/get|set|listener|dispatch`（`$X/cordis/src/events.ts:329-351`）；全仓库也没有 `ctx.on('ready')` 或 `ctx.on('dispose')` 的调用点（grep 结果为空）。`ctx.on('ready', …)` 是错的。
- **初始化** = `apply(ctx, config)` 本体（可 async，加载器 await 它）。
- **清理** = `apply` 返回一个 disposer，或 `ctx.effect(() => disposer)`；`ctx.effect` 也接受 generator / async generator / Promise，每个 yield 的 disposer 逐条登记，fiber 卸载时逆序执行（`$X/cordis/src/fiber.ts:77-93,402-418`）。
- `ctx.on(...)`、`ctx.tools.register(...)`、`ctx.commands.register(...)` 内部已经各自包成 fiber effect，卸载时自动注销，**不需要你手动 `ctx.effect`**（`$X/cordis/src/events.ts:254-259`；`$X/dsh-tools/lib/index.js:2982`；`$X/dsh-commands/lib/index.js:268`）。但 `ctx.webServer.register(...)` 只返回裸 disposer、不登记 effect（`$X/dsh-host-webserver/lib/index.js:326-333`），必须自己 `ctx.effect(() => ctx.webServer.register(route))`——出厂代码正是这么写的（`$X/dsh-client-connection/lib/index.js:871`）。
- **依赖声明** = `inject`（数组 / 对象 / `static inject`）。服务缺席时该插件保持 pending 而非报错（`$X/cordis-plugin-loader/lib/index.js:631`）；未在 `inject` 里声明的服务，访问会被拒并提示补 `inject`（`$X/dsh-cordis-host-runner/lib/index.js:633-634`）。
- **日志** = `ctx.logger.info|warn|error|debug(fmt, ...args)`，printf 风格（`$X/cordis/src/logger.ts:13-16,50-60`）；默认 logger 名 = `hyphenate(插件 name)`，也可 `ctx.logger('myname')` 建命名 logger（`$X/cordis/src/logger.ts:252-262`）。
- ⚠️ 出厂组合里**没有控制台 exporter**：cordis 只装了 1000 条环形缓冲（`$X/cordis/src/logger.ts:195,213-221`），app-boot 额外装一个只收 `warn/error` 的启动诊断 exporter（`$X/dsh-app-boot/lib/index.js:4512-4522`）。所以 `ctx.logger.info` 大概率不会出现在终端；要立刻看见用 `console.error`（宿主 stderr，launcher 自己的诊断行前缀是 `${binName}: `，`$X/dsh-app-boot/lib/index.js:537-539`）。

## 3. 工具注册

`ctx.tools.register(definition)` 的校验（`$X/dsh-tools/lib/index.js:2974-2983`）：
- `name`（`run_code` 是保留名，注册即抛错）
- `description?`
- `parameters`：**raw JSON Schema**（`$X/dsh-tools/lib/index.js:2160-2161` 明确说 raw `register()` 直接吃 schema）
- `output: { schema, render, presentationMeta? }`——`output`、`output.schema`、`output.render` **必填**（`assertSupportedJsonSchema(output.schema)` 对 undefined 抛错，`:2977-2978`）
- `execute(args, exec)`；`exec` 至少含 `exec.signal`（协作取消，`$X/dsh-tools/README.md:126`）与 `exec.agent?`（`$X/dsh-tool-todo/lib/index.js:172`）
- 可选 `timeoutMs`、`deferLoading`、`presentCall`、`presentResult`、`projectContent`、`finalizeContent`
- 返回值必须符合 `output.schema`；`render(args, value)` 返回 content block 数组（`{ type: 'text', text }`，`$X/dsh-tool-todo/lib/index.js:165-168`）
- 返回的 disposer 就是注销句柄；注册成功即进入 system-prompt 组装，模型立刻能看到（`$X/dsh-tools/README.md:30`）

`defineTool` 是同一 API 的糖：`import { defineTool } from '@deepseek-ai/dsh-tools'`（`$X/dsh-tools/README.md:41`，导出清单 `$X/dsh-tools/lib/index.js:3810`）。它把 `parameters` 的**简化 DSL**（`{ path: { type: 'string', required: true, description } }`）编译成 raw JSON Schema，并在 `execute` 前做参数校验；`output.schema` 走同一套 DSL（`$X/dsh-tools/lib/index.js:838-871`，README:38-64）。

```js
import { defineTool } from '@deepseek-ai/dsh-tools'

ctx.tools.register(defineTool({
  name: 'read_file',
  description: 'Read a file from disk.',
  parameters: { path: { type: 'string', required: true }, limit: { type: 'number' } },
  output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
  async execute(args, exec) { return readFile(args.path, { encoding: 'utf8', signal: exec.signal }) },
}))
```

要点：插件必须 `inject: ['tools']`（`$X/dsh-tool-todo/lib/index.js:12`）；`defineTool` 需要 `@deepseek-ai/dsh-tools` 可解析（装在插件自己的依赖里最稳）。流式/增量输出没有工具级协议——工具只返回一次性 canonical 值，模型可见内容由 `render` 定；`tools/pre-execute → guard → tools/execute → tools/post-execute → finalizeContent → tools/result` 是固定的六段管线（`$X/dsh-tools/README.md:109`）。

## 4. GUI 入口的可行机制

- **✅ 纯宿主侧就能在 GUI 出现入口：斜杠命令。** `ctx.commands.register({ name, description, input?: { hint, attachments? }, handler, recordInput?, definitionId? })`（字段白名单见 `$X/dsh-commands/lib/index.js:149-182`，注册入口 `:266-269`；示例 `$X/dsh-commands/README.md:34-46`）。`handler` 收 `{ agent, rawInput, attachments }`，返回 `{ kind: 'success', text?, sourceEventSeq? }` 或 `{ kind: 'error', text }`（`:184-203`）。**不需要自己构建客户端**：出厂客户端插件 `dsh-client-ui-commands` 通过 `ctx.remote.commands.list(sessionId)` / `commands.execute(sessionId, line, attachments)` 拉取并执行，并订阅 `commands/change` 刷新（`$X/dsh-client-ui-commands/lib/client.js:1416,1435,1718`）。名字必须匹配 `/^[a-z][a-z0-9_-]*$/`（`$X/dsh-commands/lib/index.js:103,150`）。
- **HTTP 端点（不出现在 UI）**：`ctx.webServer.register({ kind: 'exact' | 'prefix', path, handler })`，返回 disposer，重复 path 抛错（`$X/dsh-host-webserver/lib/index.js:326-333`）；另有 `registerUpgrade({ path, handler })`、`registerFallback(handler)`（唯一 fallback 席位）、`tapIndex(html => html)`（`:340-375`）。
- **往 index.html 注入脚本**：`ctx.on('webserver/index-inject', (table) => table.push({ kind: 'script-src', src, placement }))`，行种类有 `global` / `script` / `script-src` / `script-preload` / `style` / `html`（`$X/dsh-host-webserver/lib/index.js:29-56`；收集与渲染 `:522-534`）。它能加载你自备的浏览器 bundle，但要在 UI 里注册面板/槽位仍需客户端插件运行时（`ctx.slots.register` 等只在浏览器侧存在，如 `$X/dsh-client-ui-sidebar-browser/lib/client.js:1614`）。
- **真正的 UI 菜单/面板 = 客户端插件（"半身包"）**：package.json 声明 `dsh.client = { platform: 'web', inject: [...], immediately?, external? }`（校验见 `$X/dsh-client-modules/lib/index.js:56-69`）并提供 `exports["./client"]` 指向浏览器 bundle（解析规则 `$X/dsh-client-modules/lib/index.js:171-181`）；宿主侧只需一个空 `apply` 的行（`$X/dsh-experimental-client-ui-agent-team/lib/index.js:2-6`；`dsh.client` 见同包 `package.json:29-40`，浏览器入口 `exports["./client"]` 见 `:21-24`，bundle 本身是 `lib/client.js`）。宿主扫描 Loader 条目里的 `dsh.client` 并在运行时把 bundle 组合成 `/plugins/<entry-id>/client.js` 提供（`$X/dsh-client-modules/lib/index.js:105-107,205`），因此**不必重建 DSH 自己的客户端**，但浏览器 bundle 得你自己构建。

**结论**：只想让 GUI「有个入口、点了有反应」→ 用 `ctx.commands.register`，纯宿主、零客户端构建。要做可视化面板/侧栏/设置页 → 必须写客户端插件（`dsh.client` + 自建浏览器 bundle）。

## 5. profile 装载与 HMR 边界

- profile = `$DSH_HOME/profiles/<name>/`，内含 `package.json`（`dsh.profile.bundles` 为有序 bundle 名列表）与 `cordis.patch.yml`（用户 patch 层，最后应用）（`$X/dsh-app-boot/lib/index.js:488-497`）。本机实测：`C:\Users\83584\.dsh\profiles\iflow-dev\package.json` 的 `dsh.profile.bundles = ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app"]`，`dependencies: {}`。
- `cordis.patch.yml` 是顶层 YAML 数组，两类条目：
  - 改行：`{ id, name?, config?, disabled? }`（按 `id` 定位；**整段 config 替换，不深合并**，`$X/dsh-app-boot/README.md:204`）
  - 加行：`- insert: [ { id, name, config?, disabled? }, ... ]`（`$X/dsh-base/cordis.patch.yml:15-22`）
  - 真实组合样例：`$X/dsh-experimental-agent-team-profile/cordis.patch.yml:4-8`（`id` + `disabled: true`）与 `:16-23`（insert 新行 + config）。
- `name` 可以是包名、绝对路径或 file URL；patch 内的 `./`、`../` 相对路径按 **patch 文件所在目录** 解析成 file URL（`$X/dsh-app-boot/README.md:65`）。→ 本地开发插件可以直接 `name: 'file:///D:/coding-is-fun/iflow/packages/x/lib/index.js'`。
- 解析顺序：先从 dsh 安装目录、再从 profile 目录；profile 的 `node_modules` 优先；运行时解析把名字映射到 `$DSH_HOME/profiles/node_modules`（`$X/dsh-app-boot/lib/index.js:499-503`，README:138）。out-of-tree 包要按包名引用，就得装在 profile 的 `node_modules` 下（`dsh plugin` / pnpm）。
- HMR：`dsh-base` 的 `hmr` 行只在存在 `profileContext` 时启用，且 `config.root: []`（`$X/dsh-base/cordis.patch.yml:28-32`）。`root` 是模块监视根（默认 `["."]` 即 profile 目录），`[]` 表示只保留显式配置监视；web 模板是 live reload，其它模板只在启动时应用 patch（`$X/dsh-hmr/README.md:27,42-43`）。
- **改插件源码是否要重启**：`cordis.patch.yml` / profile manifest 的改动由 HMR 监视并热应用（`$X/dsh-hmr/README.md:61`）；`node_modules` 内及 `link:` 目标（即 **profile 目录之下**）的文件变化，会在下一次 profile recomposition 时替换插件，不需要 `root` 源码监视，也不需要重启（`$X/dsh-hmr/README.md:49`）。反过来说，挂在 **profile 目录之外**（绝对路径 / file URL 外部目录）的插件，以及宿主自身依赖，不在比较范围内，改动保持 pending → 需要重启（`$X/dsh-hmr/README.md:67,111`）。HMR 不做进程重启，框架依赖变更交给宿主 `loader.exit()`（README:108）。

## 6. 未确定项（未验证）

- 「出厂 web 组合中 `ctx.logger` 是否有任何 exporter 会写终端或日志文件」——只找到 cordis 缓冲与 app-boot 启动诊断收集，未实测终端可见性。
- 「profile 目录之外的绝对路径/file URL 插件改动是否会被 HMR 拾取」——README 只声明 profile 目录与 linked 目标，未实测（按文档应为需重启）。
- 「自定义 service（非 commands/tools 这类已 `@Remote` 装饰的）能否零客户端改动暴露给 GUI」——`@Remote` 装饰与 typert 网关的关系未深挖（`$X/dsh-commands/lib/index.js:215-248` 可见 `Remote` 装饰器用法）。
- 包内**没有** `.d.ts`（`$X` 下 `.d.ts` 计数为 0），类型只能从 README 与 `lib/*.js` 的 JSDoc 推。
- 「`apply` 里不声明 `inject` 就直接用 `ctx.commands` 会怎样」——`$X/dsh-cordis-host-runner/lib/index.js:633` 显示动态插件沙箱会拒绝；静态插件的实际行为未实测（按 cordis 语义会拿到 `undefined` 或抛错）。
