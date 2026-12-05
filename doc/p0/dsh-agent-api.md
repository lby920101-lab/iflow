# 宿主插件里程序化创建 / 驱动 AI 会话（DSH 0.2.1-rc.2）

> 证据：`.dsh-extract/pkgs/@deepseek-ai/` 各包解包后的 `lib/*.js`，行号即该文件行号；包内未附 `.d.ts`，签名按 JSDoc + README + 真实调用点还原。
> **没有** `ctx.agent` / `ctx.session` 单数服务：会话对象是 `handle.agent.session`，agent id 恒等于 session id（`dsh-agent/lib/index.js:514`）。

## 0. 服务名
| 用途 | 服务 | 证据 |
|---|---|---|
| Agent 创建 / 注册 / 恢复 | `ctx.agents` | `dsh-agent/lib/index.js:332` |
| 裸 Session 存储 | `ctx.sessions` | `dsh-session/lib/index.js:1772,1799` |
| 投影（token / 统计） | `ctx.sessionProjections` | `dsh-session-projection/README.md:58` |
| 子 Agent（含冷恢复） | `ctx.subagents` | `dsh-subagent/lib/index.js:2992` |
| 预设 / 权限 / 默认模型 / 计量 | `ctx.agentPresets` `ctx.permissionPresets` `ctx.agentDefaultModel` `ctx.tokenMeter` | `agent-preset-registry:451`、`permission-presets:344`、`agent-default-model/README.md:53`、`token-meter/README.md:36` |

## 1. 创建会话
签名：`ctx.agents.create(options) → Promise<AgentHandle>`，`AgentHandle = { agent, dispose(): Promise<void> }`（`dsh-agent-loop/lib/index.js:1783-1799`，`dispose` 实现在 `:1740`）。

```js
// dsh-agent/lib/index.js:453（resume 同形，:466）
async create(options) {
  const ownerCtx = this.ctx;
  const { target } = this.requireFactory();
  const receiver = getTraceable(ownerCtx, target);
  return Reflect.apply(target.createAgent, receiver, [ownerCtx, options]);
}
```

工厂实现 `dsh-agent-loop/lib/index.js:1893`，`options` 字段：

| 字段 | 类型 | 证据 / 说明 |
|---|---|---|
| `sessionId` | string（可省） | 同时是 agent id；`:1894`，省略时 store 生成 `session-<n>`（`dsh-session/lib/index.js:1801-1804`）|
| `meta` | object | 落 `SessionHeader`：`cwd`、`parentSession`、`agentPreset`、`isSeeded`、`origin`、`delegationDepth`、`createdAt`（`dsh-session/lib/index.js:1818-1828`）；`cwd` 必须绝对路径 |
| `seed` / `inheritedEventCount` | event[] / number | fork 或接管历史及继承切点；`:1895,1897` |
| `agentOptions` | `{ provider, model, reasoningEffort?, maxTokens? }` | `:1909`；缺省由 `agent/request` 瀑布（`dsh-agent-default-model`）解析 |
| `setup` | `(agentCtx, agent) => void \| Promise` | 发布前组装作用域工具 / 提示词 / 预设；调用点 `:1931`，真实示例 `dsh-subagent/lib/index.js:1796-1808` |
| `parentAgent` / `signal` | Agent / AbortSignal | 运行时父子关系（非持久 lineage）/ 创建期取消；`:1909,1902` |

```js
const handle = await ctx.agents.create({
  sessionId: 'my-session-1',                      // 可省略，store 会生成 session-<n>
  meta: { cwd: 'D:\\coding-is-fun\\iflow' },       // 绝对路径
  agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
  setup: async (agentCtx, agent) => {
    await agentCtx.get('agentPresets')?.mount(agentCtx, 'standard')      // 见下
    await agentCtx.get('workingDirectory')?.set(agent, 'D:\\work', undefined)
  },
})
const agent = handle.agent
await handle.dispose()   // 停 loop、注销、结束 scope
```

