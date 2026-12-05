---
phase: P2
name: AI 工人与调度
person_days: 17
depends_on: [P1]
status: done
updated: 2026-12-05
---

# P2 · AI 工人与调度

## 1. 目标与非目标

**目标**：工人从「一条记录」变成「能干活、能停、能查、能交接」的实体；**项目级**并发受控，崩溃可恢复。并把调度闭环建起来：触发 → 队列/租约 → 唤醒 → 结算。
**非目标**：不做预算结算与时间窗（P4）；不做频道投递（P3）；不做工具集的图形化编辑器。

## 2. 前置

P1 的项目隔离、事件流、插件生命周期可用；ADR-1 已确认会话创建/steer/冷恢复路径。

## 3. 交付物

- 工人域：CRUD、身份（persona/头像）、预设、模型与参数、工具集策略（skill / MCP / bash 各自启停 + allow/deny）、agent 权限位、账户绑定、状态机（5 态 `idle/running/waiting/attention/paused` + 原因字段；见 overall D14）。
- 会话管理：创建/复用会话（独立 cwd、preset、模型）；启动 turn；steer；interrupt；dispose；冷恢复。
- 调度器：`work_request` 队列 + 项目级名额租约（`maxConcurrentWorkers`，默认 4）、FIFO + 优先级、合并窗（默认 2s / 20 条）、TTL 回收、重试与 dead letter；claim/settle 闭环，UI 展示排队与租约。
- 会话日志页：按工人查看 turn/step/工具调用/耗时；导出。
- 重启：软重启（结束当前 turn 后重建会话）与硬重启（立即中断 + 冷恢复）。
- 交接工具：`handoff.create` / `handoff.list`，固定字段校验（缺字段拒绝）。
- 工人模板：`worker_template` 表 + 模板 CRUD 工具（供 HR 使用）；模板含 `listen_policy`（监听级别策略），供 P3 使用。
- 工具集：`worker.*`（创建/更新/启停/重启/查询）、`handoff.*`、`template.*`。

## 4. 任务

- [x] T2.0 地基补强（**先于任何 worker 代码，必须带单测**）：`withTransaction`（`BEGIN IMMEDIATE`）、控制面 v3 `project.timezone`、`startService` 内 tick 宿主与关闭顺序（停 tick → 在途 claim 返回 503 → 关库）、`/dispatch/*` 独立限流、`host.ts` 增加 `agents` 结构性类型（`inject` 追加 `agents`）。
- [x] T2.1 领域模型 + 5 态状态机（`idle/running/waiting/attention/paused` + `wait_reason` / `attention_reason`）+ 非法迁移拒绝 + `status_version` CAS（丢弃乱序上报）；单测覆盖全部边。
- [x] T2.2 会话管理器（宿主侧）：create/attach/steer/interrupt/dispose；错误与超时；状态同步到服务。
- [x] T2.3 调度决策（服务）：`work_request` 入库/去重/排序/合并窗、闸门骨架、名额租约、TTL 回收、孤儿租约对账（启动扫描）、`claim`/`settle` 端点；基础设施见 T2.0。
- [x] T2.4 工具集与权限：工具可见性按工人策略裁剪；agent 权限位在工具层校验（能否创建工人、能否中断他人等）。**承接 P1 验收 2 的工具路径交叉访问测试**（项目 A 的工人工具不得读写项目 B）。
- [x] T2.5 会话日志：服务侧索引 `session_id → 日志路径/摘要`；SPA 分页/筛选/导出。
- [x] T2.6 重启流程：软/硬两条路径 + 幂等（重复点击不产生双会话）。
- [x] T2.7 交接记录：schema + 校验 + 在频道/工人页可见。
- [x] T2.8 模板库：CRUD + 从模板创建工人（HR 场景），模板携带监听级别策略。
- [x] T2.9 端到端：建 3 工人并发跑 → 第 4 个排队 → 中断 → 重启 → 冷恢复，日志完整。
- [x] T2.10 承接 P0 遗留（ADR-1 §7）：`setup` 里挂 `agentPresets.mount` + 工具集/系统提示词；验证「resume 后重挂 preset」「长会话/压缩后 usage 仍完整」。
- [x] T2.11 执行闭环（插件）：`claim`（长轮询，无活挂起 ≤25s；429 按退避处理）→ `agents.resume`（如需）→ `followup`（合并载荷）→ turn 结束 `settle`；失败分类（可重试 / 不可重试）与退避。
- [x] T2.12 触发入口：`POST /work` 统一入口（channel / board / schedule / api / manual 先留空实现），手动「运行一次」走同一路径。
- [x] T2.13 `worker.wait` 工具：登记等待原因（`worker_message / user_decision / external_signal / window`）与超时，turn 结束后生效；信号到达唤醒为新 request（interactive 优先）；超时 → `attention(timeout)`。

## 4.1 推进顺序（批次，非编号顺序）

