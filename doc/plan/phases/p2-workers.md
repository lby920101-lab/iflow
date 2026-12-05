---
phase: P2
name: AI 工人
person_days: 13
depends_on: [P1]
status: pending
updated: 2026-12-05
---

# P2 · AI 工人

## 1. 目标与非目标

**目标**：工人从「一条记录」变成「能干活、能停、能查、能交接」的实体；**项目级**并发受控，崩溃可恢复。
**非目标**：不做预算结算（P4）；不做频道投递（P3）；不做工具集的图形化编辑器。

## 2. 前置

P1 的项目隔离、事件流、插件生命周期可用；ADR-1 已确认会话创建/steer/冷恢复路径。

## 3. 交付物

- 工人域：CRUD、身份（persona/头像）、预设、模型与参数、工具集策略（skill / MCP / bash 各自启停 + allow/deny）、agent 权限位、账户绑定、状态机（`queued/idle/running/paused/failed/budget_exhausted`）。
- 会话管理：创建/复用会话（独立 cwd、preset、模型）；启动 turn；steer；interrupt；dispose；冷恢复。
- 并发调度器：**项目级** `maxConcurrentWorkers`（默认 4），FIFO + 优先级；名额租约；超限排队并在 UI 展示队列。
- 会话日志页：按工人查看 turn/step/工具调用/耗时；导出。
- 重启：软重启（结束当前 turn 后重建会话）与硬重启（立即中断 + 冷恢复）。
- 交接工具：`handoff.create` / `handoff.list`，固定字段校验（缺字段拒绝）。
- 工人模板：`worker_template` 表 + 模板 CRUD 工具（供 HR 使用）；模板含 `listen_policy`（监听级别策略），供 P3 使用。
- 工具集：`worker.*`（创建/更新/启停/重启/查询）、`handoff.*`、`template.*`。

## 4. 任务

- [ ] T2.1 领域模型 + 状态机 + 非法迁移拒绝（单测覆盖全部边）。
- [ ] T2.2 会话管理器（宿主侧）：create/attach/steer/interrupt/dispose；错误与超时；状态同步到服务。
- [ ] T2.3 调度器：项目级名额租约、队列、优先级、超时回收、孤儿租约对账（启动扫描）。
- [ ] T2.4 工具集与权限：工具可见性按工人策略裁剪；agent 权限位在工具层校验（能否创建工人、能否中断他人等）。**承接 P1 验收 2 的工具路径交叉访问测试**（项目 A 的工人工具不得读写项目 B）。
- [ ] T2.5 会话日志：服务侧索引 `session_id → 日志路径/摘要`；SPA 分页/筛选/导出。
- [ ] T2.6 重启流程：软/硬两条路径 + 幂等（重复点击不产生双会话）。
- [ ] T2.7 交接记录：schema + 校验 + 在频道/工人页可见。
- [ ] T2.8 模板库：CRUD + 从模板创建工人（HR 场景），模板携带监听级别策略。
- [ ] T2.9 端到端：建 3 工人并发跑 → 第 4 个排队 → 中断 → 重启 → 冷恢复，日志完整。
- [ ] T2.10 承接 P0 遗留（ADR-1 §7）：`setup` 里挂 `agentPresets.mount` + 工具集/系统提示词；验证「resume 后重挂 preset」「长会话/压缩后 usage 仍完整」。

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `worker`、`worker_budget`（仅字段与初始值）、`worker_template`、`worker_session`、`handoff` |
| 端点 | `/v1/projects/{pid}/workers`（CRUD/启停/重启）；`.../workers/{id}/sessions`；`.../sessions/{sid}/logs`；`.../templates`；`.../handoffs` |
| 工具 | `worker.create/update/start/stop/restart/list`；`handoff.create/list`；`template.*` |
| 契约 | 工人状态机迁移表；`listen_policy` 结构（P3 消费）；交接固定字段 |

## 6. 验收

1. 项目级并发上限生效：第 N+1 个工人处于 `queued`，名额释放后自动启动；
2. 硬重启后 ≤10s 恢复可对话，且不出现双会话、不丢历史；
3. 交接记录缺字段被拒（有明确错误码）；列出 `handoff.list` 可按工人/时间筛选；
4. 会话日志页能定位到「某次工具调用的入参与结果」。

## 7. 风险

- 会话与工人状态漂移 → 启动对账 + 心跳；
- 工具集策略过细导致配置复杂 → 提供「模板 + 三档预设（只读/标准/全权）」；
- **RC 期内核 API 变动** → 所有 DSH 调用集中在 `packages/plugin/src/session/*`，其他模块只依赖自有接口。
- **preset/工具挂载未验证**（ADR-1 §7.3）：`create` 无 preset 参数，必须在 `setup` 里 `agentPresets.mount`；resume 后是否需重挂，T2.2/T2.10 用实测结论回填 ADR。

## 8. 上下文边界

- **必读**：`overall.md` §4（D1/D7）、§5（worker 系列）、§6；本文件；ADR-1 中 V3/V4 结论。
- **必用代码**：`packages/plugin/src/session`、`packages/service/src/domain/worker`、`packages/shared`。
- **不要读**：P3–P7 阶段文件；频道/看板/百科代码（尚不存在）。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | — |
| 偏差 | — |
| 遗留 | — |
| 决策变更 | — |
