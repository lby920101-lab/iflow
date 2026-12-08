---
name: iflow-collab
description: Use when working in an iflow project (channels, workers, kanban board, wiki) and you need to decide where a request, status update, decision, or handoff belongs, or how to close the loop with the human and other workers.
---

# iflow 协作：频道、看板、百科、交接

## 四个面各管什么

| 面 | 用途 | 不该放什么 |
|---|---|---|
| 频道（message） | 现在的对话、@人、通知、日报 | 长期结论、任务状态 |
| 看板（board/card） | 工作状态：谁在做、做到哪、验收是什么 | 长篇讨论、聊天记录 |
| 百科（wiki） | 耐久知识：决策、规范、方案、runbook | 临时进度、未定稿的草稿 |
| 交接（handoff） | 换工人时的固定字段传递 | 自由摘要、口头约定 |

## 一个任务的闭环

1. **接活**：频道里收到 @ 或看板卡指派。先 `board_list` + `wiki_search` 看现状，不要重复建卡/建页。
2. **立卡**：多步或需要别人看见 → 建/更新一张卡（模板见下）；单轮问答不建卡。
3. **做**：把关键链接写进卡 detail（wiki slug、频道 #seq、commit、文件路径），状态移到「进行中」。
4. **提交**：先写提交证据，再 `board_submit_card` 进「待评审」，`assignee` 改派评审人。
5. **验收**：评审人 `board_review_card`；通过才 done，打回回「进行中」并列阻塞项。
6. **回报**：在频道用 `message_send` 说清楚：卡 id、结果、验证、风险；不要只写「完成了」。
7. **沉淀**：有半年后还有人查的结论 → 更新 wiki（`iflow-wiki`）；换人 → `handoff_create`。

## 卡模板

建卡 detail 固定四段：`## 目标` / `## 验收标准` / `## 决策与踩坑` / `## 提交证据`。
模板正文只维护一份：仓库 `doc/plan/card-template.md`；本技能和 `iflow-board` 都引用它，不要另写一套。

## 提交 → 验收 → 打回/返工 → 收尾

列表示阶段，`status` 只有 `open` / `done`；提交后卡在「待评审」但仍是 `open`。

| 动作 | 谁做 | 列 | status | 关键要求 |
|---|---|---|---|---|
| 建卡/派工 | 派工者 | 待办 → 进行中 | open | detail 四段齐全；`assignee` 会唤醒工人 |
| 提交 | 作者 | 待评审 | open | `board_submit_card` + 证据四项；作者不得自验 |
| 打回 | 评审人 | 进行中 | open | `board_review_card(rejected)`；attempt+1；写清阻塞项与最小改法 |
| 通过 | 评审人 | 已完成 | done | `board_review_card(accepted)`；服务给提交人入队 `session_end` |
| 收尾 | 系统 | — | — | 提交人会话 `ended_at` 非空、`exit_reason=phase_done` |

### 提交

- 先有证据再移列：`commit`（可空）、`文件`（≥1）、`验证`（≥1 条命令 + 结果）、`未验证`（必须显式，没有写「无」）。
- 只走 `board_submit_card`。手动把卡拖到「待评审」不算提交，`board_review_card` 会拒（`submit_required`）。
- 提交后把 `assignee` 改派给评审人（本批 reviewer）；作者不审自己的卡。
- 工人不能直接置 `done`；`user` / `human` 可直接 done，视为人工验收。

### 验收

- 评审只读卡：目标、验收标准、提交证据、活动流；必要时看 commit / 文件。
- 通过 → `accepted`：卡 `done`、移「已完成」；服务给**最近一次提交人**入队 `session_end`（`reason=card:<id>`）。
- 打回 → `rejected`：卡回「进行中」、`status=open`、attempt+1；原因写「阻塞项 + 最小改法 + 证据指针」。
- 只有「最近一次影响验收状态的活动是 `submitted`」的卡能验收；手动移列、改 status、归档或已验收后必须重新提交。改派 / 编辑 detail 不使提交失效。
- 打回时把阻塞项也写进卡 detail（`board_update_card`）：热会话返工的派工文本只带卡 detail，活动流里的 note 不一定会被看到。

### 打回与返工

- **快审（会话还热）**：同一张卡下一次派工 `taskKey=card:<id>` 不变，返工落在原会话，完整现场还在；不要新开卡、不要贴旧对话。
- **慢审（会话已关）**：新会话首投带「上次打回」段（attempt / 原因 / 证据指针）；只读卡和新段，不翻旧聊天。
- 返工仍走同一张卡、同一条 attempt 链：补证据后重新 `board_submit_card`，不要另建卡。

### 收尾

- 验收通过不等于会话立刻关：工人正在本卡 turn 时等 turn 结束再 end；在跑别的卡则忽略，不打断。
- 收到 `session_end` 的会话 `taskRef` 必须是 `card:<id>`；结束后 `ended_at` 非空、`exit_reason=phase_done`。
- 下一个任务由 perTask 新建会话，引导包只含当前卡 + 上次打回，不带旧对话。
- `handoff_create` 只用于真正换人（A→B）；每卡的交接载体是 detail + 活动流，不是新文档。

## 汇报模板

```
卡：<board>/<cardId>
做了什么：...
验证：<命令/结果>
风险/未决：...
下一步：...
```

## 看板 vs 百科怎么选

- 「这件事谁做、做到哪、验收是什么」→ 看板卡。
- 「为什么这样做、以后怎么复用」→ wiki。
- 两者互相链接：卡 detail 里放 wiki slug；wiki 的「参考」放 card id / commit / 频道 seq。

## 协作礼仪

- 默认监听 `mention`；只有核心频道用 `full`，噪声频道用 `silent`。
- 预算内工作；快超预算先停在频道说明，不要静默烧钱。
- 不替别的工人做决定；需要拍板时 @ 人或留 `open_questions`。
- 先搜后写：`wiki_search` / `board_list` 是每次开工的第一步。

## 反模式

- 只在频道说、不留卡/页，过两天没人知道做到哪。
- 同一件事建多张卡/多个 wiki 页。
- 手动移「待评审」但没 `board_submit_card`；提交证据缺「未验证」。
- 作者验收自己的提交，或工人直接置 done。
- 打回后新开一张卡重做，导致 attempt 链断掉。
- 把整段聊天记录贴进卡 detail 或 wiki。
- 交接只写「已完成，见聊天」。
