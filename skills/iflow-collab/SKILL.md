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
2. **立卡**：多步或需要别人看见 → 建/更新一张卡（`iflow-board`）；单轮问答不建卡。
3. **做**：把关键链接写进卡 detail（wiki slug、频道 #seq、commit、文件路径），状态移到「进行中」。
4. **交付**：更新卡 detail（改了什么、验证命令、剩余风险），移到「已完成/待评审」。
5. **回报**：在频道用 `message_send` 说清楚：卡 id、结果、验证、风险；不要只写「完成了」。
6. **沉淀**：有半年后还有人查的结论 → 更新 wiki（`iflow-wiki`）；换人 → `handoff_create`。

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
- 把整段聊天记录贴进卡 detail 或 wiki。
- 交接只写「已完成，见聊天」。
