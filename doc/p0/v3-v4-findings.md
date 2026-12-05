# P0 · V3 / V4 技术验证结论

> 证据：`doc/p0/evidence/v3.json`、`doc/p0/evidence/v4.json`（均由脚本生成，含逐步日志、事件计数、宿主命令）。
> 实跑：2026-12-05，DSH 0.2.1-rc.2，iflow-dev（deepseek-account / deepseek-flash）。

## 1. 验证命令

```pwsh
node spike/v3/run.mjs   # 默认 6113：create → followup → steer → interrupt → resume
node spike/v4/run.mjs   # 默认 6114：两个 turn，采集 usage / model / 耗时
```

两者都不改 profile：用 launcher 的 `--patch spike/v{3,4}/.iflow-data/patch-v*.yml` 叠加一层，
把 `file:///D:/coding-is-fun/iflow/spike/v3/plugin/index.js` 临时挂进 iflow-dev（`spike/v3/plugin/package.json`
仅为声明 `"type":"module"`）。脚本等 `[iflow-v3|v4] {"step":"done"}` 后 `proc.stop()` 并轮询端口释放。

## 2. V3 实测结论（逐条对验收）

| 子项 | 结果 | 实测 |
|---|---|---|
| V3.1 程序化创建 | **PASS** | `ctx.agents.create({ sessionId, meta:{cwd}, agentOptions:{provider,model} })`；`agent.id === sessionId`，header 的 cwd 为 `.../spike/v3/.iflow-data/v3-work`；耗时 ~5ms |
| V3.2 投递并取回复 | **PASS** | 消息用与 `createUserMessage` 等价的字面量（`{id, role:'user', content:[{type:'text',text}], source}`），未 import 任何 `@deepseek-ai/*`；`whenIdle()` 后拿到 150+ 字回复 |
| V3.3 steer | **PASS** | `followup` 立即 `steer`，调用时 `agent.status === 'running'`；同一 turn 产生 **2 个 step / 2 条 assistant/message**，steer 文本出现在该 turn 的 `user/message`（seq 29） |
| V3.4 interrupt | **PASS** | step 流式进行中 `cancel({kind:'user'},{keepInbox:true})`，`turn/end.data.reason = {kind:'aborted', reason:{kind:'user'}}`，turn 从开始到结束 433ms |
| V3.5 冷恢复 | **PASS（附注）** | `dispose()` 后 `ctx.agents.resume({resumeSessionId})`：持久历史 33 条全部原 seq 还原（前缀一致），**另加 1 条 `session/end-seed` 边界事件**（seq 33），故条数为 33→34 而非相等；恢复后投递成功（turn 3 回复“继续”，历史 44 条） |
| V3.6 事件可观测 | **PASS** | 事件计数：`turn/start`3、`step/start|end`4/4、`assistant/message`4、`user/message`5、`request/header`2、`turn/end`3；中断的 turn 有 `turn/end` 且 assistant/message 为空文本、无 usage |
| 与 agent-team 关系 | 结论 | **参考不依赖**：`ctx.agents.create/resume` + `followup/steer/cancel` 已覆盖工人会话；Team 额外要求“存活调用者/成员身份/上限”，P1 不直接依赖 |

说明：本验证**未挂 preset**（create 无 preset 参数；挂载需 `setup` 里 `agentPresets.mount`）。裸会话可正常对话；
权限三件套由宿主自动落盘（`permission/preset`、`sandbox/mode`、`approval/policy` 各 1 条）。

## 3. V4 实测结论（逐条对验收）

| 子项 | 结果 | 实测 |
|---|---|---|
| V4.1 usage 订阅 | **PASS** | `ctx.on('session/event')` 与 `agent.ctx.on('session/event')` 各收到 2/2 条 `assistant/message`，distinct seq=2；`event.data.usage` 字段为 `inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens/totalTokens` |
| V4.2 每 step 的 model | **PASS** | 2 个 step 均取到 `deepseek-account/deepseek-flash`；数据源 `assistant/message.data.message.source.model`（备用源 `request/header.data.header.config.model` 同时存在） |
| V4.3 每 step 的耗时 | **PASS** | turn1: step 1068ms / llm 1066ms；turn2: 377ms / 376ms。用相邻事件 `time` 差（`step/start → step/end`、`step/start → assistant/message`）；`event.data` 内无时长字段 |
| V4.4 幂等键 | **PASS（部分）** | 实测 `sessionId+seq` 26/26 唯一；无重试时 `sessionId+turn+step` 2 键对 2 行、同 step 最大 1 行；`llm/retry`=0。**重试导致重复未实测**（未诱导失败） |
| V4.5 与投影交叉校验 | **PASS** | `sessionProjections.snapshot()`：`uncachedInputTokens=987`、`outputTokens=4`、`cacheReadTokens=1280`，恰等于两条 usage 之和；`sessionStats.llmMs=1442` = 1066+376，`ttftMs=1379` |

取值要点：`usage.totalTokens` **含** cacheRead/cacheWrite（339+2+512=853），不能按 input+output 理解；
被取消的请求落 `assistant/message` 但 `usage` 缺失，成本统计会漏。

## 4. 与 doc/p0/dsh-agent-api.md 不一致 / 需补充之处

1. §3/§4 未提 resume 会追加 `session/end-seed`：冷恢复后事件数必然 +1，验收不能用“条数相等”，应比对前缀 + 识别该边界事件。
2. §4 称“失败/取消的 attempt 走 assistant/attempt”：实测取消时若流已产生 block，会落一条 `assistant/message`（`interrupted:true`、空文本、无 usage），并非只走 `assistant/attempt`。
3. `usage.totalTokens` 的口径（含 cache 读写）文档未说明；计费/展示需显式约定。
4. `agent.status` 在 turn 运行中为 `'running'`、空闲为 `'idle'`，可作 steer/interrupt 的时序判据（文档未列）。
5. 其余（create/resume 字段、`cancel` 语义、`session/event` 双口径、seq 幂等结论）与文档一致。

## 5. 剩余风险 / 未验证

- **preset / 工具 / 系统提示词未挂载**：工具调用、权限审批、compaction 全链路未验证；resume 后是否需在 `setup` 重挂 preset 未验证（doc 提示需要）。
- **interrupt 只到 turn**：无 step-only 中止；本次用“等 step/start + 400ms”的启发式，真实产品需按业务信号取消。
- **重试重复未诱导**：无 `llm/retry` 样本，`attemptOrdinal` 只存在于实时帧、不落盘；去重必须用 `sessionId+seq`。
- **长会话 / 压缩后统计完整性未验证**（按要求本次不做），仅验证 2 个短 turn。
- 样本量小（V3 一轮多步、V4 两轮）；并发多 agent、多 turn 交错未压测。
- 会话写入真实 `~/.dsh/sessions`，spike 产生的会话未清理；端口 6113/6114 已确认释放。
