# ADR-1：P0 技术验证结论与工程约定

- 日期：2026-12-05
- 状态：**待评审**（六项验证已全部有书面结论；P0 转 done 以评审通过为前提）
- 代码基线：仓库 `main` @ P0 脚手架提交（见 `git log`）
- 验证环境：Windows 10/11 · DSH 0.2.1-rc.2（Electron 44.7 / Node 24.21.0 / SQLite 3.53.4）· Node 24.18.1（脚本）· pnpm 11.28.5
- 证据：`doc/p0/evidence/*.json`、`doc/p0/dsh-{plugin,client,agent}-api.md`
- 结论一句话：**V1–V6 全部在真机跑通并有书面结论；D1–D10 无推翻性变更，D4 的账本幂等键与计价口径需修订。**

## 1. 验证方法与环境事实

| 项 | 做法 |
|---|---|
| profile | 独立的 `$DSH_HOME/profiles/iflow-dev`（bundles 与 `desktop` 相同：`dsh-base` + `dsh-web-app`） |
| profile 选择 | **CLI 参数**：`dsh --profile <name>` 或 `dsh <name>`；等价启动命令为 `ELECTRON_RUN_AS_NODE=1 "<install>/DeepSeek Harness.exe" --expose-internals <install>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js --profile iflow-dev ...`。`desktop` 被 CLI 明确拒绝（"managed exclusively by the Electron application"），**不需要、也不允许**改 desktop profile。 |
| 宿主进程 | Web 应用（`dsh --profile iflow-dev --port <p> --no-open`），页面带一次性 token，首访换 HttpOnly Cookie |
| 服务进程 | `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 跑 `packages/service/dist/main.js`（Electron 自带 Node 24 + `node:sqlite`） |
| desktop 零改动 | 开工前后对 `profiles/desktop/{package.json,cordis.yml,cordis.patch.yml,pnpm-workspace.yaml}` 做 sha256 比对，见 `spike/v1` 与 `doc/p0/evidence/v1.json` |

启动/重启成本实测：冷启动到 `dsh web:` 就绪约 **3.0–3.3s**；插件加载在就绪前完成。HMR 只监视 profile 目录与 linked 目标，**profile 之外**（含 `file://` 挂载）的源码改动需重启；link 到 profile `node_modules` 的插件在下一次 recomposition 时热替换。

## 2. 逐项结论

### V1 插件可加载 —— PASS

| 子项 | 结论 | 证据 |
|---|---|---|
| V1.1 profile 选择 | CLI `--profile iflow-dev` 可用；`desktop` 被拒；记录原文命令（`scripts/lib/dsh.mjs`、`scripts/dsh.mjs`） | `doc/p0/evidence/v1.json` |
| V1.2 最小插件加载 | 启动日志出现 `[iflow] plugin loaded name=iflow version=0.1.0 pid=… registrations=command:iflow,tool:iflow_ping`，无 "entry did not activate" | 同上 |
| V1.3 入口可见可触发 | 两处入口：① 侧栏底部 `sidebar.footer.action` 槽位（客户端 bundle 由宿主组合进 `/plugins/??…` 并 200 返回，含 `sidebar.footer.action`）；② 宿主斜杠命令 `/iflow`。客户端 bundle 在 VM 中以真实注册 wrapper 执行，`apply()` 注册成功、点击触发 `[iflow] entry clicked` 与可见提示 | 同上 + `spike/v1/run.mjs` |
| V1.4 desktop 零改动 | 四个文件哈希前后一致 | 同上 |
| V1.5 重启边界 | 改源码后需重启；冷启动 ≈3.3s、重启就绪 ≈3.0s | `doc/p0/evidence/v1.json` |

**说明（诚实边界）**：V1.3 的「GUI 内肉眼可见」没有自动化浏览器断言，只验证到「宿主提供 bundle + 注册 wrapper 可执行 + 槽位/命令注册成功」。人工确认步骤见 README「快速开始」第 3 步。

### V2 服务可拉起 —— PASS

