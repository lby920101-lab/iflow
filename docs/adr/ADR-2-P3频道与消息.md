# ADR-2：P3 频道与消息实现决策

- 日期：2026-12-05
- 状态：**已实现，待评审**
- 基线：`main` @ `T3.1–T3.8` 提交（`feat(shared,service,plugin): T3.1-T3.8 …`）
- 契约源：`doc/plan/overall.md` §3.7 / §4（D3/D6/D8/D15）/ §5；`doc/plan/phases/p3-channels.md`
- 结论一句话：**T3.0 的指令通道、租约心跳、trigram 检索按计划先落地；P3 频道域在 `BEGIN IMMEDIATE` 内完成“中断 + 写死警告 + 归档”，三档监听只影响扇出、不影响可检索性。**

## 1. 范围

本 ADR 记录 P3（频道与消息）的实现取舍，不改变 overall.md 的决策：
建频道、三档监听（full/mention/silent）、@提及、消息 seq、超限原子事务、频道级/工人级强制中断、可检索历史、SPA。非目标仍是不做跨频道聚合、富文本/附件、消息编辑/删除。

## 2. 指令通道（T3.0 / D15）

### 2.1 表与生命周期

`dispatch_command(id, project_id, worker_id, kind, reason, status, created_at, delivered_at, acked_at)`：

```
queued --长轮询取走--> delivered --ack--> acked
                         |
                         +-- 超过重投间隔（默认 10s）--> 再次 delivered
```

- `GET /v1/projects/{slug}/commands?workerId=&waitMs=` 长轮询（默认上限 25s）；无指令返回 **204**，有指令返回 `{items: DispatchCommand[]}`。
- `POST /v1/projects/{slug}/commands/{id}/ack`：重复 ack 幂等，返回 `{command, changed}`；`changed=false` 表示已 ack 过。
- 指令创建是**领域内部行为**（频道超限、频道级中断，P4 预算中止复用），不额外暴露 POST；测试通过仓储层播种。
- 只有 `interrupt` / `pause` 两种 kind；`reason` 必填由调用方保证（超限为 `channel_overflow`，人工中断为操作者给的文案）。

### 2.2 插件侧幂等与执行

- `DispatchRunner` 为**每个可见工人**启动一条指令长轮询，与 claim 轮询独立：运行中的 turn 收不到 claim，但必须能收到 interrupt/pause。
- `handledCommands` 有界集合（最近 512 条）：同一 id 重复投递只补 ack，不重复执行；这是“重复下发不重复执行”的落点。
- `interrupt`：若有本地会话则 `sessions.interrupt()`（`cancel({keepInbox:true})`），随后 ack；无会话则直接 ack。
- `pause`：先中断当前 turn，再上报 `status=paused`（带 CAS 版本）；`paused` 的工人不参与 claim。
- 插件离线时指令保持 `queued`；上线后长轮询取到，满足验收 6 的“排队 + 补投”。

### 2.3 租约心跳（T3.0）

- `POST /v1/projects/{slug}/dispatch/{leaseId}/heartbeat` 返回 `{accepted, reason, lease}`；只续 active 且未过 TTL 的租约，已结算/已过期/已过 TTL 一律 `accepted=false`，不复活租约。
- runner 在 turn 执行期间每 60s 续期；收到 `accepted=false` 时发 `lease-lost` 事件并取消当前 turn，避免服务 TTL 回收后把同一批请求重派给别的工人造成重复执行。
- 心跳本身不写 event_log（60s 一条会把事件流变成噪声）；租约创建/结算/回收已有事件。

## 3. 检索（T3.0 策略 + T3.6 实现）

- FTS5 `message_fts(body, tokenize='trigram')`，rowid 与 `message` 的隐式 rowid 对齐；查询 join 回 `message` 取频道/发送者/时间。
- **≥3 个 Unicode 码点**走 `MATCH "短语"`（内部双引号转义为 `""`，避免 `AND/OR/NEAR/*/:` 被当语法）。
- **1–2 个码点**回退 `LIKE '%q%' ESCAPE '\'`：实测 `协作频`（3 字）trigram 命中、`频道`（2 字）trigram 0 命中，这是 trigram 的窗口盲区。
- 高亮：FTS 路径用 `snippet(message_fts, 0, '[', ']', '…', 12)`；LIKE 路径用纯函数 `highlightSnippet` 生成同形状 `[命中]` 纯文本，不返回 HTML。
- 分页游标是频道内 `seq`：列表默认最新在前（`beforeSeq` 翻旧页），`afterSeq` 升序供追新；检索同样按 seq 游标。`limit` 1–200。
- 归档频道只读但检索路径不检查 status，满足“静默/归档仍可查”。

