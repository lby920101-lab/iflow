---
phase: P8
name: Chat 集成与服务控制
person_days: 3
depends_on: [P7]
status: done
updated: 2026-12-05
---

# P8 · Chat 集成与服务控制

> 前置改动：项目目录 `.iflow/` 已先行合入（[ADR-7](../../../docs/adr/ADR-7-项目目录与导入.md)），不在本阶段范围内。

## 1. 目标与非目标

**目标**：把 iflow 变成 chat 原生入口——侧栏一键进工作台、一句话初始化项目、在聊天里控制服务；并在工作台提供「重启服务」。
**非目标**：不做对话式全流程编排（工人工具已可用，模型自行规划即可）；不补工人自治调度（P2 的自动唤醒已存在，P4 的定时可配）；不做公网/多用户。

当前两个事实：

1. **工具已具备**：`worker_*` / `channel_*` / `board_*` / `wiki_*` 在插件加载时全局注册，聊天里说「建工人」模型就能调；缺的是入口与初始化体验。
2. **侧栏是 P0 占位**：`packages/plugin/client/client.js` 点击只弹 alert，从未接服务。

## 2. 前置

P0–P7 全部 `done`；`.iflow/` 项目目录已合入。开工前必须知道的三点：

- `ServiceSupervisor` 已有 `restart()` / `stop()`，但没有对外命令；状态的唯一出口是 `/iflow` 文本。
- **服务重启后插件不会重建 client**（`packages/plugin/src/index.ts:237` 的 `if (!runtime || client) return`）——今天任何一次服务崩溃/重启都会让后续工具调用拿旧 token，必须先修。
- 工作台由服务托管：服务停掉页面就打不开，所以「停止」入口必须在宿主侧。

## 3. 交付物

- `/iflow status|start|restart|stop` 子命令；`stop` 写 `<IFLOW_HOME>/.stopped` 标记，宿主重启后**不自动拉起**（尊重用户意图），`start` 清标记并启动。
- `/iflow init [slug] [rootPath]`：一条命令建项目（可指定仓库路径）+ 默认工人（`workspacePath` 指向 `rootPath`）+ `general` 频道；重复执行幂等。
- 侧栏真入口：宿主注册 `GET /iflow/open` → 302 到工作台（一次性 token），客户端按钮改成普通链接。
- 工作台状态页「重启服务」：`POST /v1/service/restart` 返回 202 后退出，supervisor 自动拉起。
- **服务生命周期重建**：每次就绪都重建 client / status-sync / dispatch runner，旧的长轮询先停。
- 文档：quickstart、用户手册、ADR-8。

## 4. 任务

- [x] T8.1 生命周期重建（**先修，否则 restart 后工具全挂**）：`createRuntime` 每次就绪回调 `onReady`；插件侧销毁旧 runner、重建 client 与三个 sync；单测「两次就绪 → client/runner 被替换」。
- [x] T8.2 `/iflow` 子命令：解析 `rawInput` 的 `status|start|restart|stop`；`stop` 写 `.stopped` 并 `supervisor.stop()`；`start` 清标记并 `start()`；插件加载时若标记存在则跳过自动启动并提示。
- [x] T8.3 `/iflow init [slug] [rootPath]`：确保服务 → 建项目（409 容忍复用）→ 建工人（`dev`，`workspacePath=rootPath` 或默认）→ 建 `general` 频道并加入 → 返回摘要与工作台链接。
- [x] T8.4 侧栏入口：插件 `inject` 加 `webServer`，`ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/iflow/open', handler }))`；302 到 `http://127.0.0.1:<port>/ui?token=...`，`Cache-Control: no-store`；`client.js` 按钮改 `<a href="/iflow/open" target="_blank" rel="noreferrer">`，保留点击日志。（实现改用 `ctx.inject(['webServer'], …)` 动态注入，见 ADR-8 §2.5 与完成记录「决策变更」。）
- [x] T8.5 工作台重启：服务新增 `POST /v1/service/restart`（本地 token），先回 202 再 `setTimeout(() => process.exit(0))`；SPA 状态页加按钮，点击后每 3s 探测直到恢复。
- [x] T8.6 测试与真机 demo：命令解析、`.stopped` 语义、client 重建单测；真机走查（侧栏打开、`init`、`stop` 后重启宿主不拉起、`start` 恢复、工作台重启 3s 内恢复、数据不丢）。
- [ ] T8.7 文档：quickstart 的入口/命令、用户手册「服务控制」、ADR-8、README 命令表。→ **ADR-8 已完成**；`docs/quickstart-5min.md`、`docs/user-guide.md`、`README.md` 三项因另一个会话未提交的改动占用、按约定未改，待其提交后按 ADR-8 附录 A 并入。

