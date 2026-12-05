# ADR-3：P4 预算、定时与工人管理实现决策

- 日期：2026-12-05
- 状态：**已实现，待评审**
- 基线：`main` @ `5965370`（P3 收尾）
- 契约源：`doc/plan/overall.md` §2.3（Q3/Q4）、§3.7、§4（D4/D5/D12/D13/D15）、§5；`doc/plan/phases/p4-budget.md`
- 结论一句话：**账本以 `sessionId + event_seq` 幂等、以「微-分」精确落库并在聚合时一次取整；预算硬阈值经 P3 指令通道中止并置 `attention(budget_exhausted)`；时间窗/定时/谷时共用一套项目时区纯函数；后台管理页与调度页只读同一份队列/账本视图。**

## 1. 范围

P4 的 6 个批次（T4.8→T4.12）。不改变 overall.md 的决策；本文记录实现取舍、契约补列与偏差。

## 2. 账本与计价（T4.8 / T4.1 / T4.2）

### 2.1 幂等键真机验证（T4.8）

在真实 DSH 宿主里注册一个假 provider（`iflow-spike`），第一次请求在 step 内注入可重试失败
（`finish{kind:'error', code:'SERVER'}`，策略 `normal/maxRetries=1/20ms`），第二次成功；不花真实 token、不碰日用 profile。

证据：`docs/adr/evidence-t4.8.json`（`node spike/t4/run.mjs`，独立 `DSH_HOME`，宿主跑完即 kill）。

| 检查 | 结果 |
|---|---|
| 重试确实发生 | `llmCalls=2`、`llm/retry=1`（retry=1, code=SERVER, delay=20ms）、`llm/retry-started=1`，坐标 `turn=1/step=1` |
| `(turn,step)` 重复 | 同坐标上同时有 `assistant/attempt`（seq 12）与 `assistant/message`（seq 15）；按 `(turn,step)` 建键会冲突 |
| `sessionId+seq` 唯一 | 18/18 事件 seq 唯一；usage 行 1 条，账本 id（hash(sessionId:seq)）去重后 1 个 |
| `totalTokens` 含 cache | input=211、output=2、cacheRead=640、cacheWrite=0、total=853；`total-(input+output)=640` |
| 分列计价必要性 | 同一样本分列 46,360 微-分（¥0.000464）；把 `totalTokens` 当 input+output 会算成 172,200 微-分（放大 3.714×） |

**结论**：账本主键 = `hash(sessionId + ":" + event_seq)`，`turn/step/attempt` 只作属性列。
本次重试的 usage-bearing 消息仍只有 1 条（失败尝试落 `assistant/attempt`，无 usage）；即使未来某版本在重试
成功前也落了带 usage 的 `assistant/message`，seq 键仍然唯一，而 `(turn,step)` 键会直接冲突。因此按 seq 建账。

### 2.2 金额单位与取整（T4.2）

- 公开契约字段仍是整数分 `cost_cents`；另加内部精确列 `cost_micros`（1 微-分 = 1e-6 分）。
- 单条：`base_micros = (input+cacheWrite)×input单价 + cacheRead×cacheRead单价 + output×output单价`（单价单位：分/百万 tokens），
  `cost_micros = half-up(base_micros × 倍率bp / 10000)`，`cost_cents = half-up(cost_micros / 1e6)`；
  聚合：先把 `cost_micros` 相加，再一次 `half-up(/1e6)`。
- `cacheWrite` 按 input 单价计费（DeepSeek 的「缓存未命中」口径）；`totalTokens` 只校验、不参与计价。
- `divRoundHalfUp` 用商余数实现（无浮点误差），支持负数调账（按绝对值取整后补符号，-0 归一为 0）。
- 单价选择：`model_price(model, effective_from)` 取 `effective_from <= usage.at` 的最新一行；旧账保留当时单价快照
  （`input_per_mtok_cents/output_per_mtok_cents/cache_read_per_mtok_cents/price_effective_from`），改价不改写历史。