- `ELECTRON_RUN_AS_NODE=1` + `process.execPath` 拉起 `packages/service/dist/main.js`；监听 `127.0.0.1:0`，stdout 打出 `IFLOW_READY {port,token,pid,version,protocolVersion}`，并原子写 `runtime.json`（schemaVersion=1）。
- `GET /v1/health`（Bearer token）→ 200，`db:"ok"`，带 `x-iflow-version`；`node:sqlite` 在 Electron 子进程里可用，`_meta` 迁移到 schema v1。
- 单实例：第二个进程退出码 **75**（`already_running`）。
- 优雅退出：`POST /v1/shutdown` → 202，退出码 0，`runtime.json` 被清理。
- 硬杀（kill）后端口释放，残留 `runtime.json` 不会阻塞下次启动（stale pid 检测后覆盖），新实例正常服务。
- 证据：`doc/p0/evidence/v2.json`、`spike/v2/run.mjs`。

### V3 工人会话可控 —— PASS

| 子项 | 结论 | 实测（`doc/p0/evidence/v3.json`） |
|---|---|---|
| V3.1 程序化创建 | PASS | `ctx.agents.create({ sessionId, meta:{cwd}, agentOptions:{provider,model} })`；`agent.id === sessionId`；cwd 落在指定目录；耗时约 5ms |
| V3.2 投递并取回复 | PASS | 消息用与 `createUserMessage` 等价的字面量（不 import 任何 `@deepseek-ai/*`）；`whenIdle()` 后拿到回复 |
| V3.3 steer | PASS | `followup` 后立刻 `steer`，调用时 `agent.status==='running'`；同一 turn 产生 2 个 step / 2 条 assistant 消息，steer 文本进入该 turn |
| V3.4 interrupt | PASS | 流式中 `cancel({kind:'user'},{keepInbox:true})`；`turn/end.data.reason = {kind:'aborted', reason:{kind:'user'}}` |
| V3.5 冷恢复 | PASS（附注） | `dispose()` 后 `resume({resumeSessionId})`：33 条历史按原 seq 还原（前缀一致），**另加 1 条 `session/end-seed` 边界事件**（33→34）；恢复后可继续对话 |
| 与 `dsh-experimental-agent-team` | **参考不依赖** | `ctx.agents` + `followup/steer/cancel` 已覆盖工人会话；Team 额外要求存活调用者/成员身份/上限，P1 不直接依赖（R1） |

补充：本次未挂 preset（`create` 无 preset 参数，需在 `setup` 里 `agentPresets.mount`）；权限三件套由宿主自动落盘。`--patch` + `file://` 叠加注入 spike 插件的方式已验证，不改 profile。

### V4 usage 可采 —— PASS

| 子项 | 结论 | 实测（`doc/p0/evidence/v4.json`） |
|---|---|---|
| V4.1 usage 订阅 | PASS | `ctx.on('session/event')` 与 `agent.ctx.on(...)` 各收到全部 `assistant/message`；`data.usage = {inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalTokens}` |
| V4.2 每 step model | PASS | `assistant/message.data.message.source.model` = `deepseek-account/deepseek-flash`；备用 `request/header.data.header.config.model` |
| V4.3 每 step 耗时 | PASS | 相邻事件 `time` 差：step 1033/339ms、llm 1030/338ms；`event.data` 无时长字段 |
| V4.4 幂等键 | PASS（部分） | `sessionId+seq` 26/26 唯一；无重试时 `(turn,step)` 也唯一；`llm/retry=0`，**重试重复未诱导** → 仍采用 `sessionId+seq` |
| V4.5 投影交叉校验 | PASS | `sessionProjections` 的 token 桶与 `llmMs` 与逐事件求和一致 |
| 压缩/长会话 | **未验证** | 只跑了 2 个短 turn，长会话与 compaction 后的统计完整性留给 P2/P4 |

**两个必须落进实现的坑**：① `usage.totalTokens` **含** cacheRead/cacheWrite，不能当 input+output 用；② 被取消的请求仍会落一条空文本 `assistant/message`（无 usage），漏计会低估成本。

### V5 工作台可打开 —— PASS（服务侧），入口接线留给 P1

- 服务托管 `/ui`：匿名 401、错误 token 401；`?token=` 首访 303 → `/ui` 并下发 `HttpOnly; SameSite=Strict` Cookie；随后页面 200，CSP `default-src 'none'` + `connect-src 'self'`，HTML 无外部 http(s) 资源；用 Cookie 直接调 `/v1/health` 200（同源 token 成立）。
- 与 D9/Q6 一致：独立浏览器页面即可用，插件只放入口。
- **P0 边界**：插件侧「带 token 打开工作台」的接线属于 P1 服务生命周期；P0 只证明页面与 token 传递链路成立。
- 证据：`doc/p0/evidence/v5.json`、`doc/p0/evidence/v5-ui.html`、`spike/v5/run.mjs`。

