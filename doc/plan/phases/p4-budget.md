---
phase: P4
name: 预算、定时与工人管理
person_days: 11
depends_on: [P2]
status: done
updated: 2026-12-05
---

# P4 · 预算、定时与工人管理

> 可与 P5 并行。

## 1. 目标与非目标

**目标**：看清每个工人花了多少钱，能在后台中止/重启/调额；账户只做身份区分，不引入登录与轮换；并让「什么时候干活」可控——时间窗、定时触发、谷时计价。
**非目标**：不做审批流；不做多供应商计价；不做账单对账系统（只做抽样一致性）；不做分布式定时与多机时钟同步（单机单实例）。

## 2. 前置

P2 的工人状态机、会话日志、重启接口可用；P3 的中断接口可复用。

## 3. 交付物

- 账本：`usage_record` 幂等写入（**`session + event_seq`**，`turn/step/attempt` 作属性；`turn+step` 在 LLM 重试时会重复，见 ADR-1 §4），按 DeepSeek 单价表折算 `cost_cents`；按工人/项目/日聚合；调账入口（带审计）。
- 预算：总额 / 单任务 / 周期；软阈值（默认 80%，只提示）；硬阈值（100%，自动中止当前 turn + 状态 `attention`，原因 `budget_exhausted`）。
- 计价：`model_price` 三列（input / output / cache-read 命中价）；`usage.totalTokens` 含 cache，不能当 input+output 用；取消的 turn 无 usage，按「有 usage 才记账」处理（ADR-1 §4）。
- 时间窗：`work_window`（周几 + 时段 + 时区，`enforce=batch|all`）；窗口外 → `deferred`，记录原因与下次开启时间，到点由调度 tick 自动放行。
- 定时：`schedule`（once / cron、项目时区、`catchup = skip|once|all`）+ 服务侧 30s tick；错过的触发按策略补跑。
- 谷时计价：`price_window` 倍率叠加 `model_price`，按每条 usage 的发生时刻计价，并在账本记录倍率。
- 调度可视化：队列、租约、`deferred` 原因、下次窗口时间；后台「立即执行一次」放行。
- 后台工人管理页：列表（状态、今日/累计花费、剩余、最近活动）、**中止**、**重启**、调预算（审计）；会话日志入口。
- 账户：`account` 仅名称 + 备注 + 可选密码文件（600/ACL），绑定工人；无登录、无轮换、无使用审计（澄清 Q3）。
- 脱敏：日志、事件、API、异常栈统一过滤。
- 权限：默认 owner（本机用户）可调额/中止/重启；预留 agent 权限位。

## 4. 任务

- [x] T4.1 账本写入与幂等；日终对账（会话侧 vs 账本），差异告警。
- [x] T4.2 计价：`model_price` 表 + 内置默认值 + 配置覆盖；金额四舍五入规则固定并有单测。
- [x] T4.3 阈值判定：发送前预检（软/硬）、turn 后结算；库内条件更新保证并发安全。
- [x] T4.4 超预算：自动中止 → 状态 → 通知 → 后台调额/重启恢复。
- [x] T4.5 后台管理页：工人列表、中止、重启、调额、日志入口；操作二次确认与审计流水。
- [x] T4.6 账户：CRUD + 可选密码文件（600/ACL）+ 绑定；SPA 只展示 `name/note` 与「已设置密码」标记。Windows 走 `icacls /inheritance:r`（P0 V6 已验证），POSIX 600 由 P7 在非 Windows 环境复核。
- [x] T4.7 脱敏层 + 安全用例：grep 全部日志/导出/API 快照，密码明文出现次数为 0。
- [x] T4.8 承接 P0 遗留（ADR-1 §7.4）：诱导一次 `llm/retry`（或注入失败 provider），实测「同一 step 重试 → `(turn,step)` 重复、`sessionId+seq` 唯一」；验证 `usage.totalTokens` 含 cache 的计价分列。
- [x] T4.9 `schedule`：CRUD + cron 求值（项目时区）+ `next_run_at` 维护 + `catchup` 三态 + 启动补算。
- [x] T4.10 `work_window`：闸门实现（batch / all）、`deferred` 状态与下次开启计算、到点自动放行（调度 tick）。
- [x] T4.11 `price_window`：倍率表 + 计价叠加 + 账本记录倍率；默认值按 overall §9-4。
- [x] T4.12 调度可视化：队列 / 租约 / `deferred` 原因 / 下次窗口 + 「立即执行一次」，与中止/重启同页。

## 4.1 推进批次

| 批次 | 任务 | 可验证产出 |
|---|---|---|
| 1 | **T4.8 → T4.1 → T4.2** | 用真实重试验证幂等键；账本落库 + 单价折算（分） |
| 2 | **T4.3 + T4.4** | 软/硬阈值；硬阈值经 P3 指令通道中止 turn → `attention(budget_exhausted)` |
| 3 | **T4.6 + T4.7** | 账户（可留空密码）+ 全链路脱敏 |
| 4 | **T4.5** | 后台页：工人列表/中止/重启/调额 + 审计 |
| 5 | **T4.9 + T4.10 + T4.11** | cron/窗口/谷时倍率；窗口外 `deferred` 与到点放行 |
| 6 | **T4.12** | 队列/租约/`deferred` 可视化 + 「立即执行一次」 |