- 内置默认价（分/百万 tokens，DeepSeek 2026 官方页，**高峰价**）：`deepseek-flash` 200 / 800 / 4（cacheRead），
  `deepseek-v4-pro` 900 / 2700 / 30，旧名 `deepseek-chat`、`deepseek-reasoner` 按 2025-09-06 价保留仅供历史账。
  `deepseek-v4-flash*` 与 `deepseek-flash` 同价（见默认行 note）。

### 2.3 写入路径

- 插件 `attachUsageCollector` 已在 P2 单测；本阶段接入 `WorkerSessionManager`：样本先进内存缓冲，
  由定时器/turn 结束/释放会话时批量 POST `/workers/{id}/usage`；失败保留缓冲重试，服务端幂等，
  超过 5000 条丢最旧并**显式 error 日志**（计费有损必须可见）。
- 服务端 `INSERT OR IGNORE` + `UNIQUE(session_id, event_seq)`；重放返回 `duplicates`。
- 未知模型：仍落库、金额 0、`note='price_missing:<model>'`、响应 `missingPriceModels` + warn 日志；
  后续补价后可用调账修正（不丢样本比静默丢弃安全）。
- 调账：`kind='adjustment'`、金额可负、`reason` 必填、写 `usage/adjusted` 审计事件。
- 日终对账：启动时对每个未归档项目核对「昨天」（项目时区），
  `sessionId+seq` 对齐会话日志里的 usage，差异写 `usage/reconcile_diff`；也可 `POST /usage/reconcile` 手动跑。
  只报告不改账（账本是事实，日志是证据）。压缩/长会话的完整性由对账兜底（ADR-1 §7.4 遗留）。

## 3. 预算与硬中止（T4.3 / T4.4）

- `worker_budget`：`total_cents`、`per_task_cents`、`period(total|day|week|month)`、`warn_ratio_bp`（默认 8000）。
  **口径**：`total_cents` 是「当前周期」上限——`period=total` 即累计总额；其余按项目时区滚动；`spent_*` 始终展示累计。
- 单任务花费 = 最近一次租约 `acquired_at` 之后的 usage 合计（一次 claim 的合并批次算一个任务）。
- 软阈值：周期花费/上限 ≥ `warn_ratio_bp` 时写一条 `budget/warn`；每个预算 epoch 一次
  （`warned_at`，调额后重置）。
- 硬阈值：`spent >= limit` 时：
  1. `systemSetStatus` → `attention(budget_exhausted)`（服务自己推进 `status_version`，插件随后按旧版本的
     idle 上报会被 CAS 丢弃，**不会自己复位**）；
  2. 经 P3 `dispatch_command` 发 `interrupt`（reason `budget_exhausted`）——**没有第二条停 turn 的路径**；
  3. 写 `budget/hard_limit` 事件；重复入账/重复 tick 幂等（已是该 attention 原因则不再发指令）。
- 预算闸门放在工人状态/并发之后：硬阈值期间 claim 被拒并把 `defer_reason` 回填为 `budget_exhausted`；
  调额后需人工「重启」把工人从 attention 放回 idle（防「调额即自动花钱」）。
- `paused` 是人工状态：超预算时只写事件、不改状态。
- 并发安全：预算判定在 `BEGIN IMMEDIATE` 事务外读、状态变更走 CAS；同一工人重复 ingest 不会重复中止。

## 4. 账户与脱敏（T4.6 / T4.7）

- `account(id, project_id, name, note, secret_ref, ...)`；密码可选：
  - 字段缺省 = 不建密码文件；`password: ""` = 0 字节密码文件（V6 已验证可读）；`password: null`（PATCH）= 清除。
  - 正文只写 `<project.root>/files/accounts/<id>.secret`：临时文件 → `chmod 600` / Windows `icacls /inheritance:r /grant:r <user>:F` → rename；
    ACL 失败删除临时文件并报 500（fail closed）。
  - API 只返回 `{id,name,note,hasPassword,createdAt,updatedAt}`；事件/日志只记 id/name/是否有密码。