## 4. 频道域（T3.1/T3.2）

### 4.1 表与 seq

- `channel` 增加实现列 `next_seq`（默认 1）与 `UNIQUE(project_id, name)`；`msg_count` 只统计非 system 消息。
- seq 分配在 `BEGIN IMMEDIATE` 事务内 `SELECT next_seq` + `UPDATE next_seq = next_seq + 1`；并发发送被写锁串行化，避免 `MAX(seq)+1` 的竞态。
- `message(channel_id, seq)` 唯一；消息不再删除，归档只改 channel.status。

### 4.2 发送路径

1. 项目可写、频道存在且未归档；
2. worker 发件人必须是频道成员（403 `forbidden`）；`user` 发件人允许（HTTP 人工入口）；
3. `refs` 必须都在同频道；
4. 上限判定与落库在同一事务；
5. 事务提交后按成员级别扇出到 `work_request`（`source=channel`，`dedupeKey=channel:<messageId>:<workerId>`，重试/重复不会派两次）；
6. 扇出失败只记 warn，不回滚消息；
7. 写 `message.created` 事件（含 messageId/channelId/seq/sender/kind/mentions）。

扇出规则：

| 成员级别 | 是否推送 | 备注 |
|---|---|---|
| full | 全部消息 | 发件人自己不推送 |
| mention | 仅 `mentions` 命中 | 命中者优先级 `interactive`，其余 full 为 `batch` |
| silent | 不推送 | 仍写 FTS，可检索 |

消息正文给工人的格式为「频道名（id）·#seq｜sender: body + 回复请用 message_send」，payload 同时带结构化字段。

## 5. 监听级别与 @提及（T3.3/D3/D8）

- 工具 `channel_set_listen_level(channelId, level)`：只改**调用者自己**的级别，无审批；服务写 `channel.listen_level_changed` 事件（channelId/workerId/from/to/updatedBy/at），同级别重复设置不产生第二条审计。
- `message_subscribe` 是“加入并订阅”的便捷工具：非成员先 POST 成员（默认级别 mention），已是成员则 PATCH。
- 模板默认策略：`TemplateService.create` 未显式给 `listenPolicy` 时写 `{level:'mention'}`；模板工具描述给出调整规则（共享频道 mention、噪声 silent、核心协作 full）。
- @ 解析：`@` 前不能是字母/数字/下划线（排除邮箱）；先按 workerId 精确匹配，再按名字**最长前缀**匹配（支持含空格的名字，后缀必须是词边界）；同名多人视为歧义、不解析（调用方应改用 ID）；返回去重且保持正文顺序。
- 提及候选人取项目内全部工人；实际扇出再按频道成员过滤。

## 6. 超限原子事务（T3.4/D6）

触发条件：非 system 消息将导致 `msg_count + 1 > msg_limit`。同一 `BEGIN IMMEDIATE` 内按序：

1. `UPDATE channel SET status='archived' WHERE status='active'`（CAS）；
2. 仅当 CAS 成功，分配 seq 并插入**恰好 1 条** system 消息；
3. 给所有 `status=running` 的频道成员用 `enqueueCommandInTransaction` 写 interrupt 指令（reason=`channel_overflow`）；
4. 写 `channel.archived`（reason=overflow）、`message.created`、`channel.interrupted` 事件；
5. 提交后唤醒指令长轮询，向调用方返回 409 `channel_archived`。

并发的第二次超限事务看到 `status=archived`，CAS 返回 false，不写第二条警告；因此“并发超限只允许一次归档”。

系统警告文案写死在 `shared/channel.ts`：

```
频道 {channelId} 已达到消息上限，频道已归档。
```

只含频道号与固定文案，不含条数、成员、时间等其他信息。系统消息不增加 `msg_count`，但占一个 seq、进 FTS。

