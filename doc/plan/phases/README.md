# 阶段计划索引

> 上游：[总体计划](../overall.md)（架构、ADR、数据模型、里程碑——**共享契约的唯一来源**）
> 需求：[需求描述 v1.0](../../requirement.md) + [澄清结论](../overall.md#23-需求澄清结论2026-12-05-已确认)
> 更新：2026-12-05

## 怎么用这套文件

| 时机 | 读什么 | 写什么 |
|---|---|---|
| 开一个新阶段 | 本索引 + `overall.md` §3–§5 + 该阶段文件 | 把该文件 `status` 改为 `in_progress` |
| 阶段执行中 | 只读当前阶段文件 + 它「上下文边界」列出的代码 | 勾任务、记偏差 |
| 阶段收尾 | 当前阶段文件 + 验收标准 | 填「完成记录」，`status: done`，更新本索引状态 |
| 改需求/契约 | `overall.md`（唯一契约源） | 同步受影响的阶段文件「delta」小节 |

**上下文预算**：单个阶段文件控制在 2k tokens 内；执行会话不需要读其他阶段文件——依赖关系只在「前置」一节声明。阶段之间共享的表/端点/错误码一律查 `overall.md`，阶段文件只写 delta，不复制。

## 状态总览

| 阶段 | 名称 | 人日 | 前置 | 可并行 | 状态 |
|---|---|---|---|---|---|
| [P0](p0-spike.md) | 技术验证与工程脚手架 | 7 | — | — | `done` |
| [P1](p1-service-core.md) | 服务核心与项目隔离 | 8 | P0 | — | `done` |
| [P2](p2-workers.md) | AI 工人与调度 | 17 | P1 | — | `done` |
| [P3](p3-channels.md) | 频道与消息 | 15 | P2 | — | `done` |
| [P4](p4-budget.md) | 预算、定时与工人管理 | 11 | P2 | P5 | `done` |
| [P5](p5-board-wiki.md) | 看板与百科 | 10 | P1 | P4 | `done` |
| [P6](p6-api-mcp.md) | 对外 API 与 MCP | 9 | P3 | — | `done` |
| [P7](p7-hardening.md) | 加固与便携交付 | 8 | P4/P5/P6 | — | `done` |
| [P8](p8-chat-control.md) | Chat 集成与服务控制 | 3 | P7 | — | `done` |
| [P9](p9-human-account.md) | 人工账号（human） | 2 | P8 | — | `done` |
| [P10](p10-templates-hr.md) | 工人模板与 HR 实践 | 2 | P9 | — | `done` |
| [P11](p11-ui-modern.md) | 现代化工作台 UI（零构建） | 1.5 | P10 | — | `done` |
| [P12](p12-self-hosting.md) | 自举：iflow 驱动 iflow 开发 | 1 | P11 | — | `done` |
| [P13](p13-worker-runtime-fixes.md) | 工人运行时修复（会话可见性/权限/心跳） | 1 | P12 | — | `done` |
| [P14](p14-collab-skills-ui.md) | AI 协作技能与频道 UI（第一版） | 3 | P13 | — | `done` |
| [P15](p15-ui-shell.md) | 工作台三栏与频道侧栏 | 3 | P14 | — | `in_progress` |
| — | 合计 | **101.5 人日**（单人约 22 周） | | | |

> **索引缺口（2026-12-08）**：P16（工人管理 / Dashboard / 百科树）与 P17（频道表达级 roleplay、@ 边界）尚未在本索引登记；相关工作卡在 iflow 主看板。验收/交接协议文档 [`acceptance-handoff.md`](../acceptance-handoff.md) 与 [`card-template.md`](../card-template.md) 先独立存在，待补 P16/P17 阶段文件后再并入本索引；本批不补全阶段文件（见 acceptance-handoff §7）。

依赖：`P0 → P1 → P2 → P3 → {P4, P5} → P6 → P7`；P4 与 P5 可并行；P6 在 P3 接口稳定后即可动工。

> 2026-12-05：P0、P1、P2 **done**；下一步 P3（频道与消息）。P2 偏差见其完成记录（工具 schema 级可见性、租约心跳、验收 5/8 为单测覆盖）。
> 2026-12-05（二）：调度设计并入——P2 建调度闭环（+3 人日）、P4 加时间窗/定时/谷时（+5 人日），见 overall §3.7 与 D11–D13。
> 2026-12-05（三）：P4 **done**——账本（sessionId+seq 幂等、微-分取整）、预算硬中止经指令通道、账户+脱敏、定时/窗口/谷时、后台工人管理与调度可视化；证据见 `docs/adr/ADR-3-P4预算定时与工人管理.md`、`docs/adr/evidence-t4.8.json`、`docs/adr/evidence-billing.json`。
> 2026-12-05（四）：P5 **done**——看板（稀疏 order、卡片 rev CAS、依赖环检测、活动流水、归档只读）、百科（版本只增不改、回滚生成新 rev、FTS5 trigram + 2 字 LIKE、1k 页 P95 < 300ms）、8 个下划线工具、SPA 拆壳后新增看板/百科两页；证据见 `docs/adr/ADR-4-P5看板与百科.md` 与 `packages/{service,plugin,shared}/test/*`（P5 专项 8 个测试文件）。
> 2026-12-05（五）：P6 **done**——对外 API（`/v1/ext/*` 19 条最小投影、token 哈希/前缀/scope/吊销、按 token 令牌桶 429、写与鉴权失败审计）、OpenAPI 由路由注册表生成并双向契约测试、MCP stdio 薄适配（stdout 仅 JSON-RPC）、诊断包统一 redact；证据见 `docs/adr/ADR-5-P6对外API与MCP.md`、`packages/service/test/{ext-api,openapi,mcp,diagnostics}.test.ts`、`packages/service/examples/`。
> 2026-12-05（六）：P7 **done**——备份/恢复（VACUUM INTO + 恢复演练）、v7/v10/v13 升级与失败回滚、混沌矩阵 6 项 61 检查、性能六项达标、便携包 + install/uninstall（干净 DSH_HOME、空格路径、幂等、卸载保留数据）、安全清单 22 pass/3 POSIX unverified/0 fail（zod 与 vitest 升级修 1 high + 2 critical）、1h 长稳（**未跑满 72h**，已写明原因）、用户/迁移/排障/5 分钟上手文档。执行记录：`doc/p7/README.md`，证据：`doc/p7/evidence/`。
> 2026-12-05（七）：P8 **done**——侧栏真入口（宿主 `GET /iflow/open` 302 + 可选 webServer 注入）、`/iflow status|start|restart|stop|init`、`.stopped` 用户停止标记（重启宿主不拉起）、服务自重启动（202 → 优雅退出 → supervisor 同端口拉起，实测 1.36s）、**每次就绪重建 client/runner**（修旧 token 401）。决策与真机记录：`docs/adr/ADR-8-Chat集成与服务控制.md`；复跑：`node scripts/p8-smoke.mjs`。**T8.7 三个用户文档待另一会话提交后并入（ADR-8 附录 A）**。
> 2026-12-05（八）：P9 **done**——人工账号独立于工人凭据（`human` + `channel_human_member`，schema v15）；人工可入频道、发 `kind=human` 消息、被 @；chat 侧新增 `human_whoami/list/channels/post`（仅非工人会话）；频道页显示人工成员与「以 X 发言」。真机验证：`general` 首条消息由人工 `83584` 发出并扇出给 `dev`。**新增工具需重启 DSH 宿主后才可见**。详见 [p9-human-account.md](p9-human-account.md)。
> 2026-12-05（九）：P10 **done**——模板带 `kind`（schema v16）与 `defaultBudget`（建人同事务落预算）；新增 `template_get` / `template_from_worker` / `worker_budget_set` / `channel_add_member`；`scripts/seed-team.mjs` 铺 dev/reviewer/ui/hr 四模板 + HR 工人；真机 @hr 用 reviewer 模板招出 `reviewer`。顺带修 `defaultLogRef` 丢点号导致 `.iflow/workspaces` 日志 404。**HR 全自动入职+预算需重启宿主后复验**。详见 [p10-templates-hr.md](p10-templates-hr.md)。
> 2026-12-05（十）：P11 **done**——工作台重做为侧栏 + 顶栏外壳，设计 token、跟随系统的明暗主题、响应式断点、消息头像/气泡、看板/百科/后台视觉统一；仍为零构建单 HTML、零外部资源。`npm run check` 417 passed；`/ui` 真机 200、117KB。像素级走查待人工。详见 [p11-ui-modern.md](p11-ui-modern.md)。
> 2026-12-05（十一）：P12 **done**——自举链路跑通：人工在 `general` @dev 派「三态主题切换」，dev 约 290s 内改 6 文件（+292/−12，新增 `theme.ts`）、自跑 check 422 passed、在频道汇报；人复核后提交 `5236e07`，重启后 `/ui` 含 `theme-switch`/`data-theme`/双来源深色 token、0 外链。边界：工人直接改主工作区、无强制禁止 commit。详见 [p12-self-hosting.md](p12-self-hosting.md)。
> 2026-12-05（十二）：P13 **done**——修三个实际使用问题：①工人会话带 `origin=subagent`，DSH chat 不再显示为「未分组」；②工人权限预设默认 `danger-full-access`（可配 `workspace-write`），无人值守不再弹审批；③租约心跳与 claim 轮询解耦，修「长 turn 心跳被停 → 租约到期 → 同一消息重派 → dev 回两条」（证据：`attempts=2`、两个 lease、`heartbeat_at==acquired_at`）。`npm run check` 424 passed。详见 [p13-worker-runtime-fixes.md](p13-worker-runtime-fixes.md)。
> 2026-12-05（十三）：P14 **in_progress（第一版已交付）**——新增 `iflow-collab` / `iflow-board` / `iflow-wiki` 三个技能（`scripts/install-skills.mjs` 同步到用户级）；模板扩到 7 个（+pm/researcher/qa）；补 `board_update_card`；频道页重做为 Slack/Teams 风格（按天分隔、同人合并、悬浮引用/复制、composer、回到底部、成员栏）。真机 @pm 40 秒建出主看板 4 列 + 3 卡（含 deps）+ wiki「iflow 协作约定」r1 并汇报。`npm run check` 426 passed。UI 长期项见 [p14-collab-skills-ui.md](p14-collab-skills-ui.md) §7。
> 2026-12-06（十四）：P14 **done / P15-1 交付**——P14 第一版收口，长期 UI 拆到 P15。人工拍板 Q1 私信后置、Q2 不并 tab、Q3 先本地未读；dev 工人实现三栏 shell + 常驻频道侧栏 + 单一滚动/composer，reviewer 两轮评审抓出 skip-link hash 误跳 P0；`npm run check` 431 passed / 1 skipped，CDP 1280/1024/390 三档无文档滚动、composer 可见。P15 整体仍 `in_progress`（阶段 2 未开）。详见 [p15-ui-shell.md](p15-ui-shell.md)。

## 状态约定

- `pending`：未开工。
- `in_progress`：有任务在跑；同一时刻只应有一个「主阶段」处于此状态（并行的 P4/P5 例外）。
- `blocked`：卡在外部条件，必须在阶段文件「完成记录」里写明阻塞项与解除条件。
- `done`：验收标准逐条通过，且完成记录已填。

## 变更控制

1. 需求变更先改 `doc/requirement.md` 版本号，再评估影响面（数据模型 / API / 阶段）。
2. 契约变更只改 `overall.md`，然后同步各阶段文件「本阶段 delta」。
3. 估算偏差 >20% 时回改阶段文件的人日，并在本索引更新合计。
4. 新增阶段（如补丁阶段）插入本索引并编号，不塞进已有阶段文件。

## 执行节奏

- 每周一从当前阶段文件取任务，周五更新完成度与实际工时。
- 每阶段末：对着「验收标准」逐条 Demo + 回顾（保留/改进/停止）+ 更新 `overall.md` 里程碑状态。