- 绑定：`POST /accounts/{id}/bind` 或工人 PATCH `accountId`；跨项目账户 404；删除已绑定账户 409。
- 脱敏层：`redactUrl/redactText/redactValue` 覆盖查询参数、JSON 敏感字段、`Bearer`/JWT、`key=value`；
  服务 logger 统一出口过 `redactValue`（敏感 key 直接 `***`）。
- 验收 5 用 `redact-snapshot.test.ts`：真实创建账户（唯一密码串）后收集**服务日志 + 全部 API 响应 + 事件流导出 +
  会话 NDJSON 导出**，断言明文出现 0 次，并验证日志里 `"password":"***"`。
- Q3 边界：无登录、无轮换、无使用审计；权限位预留在 `workerPermissions`（当前 HTTP 一律本机 owner）。

## 5. 定时 / 时间窗 / 谷时（T4.9 / T4.10 / T4.11）

### 5.1 时区与 cron 纯函数（`packages/shared/src/time.ts`）

- `localDateTime`/`zoneOffsetMs`/`zonedWallToInstant`：`Intl` 实现；DST 跳空返回 `undefined`、重复时刻取较早；
- `isInWorkWindow`/`nextWorkWindowOpenAt`：`[start,end)`，`start>end` 跨天且 `weekdays` 指**起始日**，
  `endMin=1440` 表示到午夜，`start===end` 视为空窗；
- `parseCron`/`nextCronOccurrence`：标准 5 段，支持 `*`、列表、`a-b`、`*/n`、`a-b/n`；周 0/7 都是周日；
  **日与周同时受限时取 AND**（可预测；Vixie 标准是 OR，已单测标注）；DST 跳空当天跳过、回拨只触发一次；
- `parseScheduleInstant`：`Z`/`±HH:MM`/本地墙钟（按项目时区）。

### 5.2 时间窗

- `work_window` 多行取并集；窗口外：`enforce=batch` 只拦 batch，`enforce=all` 全拦；存在 any `all` 时按 all 处理。
- 闸门结果从 `boolean` 扩展为 `{passes, reason?, nextAt?, allowPriorities?, allowRequestIds?}`（旧闸门返回 boolean 仍兼容）。
- 窗口外：batch 请求 `status=deferred`，`defer_reason` 存 JSON `{"code":"work_window","nextAt":...}`；
  tick 到点 `deferred → queued` 并只 append 一次 `work/deferred_released`（验收 6）。
- 「立即执行一次」：`admin/dispatch-now` 把 deferred 放回队列并标 `defer_reason={"code":"admin_release"}`，
  窗口闸门对带该标记的请求放行一次（`allowRequestIds`），`markLeased` 时清标记——人工越过窗口但不永久破窗。
- 交互请求：窗口外 `enforce=batch` 时只放行 interactive（`allowRequestIds` 过滤），batch 继续 deferred。

### 5.3 定时

- `schedule(kind, expr, tz, catchup, payload, enabled, next_run_at, last_run_at)`；服务侧 tick 30s（由 1s dispatch tick 驱动）。
- 幂等键 `schedule:<id>:<occurrence ISO>`，crash 在「请求已入队、next_run_at 未推进」之间不会重复派工。
- 启动补算 `startupCatchup`：按 catchup 处理停机期间错过的 occurrence——
  `skip` 不补、`once` 补一条、`all` 按次补齐（上限 100/条，防风暴）；`once` 触发/跳过后自动 `enabled=false`。
- 运行中 tick 对每个已到点 occurrence 各触发一次；worker 不存在 → 事件里记录失败并停止该次推进（可人工修）。
- 数据表字段：整体按 overall §5；实现补列 `enabled`（已有）、`updated_at`（实现需要）。

### 5.4 谷时倍率

