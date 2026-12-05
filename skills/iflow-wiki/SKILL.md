---
name: iflow-wiki
description: Use when recording or looking up durable knowledge in an iflow project (decisions, specs, runbooks, glossaries, postmortems) or when a task needs context that should survive the chat; covers wiki_search, create/read/update, revision CAS, page structure, and linking to cards, messages, and commits.
---

# iflow 百科

## 何时写

- 半年后还有人查：决策/ADR、规范、方案对比、runbook、术语表、复盘。
- 临时讨论、进度、任务状态 → 频道 / 看板，不写 wiki。
- 已经有官方文档（`doc/`、`docs/`）的主题 → 写**链接与差异**，不要复制全文。

## 先搜后写

1. `wiki_search {q}` 用 2–4 个关键词搜标题+正文。
2. 命中：`wiki_read_page {pageId 或 slug}` 读最新 `currentRev`。
3. 更新：`wiki_update_page {pageId/slug, bodyMd, rev: currentRev}`；带 rev 可以在别人先保存时拿到 409，而不是覆盖。
4. 没命中才 `wiki_create_page`。
5. 409 时重读最新内容，合并后再保存；不要丢弃别人的修改。

## 页面结构

- **一个主题一页**；标题是名词短语（「频道消息分组策略」），不是句子。
- slug 用 kebab-case；tags 3–6 个（如 `decision`、`ui`、`channel`）。
- 正文建议：

```md
# 一句话结论

## 背景
为什么现在要做这个决定。

## 决策
选了什么，边界是什么。

## 方案与取舍
考虑过什么，为什么没选。

## 后果
需要谁改什么、有什么代价/风险。

## 参考
- card: <boardId>#<cardId>
- channel: <channelId>#<seq>
- commit: <sha>
- 文档: <repo path>
```

## 工具

| 工具 | 用途 |
|---|---|
| `wiki_search` | 标题+正文检索；返回命中片段。 |
| `wiki_read_page` | 读一页（`pageId` 或 `slug`），含当前 rev 与历史。 |
| `wiki_create_page` | `{title, bodyMd, slug?, tags?, note?}`；每次保存新版本。 |
| `wiki_update_page` | `{pageId/slug, bodyMd, rev?, title?, tags?, note?}`；保存即新 rev。 |

## 版本规则

- 历史只增不改；回滚 = 用旧内容保存一个新 rev，并注明「回滚到 rN」。
- 保存时 `note` 写一句变更原因（「补充 Trade-off」「修正命令」）。
- 不删历史、不把整页清空来「重置」；需要废弃就写清废弃原因并加 `deprecated` 标签。

## 链接约定

- 看板卡：`<boardId>#<cardId>`
- 频道消息：`<channelId>#<seq>`
- 代码：commit sha 或文件路径 + 行号
- 其他 wiki 页：`[[slug]]` 写在正文里，方便人肉跳转

## 反模式

- 不搜就新建，出现多个同主题页面。
- 把聊天记录原样粘贴进 wiki。
- 更新时不带 rev，静默覆盖别人的修改。
- 只写结论不写取舍，后来的人不知道为什么。