## 4.1 推进批次

| 批次 | 任务 | 可验证产出 |
|---|---|---|
| 1 | **T8.1** | 两次就绪后 client/runner 被替换；不再出现旧 token 401 |
| 2 | **T8.2 + T8.5** | 命令停/起/重启生效；工作台按钮也能重启 |
| 3 | **T8.3** | 一条 `/iflow init` 建出项目+工人+频道，重复执行不重复建 |
| 4 | **T8.4** | 侧栏点击直接进工作台，不再弹 alert |
| 5 | **T8.6 + T8.7** | 真机走查记录 + 文档 |

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | 无 |
| 宿主路由 | `GET /iflow/open`（302） |
| 端点 | `POST /v1/service/restart`（服务自称重启） |
| 命令 | `/iflow` 增加 `start/restart/stop/status/init` 子命令（不新增命令名） |
| 状态文件 | `<IFLOW_HOME>/.stopped`（用户停止标记，内部状态，不进契约） |
| 契约 | 无破坏性变更；工作台 URL 仍由服务 runtime 决定 |

## 6. 验收

1. 侧栏点击直接打开工作台（不再弹 alert），服务未就绪时给出可操作提示；
2. `/iflow init iflow D:\repo` 建出项目 + `dev` 工人 + `general` 频道，重复执行不重复建；
3. `/iflow stop` 后服务不运行；**重启 DSH 宿主后也不会自动拉起**；`/iflow start` 恢复；
4. `/iflow restart` 后工具调用仍可用（client 已重建），日志无旧 token 401 噪音；
5. 工作台状态页点「重启」后 3 秒内恢复，项目数据不丢；
6. `npm run check` 全绿；真机走查记录写进完成记录。

## 7. 风险

- **重启竞态**：旧 runner 的长轮询持有旧 token → 必须先 `runner.stop()` 再重建，否则双 runner 打旧端口；
- **停止标记语义**：只有用户命令写标记；崩溃不写。文档要写明「停掉后重启宿主也不起」，否则会被当成故障；
- **302 带 token**：token 只出现在 Location 一次，浏览器随后换 HttpOnly Cookie；必须 `no-store` 且不写日志（复用现有 redact）；
- **服务先响应后退出**：`202` 必须写完再退出，否则 UI 收到网络错误；
- **webServer 缺失**：精简组合可能没有 webServer 服务 → 注册失败不应阻断插件，降级为「侧栏提示用 `/iflow`」。

## 8. 上下文边界