- **preset**：`create()` 无 `preset` 字段。① `meta.agentPreset` 只写 header/投影，真正挂载须在 `setup` 调 `ctx.agentPresets.mount(agentCtx, id)`（`dsh-agent-preset-registry/lib/index.js:686`，返回 `{ id }`）；② 未开轮次的会话可 `ctx.agentPresets.select(agent, id)`（`:750`），已开轮次抛 `agent-preset/locked`（`:753`）。子 agent 官方写法：`:377` 显式选、`:381` `composeFrom` 继承父。
- **permission / sandbox**：无 create 参数。新建会话由 `dsh-permission-presets` 自动钉默认并记录 `permission/preset`（`README.md:64`）；切换 `ctx.permissionPresets.set(session, name)`（`lib/index.js:344`），读取 `current(session)`（`:291`）。
- 前置：`dsh-agent-loop` 必须已加载，否则抛 `no agent factory registered (load an agent-loop plugin)`（`dsh-agent/lib/index.js:307,441`）。

## 2. 投递 / steer / interrupt
```js
// dsh-agent-loop/lib/index.js:800-821
send(message, target, wakeup) { const wakingAfterAbort = wakeup && this.phase.kind !== "idle" && this.phase.abort.signal.aborted; const resolvedTarget = wakingAfterAbort ? "next-turn" : target; this.inbox.splice(resolvedTarget, Infinity, 0, [message]); if (wakeup) this.wakeDriver(wakingAfterAbort); }
followup(input) { this.send(input, "next-turn", true); }   // 新 turn + 唤醒
steer(input)    { this.send(input, "next-step", true); }   // 下个 step 边界 + 唤醒
inject(input)   { this.send(input, "next-step", false); }  // 只入队，不唤醒
cancel(cause, options = {}) {
  if (!options.keepInbox) { this.inbox.clear(); if (this.phase.kind !== "idle") this.phase.wakeRequested = false; }
  if (this.phase.kind !== "idle") this.phase.abort.abort(cause);
}
```

| 需求 | 调用 | 证据 |
|---|---|---|
| 新用户消息（空闲即开跑） | `agent.followup(createUserMessage({ content, source }))` | `:806` |
| 对运行中 turn 追加指令 | `agent.steer(msg)` | `:809` |
| 静默注入上下文 | `agent.inject(msg)` | `:812` |
| **interrupt**（打断当前 turn、保留排队） | `agent.cancel({ kind: 'user' }, { keepInbox: true })` | `:815`；`dsh-subagent/lib/types/manager.js:159` |
| interrupt 且丢弃排队 | `agent.cancel({ kind: 'user' })` | `:816-818` |
| 等整只 agent 静默 | `await agent.whenIdle()` | `:870` |

- **没有 `agent.interrupt()` 公开 API**：interrupt 语义 = `cancel` + `keepInbox`，且只中止当前 turn，没有单独中止 step 的能力（`dsh-agent/README.md:177`）。`cause.kind` 闭集 `'user' | 'parent' | 'disposed' | 'hook'`（`:731-744`）。
- 消息必须是带 `id` 的 `UserMessage`：inbox 用 `message.id` 去重（`:190-194`），故用 `createUserMessage({ content, source })`（`dsh-llm` 导出，示例 `dsh-experimental-agent-team/lib/index.js:1605`）；`source.kind` 自定（如 `{ kind: 'my-plugin' }`）。
- 返回值为 `void`；受理凭据用 `message.id`（team 包装层即如此，`:1609-1613`）。非本插件创建的 agent：`ctx.agents.get(id)` 返回裸 `Agent`，`dispose` 仍归创建者（`dsh-agent/README.md:117`）。

## 3. 冷恢复（重启后 resume 同一 sessionId）
```js
// dsh-agent-loop/lib/index.js:1969 resumeWith
const id = options.resumeSessionId;                                            // :1970
handle = await persistence.open(id, "write", { signal: fused });               // :1986
const coldRead = await handle.read(0, void 0, { signal: fused });              // :1989
const closers = interruptedTurnClosers(persisted);                             // :1992 崩溃补齐 open turn
preparation = SessionPreparation.create(this.runtime.ctx.sessions.prepare(id, { seed: [...persisted, ...closers], meta: structuredClone(handle.header), inheritedEventCount: handle.inheritedEventCount, eventState: coldRead.eventState }))   // :1994-1999
return await this.setupAndPublish(ownerCtx, id, preparation, options.agentOptions ?? {}, options.setup, options.signal, "resume", owned, options.parentAgent)   // :2012
```

