# iflow 总体计划 · dsh 多 Agent 协作扩展

> 依据：[需求描述 v1.0](../requirement.md) + 2026-12-05 需求澄清（8 项，见 §2.3）
> 版本：plan v0.2　编写时间：2026-12-05
> 配套：[阶段计划索引](phases/README.md)（P0–P7 分文件，按阶段读，避免上下文膨胀）

## 1. 目标与设计原则

### 1.1 目标

在单机上提供一套「多 AI 工人协作」的积木：工人、技能/工具、模型与金额预算、项目/账户/频道/百科/看板/API/UI。
**只提供积木，不规定开发流程**——流程由用户用积木自行拼装；项目之间不共享工人、平台与数据。

### 1.2 设计原则

| 原则 | 含义 | 落地约束 |
|---|---|---|
| 插件薄、服务厚 | 插件只保留 UI 入口与消息桥 | 插件内不写业务规则，不做持久化 |
| 积木化 | 提供原语，不内置流程 | 不内置「需求→开发→测试」流水线；HR 的预算/排期逻辑由用户写进 skill |
| 项目硬隔离 | 项目间不互通 | 每项目独立数据库文件 + 独立工作区目录 |
| 单机、个人 | 不做多租户与云 | 本地回环地址、本地 token、无账号体系外的鉴权 |
| 可观测 | 预算、会话、消息可查可审计 | 账本幂等、日志可导出、API 脱敏 |
| 可搬迁 | 换台设备能继续用 | 一个目录 + 安装脚本，不做市场分发 |

### 1.3 现状

- **P0 执行中**（2026-12-05）：pnpm workspace + TS 严格模式 + vitest 脚手架、最小插件、最小服务（`node:http` + `node:sqlite`）与 `scripts/dev.mjs` 装配已落地；V1/V2/V5/V6 真机通过，V3/V4 收尾中。结论见 [ADR-1](../../docs/adr/ADR-1-验证结论.md)。
- DSH 运行环境（本机实测）：Electron 44.7 / Node 24.21 / `node:sqlite` 可用（SQLite 3.53.4）。
- DSH 插件体系：cordis 插件，`@deepseek-ai/*` 包版本 `0.2.1-rc.2`（npm 公开），peer `@deepseek-ai/cordis ~4.0.5`。
- 可复用的内核能力（已确认存在）：
  - `ctx.tools.register(...)`：向模型暴露工具（`defineTool` 只是糖，raw JSON Schema 也能注册）；
  - 会话/`inbox` 消息投递与 `steer`（`ctx.agents.create/resume` + `agent.followup/steer/cancel`；`dsh-experimental-agent-team` 已验证「给运行中的 agent 送消息、冷恢复、共享任务板」）；
  - `ctx.commands.register(...)`：零客户端构建的 GUI 斜杠命令入口（P0 已用）；
  - `ctx.webServer.register(route)`：注册 HTTP 路由；
  - 客户端模块（`dsh.client` + `./client` 导出）：前端槽位/面板入口；
  - `assistant/message` 事件里的 `data.usage`：token 与耗时统计，可作预算账本数据源（幂等键 `sessionId + event.seq`）；
  - `dsh-session-persistence-jsonl`：会话日志落盘，可作工人会话日志。

## 2. 范围

### 2.1 范围内

1. 插件：启动探测 → 拉起服务 → 崩溃退避重启；暴露 UI 入口（打开工作台页面）；强化 agent 消息机制。
2. 服务：频道/看板/百科的数据模型、持久化、索引、归档、对外 API。
3. AI 工人：创建、身份、技能/工具集（skill / MCP / bash 各自执行）、模型与金额预算、agent 权限、结构化交接记录、绑定平台内账户。
4. HR 工人：分析需求、维护工人模板库、自动创建工人（通过 skill + 管理工具实现，系统只提供字段与修改权）。
5. 工作平台：项目制工作区；账户（身份区分，密码明文存工人工作区，文件 600/ACL + 日志/API 脱敏）；频道（建/归档/强制中断、三档监听、条数上限、超限中断并写死警告、历史可查）。
6. 后台工人管理页：会话日志、中止、重启、预算查看与调整。
7. 对外 API（REST + 可选 MCP）与独立 Web 工作台。
8. 调度：自动唤醒、项目级并发与租约、定时触发与时间窗（谷时）、可插拔闸门。

### 2.2 范围外