### V6 凭据文件 —— PASS（Windows 路径）

- 密码可留空（0 字节文件）；正文原样 UTF-8 读写；`wx` 创建不覆盖已有凭据。
- Windows：`fs.openSync(..., 0o600)` **不改变 ACL**，实测模式 `666`；必须 `icacls "<file>" /inheritance:r /grant:r "%USERNAME%:F"` 收紧（实测只剩当前用户一条授权）。
- POSIX（未在本机实测，按语义记录）：`0o600` 直接生效，无需 ACL。
- 凭据正文不进路径/文件名的检查通过；日志与 API 脱敏是 P4 实现项。
- 证据：`doc/p0/evidence/v6.json`、`spike/v6/run.mjs`。

## 3. D1–D10 复核

| ID | 结论 | 依据 / 修订 |
|---|---|---|
| D1 工人 = DSH 会话 | **确认** | `ctx.agents.create/resume` 在宿主进程内可用；V3 实测 create/followup/steer/cancel/resume 全通过 |
| D2 服务 = Electron Node 24 + `node:sqlite` | **确认** | V2 实测（Electron 子进程、WAL、迁移、健康检查） |
| D3 三档监听 = 投递策略 | **确认** | V3：`followup`（下一 turn）/`steer`（下一 step）语义实测成立，「静默仍可检索」由工具侧保证 |
| D4 预算 = usage 账本 × 单价 | **确认，修订幂等键与计价口径** | V4：usage 在 `assistant/message.data.usage`；`sessionId+turnId+stepId` 在有重试时会重复（重试换 `attemptId`/`retryId`），改用 `sessionId + event.seq`；`totalTokens` 含 cache，`model_price` 需分列 cache-read 单价。同步改 `overall.md` §5 与 P4 delta |
| D5 密码仅身份区分 | **确认** | V6：可留空 + 600/ACL；POSIX 600、Windows ACL |
| D6 超限 = 中断 + 警告 + 归档原子事务 | **确认** | 无 P0 证据，保留 |
| D7 消息桥基于 inbox/steer | **确认** | V3：steer 命中运行中的 turn、`cancel({keepInbox:true})` 保留 inbox；不另建总线 |
| D8 监听级别由 skill 决定 | **确认** | 平台只给 `set_listen_level` 工具 + 审计 |
| D9 UI = 服务托管 SPA，插件只放入口 | **确认（实现方式细化）** | 入口用「宿主斜杠命令 + 客户端侧栏槽位」组合；服务托管的 `/ui` 见 V5。**不做** Electoron 内嵌视图 |
| D10 目录 + 安装脚本的便携包 | **确认** | P0 用 `scripts/dev.mjs` 装配（link + patch），P7 再做便携包 |

## 4. 决策变更与新增约束

1. **账本幂等键**（改 D4）：`usage_record.id = hash(sessionId, event.seq)`；`turn_id/step_id/attempt_id` 存为列。理由：重试会让同一 `turn+step` 产生多条 assistant 消息。
2. **日志可见性**（新增约束）：cordis 4.0.5 只有内存环形缓冲，出厂组合**没有 console exporter**；插件诊断必须自带出口。P0 用一行 stderr 启动横幅（`printStartupBanner`，P1 关闭），正式诊断走服务日志或 UI。
3. **GUI 入口实现**（细化 D9）：宿主 `ctx.commands.register`（零客户端构建）+ 客户端 `sidebar.footer.action`（手写 `window.__ModuleLoader__.load` wrapper，无需 tsdown）。**不**使用 `tapIndex` 注入首页（契约外 hack）。
4. **插件依赖面**（新增约束）：插件运行时只依赖 `@iflow/shared`；DSH 侧只用结构性类型（`packages/plugin/src/host.ts`），不 import `@deepseek-ai/*`。工具注册直接给 raw JSON Schema 对象，不依赖 `defineTool`。
5. **dev 装配**（新增约定）：`scripts/dev.mjs` 用 junction 把 `packages/plugin` 链进 `$DSH_HOME/profiles/<dev-profile>/node_modules`，并在 `cordis.patch.yml` 追加 `- insert:` 行；每次运行前后比对 desktop 四文件哈希。
6. **profile 选择**（记录）：`dsh --profile <name>`；`desktop` 为 Electron 专用，CLI 拒绝，任何验证都不改它。
7. **spike 注入方式**（约定）：验证插件用 `--patch <overlay.yml>` 叠加，不写 profile 文件；`name` 用 `file:///…` 绝对路径（实测可加载，`cordis.patch.yml` 顶层数组 + `- insert:`）。
8. **usage 计价口径**（新增约束）：`usage.totalTokens` 含 cacheRead/cacheWrite；计费按 `inputTokens`（未命中）+ `outputTokens` + `cacheReadTokens`（命中价）分列，`model_price` 增加 cache-read 单价，否则与 DeepSeek 账单有系统偏差（R3）。被取消的 turn 会落空文本 `assistant/message` 且无 usage——账本规则是「有 usage 才记账」，不得当 0 成本样本。
9. **冷恢复对账**（新增约束）：`resume` 会追加一条 `session/end-seed`；`worker_session` 对账用「历史前缀一致 + 识别边界事件」，不能用事件条数相等。

