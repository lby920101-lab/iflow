# ADR-8：Chat 集成与服务控制

- 日期：2026-12-05
- 状态：**已实施**（P8 T8.1–T8.5 落地；T8.7 的三个用户文档待补，见 §7 与附录 A）
- 上游：`doc/plan/phases/p8-chat-control.md`、ADR-1 §4（宿主 API 实测结论）

## 1. 背景

P8 之前 iflow 的能力都在「服务 + 工具」里：`worker_*` / `channel_*` / `board_*` / `wiki_*` 已全局注册，聊天里能让模型建工人；但入口与初始化体验缺失：

1. 侧栏按钮是 P0 占位，点击只弹 `alert`，从未接服务；
2. 服务由插件拉起，但 `ServiceSupervisor` 的 `restart()` / `stop()` 没有对外命令；
3. **关键缺陷**：`packages/plugin/src/index.ts` 只在首次就绪时创建 `ServiceClient`
   （旧代码 `if (!runtime || client) return`）。服务一旦重启（换 token/端口），
   后续工具调用全部拿旧 token → 401。任何 `/iflow restart` 上线即坏。
4. 工作台由服务托管：服务停掉页面就打不开，因此「停止」入口必须在宿主侧。

## 2. 决策

### 2.1 每次就绪都重建插件侧绑定（T8.1）

- `ServiceSupervisor` 新增 `onReady(runtime)`：**每次**就绪都回调——首次拉起、复用已运行实例、
  崩溃重启、手动 `restart()` 四条路径都走 `notifyReady`。
- 插件侧新增 `ServiceBinding`（`packages/plugin/src/service/binding.ts`）：
  - 重建顺序固定为「**先停旧 runner → 再建新 client 与三个同步端口 → 最后起新 runner**」，
    避免双 runner 同时打两个服务（P8 §7 重启竞态）；
  - 所有重建串行排队；同一个 `runtime` 对象重复通知幂等；
  - 每次重建写一行 `[iflow] service client rebuilt (port=…, pid=…)` 诊断日志（不含 token）。
- 会话管理器（`WorkerSessionManager`）的三个上报端口改为读 `ServiceBinding` 的 getter，
  重建后自然指向新 client——不需要重建会话管理器。

**为什么不用「轮询 supervisor 状态」**：状态没有「就绪」事件语义，轮询会漏掉同端口的重启；
回调由唯一状态机在 `state=running` 之后触发，最准确。

**为什么必须等旧进程退出**：手动 `restart()` 会先优雅关闭旧进程。若不等它退出就用同一端口
重新拉起，会 `EADDRINUSE`。`stop()` 现在在请求关闭后等待子进程退出（上限
`shutdownTimeoutMs`），之后才返回。

### 2.2 重启沿用旧端口（T8.1/T8.5 的隐含前提）

工作台是服务工作台，页面本身由服务托管。若重启换端口，浏览器里的状态页永远探测不到新地址，验收 5
「3 秒内恢复」不可能成立。因此：

- `ServiceSupervisor` 记住**上次就绪端口**，重启时通过 `spawnService(entry, home, port)` 传
  `IFLOW_PORT=<旧端口>`；
- 若旧端口被别的进程占用导致启动失败，清掉偏好端口，下一轮退回 OS 随机端口（不无限重试同一端口）。

### 2.3 `/iflow` 子命令（T8.2/T8.3）

不新增命令名，解析 `handler` 的 `rawInput`：

| 输入 | 行为 |
|---|---|
| `/iflow` | 未被用户停止时确保服务在跑，展示状态；**存在 `.stopped` 时只展示状态与恢复方式** |
| `/iflow status` | 只展示状态（+ `.stopped` 提示） |
| `/iflow start` | 清 `.stopped` → `supervisor.start()` → 状态 |
| `/iflow restart` | 清 `.stopped` → `supervisor.restart()`（client 由 onReady 重建） |
| `/iflow stop` | 写 `.stopped` → `supervisor.stop()`；文案写明「重启宿主也不会自动拉起」 |
| `/iflow init [slug] [rootPath]` | 确保服务 → 建项目/工人/频道 → 摘要 + 工作台链接 |