| 批次 | 任务 | 产出（可验证） | 依赖 |
|---|---|---|---|
| 1 | **T2.0 → T2.1** | 事务助手 + 时区 v3 + tick 生命周期与关闭顺序；shared 状态枚举、状态机纯函数、迁移表 | — |
| 2 | **T2.2 + T2.10** | 插件内 create 带 preset 的工人会话，发一条消息拿到回复，状态 `idle→running→idle` | 批次 1 |
| 3 | **T2.3 + T2.12** | 服务侧队列/租约/claim/settle（用**假 claimer** 测试，不依赖插件）+ `POST /work` | 批次 1 |
| 4 | **T2.11 + T2.13** | 自动唤醒闭环：入队 → claim → `resume`/`followup` → `settle`；`wait` 生效 | 批次 2、3（claim/settle 契约先冻结） |
| 5 | **T2.4 / T2.5 / T2.6 / T2.7 / T2.8** | 工具策略与权限、日志、重启、交接、模板（彼此独立，可并行） | 批次 2 |
| 6 | **T2.9** | 端到端：验收 9 条逐条过 | 全部 |

两条编号陷阱：

- **T2.10 编号在最后，但必须放进批次 2**。`create` 没有 preset 参数，必须在 `setup` 里 `agentPresets.mount`（ADR-1 §7.3）。不先做，批次 2 之后测的都是没有身份/工具的空壳。
- **T2.4–T2.8 不必串行**。它们是独立的策略与 CRUD，串着做会拉长主链路验证时间。

**批次 4 结束必须做一次「无人干预自动唤醒」的 demo**——这是 P2 的核心风险（调度闭环 + 冷恢复），不能留到 T2.9 才第一次跑。

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `worker`、`worker_budget`（仅字段与初始值）、`worker_template`、`worker_session`、`handoff`、**`work_request`、`dispatch_lease`** |
| 端点 | 工人/模板/交接同上；**`POST /work`、`POST /dispatch/claim`、`POST /dispatch/{leaseId}/settle`、`GET /dispatch/queue`** |
| 工具 | `worker.create/update/start/stop/restart/list`；`handoff.create/list`；`template.*` |
| 契约 | 工人状态机迁移表；`listen_policy` 结构（P3 消费）；交接固定字段；**`work_request.id` 幂等、租约 TTL、合并窗参数、claim 长轮询 ≤25s、`/dispatch/*` 独立配额、项目时区默认 `Asia/Shanghai`、5 态 + 原因字段 + `status_version` CAS、waiting 释放租约** |

## 6. 验收

1. 项目级并发上限生效：第 N+1 个工人处于 `queued`，名额释放后自动启动；
2. 硬重启后 ≤10s 恢复可对话，且不出现双会话、不丢历史；
3. 交接记录缺字段被拒（有明确错误码）；列出 `handoff.list` 可按工人/时间筛选；
4. 会话日志页能定位到「某次工具调用的入参与结果」；
5. 插件进程被杀：租约 TTL 到期后请求回到 `queued`，宿主重启后自动重跑且不重复；
6. 同一 `dedupe_key` 触发 10 次只产生 1 个 request、1 次执行；
7. 等待不占名额：4 个工人互相等待时租约数为 0，不会互相卡死；信号到达后按 interactive 重新排队恢复；
8. `waiting` 超时或 `running` 长时间无事件 → `attention(timeout)`，且不自动重试成死循环；
9. 乱序上报（settle 晚于新状态）被 `status_version` 丢弃，状态不回退。

## 7. 风险

- 会话与工人状态漂移 → 启动对账 + 心跳；
- 工具集策略过细导致配置复杂 → 提供「模板 + 三档预设（只读/标准/全权）」；
- **RC 期内核 API 变动** → 所有 DSH 调用集中在 `packages/plugin/src/session/*`，其他模块只依赖自有接口。
- **preset/工具挂载未验证**（ADR-1 §7.3）：`create` 无 preset 参数，必须在 `setup` 里 `agentPresets.mount`；resume 后是否需重挂，T2.2/T2.10 用实测结论回填 ADR。
- 租约泄漏 / 双跑 → TTL + 心跳 + 幂等键；重复派工由插件按 `work_request.id` 去重。

## 8. 上下文边界

