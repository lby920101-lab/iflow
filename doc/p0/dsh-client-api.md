# DSH 0.2.1-rc.2 客户端（浏览器侧）插件 API

> 路径简写：`<pkg>/...` 均相对 `D:\coding-is-fun\iflow\.dsh-extract\pkgs\@deepseek-ai\`（只读解包，0.2.1-rc.2）。

## 0. 结论（先看这个）

1. 客户端插件 = 普通包 + `package.json` 的 `dsh.client` 声明 + `exports["./client"]` 指向**一个注册 wrapper 形式的 JS 文件**；宿主读该文件的字节、拼进 `/plugins/??<id>/client.js&rev=<rev>` combo 脚本（`dsh-client-modules/lib/index.js:202-213`），浏览器执行它时只"登记工厂"。
2. wrapper 固定为 `window.__ModuleLoader__.load({ id, factory })`，`id` **必须等于包名**；`factory(require)` 只能 require 冻结的共享模块表（react 等）。
3. 插件导出 `apply(ctx)` + `inject`（cordis 服务名数组）；GUI 入口 = `ctx.slots.inject(<slot>, () => ctx.slots.register({...}, Component))`。
4. 打开外链没有宿主 API：`window.open(url, "_blank", "noopener,noreferrer")`。
5. **不需要 DSH 仓库的 tsdown 构建**：`exports["./client"]` 可指向任意相对路径，手写 40 行 JS 即生效；`pnpm run build` 只是 DSH mono-repo 自身的约束。

## 1. package.json 契约

| 字段 | 取值 | 证据 |
|---|---|---|
| `dsh.client.platform` | `"web"`（必填字符串，非 web 直接跳过） | `<pkg>/dsh-client-ui-settings-plugins/package.json:29-35`；`dsh-client-modules/lib/index.js:62`（`parseDshClient` 校验） |
| `dsh.client.inject` | **包名**数组：模块图依赖，需先加载的客户端包（不是 cordis 服务） | 同上 package.json:31-34 |
| `dsh.client.external` | 非基线模块请求；基线内的 react 不用写 | `dsh-client-modules/README.md:50` |
| `dsh.client.immediately` | boolean，可选 | `dsh-client-modules/lib/index.js:62` |
| `exports["./client"]` | 必填，`string` 或 `{default: string}`；缺失即抛错 | `dsh-client-modules/lib/index.js:172`（`clientExportOf`）、`:742`（`clientPath = join(dirname(pkgPath), clientRel)`） |
| `main` / `exports["."]` | 宿主半，可为空 `apply()` | `dsh-client-ui-open-in-app/lib/index.js:10`（`function apply() {}`，注释见 :1-9："纯 UI 插件，空 apply 只为让它出现在 host cordis.yml / Loader"） |

建议形态（拼装，非原文）：

```json
{
  "name": "@iflow/plugin",
  "type": "module",
  "main": "./dist/index.js",
  "exports": {
    ".": { "default": "./dist/index.js" },
    "./client": { "default": "./client/client.js" },
    "./package.json": "./package.json"
  },
  "dsh": { "client": { "platform": "web", "inject": [] } }
}
```

## 2. 客户端入口最小形态

产物结构（原文骨架，`dsh-client-ui-settings-plugins/lib/client.js:1-9,215-216`）：`window.__ModuleLoader__.load({ id, factory: (require) => { ... var module={exports:{}}; exports.apply=...; exports.inject=...; return module.exports } })`；`id` 与 `dsh.client.external` 里的 `<pkg>/client` 都归一到包名（`lib/index.js:99` `stripClientSuffix`）。

最小可复制片段（拼装：结构照 `dsh-client-resources/lib/client.js:1-3,164-180` + `dsh-client-ui-cordis/lib/client.js:1411`）：

```js
// <pkg>/client/client.js —— 纯 JS，无构建；id 必须等于包名
window.__ModuleLoader__.load({
  id: "@iflow/plugin",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");
    const inject = ["slots"];
    function apply(ctx) {
      ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
        name: "sidebar.footer.action",
        id: "p0-entry",
        order: 100,
      }, function P0Entry() {
        return React.createElement("button", {
          type: "button",
          onClick: () => window.open("http://127.0.0.1:PORT/ui", "_blank", "noopener,noreferrer"),
        }, "P0");
      }));
    }
    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
```

- `id` 必须匹配：`dsh-client-modules/lib/client.js:745`（`this.loadCache.has(id) || this.factories.has(id)`）与 :757 的报错文案 `loaded without registering "<id>" via __ModuleLoader__.load`。
- 懒 CJS 语义（执行只登记、首次 import 才跑工厂）：`dsh-client-modules/README.md:72`；materialize 在 `lib/client.js:803`。
- 组件 props 模型：`dsh-client-ui-cordis/lib/client.js:735`（`{ wide, useSessions, ..., t }`），即 `register` 的 `inject()` 返回对象直接成为 props，其中 `hooks: { x }` 变成 `useX`。
- 插槽名由属主声明：`dsh-client-ui-sidebar/lib/client.js:403`（`renderSlot("sidebar.footer.action", { wide })`）与 :515（插槽表）；插槽目录（含 registerOptions/ownerProps/示例）在 `dsh-cordis-client-runner/lib/client.js:5652-5700`。

## 3. GUI 里"可点击入口"的三个候选

| 做法 | 位置/可见性 | 成本 | 备注 |
|---|---|---|---|
| `sidebar.footer.action`（list, scope root） | 侧栏底部、设置按钮旁，**无需会话** | 最小 | 官方例：`dsh-client-ui-cordis/lib/client.js:1411` |
| `settings.section` | 设置页多一个导航项 | 中（要声明 children 子插槽） | `dsh-client-ui-settings-plugins/lib/client.js:201-214` |
| `/` 命令面板 | 输入框打 `/` | 小但**必须有已保留会话** | `commandUi.decorate/register`：`dsh-client-ui-commands/lib/client.js:1451,1470`；候选先 `await directory.ensureReady(sessionId)`（:1532），与宿主命令撞名会抛错（:1545） |

命令面板的真实原文用例（`dsh-client-ui-message-feedback/lib/client.js:863-875`）：

```js
			ctx.inject(["commandUi"], (scope) => {
				scope.effect(() => scope.commandUi.decorate({
					name: "feedback",
					available: () => true,
					ui: {
						kind: "action",
						run: (session) => {
							feedbackUi.openSession(session.sessionId);
						}
					}
				}), "ui-message-feedback: /feedback decoration");
			});