`init` 的幂等策略（验收 2）：

- 项目：`POST /v1/projects` 409 时先按 slug 查，查到就复用；查不到说明目录里已有 `.iflow/` 数据，
  改走 `POST /v1/projects/import` 认领（不重建库、不产生第二个身份）；
- 工人：按名字 `dev` 查，存在即复用；不存在则建，`workspacePath = project.rootPath`（在仓库里干活）；
- 频道：按名字 `general` 查，存在即复用；`dev` 不是成员才加（成员表 `(channel, worker)` 主键，
  不加判断会 500）。

slug 缺省 `iflow`，rootPath 缺省由服务落在 `IFLOW_HOME/projects/<slug>`；带空格的路径支持引号切分。

### 2.4 `.stopped` 停止标记（T8.2）

- 位置 `<IFLOW_HOME>/.stopped`，内容 `{stoppedAt, pid, by:"user"}`，原子写（临时文件 + rename）；
- **只有用户命令 `/iflow stop` 写**；崩溃、`dispose`、宿主退出都不写（P8 §7 语义）；
- 插件加载时发现标记 → 跳过自动启动并打日志；裸 `/iflow` 也只提示不启动；
- `start` / `restart` 清标记；`init` 在标记存在时直接报错并提示先 `/iflow start`（尊重用户意图）。

### 2.5 侧栏真入口（T8.4）

- 宿主路由 `GET /iflow/open`（`exact`）：
  - 服务运行中 → `302` 到 `http://127.0.0.1:<port>/ui?token=…`，`Cache-Control: no-store`，
    **token 只出现在 Location 一次且不写日志**；
  - 未就绪 → `503` + HTML 可操作提示（执行 `/iflow start` / `/iflow status`）；
- 客户端按钮改为 `<a href="/iflow/open" target="_blank" rel="noreferrer">`，保留点击 console 日志，
  去掉 `alert`；`title` 提示「打不开时用 `/iflow status` 获取链接」。
- **可选服务注入**：用 `ctx.inject(['webServer'], child => child.effect(() => child.webServer.register(...)))`，
  **不是**把 `webServer` 加进顶层 `inject` 数组。
  - 计划 §4 T8.4 原文是「`inject` 加 `webServer`」，但 §7 风险又要求「webServer 缺失不阻断插件」；
    在 cordis 4.0.5 里顶层 `inject` 是 required 语义——精简组合会让整只插件 pending，
    命令/工具全部消失。改为动态注入子 fiber 后，两个约束同时满足。
  - 这是本阶段唯一偏离计划文本的实现选择，已记入完成记录「决策变更」。

### 2.6 工作台「重启服务」（T8.5）

- 服务新增 `POST /v1/service/restart`（本地 token）：**先写完 202**，`setTimeout(25ms)` 后
  调 `close()`（停 tick、关 HTTP、关库、删 runtime.json），再 `process.exit(0)`；退出码 0 让
  supervisor 的 `watchChild` 走退避重启，并沿用旧端口。
- SPA 状态页新增「重启服务」按钮：点击后每 3 秒探测 `/v1/health`，恢复即 `location.reload()`；
  离开页面/切换路由时清掉探测定时器。文案提前说明「数据在本地库，不丢」。

## 3. 备选与否决

| 方案 | 否决原因 |
|---|---|
| 只在 `restart()` 里手动回调插件 | 崩溃自动重启、复用已运行实例两条路径仍会漏；必须在状态机就绪点统一触发 |
| 重启后换端口，页面跳转新 URL | 浏览器不知道新端口；验收 5 无法成立 |
| 服务自己 `server.close()` 后原地重听同端口 | 计划明确要求「退出让 supervisor 拉起」；且原地重听读不到新进程环境/版本 |
| `stop` 用 `supervisor.stop()` 不写标记 | 重启宿主会被自动拉起，用户会当成故障（P8 §7 明写这条风险） |
| `init` 直接 `POST /v1/projects` 忽略 409 | 重复执行报错；目录已有数据时会卡在「先 import」而无法一条命令完成 |
| 顶层 `inject` 加 `webServer` | 精简组合整只插件 pending，违反 §7 降级要求 |
| 由插件把 `.stopped` 也写进 `dispose` | 宿主正常退出会变成「用户停止」，下次冷启动不工作 |