顺序理由：先证幂等键再建账本，否则账本 schema 会按错误假设定；中止复用 P3 指令通道，不另开路径；可视化放最后，避免 UI 追着接口改。

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `usage_record`、`model_price`、`account`、**`schedule`、`work_window`、`price_window`** |
| 端点 | `/workers/{id}/budget`（查/调）；`/workers/{id}/usage`；`/usage/summary`；`/accounts`；`/admin/workers`；**`/schedules`（CRUD）、`/windows`（CRUD）、`/dispatch/queue`（含 deferred 原因）** |
| 工具 | `budget.get/check`；`account.bind`；**`schedule.create/list/cancel`（工人侧排期）** |
| 契约 | 金额单位 `cost_cents`；阈值判定顺序；`attention(budget_exhausted)` 迁移；**时区一律取 `project.timezone`（跨天窗口边界）、`deferred` 语义、catchup 三态** |

## 6. 验收

1. 抽样 5 个会话人工核对：`usage_record` 折算金额与 DeepSeek 账单口径一致（误差说明写进文档）；
2. 硬阈值触发后工人自动中止、无法自启；**调额后重启**恢复，且期间无重复计费；
3. 后台中止/重启对「运行中」与「排队中」两种状态都正确；
4. 密码留空的账户可正常创建与绑定，不影响工人运行；
5. 日志/导出/API 快照零明文；
6. 窗口外发起的 `batch` 请求保持 `deferred`，窗口开启后自动执行且不重复唤醒；
7. 停服务跨过 cron 触发点：`skip` 不补、`once` 补一次、`all` 按次补齐，行为与配置一致；
8. 谷时倍率生效：同一模型在两个时段各跑一次，账本金额比等于倍率比，且倍率有记录。

## 7. 风险

- 单价表变化 → 配置化 + `effective_from` 版本，旧账不改写；
- 中止与 turn 自然结束竞态 → 状态机幂等，重复操作返回同一结果；
- 账户「可有可无」导致 UI 空洞 → 默认展示身份标签，密码设置作为可选操作。
- 时区/跨天窗口算错 → 固定用项目时区 + 边界单测（23:59→00:00、跨天、周末）；
- 窗口导致「看起来没反应」 → SPA 显式 `deferred` 原因与下次开启时间 + 「立即执行一次」（R11）；
- **闸门接口不够用**：`DispatchGate.passes()` 只返回 boolean，表达不了「为什么没派工、下次何时放行」→ T4.10 需扩展为 `{passes, reason?, nextAt?}` 并回填 `work_request.defer_reason`，否则 R11 无从展示、验收 6 也无法断言。

## 8. 上下文边界

- **必读**：`overall.md` §2.3（Q3/Q4）、§3.7（调度与唤醒）、§4（D4/D5/D12/D13）、§5（budget/usage/schedule）、§7；本文件。
- **必用代码**：`packages/plugin/src/session/usage.ts`（采集器，**尚未接线**，T4.1 先接）、`packages/service/src/domain/dispatch.ts`（`DispatchGate`）、`packages/service/src/domain/commands.ts`（中止复用）、P2 的中止/重启接口。
- **不要读**：P3 的消息实现、P5 的看板/百科代码。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 单个会话连续执行完 6 个批次（每批 `npm run check` 通过）；AI 辅助，未折算人日。 |
| 偏差 | ① 默认谷时窗口按 DeepSeek 2026 官方价表（高峰=周一至五 9:00–12:00、14:00–18:00，其余含周末为低谷、价格为高峰一半）播种 4 条窗口，而非 §9-4 的 00:30–08:30；节假日未建模。② 账本新增内部精确列 `cost_micros`（1e-6 分），对外金额仍是整数分 `cost_cents`——否则低价 step 逐条取整会归零、汇总系统性少算。③ 后台「重启」= 经指令通道 `interrupt` + 状态机回 `idle`；不新增 `dispatch_command.kind`（深度会话重启仍走 `worker_restart` 工具）。④ 调额不自动解除 `attention(budget_exhausted)`，必须再点一次「重启」。⑤ 定时/窗口/账户提供 API + 单测，SPA 只做工人管理与调度页（计划未要求编辑 UI）。 |
| 遗留 | ① 法定节假日谷时未建模（`price_window` 可手工加行覆盖）。② 定时/窗口编辑 UI 留 P5/P6。③ 真实 DeepSeek 账单没有可编程导出，验收 1 用「5 个真实会话 + 官方单价 + 账本纯函数」做公式一致性与取整误差说明（见 ADR-3 §8）。④ 长会话/压缩后的账本完整性依赖启动日终对账（差异只告警不自动改账）。 |
| 决策变更 | 契约无破坏性变更；新增实现列/端点/事件列在 `docs/adr/ADR-3-P4预算定时与工人管理.md` §7，偏差与理由见 §9。 |