```js
const handle = await ctx.agents.resume({
  resumeSessionId: '57f1f081-d150-452c-838b-9503a2c0fd85',
  agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },   // 可省略，沿用 header 里的 route
  setup: (agentCtx, agent) => { /* 需要时重挂 preset / 工具 */ },
})
await handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }))
```

- 字段名是 `resumeSessionId`（非 `sessionId`）；**不接受** `meta`/`seed`，header 从磁盘读回（`:1996`），历史崩溃的 open turn 由 `interruptedTurnClosers` 补 `step/end`+`turn/end`（`:1992-1993`）。
- 必须有 `sessionPersistence`，否则 `resume` 直接抛错（`:1965`）；同 id 只允许一个写者（`flock(2)` / Windows 命名信号量，`dsh-session-persistence-jsonl/README.md:168`）。
- 磁盘布局：`<root>/--<normalized-cwd>--/<escaped-sessionId>/session.v<N>.jsonl[.zstd]`（`dsh-session-persistence-jsonl/README.md:57-73`），当前 N=4（`dsh-session-format-catalog/lib/index.js:41`）；root 由部署配置，随包组合为 `$DSH_HOME/sessions`。本机实测：`C:\Users\83584\.dsh\sessions\--D-coding-is-fun-iflow--\57f1f081-d150-452c-838b-9503a2c0fd85\session.v4.jsonl.zstd`。
- 列会话用 `ctx.sessionPersistence.list(options)`（`dsh-session-persistence-jsonl/lib/index.js:2603`）、`stat(id)`（`:2570`）；subagent 冷恢复还额外要求 `ctx.sessionQuery`（`dsh-subagent/lib/types/manager.js:1296-1299`）。team 的等价路径是 `steerHostSubagentPrompt(...)` / `ctx.subagents.sendMessage(...)`：对不活跃子 agent 会先 `agents.resume` 再投递（`dsh-experimental-agent-team/README.md:70`、`dsh-subagent/lib/index.js:1809-1815`）。

## 4. usage 采集
**不存在独立的 `usage` 会话事件**，只有三层来源：

```js
// ① 持久层：dsh-agent-loop/lib/index.js:1156-1162（失败/取消的 attempt 走 assistant/attempt，usage 只在 stream 里）
live.settle("assistant/message", () => this.session.append("assistant/message", {
  turn, step, message,
  ...live.usage === void 0 ? {} : { usage: live.usage },
  stream: live.stream
}, { surfaceOp: "append" }).seq);
```

- ② 事件信封 `{ type, seq, time, data }`，`time` = `Date.now()` 毫秒（`dsh-session/lib/index.js:1528-1534`）。
- ③ 实时帧 `agent/assistant-stream`：`start | chunk | end`，带 `attemptId`（`${sessionId}:${attempt}`）、`revision`、`turn`、`step`；`chunk` = `{ index, time, chunk }`，适配器 `{ type: 'usage', usage }` 即 chunk（`dsh-agent-loop/lib/index.js:383-435`、`dsh-llm-deepseek/lib/index.js:2006-2010`）。
- usage 结构 `{ inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, totalTokens? }`（wire 名映射见 `dsh-llm-deepseek/lib/index.js:1821-1833`）；`assistant/message.data` = `{ turn, step, message, usage?, stream }`。

```js
// 1) 全局会话事件（含其他 agent，按 session.id + type 过滤）
ctx.on('session/event', (session, event) => {
  if (event.type !== 'assistant/message' || event.data.usage === undefined) return
  record(session.id, event.seq, event.data.turn, event.data.step, event.data.usage, event.time)
})
// 2) 只看本 agent：agent.ctx.on('session/event', …)（按 session carrier 过滤，dsh-agent-loop/lib/index.js:976）
// 3) 投影读取（O(1)，跨重启稳定）
const { asOfSeq, values } = ctx.sessionProjections.snapshot(session)
values.tokenUsage    // { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
values.sessionStats  // { turns, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens }
ctx.sessionProjections.onChanged(({ key, seq, value }) => {})
```