## 7. 中断编排与权限（T3.5/T3.7）

- 频道级 `POST /channels/{id}/interrupt`：给所有 running 成员各入队一条 `interrupt`（reason/actorId 明文），写 `channel.interrupted` 审计事件；返回 `{interrupted, commandIds}`。
- 工人级中断仍走 P2 的 `worker_interrupt` 工具/本地 `sessions.interrupt`；插件收到服务指令后执行取消并上报 idle，服务侧状态由既有状态机收敛。
- 权限位扩展：`WorkerPermissions` 新增 `archiveChannel` / `interruptChannel`，默认仅 HR 为 true，可通过 `tools.permissions` 覆盖。工具层规则：
  - `channel_archive`：频道创建者自己做，或持有 `archiveChannel`；
  - `channel_interrupt`：必须持有 `interruptChannel`；
  - `channel_set_listen_level` / `message_subscribe`：不设门槛（D8），但服务端全量审计。
- HTTP 端点不校验“工人权限位”，因为 SPA 是本地管理员入口；权限位只约束工人工具调用。

## 8. SPA（T3.8）

- 路由：`#/projects/{slug}/channels`（列表/新建）、`#/projects/{slug}/channels/{id}`（消息流/成员/操作）；项目详情页加入口。
- 消息流按固定行高 64px 做窗口化渲染（只渲染可视区附近约 20 行 + 上下 spacer），初始 200 条，滚动到顶部用 `beforeSeq` 加载更早；2s 用 `afterSeq` 追新，靠近底部才自动滚到底。
- 成员抽屉：展示成员与级别，工人侧可通过工具自行调整，UI 的 select 是“管理员覆盖”入口；变更全量审计。
- 归档态：红色 banner、禁用发送/中断/归档；空态覆盖“没有频道”和“频道没有消息”。
- 中断与归档按钮都二次确认（`confirm`）。
- UI 用 2s `afterSeq` 轮询追新，事件流同时有 `message.created` / `channel.archived`；后续可改为直接消费事件流，不影响服务端契约。

## 9. 偏差与遗留

| 项 | 说明 |
|---|---|
| T3.9 五分钟长稳 | 用 `IFLOW_SOAK=1` 环境变量开启 5000 条/5 分钟压测（1000/min）；默认 CI 只跑 1k burst + 并发超限 + 提及边界。 |
| 浏览器实测 | SPA 只做内联脚本语法校验 + 路由/元素断言，未做真实浏览器掉帧测量；虚拟滚动窗口化已实现。 |
| 工具命名 | 计划写 `channel.set_listen_level`，实现用下划线 `channel_set_listen_level`（与现有 `worker_wait` 等工具命名一致）。 |
| 指令创建端点 | 只暴露 GET/ack；指令由领域内部产生，避免把“谁能下令”变成未定义契约。 |
| 命令重投 | `delivered` 超过 10s 重投；同 id 由插件去重。若插件执行成功但 ack 永久失败，会周期性重投（只补 ack）。 |
| 归档频道改名/调成员 | 全部拒绝（409 `channel_archived`）；只保留读与检索。 |
| 消息引用 | 只校验同频道存在；不级联删除/编辑（非目标）。 |

## 10. 验证

- `packages/shared/test/{channel,search}.test.ts`：提及边界、默认值、trigram/LIKE 策略、LIKE/FTS 转义。
- `packages/service/test/commands.test.ts`：指令排队/长轮询/重投/ack 幂等/离线补投。
- `packages/service/test/dispatch.test.ts`：心跳续期、过期/已结算不复活、404。
- `packages/service/test/channels.test.ts`：频道/成员/审计、三档扇出、超限原子性、并发超限、FTS 检索、归档只读、1k 发送、提及歧义、可选 5 分钟长稳。
- `packages/plugin/test/dispatch-runner.test.ts`：心跳、lease-lost 取消 turn、指令执行/ack/去重、pause。
- `packages/plugin/test/channel-tools.test.ts`：创建/归档/中断权限、级别审计、订阅、发送/检索、工具 deny。
- `packages/service/test/ui.test.ts`：内联脚本语法、频道路由与关键 UI 元素。