- `price_window` 带 `model`（NULL=所有模型）、`weekdays/start_min/end_min/tz/multiplier_bp/enabled`。
- 按每条 usage 的**发生时刻**匹配；多窗口命中取**最大倍率**（对预算更保守）；账本记录 `multiplier_bp` 与 `price_window_id`。
- **默认值偏差**：p4 §9-4 写「默认 00:30–08:30」，但 2026 官方价表的高峰定义为
  「北京时间周一至周五 9:00–12:00、14:00–18:00，其余（含周末）为谷时、价格为高峰一半」。实现按**当期官方口径**
  播种 4 条默认窗口（周一至五 0–9/12–14/18–24 + 周末全天，5000bp），首次访问空表时写入；
  仍可配置覆盖。法定节假日需要日历数据，**未建模**（已知误差来源）。
- 验收 8：同一模型 1M input 在周一 10:00 与 03:00 各一条，账本 200 分 vs 100 分（比 = 2），
  两条分别记录 10000bp / 5000bp 与 `price_window_id`。

## 6. 后台管理与调度可视化（T4.5 / T4.12）

- `GET /admin/workers`：状态/原因、今日与累计花费、剩余、账户名、最近活动、活跃会话、queued/deferred 数、
  `defer_reason` 解码后的原因与下次窗口。
- `POST /admin/workers/{id}/interrupt`：经指令通道发 `interrupt` + 工人置 `paused`（运行中/排队中都正确）；
- `POST /admin/workers/{id}/restart`：运行中只发中断（不动状态，等插件自然收尾，避免旧 turn 未结束就重派工）；
  paused/attention/waiting/idle → `idle`；预算仍超时会被预算闸门继续挡住，必须先调额；
- `POST /admin/workers/{id}/dispatch-now`：放行该工人的 deferred 请求；
- `GET /admin/audit`：`admin/*` 与 `budget/*` 事件（最新在前）；
- SPA：项目页新增「工人管理 / 调度 / 日志」入口；工人管理页 3s 刷新、中止/重启二次确认、调额 prompt、审计列表；
  调度页 2s 刷新队列/租约/deferred 原因/下次窗口 + 「立即执行一次」。
- **没有新增指令 kind**：`restart` 用「interrupt + 状态机」组合实现；深度会话重启仍走工人侧 `worker_restart` 工具，
  避免改 P3 的 `dispatch_command.kind` 契约。

## 7. 契约与实现补列

未改 overall.md 的表/端点语义；以下为实现层新增（additive）：

- **数据表**：`model_price`、`usage_record`、`worker_budget`、`account`、`schedule`、`work_window`、`price_window`（v8–v11）。
  实现列：`usage_record.cost_micros/base_cost_micros/multiplier_bp/price_window_id/kind/note`；`worker_budget.warned_at`；
  `price_window.enabled`；`work_request.defer_reason` 的 JSON 编码（不新增列）。
- **端点**（均在 `/v1/projects/{slug}` 下）：`POST/GET /workers/{id}/usage`、`GET /usage/summary`、`POST /usage/adjust`、
  `POST /usage/reconcile`、`GET /prices`、`GET/PATCH /workers/{id}/budget`、`GET/POST/PATCH/DELETE /accounts`、
  `POST /accounts/{id}/bind`、`GET /admin/workers`、`POST /admin/workers/{id}/{interrupt|restart|dispatch-now}`、
  `GET /admin/audit`、`GET/POST/PATCH/DELETE /schedules`、`GET/POST/PATCH/DELETE /windows`、
  `GET/POST/PATCH/DELETE /price-windows`。
- **事件**：`usage/recorded`、`usage/adjusted`、`usage/reconcile_diff`、`budget/warn`、`budget/hard_limit`、
  `admin/budget_updated`、`admin/worker_interrupted`、`admin/worker_restarted`、`admin/dispatch_released`、
  `window/*`、`price_window/*`、`schedule/*`、`work/deferred`、`work/deferred_released`。
- **defer_reason 编码**：`{"code":"work_window","nextAt":"..."}`；纯文本旧值按 `{code:text}` 读取。

## 8. 验收矩阵