- `tokenUsage` 字段：`dsh-token-meter/lib/types/usage-projection.js:8-19`；`sessionStats` 口径：`dsh-session-stats/lib/types/projection.js:30-34,109-117`（`llmMs = assistant/message.time − step/start.time`，`ttftMs` 取 stream 首 token 时间）。
- **幂等键**：`sessionId + turn + step` **不唯一**——同一步重试会再写一条 `assistant/attempt`/`assistant/message`，由 `llm/retry`（唯一 `retryId`）与 `llm/retry-started`（`{ retryId, turn, step, retry }`）标记（`dsh-llm-retry/lib/index.js:141-148`；`dsh-token-meter/lib/types/usage-projection.js:92-96` 明说重试 attempt 再加一笔）。可靠键是 **`sessionId + event.seq`**，或 `sessionId + turn + step + attemptOrdinal`（= 该 step 内 `llm/retry-started` 计数 + 1）。`attemptId` 只在实时帧里，**不落盘**（`dsh-agent-loop/lib/index.js:364-365`）。
- 只要总量：`ctx.tokenMeter.measure(session)` → `{ totalTokens, surfaceTokens, nodes }`（README:36）；整 turn 精确值用 `deriveTurnTokenUsage(events)`（README:55）。

## 5. 结论与风险
**结论**：宿主插件只依赖 `ctx.agents` + `dsh-agent-loop` + `ctx.sessionPersistence` 即可；`ctx.subagents` 是"带持久化契约的 continuable 子 agent"包装（`startActivation` `:3036`、`sendMessage` `manager.js:473`、`interrupt` `:132`），`ctx.agentTeams` 又是它之上的一层业务语义。

```js
ctx.agents.create({ sessionId, meta, agentOptions, setup, parentAgent?, signal? }): Promise<{ agent, dispose }>
ctx.agents.resume({ resumeSessionId, agentOptions?, setup?, parentAgent?, signal? }): Promise<{ agent, dispose }>
```

**`dsh-experimental-agent-team`：不值得直接依赖，值得照抄思路。** ① 包名即 experimental，`README.md:12` 自述 "The package is experimental and requires durable session storage"；② 每个方法都要求"精确存活的调用者 Agent"作权威凭据（`:1487,1512`、`README.md:106`），宿主驱动自己的会话得伪造 Team 成员身份；③ 能力被 Team 语义限制：仅 Lead 能 spawn/interrupt（`README.md:64`）、成员名永久不可复用、`maxMembers/maxTasks/maxMessageBytes` 上限（`:1454-1457`）；④ 不提供 usage/成本聚合。照抄四条：运行中 `steer()`、空闲 `followup()`、不活跃目标"先 resume 再投递"（`:1611`）、中断用 `cancel({kind},{keepInbox:true})`。

**风险 / 无公开 API 清单**：
- 无 `agent.interrupt()` → `cancel(cause, { keepInbox: true })`；语义只到 turn，无 step-only 中止（`dsh-agent/README.md:177`）。
- 无 `session/usage` 事件、无 per-turn 计费事件 → 自行按 `assistant/message.data.usage` / 投影聚合，并处理同 step 重试的重复计数（§4）。
- 无 `create()` 的 `preset`/`permission` 参数 → 走 `agentPresets.mount|select` 与 `permissionPresets.set`；相应服务未挂载时 `get()` 返回 `undefined`（可选链静默跳过）。
- `resume` 强依赖持久化后端（`:1965`）；无后端时 `create` 退化为内存态（`dsh-agent-loop/README.md:116`）。
- 本文 API 全部是进程内 Cordis 服务；跨进程宿主请走 SDK/ACP 外形（`dsh-sdk-protocol`、`dsh-sdk-jsonrpc-server`、`dsh-acp`），不要复用这些 handle。
- 行号对应 0.2.1-rc.2 解包产物，升级后需重新核对 `lib/*.js`。