- 多机/云端部署、分布式调度、跨设备同步；
- 多用户与 RBAC（仅有本地单用户 + 项目内「agent 权限」）；
- 内置开发流程/流水线编排器（由用户 skill 拼装）；
- 自建模型网关、成本结算对账系统（只接 DeepSeek API）；
- 移动端；
- 插件市场/应用商店分发、自动更新服务。

### 2.3 需求澄清结论（2026-12-05 已确认）

需求 v1.0 在「频道」处中断，百科/看板/API/UI 无细则；**确认没有 v1.1**，按 §5 的暂定语义实现。以下 8 项为基线，后续变更需走变更控制：

| # | 问题 | 结论 | 对计划的影响 |
|---|---|---|---|
| Q1 | 是否还有需求 v1.1 | 没有；百科/看板/API/UI 按本计划理解实现 | 语义层按 §5 定稿，不再等待需求补充 |
| Q2 | 频道监听级别由谁决定 | **由工人的 skill 决定**；skill 来自模板（HR 生成或人工编写）。平台只提供 `set_listen_level` 工具 | 取消「管理员审批级别」；新增级别变更审计；模板需带级别策略 |
| Q3 | 账户密码用途 | 仅用于**区分身份**，不登录外部平台；明文可接受；不清求轮换/使用审计 | 账户模型降级为「名称 + 可选备注 + 可选密码文件」；去掉轮换、审计、登录态 |
| Q4 | 预算口径与人工介入入口 | 只接 DeepSeek API，**看金额**；后台工人管理页可**中止/重启** | 账本按模型单价折算金额；超预算 = 自动中止 + 后台一键重启/调额；取消审批流 |
| Q5 | 并发上限按项目还是全局 | **按项目** | `maxConcurrentWorkers` 为项目级配置（默认 4） |
| Q6 | UI 形态 | **允许独立浏览器页面**，插件只放入口 | 服务托管 SPA；不依赖宿主页面槽位；P0 的 UI 风险关闭 |
| Q7 | 是否要 MCP Server | **能有最好** | 列为 P6 交付，允许裁剪；REST 为主，MCP 为薄适配 |
| Q8 | 分发方式 | 能简单移植到别的设备即可，不要求打包/上架 | 做「一个目录 + 安装脚本」的便携包；不做市场与自动更新 |

## 3. 总体架构

### 3.1 组件与数据流

```
┌─────────────────────────────── DSH 宿主进程 ───────────────────────────────┐
│  Web GUI（Electron）        浏览器 ──► 工作台 SPA（服务托管，独立页面）       │
│                                                                            │
│  dsh 内核：agent-loop · session · tools · sandbox · provider               │
│    ├─ 工人会话 ×N（每工人一个 session：独立 cwd / preset / 模型 / 工具集）  │
│    └─ iflow 插件（host）                                                   │
│         ├─ 服务生命周期：探测 → spawn → 健康检查 → 退避重启 → 优雅退出      │
│         ├─ 模型工具：工人管理 / 频道读写 / 看板 / 百科 / 交接 / 预算         │
│         ├─ 消息桥：频道事件 → 目标工人 inbox（三档监听）→ steer            │
│         └─ 预算采集：usage 事件 → 服务账本（幂等）                          │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ 127.0.0.1:随机端口 + 本地 token
                                    │ HTTP(JSON) + NDJSON 事件流
┌───────────────────────────────────▼────────────────────────────────────────┐
│ iflow-service（独立进程：Node 24 + node:sqlite，无第三方原生依赖）          │
│   路由层 / 领域层 / 仓储层 / 调度器 / 账本 / 索引(全文) / 归档 / 对外 API    │
│   + 工作台 SPA（静态资源）                                                  │
│   数据：%USERPROFILE%\.iflow\projects\<slug>\{iflow.db, files\,...}         │
└────────────────────────────────────────────────────────────────────────────┘
```

### 3.2 职责边界

| 能力 | 插件（host） | 服务 | 工作台 SPA | dsh 内核 |
|---|---|---|---|---|
| 工人执行（模型/turn/tool） | 编排（创建会话、steer、中断） | 只存元数据 | — | 提供 agent-loop/session |
| 调度（队列/租约/闸门） | 执行：唤醒、steer、settle 上报 | ✅ 决策：合并、排序、闸门、租约 | 展示排队与窗口 | 提供会话 |
| 频道消息持久化与检索 | 桥接推送 | ✅ | 展示 | — |
| 监听级别 | 提供工具入口 | 校验 + 审计 | 展示 | — |
| 预算计量 | 采集 usage | 记账/限额判定 | 展示/调额 | 产出 usage |
| 账户密码 | 不接触 | 只存引用 | 脱敏展示 | — |
| 服务进程生命周期 | ✅ | — | — | — |
| 项目隔离 | 按项目路由 | ✅ 强制 | 项目切换 | — |

