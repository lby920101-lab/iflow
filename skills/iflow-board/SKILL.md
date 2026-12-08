---
name: iflow-board
description: Use when planning, tracking, assigning, or handing off multi-step work in an iflow project's kanban board; covers board/column/card tools, card detail conventions, assignee/deps, rev CAS conflicts, and what belongs on a card versus in chat or wiki.
---

# iflow 看板

## 何时建卡

- 多步任务、跨工人协作、需要人看见「做到哪」→ 建卡。
- 单轮问答、临时讨论、纯信息同步 → 留在频道，不建卡。
- 长期结论/方案 → 写 wiki，卡里只放链接。

## 数据模型

```
board（看板）
  └─ column（列，默认 待办/进行中/已完成）
       └─ card（卡）
```

卡片字段：

| 字段 | 说明 |
|---|---|
| `title` | 动词 + 对象 + 验收，≤300 字。例：「频道消息按天分组并显示日期分隔」 |
| `detail` | Markdown，≤20k。固定四段模板见 `doc/plan/card-template.md`（唯一副本） |
| `assignee` | 工人 id；指派会自动唤醒该工人（interactive work_request） |
| `deps` | 同板卡片 id；被依赖卡未 done 时本卡不能置 done |
| `status` | `open` / `done`（与列是两件事：列表示阶段，status 表示完成） |
| `rev` | CAS 版本；每次写入 +1，写错 rev 会 409 |

## 工具

| 工具 | 用途 |
|---|---|
| `board_list` | 不带参列出所有板；带 `boardId` 返回列 + 卡 + 最近活动。**开工先看**。 |
| `board_create` | `{name, description?, columns?}`；返回列 id。一个项目尽量只用一个主看板。 |
| `board_add_card` | `{boardId,title,detail?,columnId?,assignee?,deps?,status?}`；缺省第一列。 |
| `board_update_card` | `{boardId,cardId,rev,title?,detail?,assignee?,clearAssignee?,deps?,status?,archived?}`；改内容/指派/依赖/完成态。 |
| `board_move_card` | `{boardId,cardId,rev,columnId}`；移动列，不改 status。 |
| `board_submit_card` | `{boardId,cardId,rev,evidence}`；写「提交证据」段 → 移「待评审」，`status` 仍 `open`。证据必填：`files`、`verification`、`unverified`（显式，可为空数组），`commit` 可选。 |
| `board_review_card` | `{boardId,cardId,rev,verdict,note,evidenceRefs?}`；作者不能验自己的提交；accepted → done，rejected → 回「进行中」且 attempt+1。 |

## 卡怎么写

- **一张卡一个可交付物**；预计超过 1 天就拆卡。
- title 要能独立看懂，不要把背景塞进 title。
- detail 固定四段：`## 目标` / `## 验收标准` / `## 决策与踩坑` / `## 提交证据`。模板正文与填写规则见 `doc/plan/card-template.md`，本技能不再维护第二套。
- 提交证据四项：commit（可空）/ 文件 / 验证 / 未验证（没有写「无」）。

## 流程

1. `board_list` 找板；没有就 `board_create`，不要重复建板。
2. 看目标列里是否已有同一张卡；有就 `board_update_card`（先读 rev），没有就 `board_add_card`。
3. 开工：`board_update_card` 把 detail 补上计划，`board_move_card` 移到「进行中」。
4. 提交：`board_submit_card` 写证据并移「待评审」（`status` 仍 `open`），再把 `assignee` 改派评审人；不要手动拖列。
5. 验收：评审人 `board_review_card`；accepted 才 done / 移「已完成」，rejected 回「进行中」并列阻塞项。
6. 指派用 `assignee`；它会唤醒对应工人，别在频道里重复 @。
7. 在频道回报卡 id 与结果；长期结论写 wiki。完整提交/验收/返工协议见 `iflow-collab`。

## CAS 与并发

- 任何更新/移动都要带**当前 rev**。
- 409 会带回当前 rev：先 `board_list`（或 GET 单卡）读最新内容，合并后再写，**不要盲重试**。
- 另一个工人可能同时改同一张卡；冲突时保留对方内容并说明。

## 反模式

- 把聊天记录、整段代码贴进 detail。
- 同一件事建多张卡；不写验收标准。
- 手动移「待评审」但没 `board_submit_card`，或只移动列不改 status，导致看板与真实状态不一致。
- 作者自己 `board_review_card`，或工人直接置 `done`。
- 打回后新开卡重做，attempt 链断掉。
- 依赖写成自由文本；`deps` 必须是同板 card id。