## 5. 目录 / 编码 / 提交约定

**目录**

```
packages/shared   协议层：类型、常量、错误码；无 IO，浏览器可用
packages/service  node:http + node:sqlite；main.ts 入口 / server.ts 可测试装配 / db.ts 迁移 / runtime.ts 握手 / ui.ts 静态页
packages/plugin   宿主插件（dist）+ 客户端半身（client/client.js，手写 wrapper）
spike/vN          一次性验证脚本；不参与构建；结论进 ADR 后「毕业或删除」
scripts/          dev / dsh / service / check；lib/ 放路径发现与子进程
doc/p0/           P0 调研与证据（API 速查、evidence/*.json）
docs/adr/         决策记录
```

**编码**

- TypeScript strict + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`；`NodeNext`；只导出类型用 `import type`。
- 协议常量/错误码只在 `@iflow/shared`；服务端错误统一 `{ error: { code, message } }`。
- 服务只监听 `127.0.0.1`；token 只出现在 `runtime.json` 与 `IFLOW_READY` 行；stdout 除握手行外不用。
- 日志 JSON Lines 写 stderr（`{ts, level, msg, ...}`）；文件写入用「临时文件 + rename」；退出路径必须清理 runtime 文件。
- 测试：`vitest`，覆盖协议与可测试装配（启动/鉴权/关闭/单实例）；spike 负责真机集成。

**提交**

- 格式：`type(scope): 摘要`，type ∈ `feat|fix|docs|chore|spike|test|refactor`；例：`spike(V3): steer 可行，冷恢复需显式 resume`。
- 一个 spike 一个 commit，commit message 写结论；结论同步 ADR-1。
- 契约改动（表/端点/错误码/幂等键）先改 `overall.md`，再同步阶段文件 delta，最后实现。

## 6. V3 / V4 证据索引

- 脚本：`spike/v3/run.mjs`（+ `spike/v3/plugin/index.js`）、`spike/v4/run.mjs`
- 证据：`doc/p0/evidence/v3.json`、`doc/p0/evidence/v4.json`
- 细节与未验证项：`doc/p0/v3-v4-findings.md`
- 复跑：`node spike/v3/run.mjs`、`node spike/v4/run.mjs`（会真实调用 deepseek-flash，各 1–2 次短请求；跑完自行 kill 宿主并释放端口）

## 7. 未验证 / 遗留（已分诊到执行阶段）

> 结论：**这些项都不阻塞 P1**；多数是后续阶段自身的验收内容。每项标注承接阶段，避免丢失。

1. 【P1】客户端入口的**肉眼可见性**未自动化（见 V1 说明）；`slot` 组件的样式与宽窄态未走查。→ P1 T1.6 的「UI 状态条」会再次走到该入口，届时人工点一次确认。
2. 【P1】客户端插件的 `dsh.client.inject`、懒加载与 HMR 行为未做运行时验证。→ 当前只用一个 bundle + `inject: []`，不构成风险；P1 做 SPA 壳时一并观察。
3. ~~【P2】V3 的 preset / 工具 / 系统提示词未挂载；`resume` 后是否需在 `setup` 重挂 preset 未验证（V3 只验证了裸会话）。~~ **P2 T2.10 已回填（见 §8）：`setup` 里 `agentPresets.mount` 在 create/resume 两条路径均生效，`standard` preset 真机跑通。**
4. 【P2/P4】V4 只验证 2 个短 turn：重试导致的 `(turn,step)` 重复未诱导（无 `llm/retry` 样本）、**压缩/长会话后统计完整性**未验证。→ P2 T2.10 已补「resume 后 usage 仍可采」；长会话/压缩对账留给 P4 T4.1；账本已按 `sessionId+seq` 取保守键。
5. 【P7】POSIX 下的凭据 600 与路径/大小写差异未在本机实测。→ P7 T7.3 迁移演练 + 安全清单。
6. 【—】`dsh-experimental-*` 只读源码参考，未运行时验证；**不进入依赖面**（R1），无需行动。
7. 【P7】多实例共享 `$DSH_HOME` 的会话/存储争用未做压力验证（P7 加固项）。→ P7 T7.8；P1 的自动化测试改用独立 `DSH_HOME`（见 P1 §7），避免与日用 GUI 争用。
8. 【已清理】spike 在 `~/.dsh/sessions` 留下的 8 个验证会话已删除（2026-12-05）。

## 8. P2 T2.10 实测回填（2026-12-05）

> 目的：验证「`setup` 挂 preset（工具/系统提示词由 preset 组合）」与「resume 后重挂 preset + usage 仍可采」。
> 环境：DSH 0.2.1-rc.2 · **独立 `$DSH_HOME`**（复制 `profiles/iflow-dev` 四文件 + `.credentials.yaml`，sessions/storages 落在临时目录）· `--patch` 临时插件 · `deepseek-account/deepseek-flash` · 宿主跑完即 kill，日用 GUI 未参与。

| 检查 | 结果 | 证据（临时目录已清理，日志摘录） |
|---|---|---|
| create 挂 preset | PASS | `ctx.agents.create({meta:{cwd,agentPreset:'standard'}, setup})`；`setup` 内 `agentCtx.get('agentPresets').mount(agentCtx,'standard')` 成功，未出现 empty-shell/`agentPresets` 缺失 |
| create 后对话 | PASS | `followup` → `whenIdle()` 正常返回；agent id == session id（`session-1`） |
| usage 采集 | PASS | `agent.ctx.on('session/event')` 取到 `assistant/message.data.usage`：input=8505、output=12、cacheRead=256（`totalTokens` 含 cache，符合 §4.1） |
| dispose → resume | PASS | `handle.dispose()` 后 `ctx.agents.resume({resumeSessionId:'session-1', setup})` 成功；**setup 再次执行并重新 mount `standard`** |
| resume 后对话 + usage | PASS | 第二个 turn 正常回复；usage：input=2651、output=9、cacheRead=8704；未因 resume 丢失采集 |
| 长会话 / 压缩后完整 | **未验证** | 仍留给 P4 T4.1；本次只验证 resume 边界 |

**新增实现约束（已进 `packages/plugin/src/host.ts` 注释与 `session/manager.ts`）**：

- `create` 没有 `preset` 参数，preset 必须在 `setup` 里 mount；resume 走同一 setup，不能只在 create 时挂。
- agent factory 在宿主启动较晚才注册：**在插件 `apply` 里立即 `ctx.agents.create` 会报 `no agent factory registered`**；真机 spike 需 `inject: ['agents','webServer']` 把执行推迟到端口绑定后。iflow 的 T2.11 执行闭环必须在服务/命令/tick 触发后再建会话，不能放在 apply 同步段。
- 独立 `DSH_HOME` 方案可行：复制 profile 四文件 + 凭据 + `node_modules/@iflow/plugin` junction；`cordis.patch.yml` 必须是顶层 YAML 数组（空层写 `[]`），临时插件用 `--patch` overlay 挂载。

## 9. P2 T2.11 / T2.13 实测回填（2026-12-05）

> 目的：验证「无人干预自动唤醒」闭环与 `worker_wait` 释放租约/信号唤醒。
> 环境：DSH 0.2.1-rc.2 · **独立 `$DSH_HOME` + 独立 `$IFLOW_HOME`**（profile 四文件 + 凭据 + `@iflow/plugin` junction；sessions/storages/control.db 全部落在临时目录）· 真实 `@iflow/plugin`（非 spike）· `deepseek-account/deepseek-flash` · 宿主跑完即 kill，日用 GUI 未参与。

| 场景 | 结果 | 实测 |
|---|---|---|
| A. 自动闭环 | PASS | 建项目 + 工人（preset `standard`）→ `POST /work`（manual/interactive）→ 插件 runner 自动 claim → `ctx.agents.create`（setup 挂 preset）→ followup → `settle done`。事件序列：`work/queued → dispatch/lease_acquired → work/leased → worker_session/started → worker/status(idle→running) → worker/status(running→idle) → dispatch/lease_settled → work/done`；耗时约 1.4s，租约 attempts=1 |
| B. `worker_wait` 释放租约 | PASS | 工人在 turn 内调用 `worker_wait`（reason=external_signal、timeout=60s）；turn 结束后 `worker/status(running→waiting)`，`waitUntil` 有值，`/dispatch/queue.activeLeaseCount=0`，租约已 settle |
| C. 信号唤醒 | PASS | 等待期间再 `POST /work`（api/interactive）→ 服务把 `waiting→idle`（v4）→ runner 重新 claim → `idle→running`（v5）→ turn 结束 `running→idle`（v6）→ 第二个 `work/done`；同一个 session 续跑 |

**新增实现约束**：

- DSH 0.2.1-rc.2 的 `ctx.agents.create` **必须同时给 provider 与 model**；只给 model 会得到一个 `turn/end.reason.kind='error'`（`no provider/model`），而 `whenIdle()` 仍正常 resolve。会话管理器必须订阅 `turn/end` 并把 error turn 抛成 `SessionTurnError`，否则运行器会把失败当 done 结算（本批次实际踩到并修复）。
- 插件 `apply` 里启动的服务/runner 是异步就绪的；`DispatchRunner` 发现项目/工人后每 idle 工人一条长轮询，等待中的工人不占 claim 连接（reconcile 会停 poller，唤醒后重启）。
- `worker_wait` 的 output schema 不能用 `type: ['string','null']`（DSH `assertSupportedJsonSchema` 只接受单 type），未指定超时返回空字符串。
- 租约在 `waiting` 时由 runner 先 settle done 再上报 waiting；因此「等待不占名额」成立（验收 7），但长 turn 的租约心跳仍未实现（见 P2 遗留）。

## 10. P2 T2.9 端到端实测（2026-12-05）

> 环境：DSH 0.2.1-rc.2 · 独立 `$DSH_HOME` + `$IFLOW_HOME` · 真实 `@iflow/plugin`（服务/runner/tools 全自动）· `deepseek-account/deepseek-flash`。项目 `maxConcurrentWorkers=3`；3 个长任务 + 第 4 个短任务 + 1 个 HR 工人。

| 验收点 | 结果 | 实测 |
|---|---|---|
| 1 并发上限/排队 | PASS | 3 个长任务同时持有租约（`maxActive=3`）；第 4 个请求 `status=queued` 且 `activeLeaseCount=3`；一个长任务完成后第 4 个被 lease 并执行 |
| 3 交接缺字段 | PASS（单测） | `collaboration.test.ts`：缺 `decisions` 等字段 → 400 + 字段路径；未知工人/跨项目 404 |
| 4 日志定位工具调用 | PASS | 真实 HR 会话日志摘要中定位到 `worker_interrupt` 的 arguments/result、`worker_restart` 的 result（isError=false）；分页 raw/导出 NDJSON 由 `session-log.test.ts` 覆盖 |
| 6 同 dedupe_key 10 次 | PASS（单测） | `dispatch.test.ts`：10 次触发只 1 个 request，后 9 次 `deduped=true` |
| 7 等待不占名额/信号唤醒 | PASS（真机） | §9 场景 B/C：waiting 时 `activeLeaseCount=0`；新 interactive 请求把 waiting→idle 并恢复执行 |
| 2 硬重启/冷恢复 | PASS（真机） | HR 调 `worker_restart(mode=hard)` 成功后 worker_session 仍只有 1 条且 sessionId 不变；随后新 request 在同 session 完成（turn=2、events=30） |
| 5 插件被杀/TTL 回收 | PASS（单测/集成） | `dispatch.test.ts` 覆盖 TTL 回收、启动对账、晚到 settle 不复活；未做真机 kill 插件进程 |
| 8 waiting 超时 attention | PASS（单测） | `session.test.ts`：wait 30ms 后 `attention(timeout)`；未做真机等待超时走查 |
| 9 乱序 status_version | PASS（单测） | `worker.test.ts` + `workers.test.ts`：stale 上报 409，状态不回退 |

**结论**：P2 的调度闭环、并发/排队、等待释放、硬重启/冷恢复、日志索引均有可复核证据；验收 5/8 为单测/集成覆盖，未做真机故障注入，留 P7 混沌阶段补齐。临时目录已清理（失败诊断目录亦手动删除），日用 GUI 未参与。
