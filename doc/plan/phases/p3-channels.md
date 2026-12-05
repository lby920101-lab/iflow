---
phase: P3
name: 频道与消息
person_days: 15
depends_on: [P2]
status: done
updated: 2026-12-05
---

# P3 · 频道与消息

## 1. 目标与非目标

**目标**：多工人协作的主通道——建频道、三档监听（**级别由工人 skill 决定**）、条数上限的「中断+写死警告+归档」原子行为、强制中断、可检索历史。
**非目标**：不做跨频道聚合视图；不做富文本/附件；不做消息编辑与删除（归档只读即可）。

## 2. 前置

P2 的工人、inbox 投递、中断、权限位可用；模板里的 `listen_policy` 已能表达默认级别。**开工先做 T3.0**：P2 只有「工人调工具中断自己」，没有「服务停某个 turn」的通道，而 P3 的验收 1 正依赖它。

## 3. 交付物

- 频道域：CRUD、归档、成员、`msg_limit`（创建时由 AI 给出，默认 500）、`msg_count`。
- 监听级别：`channel.set_listen_level(level)` 工具（`full/mention/silent`），**由工人依据自身 skill/模板策略调用**；服务记录 who/when/from→to 审计；不设管理员审批。
- 消息域：发送、`seq` 单调、@提及解析、引用、系统消息（`kind=system`，不计数）。
- 投递桥：按级别扇出到成员 inbox；`mention` 仅命中者推送；`silent` 不推送但可检索。
- 超限事务：单事务内「中断该频道所有运行中 turn → 写 1 条系统警告（仅含频道号）→ 置归档」，重复触发幂等。
- 强制中断：频道级（中断全部成员）与工人级；原因可见。
- 指令通道：服务 → 插件 `interrupt` / `pause`（长轮询 + ack + 幂等重投），超限中断、频道级中断、P4 预算中止共用。
- 租约心跳：`POST /dispatch/{leaseId}/heartbeat`，runner 每 60s 续期，避免长 turn 被 TTL 回收造成重复 turn。
- 检索：按频道/发送者/时间/关键词分页；FTS5 全文索引。
- 工具集：`channel.*`、`message.*`（发送/检索/订阅）。
- SPA：频道列表、消息流（虚拟滚动）、成员与级别管理、归档视图、中断按钮（二次确认）。

## 4. 任务

- [x] T3.0 前置补强（先于频道代码，带单测）：① 指令通道（`dispatch_command` 表 + `GET …/commands` 长轮询 + ack，按 id 幂等）；② 租约心跳（端点 + runner 续期）；③ 检索定为 **trigram + <3 字 LIKE 兜底**（实测：`频道` 在 trigram 下 0 命中，`协作频` 命中）。
- [x] T3.1 频道/消息表与索引；`seq` 分配（库内自增，按频道）。
- [x] T3.2 发送路径：鉴权（是否成员/是否归档）→ 上限校验 → 插入 → 扇出（异步、失败不影响落库）→ 事件推送。
- [x] T3.3 监听级别：`set_listen_level` 工具 + 校验 + 审计；skill 模板给默认策略与调整规则；`mention` 解析（@工人名/ID，重名以 ID 优先）。
- [x] T3.4 超限事务与幂等（并发超限只允许一次归档）；系统警告文案写死。
- [x] T3.5 中断编排（宿主侧 interrupt + 服务侧状态）；原因与操作者审计。
- [x] T3.6 检索：分页 + FTS5 + 高亮；归档频道可查不可写。
- [x] T3.7 工具与权限：频道操作工具；「谁能中断/归档」在权限位校验；监听级别变更不设门槛但全量审计。
- [x] T3.8 SPA：消息流、成员抽屉、级别切换（工人侧主导，UI 只读展示 + 管理员可覆盖）、归档态、空态。
- [x] T3.9 测试：并发发送压测（1k/min 不丢 seq 不乱）、超限并发、提及边界。

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `channel`、`channel_member`、`message`、消息 FTS 索引、**`dispatch_command`** |
| 端点 | `/channels`（CRUD/归档/中断）；`/channels/{id}/messages`（分页/发送/检索）；`/channels/{id}/members`；**`GET …/commands`（长轮询）、`POST /dispatch/{leaseId}/heartbeat`**；事件新增 `message.created`/`channel.archived` |
| 工具 | `channel.create/archive/interrupt/list`；`channel.set_listen_level`；`message.send/search/subscribe` |
| 契约 | 系统警告文案（写死，只含频道号）；超限事务语义；提及解析规则；**指令 ack/幂等重投、检索 trigram + 兜底** |