- **必读**：本文件；`overall.md` §3.4（生命周期）；`docs/adr/ADR-1-验证结论.md` §4（宿主 API）；
- **必用代码**：`packages/plugin/src/index.ts`（注册与 client 绑定）、`packages/plugin/src/service/supervisor.ts`、`packages/plugin/client/client.js`、`packages/service/src/http/projects-router.ts`、`packages/service/src/ui/client/logs-status.ts`；
- **不要读**：P2–P6 的领域实现（本阶段只接入口，不改业务语义）。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 约 3 小时（单会话执行，含真机走查与一轮失败修复；计划 3 人日） |
| 偏差 | ① T8.4 的 webServer 用 `ctx.inject(['webServer'], …)` 动态注入，而非顶层 required `inject`（否则精简组合整只插件 pending，违反 §7 降级要求）；② `POST /v1/service/restart` 先 `close()` 优雅关闭再 `process.exit(0)`，不是裸 exit（保证库/HTTP 清理，验收 5 的「数据不丢」）；③ supervisor 增加「重启沿用旧端口 + 等旧进程退出 + 端口占用回退随机」，计划未写但验收 5 的同页恢复必需；④ `init` 的 name 取 slug，工人/频道名固定 `dev`/`general`；⑤ T8.7 三个用户文档受另一会话未提交改动阻塞，未改（ADR-8 附录 A 给出文案） |
| 遗留 | ① `docs/quickstart-5min.md`、`docs/user-guide.md`、`README.md` 命令表待并入（ADR-8 附录 A）；② 无头执行 `/iflow` 的通道（CI 真机回归）未做，现以 `scripts/p8-smoke.mjs` 覆盖；③ 侧栏点击未做可视化断言（只验证 302 与 bundle 内容）；④ `init` 命名固定，后续可参数化 |
| 决策变更 | 见 ADR-8：每次就绪重建绑定（§2.1）、重启沿用旧端口（§2.2）、`.stopped` 只由用户命令写（§2.4）、webServer 可选动态注入（§2.5）、服务先响应 202 再优雅退出（§2.6） |

### 9.1 真机走查记录（2026-12-05）

环境：DSH 0.2.1-rc.2 桌面运行时 · `node scripts/dsh.mjs --profile iflow-dev --port 6110` · `IFLOW_HOME=C:\Users\83584\.iflow` · 项目 `iflow`（root `D:\coding-is-fun\iflow`）。

| 验收 | 结果 |
|---|---|
| 1 侧栏点击直接打开工作台（不再 alert），未就绪时可操作提示 | PASS：客户端 bundle 200（`href: '/iflow/open'`、`target: '_blank'`、无 `window.alert`）；宿主 `GET /iflow/open` 302 → 工作台（no-store、token 一次），首访 303 换 Cookie、随后 200；`.stopped` 状态下同一路由 503 + 「执行 /iflow start」提示 |
| 2 `/iflow init iflow D:\coding-is-fun\iflow` 建项目 + dev + general，重复执行不重复建 | PASS：项目复用（已登记，root 命中仓库），新建 `dev`（`workspacePath=D:\coding-is-fun\iflow`）+ `general` 并加入；第二次执行输出「复用/已存在」，worker/channel id 均未变 |
| 3 `/iflow stop` 后服务不运行；重启宿主不自动拉起；`/iflow start` 恢复 | PASS：stop 后 `.stopped` 写入、`runtime.json` 消失；重启宿主 4s 后仍无 `runtime.json`（插件跳过自动启动）；清标记后重启宿主自动恢复（端口 49751） |
| 4 `/iflow restart` 后工具调用仍可用（client 重建），日志无旧 token 401 | PASS：新进程 pid/token，同端口；插件日志 `service client rebuilt` 两条（首次就绪 + 重启）；`p8-smoke` 断言无 401/「调度发现失败」，重启后用新 token 读到同一份项目数据 |
| 5 工作台状态页重启后 3 秒内恢复，数据不丢 | PASS：`POST /v1/service/restart` 返回 202 → **1356ms** 恢复（同端口 55779，pid/token 更换），项目/工人/频道数据一致；状态页按钮每 3s 探测并 reload（`ui.test.ts` 断言） |
| 6 `npm run check` 全绿 + 走查记录 | PASS：`npm run check` 构建 + lint + 测试全绿（403 通过 / 1 跳过，见提交说明）；`scripts/p8-smoke.mjs` 在真实 `IFLOW_HOME` 上 **16 项检查全通过** |

**边界**：DSH 斜杠命令没有无头执行通道，`/iflow …` 由 `scripts/p8-smoke.mjs` 驱动**同一构建产物**的真实命令处理器 + 真实服务进程执行；宿主侧加载、`/iflow/open`、客户端 bundle、`/v1/service/restart` 均为真实 DSH 宿主实测。详见证 ADR-8 §5.2。