- **必读**：`overall.md` §3.7（调度与唤醒）、§4（D1/D7/D11–D13）、§5（worker 与调度表）、§6；本文件；ADR-1 中 V3/V4 结论。
- **必用代码**：`packages/plugin/src/session`、`packages/service/src/domain/worker`、`packages/shared`。
- **不要读**：P3–P7 阶段文件；频道/看板/百科代码（尚不存在）。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 批次 1–6 全部完成，约 6.5 小时墙钟（AI 辅助）；原估算 17 人日面向人工评审与 UI 打磨 |
| 偏差 | ① tick 宿主已进 `startService` 并覆盖关闭顺序，T2.3 起默认 tick 真正跑调度回收（不再是空任务）；② 批次 2 额外落数据面 v3（`worker` / `worker_session`）与工人 CRUD/状态上报 HTTP，否则「状态同步到服务」无处落地；③ 批次 3 又落数据面 v4（`work_request` / `dispatch_lease`）；claim/settle 形状在 `packages/shared/src/dispatch.ts` 冻结，服务测试先按契约断言再实现；④ 关闭顺序额外修了 NDJSON 长连接会拖死 `close()` 的 P1 遗留问题（closing 时主动结束流 + 周期关空闲 keep-alive）；⑤ 批次 4 的「turn 错误」不能只靠 `whenIdle`——实测 `turn/end.reason.kind='error'` 时 `whenIdle` 仍 resolve，已在会话管理器订阅 `turn/end` 并抛 `SessionTurnError`，否则会把失败的 turn 当 done 结算；⑥ 批次 5 又落数据面 v5（`worker_template` / `handoff`）；T2.4 的「工具可见性」目前是**执行层裁剪**（`tools.allow/deny` + 权限位），DSH schema 级可见性仍由 preset 决定（P2 已知边界）；T2.5 的 SPA 是基础版（工人 → 会话 → turn/工具入参/结果 + NDJSON 导出），未做独立日志页与高级筛选；T2.6 重启是宿主侧（tool/session manager），无服务端 restart 端点。 |
| 遗留 | ① T2.10 的真机验证覆盖 create/attach + preset 重挂 + resume 后 usage（ADR-1 §8），**长会话/压缩后统计完整性仍未验证**，按 ADR-1 §7.4 留 P4 T4.1；② 租约默认 TTL 5 分钟且**尚无心跳端点**，长 turn 可能被 TTL 回收（P4 补心跳）；③ T2.4 的 schema 级工具可见性、模板 `kind` 字段、日志页高级筛选留 P3/P7；④ 验收 5（插件进程被杀）与 8（waiting 超时）为单测/集成覆盖，**未做真机故障注入**，留 P7 混沌阶段；⑤ P2 真机 demos 都在临时目录完成，脚本未入库（按约定不新增 spike 代码）。 |
| 验收 | ① 并发：真机 3 长任务同时租约，第 4 个 queued，释放后自动执行（ADR-1 §10）；② 硬重启：HR 工具 `worker_restart(hard)` 后 sessionId 不变，随后冷恢复续聊；③ 交接缺字段 400；④ 日志摘要定位 `worker_interrupt`/`worker_restart` 入参与结果；⑤ TTL/晚到 settle 由 `dispatch.test.ts` 覆盖；⑥ 同 dedupe_key 10 次只 1 请求；⑦ waiting 时 `activeLeaseCount=0`，信号唤醒恢复；⑧ 超时 attention(timeout) 单测；⑨ stale status_version 丢弃。`npm run check` 164 测试通过（P2 收尾时）。 |
| 决策变更 | ① 契约未改：`project.timezone`、`/dispatch/*` 独立配额、claim 长轮询 ≤25s 已在 overall.md §3.3/§5，T2.0 按契约实现；② 新增实现约定：同状态上报视为幂等刷新（不涨 `status_version`），避免插件重复上报造成版本抖动；③ `withTransaction` 只接受同步回调（跨 `await` 持事务会让 BEGIN IMMEDIATE 失效），嵌套用 SAVEPOINT；④ 工人 preset 只在 `setup` 里 mount，create/resume 共用同一 setup（ADR-1 §8）；⑤ 工人工具端点选择 `/v1/projects/{slug}/workers/...`，与 overall §3.5 `{slug}` 路径一致，未新增契约；⑥ 批次 3 冻结 claim/settle 形状：claim 200 `{lease,requests}`、无活 204；settle 200 `{accepted,reason,lease,requests}`，晚到/过期 settle 不复活请求；⑦ 合并窗按「首个待派 batch 请求」对齐（窗内后到请求加入同一批），默认 2s / 20 条；⑧ 默认闸门可注入（`DispatchGate[]`），预算/时间窗先恒放行；⑨ 插件执行闭环按项目发现工人、每 idle 工人一条长轮询；`registerWait` 只能 turn 内调用，turn 结束后统一上报 waiting 并释放租约；新 request 到达时服务把 waiting→idle（CAS）再派工；⑩ DSH 0.2.1-rc.2 要求 provider+model 成对，runner 默认 `deepseek-account/deepseek-flash`（可配），否则会静默产生 error turn（已由 ADR-1 §9 真机 demos 验证）；⑪ 批次 5：`listen_policy = {level(full/mention/silent), keywords?, channels?}`（P3 消费）；工具策略 `tools.allow/deny` + `tools.permissions`，HR 默认可创建/中断他人/管模板，普通工人只能管自己交接；交接记录所有固定字段（数组可空）必填；日志引用必须落在 `$DSH_HOME/sessions` 下，服务只索引/折叠不解析 DSL。 |