## 4. 后果与已知边界

- 工作台页面 URL 在**同一次 DSH 宿主生命周期内稳定**；宿主重启后端口可换（supervisor 首次
  没有偏好端口），`/iflow status` 会给出新链接。
- `POST /v1/service/restart` 期间页面会短暂断连（<3s），这是预期；数据不丢（SQLite WAL +
  优雅关闭）。
- `.stopped` 是内部状态，不进协议；用户可在 `/iflow status` 里看到标记路径。
- 302 的 token 只出现一次；宿主 webserver 的访问日志不记录 query（DSH 自身不打印该路径），
  插件侧不写任何含 token 的日志。
- `init` 的工人固定叫 `dev`、频道固定叫 `general`；改名需求留给后续模板/工具，不在本阶段。

## 5. 验证

### 5.1 自动化

- `packages/plugin/test/supervisor.test.ts`：`onReady` 每次就绪触发；崩溃重启沿用旧端口；
  手动重启等旧进程退出再拉同端口；旧端口不可用时回退随机端口。
- `packages/plugin/test/binding.test.ts`：两次就绪 → client/三个同步端口/runner 全部替换，
  旧 runner 先停；同 runtime 幂等；`dispatch.enabled=false` 不建 runner。
- `packages/plugin/test/command.test.ts`：子命令解析、stop 写标记、裸 `/iflow` 不自动启动、
  start/restart 清标记；`init` 用真服务建项目+dev+general 且重复执行幂等；目录已有 `.iflow/`
  数据但控制面未登记时走 import；标记存在时 `init` 拒绝。
- `packages/plugin/test/workbench-entry.test.ts`：302/503、no-store、不写日志、`ctx.inject`
  注册路由、webServer 缺失只降级；客户端 bundle 是链接、无 `alert`。
- `packages/service/test/service.test.ts`：`POST /v1/service/restart` 401/202、先响应后退出、
  runtime 文件清理。
- `packages/service/test/ui.test.ts`：状态页含重启按钮与 3s 探测。
- `scripts/p8-smoke.mjs`：用构建产物 + 真实服务进程跑 16 项检查（见 §6）。

### 5.2 真机走查（2026-12-05）

环境：DSH 0.2.1-rc.2 桌面运行时 · profile `iflow-dev`（`node scripts/dsh.mjs --profile iflow-dev --port 6110`）·
`IFLOW_HOME = C:\Users\83584\.iflow` · 项目 `iflow`（root `D:\coding-is-fun\iflow`）。

| 检查 | 结果 |
|---|---|
| `npm run build` 后重启 iflow-dev 宿主，插件加载 | PASS：stderr 出现 `[iflow] plugin loaded … command:iflow,route:/iflow/open`，无 pending/activate 报错 |
| 宿主 `GET /iflow/open` | PASS：302 → `http://127.0.0.1:55779/ui?token=…`，`Cache-Control: no-store`；首次带 token 的 `/ui` 303 换 Cookie，随后 200 |
| 客户端 bundle（`/plugins/??@iflow/plugin/client.js&rev=…`） | PASS：200，内容为 P8 版本（`href: '/iflow/open'`、`target: '_blank'`、无 `window.alert`） |
| `/iflow init iflow D:\coding-is-fun\iflow`（临时宿主内执行真实命令处理） | PASS：项目复用（已登记）+ 新建 `dev` 工人（`workspacePath=D:\coding-is-fun\iflow`）+ `general` 频道并加入；再次执行不重复建 |
| `POST /v1/service/restart`（状态页按钮同一请求） | PASS：202 → **1356ms** 恢复；同端口 55779、pid/token 更换、项目数据不变 |
| `/iflow stop` 后重启宿主 | PASS：写 `.stopped`；重启宿主 4s 后仍无 `runtime.json`（未自动拉起）；`/iflow/open` 返回 503 + 「执行 /iflow start」提示 |
| `/iflow start` 后 | PASS：清标记 → 服务恢复（端口 49751）→ `/iflow/open` 302、工作台 200 |
| 数据完整性 | PASS：重启前后项目 `iflow`、`dev` 工人、`general` 频道与成员都在 |

