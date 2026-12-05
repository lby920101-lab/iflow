---
phase: P4
name: 预算与工人管理
person_days: 6
depends_on: [P2]
status: pending
updated: 2026-12-05
---

# P4 · 预算与工人管理

> 可与 P5 并行。

## 1. 目标与非目标

**目标**：看清每个工人花了多少钱，能在后台中止/重启/调额；账户只做身份区分，不引入登录与轮换。
**非目标**：不做审批流；不做多供应商计价；不做账单对账系统（只做抽样一致性）。

## 2. 前置

P2 的工人状态机、会话日志、重启接口可用；P3 的中断接口可复用。

## 3. 交付物

- 账本：`usage_record` 幂等写入（**`session + event_seq`**，`turn/step/attempt` 作属性；`turn+step` 在 LLM 重试时会重复，见 ADR-1 §4），按 DeepSeek 单价表折算 `cost_cents`；按工人/项目/日聚合；调账入口（带审计）。
- 预算：总额 / 单任务 / 周期；软阈值（默认 80%，只提示）；硬阈值（100%，自动中止当前 turn + 状态 `budget_exhausted`）。
- 计价：`model_price` 三列（input / output / cache-read 命中价）；`usage.totalTokens` 含 cache，不能当 input+output 用；取消的 turn 无 usage，按「有 usage 才记账」处理（ADR-1 §4）。
- 后台工人管理页：列表（状态、今日/累计花费、剩余、最近活动）、**中止**、**重启**、调预算（审计）；会话日志入口。
- 账户：`account` 仅名称 + 备注 + 可选密码文件（600/ACL），绑定工人；无登录、无轮换、无使用审计（澄清 Q3）。
- 脱敏：日志、事件、API、异常栈统一过滤。
- 权限：默认 owner（本机用户）可调额/中止/重启；预留 agent 权限位。

## 4. 任务

- [ ] T4.1 账本写入与幂等；日终对账（会话侧 vs 账本），差异告警。
- [ ] T4.2 计价：`model_price` 表 + 内置默认值 + 配置覆盖；金额四舍五入规则固定并有单测。
- [ ] T4.3 阈值判定：发送前预检（软/硬）、turn 后结算；库内条件更新保证并发安全。
- [ ] T4.4 超预算：自动中止 → 状态 → 通知 → 后台调额/重启恢复。
- [ ] T4.5 后台管理页：工人列表、中止、重启、调额、日志入口；操作二次确认与审计流水。
- [ ] T4.6 账户：CRUD + 可选密码文件（600/ACL）+ 绑定；SPA 只展示 `name/note` 与「已设置密码」标记。Windows 走 `icacls /inheritance:r`（P0 V6 已验证），POSIX 600 由 P7 在非 Windows 环境复核。
- [ ] T4.7 脱敏层 + 安全用例：grep 全部日志/导出/API 快照，密码明文出现次数为 0。
- [ ] T4.8 承接 P0 遗留（ADR-1 §7.4）：诱导一次 `llm/retry`（或注入失败 provider），实测「同一 step 重试 → `(turn,step)` 重复、`sessionId+seq` 唯一」；验证 `usage.totalTokens` 含 cache 的计价分列。

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `usage_record`、`model_price`、`account` |
| 端点 | `/workers/{id}/budget`（查/调）；`/workers/{id}/usage`；`/usage/summary`；`/accounts`（CRUD/绑定）；`/admin/workers`（列表/中止/重启） |
| 工具 | `budget.get/check`；`account.bind`（工人侧只读身份） |
| 契约 | 金额单位 `cost_cents`；阈值判定顺序；`budget_exhausted` 状态迁移 |

## 6. 验收

1. 抽样 5 个会话人工核对：`usage_record` 折算金额与 DeepSeek 账单口径一致（误差说明写进文档）；
2. 硬阈值触发后工人自动中止，无法自启；后台「重启」后恢复，且期间无重复计费；
3. 后台中止/重启对「运行中」与「排队中」两种状态都正确；
4. 密码留空的账户可正常创建与绑定，不影响工人运行；
5. 日志/导出/API 快照零明文。

## 7. 风险

- 单价表变化 → 配置化 + `effective_from` 版本，旧账不改写；
- 中止与 turn 自然结束竞态 → 状态机幂等，重复操作返回同一结果；
- 账户「可有可无」导致 UI 空洞 → 默认展示身份标签，密码设置作为可选操作。

## 8. 上下文边界

- **必读**：`overall.md` §2.3（Q3/Q4）、§4（D4/D5）、§5（budget/usage）、§7；本文件。
- **必用代码**：`packages/plugin/src/bridge/usage`、`packages/service/src/domain/{budget,usage,account}`、P2 的中止/重启接口。
- **不要读**：P3 的消息实现、P5 的看板/百科代码。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | — |
| 偏差 | — |
| 遗留 | — |
| 决策变更 | — |