| # | 验收 | 证据 |
|---|---|---|
| 1 | 抽样 5 会话，金额与账单口径一致（误差说明） | `node spike/t4/billing.mjs` PASS，`docs/adr/evidence-billing.json`；5 会话 5 条 usage：¥0.001087 / ×4 ¥0.000209，合计 ¥0.001923（192,268 微-分）；逐条取整 0 分 = 聚合取整 0 分，误差 0；单条 <1 分用微-分记账，聚合 half-up（≤0.5 分/聚合）。单价按 5 个样本发生时刻命中默认谷时（5000bp） |
| 2 | 硬阈值自动中止、无法自启；后台重启恢复且无重复计费 | `budget.test.ts`（中止 + interrupt 指令 + 不重复）、`admin.test.ts`（重启后仍被预算闸门挡住，调额后恢复，账本金额不变） |
| 3 | 中止/重启对运行中与排队中都正确 | `admin.test.ts` 两条：running→paused+命令；idle+queued→paused、claim 204、defer 原因可读；重启后 claim 200 |
| 4 | 空密码账户可创建绑定、不影响工人 | `accounts.test.ts`：0 字节密码文件 + 建工人绑定 + bind API + 正常入队 |
| 5 | 日志/导出/API 快照零明文 | `redact-snapshot.test.ts`：唯一密码串在日志、API、事件导出、会话导出中出现 0 次 |
| 6 | 窗口外 batch 保持 deferred，开启后自动执行且不重复唤醒 | `timing.test.ts`：deferred + nextAt；tick 放行后 `work/deferred_released` 恰好 1 条；再次 claim 成功 |
| 7 | 停服务跨 cron 触发点：skip 不补 / once 补一次 / all 按次补齐 | `timing.test.ts`：停机 200s，重启补算：skip=0、once=1、all=3（三个错过点各一条）、once-kind=1 且自动 disabled |
| 8 | 谷时倍率生效、金额比等于倍率比且倍率有记录 | `timing.test.ts`：200 分 vs 100 分（2×），`multiplierBp` 10000/5000 + `priceWindowId`；多窗口取最大 9000bp |

`node scripts/check.mjs`：typecheck + eslint + vitest 全绿（37 文件 / 291 passed / 1 skipped）。

## 9. 偏差与遗留

1. **默认谷时窗口**按 2026 官方页（高峰 9–12/14–18）而非 p4 §9-4 的 00:30–08:30；理由与配置方式见 §5.4。
2. **微-分内部列**：`usage_record.cost_micros` / 预算聚合用它避免低价 step 被抹成 0；对外金额仍是整数分。
3. **cron 日+周 = AND**（非 Vixie OR），为可预测性；单测有区分性用例。
4. **重启语义**是「中断 + 状态机恢复」，不是会话级 dispose/resume；后者保留在 `worker_restart` 工具（避免新增指令 kind）。
5. **调额不自动解除 attention**：必须「重启」，否则会绕过人工确认直接继续花钱。
6. **节假日**未建模（谷时窗口按周末/工作日）；`price_window` 可手工加行覆盖。
7. 定时/窗口/账户目前 **API 可用，SPA 只做工人管理与调度页**；定时/窗口编辑 UI 留 P5/P6（计划未要求）。
8. 单次 tick/catchup 上限 100 次触发；超出时推进到已处理位置并记录 `due/fired/skipped`，不丢后续触发点。
9. 事件流每次 ingest 一条 `usage/recorded`（不是每条 usage 一条），避免事件流被 token 级噪声淹没；明细在账本表。
10. 对账依赖 DSH 会话日志（`$DSH_HOME/sessions`）；日志缺失/损坏只 warn 跳过，不阻断启动。

## 10. 验证清单

- `node scripts/check.mjs`（typecheck + lint + 37 个测试文件，291 passed / 1 skipped）
- `node spike/t4/run.mjs`（T4.8 PASS，18 事件 / 2 次 llm 调用 / 1 次重试）
- `node spike/t4/billing.mjs`（验收 1 PASS，5 会话）
- 独立 `DSH_HOME`：两个 spike 都复制 profile 四文件 + 凭据到临时目录，`IFLOW_HOME` 也在临时目录；
  `T4.8.8` 断言日用 desktop profile 哈希未变。