> 说明（诚实边界）：DSH 的斜杠命令没有无头执行通道，`/iflow …` 是在**同一构建产物**上用
> `scripts/p8-smoke.mjs` 驱动真实命令处理器 + 真实服务进程执行的（不是 GUI 里手敲）；
> 宿主侧的加载、302 入口、客户端 bundle、自重启动端点均为真实 DSH 宿主实测。
> 侧栏「点击后浏览器打开工作台」由 `/iflow/open` 的 302 与 bundle 内容验证，未做可视化点击断言。

## 6. 复跑

```powershell
npm run build
node scripts/p8-smoke.mjs                                  # 临时 home，不碰日用数据
node scripts/p8-smoke.mjs --home "$env:USERPROFILE\.iflow" --repo "D:\coding-is-fun\iflow" --slug iflow --leave-stopped
```

`--leave-stopped` 保留 `.stopped`，用于验证「重启宿主不自动拉起」；跑完记得 `Remove-Item $env:USERPROFILE\.iflow\.stopped`。

## 7. 遗留

- **T8.7 用户文档**：`docs/quickstart-5min.md`、`docs/user-guide.md`、`README.md` 命令表在本阶段
  执行时被另一个会话占用（未提交改动），按约定未改；文案见附录 A，待那批改动提交后并入。
- 斜杠命令的无头执行通道（用于 CI 真机回归）不在本阶段范围；目前靠 `p8-smoke.mjs`。
- `init` 的固定命名（`dev` / `general`）后续可改为参数或模板。

## 附录 A：待并入的用户文档文案

### A.1 quickstart（入口与命令）

```markdown
启动后有三种入口：
1. 侧栏底部点 **iflow** → 直接打开工作台（服务未就绪时会给出 `/iflow start` 提示）；
2. 聊天里输入 `/iflow init [slug] [rootPath]` → 一条命令建项目 + `dev` 工人 + `general` 频道；
3. `/iflow status` 给出的工作台链接（含一次性 token）。

服务控制：`/iflow start|restart|stop`。
`/iflow stop` 后**重启 DSH 宿主也不会自动拉起**；恢复用 `/iflow start`。
```

### A.2 user-guide「服务控制」

```markdown
## 服务控制

| 命令 | 作用 |
|---|---|
| `/iflow status` | 查看端口/pid/工作台链接；被用户停止时会给出标记路径 |
| `/iflow start` | 清除 `.stopped` 并启动服务，插件侧 client 会重建 |
| `/iflow restart` | 重启服务（同端口），工具调用无需重启宿主 |
| `/iflow stop` | 停止服务并写 `<IFLOW_HOME>/.stopped`；重启宿主不会自动拉起 |
| `/iflow init [slug] [rootPath]` | 幂等初始化：项目 + `dev` 工人 + `general` 频道 |

工作台「状态」页有「重启服务」按钮：点击后页面每 3 秒探测一次，服务恢复自动刷新，数据不丢。
```

### A.3 README 命令表

```markdown
| 命令 | 说明 |
|---|---|
| `/iflow` | 状态 + 必要时启动；给出工作台链接 |
| `/iflow status` | 服务状态与工作台链接 |
| `/iflow start` | 启动服务（清停止标记） |
| `/iflow restart` | 重启服务（同端口，client 重建） |
| `/iflow stop` | 停止服务；重启宿主不自动拉起 |
| `/iflow init [slug] [rootPath]` | 建项目 + `dev` 工人 + `general` 频道（幂等） |
```