### 3.3 关键集成点（实现锚点）

1. **工具注册**：`import { defineTool } from '@deepseek-ai/dsh-tools'` → `ctx.tools.register(...)`；频道/看板/百科/工人操作都以工具形式给模型，skill 只是「怎么用这些工具」的说明与策略。
2. **消息投递**：复用 session `inbox` + `steer`（参考 `dsh-experimental-agent-team` 的 send/steer/冷恢复），频道在其上做扇出；**不重写消息总线**。
3. **HTTP**：服务自带 `node:http` 监听，不挂在 dsh webServer 上——「重活走服务」且服务独立于 GUI 生命周期；插件只做端口/令牌发现与转发。
4. **前端**：服务托管 SPA，插件只提供入口（命令/菜单/按钮打开 `http://127.0.0.1:<port>/ui`）；浏览器与 Electron 内嵌视图共用同一页面，不再依赖宿主槽位。
5. **usage**：订阅会话 `assistant/message` 事件的 `data.usage`，产生 `usage_record`（幂等键：`sessionId + event.seq`；`turn/step/attempt` 只作属性——同一 step 的 LLM 重试会换 `attemptId` 并可能再产生一条 assistant 消息，`turn+step` 不唯一，见 ADR-1 §4），按 DeepSeek 单价表折算金额。
6. **调度闭环**：服务 `POST /v1/projects/{slug}/dispatch/claim`（带当前可用名额，**长轮询**：无活时挂起 ≤25s，有活立即返回）→ 派工单；插件 `agents.resume` + `followup` → turn 结束 `POST .../dispatch/{leaseId}/settle`。事件流只推 `dispatch.available` 供 UI 提示，**claim 是权威路径**；`/dispatch/*` 走独立配额，不吃全局 1200/min（否则每秒轮询会把 UI 挤成 429）。

### 3.4 进程与生命周期

- 启动：插件读取 `runtime.json`（`{port, token, pid, version}`）→ 健康检查 `GET /v1/health` → 失败则 `spawn(process.execPath, [service.js], { env: { ELECTRON_RUN_AS_NODE: '1' } })`。
- 握手：服务监听 `127.0.0.1:0`，将实际端口与一次性 token 写到 runtime 文件，并向 stdout 打印 `IFLOW_READY {json}`。
- 崩溃：指数退避 1s→30s（±20% 抖动），连续 10 次失败后停止并在 UI 顶部常驻提示 + 一键重启。
- 退出：插件 `ctx.on('dispose')` 发 `POST /v1/shutdown`，超时 5s 后 kill；服务侧 SIGTERM 时先刷盘、再关库。
- 退出顺序：**先停调度 tick（等进行中的 tick 结束）→ 再关项目库/控制库**；顺序反了，tick 会碰已关闭的连接。
- 单实例：`runtime.json` 内的 pid 存活检查 + 文件锁，避免多开。

### 3.5 协议

- REST：`/v1/projects/{slug}/...`，JSON，`Authorization: Bearer <local-token>`。
- 事件：`GET /v1/projects/{slug}/events?since=<seq>` 返回 NDJSON，带心跳与断线补发。
- SPA：`GET /ui`（同一监听端口，静态资源，token 通过同源 Cookie 或首屏注入传递）。
- 版本：响应头 `x-iflow-version`；插件与服务主版本不一致时拒绝启动并提示升级。

### 3.6 数据与隔离