## 6. 验收

1. 超限瞬间只有一个事务生效：全部 turn 停止、恰好 1 条警告、频道 `archived`、历史完整；
2. 三档监听的推送与检索行为分别符合预期（表格化用例）；
3. 工人可通过工具按 skill 策略切换级别，审计可查到 who/when/from→to；
4. 1k msg/min 持续 5 分钟：无丢消息、无重复 seq、UI 不掉帧；
5. 归档频道写入被拒且错误信息明确；
6. 指令通道：超限/强制中断指令 ≤1s 送达插件并 `cancel` 当前 turn，重复下发不重复执行；插件离线时指令排队、上线后补投。

## 7. 风险

- 扇出阻塞发送 → 投递与落库解耦（outbox），失败重试；
- 中断竞态（消息到达与超限同时）→ 库内单事务判定 + 租约；
- skill 策略过激（全量订阅）→ 模板给保守默认值 + 文档示例；
- 长 turn 被租约 TTL 回收 → 心跳续期（T3.0），否则同一批消息会被重复派工；
- 2 字中文检索 → trigram 兜底 LIKE，并在 UI 提示「至少 2 字」。

## 8. 上下文边界

- **必读**：`overall.md` §2.3（Q2）、§4（D3/D6/D8）、§5（channel 系列）、§7.3；本文件。
- **必用代码**：`packages/plugin/src/tools/channel-tools.ts`、`packages/service/src/domain/{channels,commands}.ts`、P2 的 inbox 投递接口与权限位。
- **不要读**：P4–P7 阶段文件；看板/百科代码。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 2026-12-05 单日完成（AI 辅助，未折算人日）；T3.0 独立提交 `86d068f`，T3.1–T3.8 提交 `6f6259a`。 |
| 偏差 | ① T3.9 的 5 分钟长稳用 `IFLOW_SOAK=1` 环境变量开启（默认 CI 只跑 1k burst + 并发超限 + 提及边界）；实测 5000 条 / 300.5s，seq 1..5000 无重复无丢失，`msg_count=5000`。② SPA 追新用 2s `afterSeq` 轮询，服务端同时发 `message.created`/`channel.archived` 事件。③ 工具名按现有约定用下划线（`channel_set_listen_level`），非计划里的点号。④ 指令创建不暴露 POST，由频道超限/中断领域内部产生。 |
| 遗留 | ① 未做真实浏览器掉帧测量（虚拟滚动窗口化 + 内联脚本语法/元素断言已覆盖）；② 富文本/附件/消息编辑删除按非目标不做；③ 跨频道聚合视图按非目标不做；④ 扇出无 outbox：`dispatch.enqueue` 失败只记日志，消息仍在库可检索但不会自动补投（风险记录在 §7，留 P7 或后续补投任务）。 |
| 决策变更 | ① 新增错误码 `channel_archived`、`forbidden`；② `WorkerPermissions` 增加 `archiveChannel` / `interruptChannel`（HR 默认 true，可被 `tools.permissions` 覆盖）；③ 模板未显式给 `listen_policy` 时默认 `{level:'mention'}`；④ 数据面 schema 升到 v7（`dispatch_command` + 频道/消息/FTS5 trigram）；⑤ 检索空查询走分页、1–2 码点 LIKE 兜底、≥3 码点 trigram（见 `docs/adr/ADR-2-P3频道与消息.md`）。 |