```

打开外链的原生做法（无宿主 API）：
- `dsh-client-ui-sidebar-browser/lib/client.js:262`：`window.open(externalUrl, "_blank", "noopener,noreferrer")`。
- `dsh-client-ui-chat/lib/client.js:13250-13252`：`openExternalLink`，默认 `window.open(...)`，若偏好设为 sidebar 且 browser tab 存在则走右侧浏览器面板。

## 4. 构建要求

- 宿主只读**磁盘上已存在**的产物：`dsh-client-modules/lib/index.js:742` 定位、:830 `initialBundleSnapshot` 读不到即抛 `MissingClientBundleError`（提示 `run pnpm run build before launch`，:129）。
- 产物格式是"注册工厂"脚本，**不是** ESM/IIFE；tsdown 尾部会带 `//# sourceMappingURL=`（`dsh-client-modules/lib/index.js:165`），`.map` 缺失只退化为 identity map，不影响加载。
- 共享外部依赖表由 shell 冻结（`PLATFORM_MODULES`，`dsh-web-frontend/dist/assets/index-CN7NIWNw.js:190`）：`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@deepseek-ai/cordis`、`zod`、`@tanstack/react-virtual`、`dsh-client-store`、`dsh-client-ui-slots`、`dsh-client-ui-primitives`、`dsh-client-ui-dockkit`；基线项无需 `external`（`dsh-client-modules/README.md:50`；`dsh-client-ui-settings-plugins` 无 external 也 `require("react")`：其 client.js:8-9）。
- 因此：**手写一个 .js 就能生效**。只有用 TSX/多文件 import 时才需要 DSH 的 tsdown 打包（`dsh-client-modules/README.md:54` 的 `pnpm run build` 针对 mono-repo）。
- 生效前提仍是"插件被宿主 Loader 加载"：profile 的 `cordis.patch.yml` 加条目（`id`+`name`+`config`）+ 本地包 pnpm link 进该 profile，然后重启 `dsh`（现网 profile：`C:\Users\83584\.dsh\profiles\iflow-dev\cordis.patch.yml`，其 README 已写明此追加方式）。

## 5. P0 最小方案

前提：A/B 都需要"一个宿主可加载的包 + profile 一条条目 + 重启"，这段成本相同、无法绕过。差别只在客户端产物。

**方案 A（客户端插件，推荐）**：在既有 `D:\coding-is-fun\iflow\packages\plugin`（`@iflow/plugin`，package.json:2,8-16）加 `./client` 导出 + `dsh.client` + 手写 `client/client.js`（第 2 节片段），注册 `sidebar.footer.action`，点击 `window.open`。
可行性与依据：契约面全部来自已发布产物（第 1、2 节证据），无需 tsdown；成本约 1 个 40 行 JS + 1 次 profile 安装 + 重启。

**方案 B（纯宿主）**：
- B1 命令：`ctx.commands.register({ definitionId, name, description, handler })`（`dsh-command-compact/lib/index.js:93-97`；README:32-46），`/p0` 会出现在输入框 `/` 菜单，结果文本渲染成 command 流程节点（`dsh-client-ui-chat/lib/client.js:9607-9645`）。零客户端代码，但入口要打 `/`。
- B2 首页注入：`ctx.webServer.tapIndex(html => ...)`（`dsh-host-webserver/lib/index.js:369`）往 index.html 塞一个悬浮按钮（boot 自身也是内联脚本，故 inline 可行）。视觉等价 A，但绕开模块系统与 SPA 契约，属 hack。
- 判断：B1 体验差（要打命令、URL 可点性未验证），B2 契约外；A 只多一个手写 JS。**P0 选 A**。

## 6. 未验证项

- profile 的 `cordis.patch.yml` 中 `name` 能否直接写路径（而非包名）：`dsh-client-modules/lib/index.js:764` 支持 path-like specifier，但未实测。
- 手写 bundle 的加载链路未实测（本次仅静态阅读，未启动 profile 验证）。
- `slots` 服务就绪时机、`ctx.slots.inject` 对"尚未声明的 slot"是否会等待：仅从官方写法推断（所有官方包都这么用）。
- command 结果文本里的 URL 是否渲染为可点击链接（未读 markdown 渲染器）。
- 动态包路线（`cordis_define`/`cordis_run`，浏览器侧 `new Function` 求值，`dsh-cordis-client-runner/lib/client.js:152-169`）在 rc.2 未随包提供 define/run 工具（只有 inspect：`dsh-tool-cordis/lib/index.js:39,55`），且 README 明说模型工具不能创建动态定义（`dsh-cordis-host-runner/README.md:12,119`）→ 不作为 P0 方案。
- 当前 GUI（`http://127.0.0.1:62874`）是否由 `iflow-dev` profile 启动，未验证。