- 控制面 `%USERPROFILE%\.iflow\control.db`：项目注册表、schema 版本、服务配置。
- 数据面 `%USERPROFILE%\.iflow\projects\<slug>\iflow.db`：**一项目一库**（强隔离 + 易备份/删除）。
- 文件面 `...\<slug>\files\`：工人工作区、账户凭据文件（600/ACL）、附件。
- 每库启用 WAL、外键、`busy_timeout`；迁移按 `schema_version` 顺序执行，失败即回滚。
- 写入原子性：统一用 `withTransaction(db, fn)`（`BEGIN IMMEDIATE`）包裹「读-判-写」；`appendEvent` 不自带提交，必须与业务写入同一事务。调度 claim、频道超限、预算扣减都依赖这一条。
- 便携：上述根目录可由 `IFLOW_HOME` 覆盖；迁移到新设备时整目录复制 + 安装脚本注册插件即可。
- 项目目录（ADR-7）：`<rootPath>/.iflow/` 放 `project.json`（清单）、`data/iflow.db`（库）、`workspaces/`、`accounts/`；`.iflow/` 必须被仓库忽略。清单只含身份，换机后 `POST /v1/projects/import {rootPath}` 按清单恢复登记，不重建库。

### 3.7 调度与唤醒

**谁调度**：触发、决策、执行三层分离——决策在服务、执行在插件、触发来自多个源。

| 层 | 归属 | 职责 | 失败时 |
|---|---|---|---|
| 触发 Trigger | 频道桥 / 看板 / 定时器 / 对外 API / 人工 | 产生 `work_request`（source、去重键、优先级、载荷） | 重试后进 dead letter，不阻塞其它触发 |
| 决策 Dispatcher | 服务 | 合并、排序、闸门求值、租约授予、超时回收 | 队列落库持久化；服务/宿主重启后从 `work_request` 恢复（**离线期间不派工**） |
| 执行 Actuator | 插件 | `agents.resume` → `followup`（唤醒/冷恢复）→ 跑 turn → settle 上报 | 退避重试；租约 TTL 到期由服务回收并重排 |

**投递 ≠ 唤醒**：频道消息先落库进队列，开不开 turn 由闸门决定——`followup` 一调用就产生费用，必须放在闸门之后。同一工人的多条待办在派工时**合并成一个 turn**（默认 2s 合并窗、最多 20 条），降低空转与 token 成本。

**等待必须释放名额**：工人进入 `waiting`（等工人消息 / 用户决策 / 外部信号 / 时间窗）时**立即释放租约**。否则 4 个名额被「A 等 B、B 等 C、C 等 D、D 等 A」占满，项目永久卡死。信号到达后按 `interactive` 优先重新 claim，避免被后来者插队饿死。

**工人状态（5 态 + 原因，唯一真相在服务）**：

| 状态 | 含义 | 占名额 | 进入 / 退出 |
|---|---|---|---|
| `idle` | 待命，无进行中的 turn | 否 | 启动、turn 结束、人工恢复 → 获租约转 `running` |
| `running` | 工作中：等模型 / 工具 / 命令行 / API 返回 | **是** | 租约 + `followup` → turn 结束按结果收敛 |
| `waiting` | 等外部信号：工人消息 / 用户决策 / 外部事件 / 时间窗 | 否 | `worker.wait` 登记、turn 结束后生效 → 信号到达转 `idle` 并重新排队；超时转 `attention` |
| `attention` | 需人工介入：超时、异常、预算耗尽、会话损坏、租约丢失 | 否 | 失败分类进入 → 人工「重试 / 重启 / 调额」转 `idle` |
| `paused` | 人工暂停 | 否 | 后台暂停（先 cancel 当前 turn）→ 人工恢复 |

三条约束：① `queued` 是**请求**状态（`work_request.status`），不是工人状态，UI 由两者聚合出「排队中」；② 「等模型 / 等工具 / 等命令」是 `running` 的子活动，靠事件流展示，不单独立状态；③ 插件上报带 `status_version`，服务用 CAS 丢弃乱序（settle 晚到不回退状态）。

**服务 → 插件的指令通道**：`claim` 只覆盖待命工人，**运行中的 turn 收不到派工**。要让服务「停下某个 turn」（频道超限、频道级强制中断、P4 预算中止），必须有独立指令通道：插件长轮询 `GET /v1/projects/{slug}/commands`，服务返回 `{id, workerId, kind: interrupt|pause, reason}`，插件执行后 ack；服务按 `id` 幂等，未 ack 可重投。

**闸门（可插拔，按序求值：allow / defer / deny）**：
`项目暂停 → 工人状态 → 并发名额 → 预算余额（P4）→ 时间窗（P4）→ 幂等去重`。
新增策略 = 新增一个 gate，不改调度器主干——这是「未来拓展」的落点。

**唤醒语义**（依据 ADR-1 V3 实测）：
- 冷恢复：`resume({ resumeSessionId })` 会追加 `session/end-seed` 边界事件，对账按「前缀一致 + 边界事件」而非条数。
- 幂等：`work_request.id` 全局唯一，插件按 id 去重；重复派工只执行一次。
- 失败分类：模型/额度错误 → 不可重试，dead letter + 通知；会话损坏 → 工人置 `failed`，人工介入；临时错误 → 退避 3 次（5s / 30s / 2m）。

**时间维度（P4 实现）**：
- `schedule`：once / cron，按项目时区求值；`catchup = skip | once | all`（默认 skip，规划类默认 once）。
- `work_window`：周几 + 时段 + 时区，`enforce = batch | all`。`batch` 只拦后台任务，人工与 @提及照常；`all` 全部拦。
- 优先级：`interactive`（人工、@提及，立即）与 `batch`（后台任务，等窗口）。「只想谷时工作」= 默认 batch + 窗口设为谷时段 + `enforce=all`。
- 谷时计价：`price_window` 的时段倍率叠加在 `model_price` 上，按每条 usage 的发生时刻计价并记录倍率，账单可解释。
- 体验：SPA 必须显示 `deferred` 原因与「下次窗口开始时间」，否则用户会以为坏了（R11）。

## 4. 关键设计决策（ADR 摘要）

| ID | 决策 | 理由 | 备选与否决原因 |
|---|---|---|---|
| D1 | **工人 = DSH 会话**，运行在宿主进程；服务只存元数据与账本 | 复用模型/工具/沙箱/日志，避免自研 agent 运行时 | 服务内嵌运行时：重复实现且脱离 GUI 可观测性 |
| D2 | 服务用 **Electron 自带 Node 24 子进程** + `node:sqlite` | 零原生依赖、零额外分发；实测可用 | better-sqlite3：需编译；独立 Node 发行版：多一份运行时 |
| D3 | 频道三档监听 = **投递策略**，不是成员权限 | 静默仍可检索，符合「只能工具主动检索」 | 用权限表表达：无法区分「不推送」与「不可见」 |
| D4 | 预算 = **usage 账本 × DeepSeek 单价 → 金额**；软/硬阈值；硬阈值自动中止 | 需求只关心金额；可审计、可回溯 | 估算式预扣：与实际偏差大且难解释；审批流：与「后台中止/重启」结论重复 |
| D5 | 账户密码**仅作身份区分**，明文落工人工作区，仅存引用；600/ACL + 脱敏 | 澄清结论：不做登录、不轮换、不审计 | 加密存储/密钥托管：与「太麻烦了能不做就不做」冲突 |
| D6 | 频道上限超限 = **中断 + 系统警告 + 归档** 的原子事务 | 需求写死的行为，不能出现「警告了但没归档」 | 只告警不归档：频道会持续膨胀 |
| D7 | 消息桥基于 **inbox/steer**，不另建总线 | 复用已存在且已验证的投递/冷恢复语义 | 自建队列：重复且与 DSH 会话状态易失配 |
| D8 | 监听级别**由工人 skill 决定**，平台只提供 `set_listen_level` 工具 + 审计 | 澄清结论；保持「流程由 skill 拼装」的积木哲学 | 管理员配置级别：把策略写死在平台里，违反积木化 |
| D9 | UI 为**服务托管 SPA**，插件只放入口 | 澄清结论允许独立页面；去掉宿主槽位依赖 | 内嵌原生页面：受 DSH 客户端 API 约束，且 rc 期不稳定 |
| D10 | 分发为**目录 + 安装脚本**的便携包 | 澄清结论：只要换设备能用 | npm 发布/插件市场：增加维护面，当前无人消费 |
| D11 | **调度三权分离**：触发（多源写 `work_request`）/ 决策（服务）/ 执行（插件唤醒） | 插件离线仍可排队与恢复；DSH 调用只出现在插件；执行方崩溃不影响队列 | 工人自循环（每工人常驻 loop 自己 sleep）：费用不可预期、无法按项目限并发 |
| D12 | **闸门可插拔**，时间窗只是普通闸门 | 未来加策略（谷时、额度、审批）不改调度主干 | 把窗口写进调度循环：每加一个策略都要改核心 |
| D13 | 定时用**服务侧 `schedule` 表**，不复用 `dsh-tool-schedule` | 后者是会话内提醒、随会话生命周期，无法与项目级窗口/计价联动 | 让工人自己 sleep 定时：宿主重启即丢 |
| D14 | 工人状态 = **5 态 + 原因字段**：`idle / running / waiting / attention / paused`，配 `wait_reason`、`attention_reason`、`status_version` | 「等模型/等工具」是 `running` 的子活动，不是状态；`queued` 属于请求不属于工人；等待释放名额防互等死锁 | 单一枚举（queued/failed/budget_exhausted…）：状态爆炸、调度与展示两套真相 |
| D15 | 服务→插件指令用**专用长轮询 + ack**（`commands`），不复用事件流 | 事件流是广播、无投递确认、断线即丢；指令必须定向、可重试、幂等 | 用事件发 `worker.interrupt`：无 ack，超限「必须停」无法保证 |

## 5. 数据模型（核心表，字段从简）

| 表 | 关键字段 | 说明 |
|---|---|---|
| `project` | id, slug, name, root_path, max_concurrent_workers, timezone, created_at, archived_at | 控制面；并发上限与**项目时区**（默认 `Asia/Shanghai`）；数据在 `<rootPath>/.iflow/data`（ADR-7） |
| `worker` | id, project_id, name, kind(normal\|hr), persona, preset_id, model, params_json, tools_json, skills_json, listen_policy_json, roleplay_json, session_policy_json, status(idle\|running\|waiting\|attention\|paused), wait_reason, wait_until, attention_reason, status_version, last_activity_at, workspace_path, account_id, created_at | 工具集：skill/MCP/bash 各自启停与策略；`skills_json` 为模板/工人显式选择的技能（只做优先加载提示）；`listen_policy` 由 skill 维护；**`status_version` 用于丢弃乱序上报** |
| `worker_budget` | worker_id, currency, total_cents, spent_cents, per_task_cents, period, warn_ratio | 金额预算；修改权受权限约束 |
| `worker_template` | id, project_id, name, kind(normal\|hr), persona, preset_id, model, tools_json, skills_json, listen_policy_json, roleplay_json, default_budget_json | 项目内工人模板库（含监听级别/工具/权限/角色扮演/可选技能）；P10 起 `kind` 与 `defaultBudget` 在建工人时生效；P18 起 `skills_json` 继承并在派工时优先提示加载 |
| `worker_session` | worker_id, session_id, cwd, started_at, ended_at, exit_reason, last_log_ref | 一会话一行，支持重启与冷恢复 |
| `handoff` | id, from_worker, to_worker, task, context_refs, decisions, open_questions, artifacts, next_actions, budget_spent, created_at | **固定字段**交接记录，非自由摘要 |
| `work_request` | id, project_id, worker_id, source(channel\|board\|schedule\|api\|manual), source_ref, priority(interactive\|batch), status(queued\|leased\|running\|done\|failed\|deferred\|dead), dedupe_key, payload_json, attempts, next_attempt_at, defer_reason, created_at, settled_at | 调度单元；`(project_id, dedupe_key)` 唯一 |
| `dispatch_lease` | id, project_id, worker_id, request_ids_json, acquired_at, heartbeat_at, expires_at, status(active\|settled\|expired) | 名额租约；TTL 回收 |
| `dispatch_command` | id, project_id, worker_id, kind(interrupt\|pause), reason, status(queued\|delivered\|acked), created_at, acked_at | 服务→插件指令；ack 前可重投，按 id 幂等 |
| `schedule` | id, project_id, worker_id, kind(once\|cron), expr, tz, catchup, payload_json, enabled, next_run_at, last_run_at | 定时触发；按项目时区 |
| `work_window` | id, project_id, weekdays, start_min, end_min, tz, enforce(batch\|all), enabled | 允许工作的时间窗 |
| `price_window` | id, model, weekdays, start_min, end_min, tz, multiplier_bp | 谷时倍率，叠加在 `model_price` 上 |
| `account` | id, project_id, name, note, secret_ref, created_at | 工人凭据/身份；密码可选，正文在 600 文件中 |
| `human` | id, project_id, name, note, created_at, updated_at | **人工账号**（P9）：项目内的参与者身份，无密码、不绑工人；可入频道/发消息/被 @ |
| `channel` | id, project_id, name, topic, msg_limit, msg_count, status(active\|archived), archived_at, created_by | `msg_limit` 由 AI 创建时给出 |
| `channel_member` | channel_id, worker_id, listen_level(full\|mention\|silent), joined_at, updated_by, updated_at | 级别由工人 skill 经工具设置，变更留审计 |
| `channel_human_member` | channel_id, human_id, joined_at | 人工账号的频道成员关系；无监听级别、不参与 work_request 扇出 |
| `message` | id, channel_id, seq, sender, kind(user\|worker\|human\|system), body, mentions_json, refs_json, created_at | `seq` 频道内单调；`human` 的 sender 是 `human.id`；超限统计不含系统警告 |
| `board` / `column` / `card` | board: id,name; column: id,board_id,name,order; card: id,column_id,title,detail,assignee,deps_json,status,rev | 看板：列可配、卡片可依赖、变更 CAS |
| `wiki_page` / `wiki_revision` | page: id,title,slug,current_rev,tags; revision: id,page_id,rev,body_md,author,created_at | 版本化 + 全文索引 |
| `usage_record` | id(幂等键 = `session_id + event_seq`), worker_id, session_id, event_seq, turn_id, step_id, attempt_id, model, prompt_tokens, completion_tokens, cost_cents, at | 账本；聚合出 `worker_budget.spent_cents`；`event_seq` 来自会话事件信封 |
| `model_price` | model, input_per_mtok_cents, output_per_mtok_cents, cache_read_per_mtok_cents, effective_from | DeepSeek 单价表（cache 命中价单独一列，见 ADR-1 §4），可配置 |
| `api_token` | id, project_id, name, prefix, scopes_json, hash, created_at, last_used_at, revoked_at | 对外 API；库存 sha256、列表只显示前缀、token 管理仅限本地通道 |
| `event_log` | seq, project_id, type, payload_json, at | 事件流与审计，归档按天分表 |

## 6. 里程碑与节奏

合计 **88 人日**；单人约 **18 周**（含 10% 缓冲），双人 **10–11 周**（P4 与 P5 并行）。

| 里程碑 | 目标 | 主要交付 | 退出标准 | 预估 |
|---|---|---|---|---|
| **M0 技术验证** | 把「不可能」变成「已确认」 | 插件骨架；服务子进程握手；`node:sqlite` 落库；工人会话 steer + usage 采集；SPA 挂载与入口；ADR-1 | 6 项验证全部在真机跑通；风险项有结论 | 1.5 周 |
| **M1 服务骨架** | 双进程协作 + 项目隔离成立 | 控制面/数据面 schema；迁移；REST 骨架；本地 token；事件流；插件生命周期（退避重启）；SPA 壳 | 杀服务进程后插件 3 次内自愈；两项目互不可见（含 API 交叉访问） | 1.5 周 |
| **M2 AI 工人与调度** | 能建、能跑、能停、能查、能自动唤醒 | 工人 CRUD；身份/预设/模型/工具集；会话生命周期；**调度器（work_request / 租约 / claim / settle / 重试）**；会话日志；重启；交接记录；模板库 | 3 工人并发、第 4 个排队；插件被杀后租约 TTL 回收重排；同一 request 重复派工只跑一次 | 3.5 周 |
| **M3 频道与消息** | 协作主通道可用 | 频道 CRUD/归档/强制中断；三档监听（skill 决策 + 工具 + 审计）；条数上限 + 写死警告 + 归档；检索；事件推送；**指令通道（interrupt/pause）与租约心跳** | 超限瞬间：中断全部 turn、只写 1 条警告（仅频道号）、频道归档、历史可查 | 3 周 |
| **M4 预算、定时与工人管理** | 钱看得见、时间管得住、人能管住 | DeepSeek 计价账本；软/硬阈值；**时间窗 / cron / catchup / 谷时倍率**；后台管理页（日志/中止/重启/调额/排队原因）；账户；脱敏 | 窗口外请求保持 `deferred`、窗口开启自动执行；金额与账单抽样一致；**中止后调额+重启才恢复**；日志零明文 | 2 周 |
| **M5 看板与百科** | 第二类协作积木 | 看板列/卡/依赖/CAS；百科版本/标签/全文搜索/归档 | 两 worker 并发改卡不丢更新；1k 页搜索 P95 < 300ms | 2 周 |
| **M6 对外 API 与 MCP** | 对外开放 | 对外 REST + token/scope/限流；OpenAPI；MCP Server（薄适配，可裁剪）；审计 | 第三方脚本仅凭 token 完成「发消息→查预算」闭环 | 1.5 周 |
| **M7 加固与便携交付** | 可搬迁、可长期跑 | 混沌；性能；便携包（目录 + 安装脚本）；备份恢复；文档；安全清单 | 新设备按文档 10 分钟跑通；72h 压测无数据丢失 | 1.5 周 |
| **M8 Chat 集成与服务控制** | chat 原生入口 + 服务可控 | 侧栏真入口；`/iflow init/start/restart/stop`；工作台重启；client 重建 | 侧栏直达工作台；stop 后宿主重启不拉起；restart 后工具仍可用 | 0.5 周 |

依赖：M0 → M1 → M2 → M3 → {M4, M5} → M6 → M7；M5 可与 M4 并行；M6 在 M3 接口稳定后即可动工。

## 7. 质量与验收

### 7.1 每里程碑 DoD

代码合并 + 单测覆盖核心领域（≥70%）+ 一条端到端脚本 + 文档更新 + 无 P0/P1 缺陷 + 真机走查。

### 7.2 测试策略

| 层 | 范围 | 工具 |
|---|---|---|
| 单元 | 领域规则（监听级别、超限事务、预算判定、CAS、计价） | vitest |
| 集成 | 服务 + 临时目录 + 真 SQLite；插件 ↔ 服务协议 | vitest + undici |
| 端到端 | 建项目→建工人→建频道→对话→超限→归档→中止/重启 | 脚本化驱动 + 断言 DB |
| 混沌 | kill -9 服务/宿主、磁盘只读、端口占用、时钟跳变 | 脚本 + 故障注入开关 |
| 安全 | 脱敏、token、路径穿越、注入、越权跨项目 | 清单 + 针对性用例 |

### 7.3 性能与容量目标（单机基线）

- 项目级并发在跑工人：默认 4，可配到 8 不劣化；
- 单频道 10k 消息：列表分页 P95 < 150ms，全文检索 P95 < 300ms；
- 事件流：1k msg/min 不丢、不重复（按 seq 幂等）；
- 服务冷启动 < 800ms，内存 < 150MB（空项目）。

## 8. 风险登记

| ID | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | `@deepseek-ai/*` 仍为 `rc`，实验包语义可能变 | 高 | 锁版本；消息桥自带适配层；只依赖稳定子集（tools/session），实验包仅作参考 |
| R2 | 「工人=会话」在宿主崩溃后状态漂移 | 高 | 服务侧 `worker_session` 对账（启动扫描孤儿）；冷恢复 |
| R3 | 计价与实际账单偏差 | 中 | 单价表配置化 + 抽样对账 + 调账入口（留审计） |
| R4 | 频道消息风暴打爆服务 | 中 | 频道条数上限 + 全局限流 + 背压 |
| R5 | 独立 SPA 的令牌传递与跨设备访问 | 低 | 同源 Cookie/首屏注入；默认只监听回环；文档明确外网风险 |
| R6 | Windows 无 POSIX 600 | 中 | ACL 仅授予当前用户 + 启动自检告警 |
| R7 | 语义缺口导致返工 | 中 | 澄清已完成（§2.3）；语义层与实现解耦，改语义不动存储 |
| R8 | 「项目硬隔离」被工具旁路 | 高 | 仓储层强制 `project_id`；工具只接受当前项目上下文；交叉访问用例 |
| R9 | 多设备搬迁时路径/运行时不匹配 | 中 | `IFLOW_HOME` 可覆盖 + 安装脚本自检 + 迁移演练（M7） |
| R10 | 定时错过或重复触发 | 中 | `catchup` 策略 + `(project_id,dedupe_key)` 唯一 + 启动对账 |
| R11 | 时间窗导致「看起来没反应」 | 中 | SPA 显示 `deferred` 原因与下次窗口；后台可「立即执行一次」 |

## 9. 已关闭问题与遗留项

§2.3 的 8 项已全部确认，**无阻塞项**。以下不阻塞 P0，可在对应阶段前再定：

1. MCP 工具集范围：先只读（频道/看板/百科查询）还是含写操作？（P6 前定，可先只读）
2. DeepSeek 单价表的维护方式：内置默认值 + 配置文件覆盖，是否需要 GUI 编辑？（P4 前定）
3. 后台「中止/重启」的权限：仅本机用户，还是给 HR 工人也开权限位？（P4 前定）
4. 谷时时段与倍率：**已落地**——默认按 2026 官方价表播种（周一至五 09:00–12:00、14:00–18:00 为高峰，其余含周末为低谷、半价），可用 `price_window` 覆盖；节假日未建模（ADR-3 §5.4/§9）。

---

**下一步**：按 [阶段计划索引](phases/README.md) 启动 [P0](phases/p0-spike.md)，产出 ADR-1；ADR-1 通过即进入 M1 编码。
