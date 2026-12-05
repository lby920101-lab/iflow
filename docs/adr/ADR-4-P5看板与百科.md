# ADR-4：P5 看板与百科实现决策

- 日期：2026-12-05
- 状态：**已实现，待评审**
- 基线：`main` @ `8973d4d`（P5 计划细化）
- 契约源：`doc/plan/overall.md` §2.3（Q1）、§5（board/wiki/work_request）、§7.3；`doc/plan/phases/p5-board-wiki.md`
- 结论一句话：**看板用稀疏 `order_key`（初始 1024、取中点、耗尽才重排整列）+ `rev` CAS；指派/状态变更统一走 `POST /work`（`source=board`、`dedupeKey=card:{id}:{rev}`）；百科每次保存新增 revision、回滚生成新 rev；检索复用 `shared/search.ts` 的 trigram/LIKE 双策略；SPA 先拆壳再插两页，Markdown 双实现用一致性测试锁死。**

## 1. 范围

P5 的 6 个批次（T5.1–T5.8）。不改 overall.md 的决策与验收语义；本文记录实现取舍、补列与偏差。
契约 delta 在 p5 §5 已定稿：`board/column/card` + `wiki_page/wiki_revision` + FTS、两组端点、8 个下划线工具、
CAS 与稀疏 order 语义。实现没有破坏性变更。

## 2. 看板数据模型与稀疏 order（T5.1）

### 2.1 表

v12 新增（`packages/service/src/store/project.ts`）：

- `board(id, project_id, name, description, status, archived_at, created_by, created_at, updated_at)`，`UNIQUE(project_id, name)`；
- `board_column(id, board_id, project_id, name, order_key, created_at, updated_at)`；
- `card(id, board_id, column_id, project_id, title, detail, assignee, deps_json, status, order_key, rev, archived_at, created_at, updated_at)`；
- `card_activity(id, project_id, board_id, card_id, rev, action, actor, detail_json, at)`。

两处命名取舍：

1. 表名用 **`board_column`** 而非 p5 §5 写的 `column`——`column` 是 SQLite 关键字，裸用会让语句进入歧义；
2. 序数列用 **`order_key`** 而非 `order`（同为关键字）。对外契约字段仍是 JSON 的 `order`。

### 2.2 稀疏序算法（纯函数，`shared/board.ts`）

- 追加：空列 `1024`，之后 `last + 1024`；
- 插队：`midpointOrder(left, right)`，两侧都空 → 1024，只有右 → `floor(right/2)`，只有左 → 追加；
- 间隙耗尽（`right - left <= 1`，或头插时 `right <= 1`）→ 返回 `null`，调用方**重排整列一次**再取中点；
- 重排：按当前顺序重新分配 `1024, 2048, 3072, …`；只改 `order_key`，**不 +rev、不改 `updated_at`**。

为什么重排不 +rev：`rev` 守卫的是内容（标题/详情/负责人/依赖/状态），布局序是派生视图数据；
若重排把整列 rev 都 +1，会让同列所有客户端的下一次内容编辑都假冲突。代价是「别人的卡被移到新位置」
不会通过 rev 通知到客户端——SPA 每次改动后重拉快照，工具侧按 rev 只做内容 CAS，可接受。

可观测性：每次重排写一条 `board/reordered` 事件（`{boardId, columnId|scope, count}`），验收 6 用它计数，
不需要读私有实现。

### 2.3 验收 6 的实测

`packages/service/test/board.test.ts`：

- 同列**追加** 50 张：`board/reordered` 事件 0 条，order = `1024, 2048, …, 50×1024`；
- 连续头插：第 1–10 次分别得 `512,256,…,1`（0 条重排），第 11 次间隙耗尽 → 恰好 1 条重排（count=60），
  重排后顺序不变、新卡仍在最前。

## 3. 卡片 CAS 与依赖（T5.2）

- 创建 `rev=1`；任何内容写入（含移动、归档/恢复）`rev+1`；
- 更新/移动/归档请求**必须带 `rev`**；不匹配 → `409 conflict`，`details = {code:'card_conflict', expectedRev, current}`，
  **`current` 是完整当前卡片**（验收 1：后提交者拿到冲突与最新值）；
- 幂等：同值重复 PATCH（含同值重复指派）不 +rev、不写活动、不派工；同列同位置移动是 no-op；
- 依赖规则（保持「done ⇒ deps 全 done」不变式）：
  - deps 必须同板存在且未归档，自依赖拒绝，加环用 `wouldCreateCycle` 检出 → `409 {code:'dependency_cycle', cycle}`；
  - 置 `done` 时任一依赖未完成 → `409 {code:'dependency_incomplete', blockers}`；
  - 重新打开 `done` 卡时若有 done 依赖方 → `409 {code:'dependent_done', dependents}`。
- 归档只读：板归档后列/卡写入 → `409 {code:'board_archived'}`；卡归档后写入 → `409 {code:'card_archived'}`；
  读取（快照/活动）不受影响。**没有新增全局错误码**，沿用 `conflict` + `details.code`，避免改 `ERROR_CODES` 契约。

## 4. 活动流水与派工唤醒（T5.3）

- 每次卡片写入在同一事务里写一行 `card_activity`（rev = 写入后版本、action、actor、detail）；
  同时镜像 `board/card_<action>` 事件（`created/updated/moved/assigned/status_changed/deps_changed/archived`）。
- 指派 / 状态变更在事务提交后调 `DispatchService.enqueue`（与频道扇出同一条路径，不直连会话）：
  - `source='board'`、`sourceRef=cardId`；
  - `dedupeKey = card:{id}:{rev}`（写入后的 rev）；
  - 指派 `priority='interactive'`，状态变更 `priority='batch'`；
  - payload 带 `text`（可直接给工人看的任务说明）+ 结构化字段（boardId/cardId/columnId/status/rev/assignee/kind）。
- 入队失败只记 warn，不回滚卡片写入（与 P3 扇出策略一致）；`(project_id, dedupe_key)` 唯一约束保证同 rev 不重复派工。
- 验收 5：`board.test.ts` 与 `p5-e2e.test.ts` 断言 queue 中 `source=board / priority=interactive / dedupeKey=card:{id}:2`；
  同 rev 重复指派（幂等）与旧 rev 重复指派（409）都不会新增请求。
- 频道提醒：p5 标注「可选」，本阶段未做（避免把看板事件写进频道历史）。

## 5. 百科版本与回滚（T5.4）

v13：`wiki_page(id, project_id, title, slug, current_rev, tags_json, status, archived_at, created_by, created_at, updated_at)`
（`UNIQUE(project_id, slug)`）、`wiki_revision(id, project_id, page_id, rev, title, body_md, tags_json, author, note, created_at)`
（`UNIQUE(page_id, rev)`）、`wiki_fts(title, body, tokenize='trigram')`。

- **只增不改**：创建写 r1；每次内容保存（标题/正文/标签任一变化）插入 `rev = current_rev + 1` 的新行，
  并更新 `wiki_page` 指针 + FTS。历史行永不 UPDATE/DELETE。
- 只改 slug / 归档状态不产生新版本（不是内容保存），只写事件。
- **回滚**：读目标 revision 的 title/body/tags → 生成 `current_rev + 1` 的新 revision（`note='rollback to rN'`），
  历史完整保留；回滚到当前版本是幂等 no-op。
- 可选 CAS：保存可带 `rev`；不匹配 → `409 {code:'page_conflict', expectedRev, current:{page,revision}}`。
  不带 `rev` 是显式 last-write-wins（脚本/工具便利路径），历史仍保留。
- slug：缺省由标题生成（NFC/小写/非字母数字折叠为 `-`，中文保留），项目内冲突自动 `-2/-3…`；
  另有 `GET /wiki/pages/by-slug/{slug}` 供工具与 `[[双链]]` 使用。
- 归档只读：写 → `409 {code:'page_archived'}`；读、历史、检索仍可用（默认检索排除归档，`includeArchived=1` 包含）。

## 6. 检索：复用 trigram + LIKE（T5.5）

- 直接复用 `packages/shared/src/search.ts`：`messageSearchMode`（≥3 码点 trigram / 1–2 码点 like / 空查询 none）、
  `toFtsMatchExpression`、`toLikePattern`、`highlightSnippet`。**没有另写一套**，P3 的「频道」「预算」2 字盲区不会重现。
- FTS 表两列 `title, body`，rowid 与 `wiki_page` 隐式 rowid 对齐；每次保存 `DELETE + INSERT` 覆盖该行（增量，不重建索引）。
- trigram 查询用 `snippet(wiki_fts, 0/1, '[', ']', '…', 12)`；LIKE 路径用 `highlightSnippet` 生成同形状纯文本。
  命中形状 `{page, rev, titleSnippet, snippet}`，**不返回 HTML**，UI 自己决定高亮渲染（SPA 转 `<mark>`）。
- 验收 3：`wiki.test.ts` 覆盖标题命中、正文命中、2 字 LIKE、4 字 trigram、方括号位置；`p5-concurrency.test.ts`
  覆盖「保存后旧正文/旧标题不再命中、新内容立即可搜、历史仍可读」。
- 性能：1k 页（真实 HTTP 写入 1000 页）后 20 次检索 P95 < 300ms（`p5-concurrency.test.ts`，实测约 15s 含建页）。

## 7. Markdown 白名单与双实现（T5.4/T5.7）

- `packages/shared/src/markdown.ts#renderMarkdown`：**先转义再解析**，只输出固定标签集
  （h1–h6/p/ul/ol/li/pre/code/blockquote/hr/strong/em/a）；不渲染图片；raw HTML 一律成为文本。
- 链接协议白名单 `sanitizeLinkUrl`：`http(s)://`、`mailto:`、相对路径/#锚点；其他协议、协议相对 `//host`、
  含控制字符的 URL 全部降级为纯文本；属性值统一 `escapeHtml`。
- SPA 无构建步骤、不能 import shared，所以浏览器侧有一份同规则实现（`ui/client/markdown.ts`）。
  `packages/service/test/ui.test.ts` 用同一语料（标题/列表/引用/围栏/链接/注入/emoji）做**逐字节一致性断言**，
  两边任何一边改动都会失败。
- XSS 用例：`<script>`、`<img onerror>`、`javascript:`/`data:`/`vbscript:`、属性注入、`//evil.test`、
  行内 `<b>`——全部只以文本出现。

## 8. SPA 拆分与两页（T5.7）

拆前：`packages/service/src/ui.ts` 1296 行（单文件内联脚本）。拆后：

```
src/ui/index.ts            薄壳：HTML 骨架 + 按序拼接（~80 行）
src/ui/model.ts            UiModel + bootJson
src/ui/styles.ts           样式（含 P5 看板/百科新增）
src/ui/client/core.ts      i18n / 状态 / DOM/API 助手 / 项目列表 / 新建 / 事件流
src/ui/client/projects.ts  项目详情 + 工人/会话日志
src/ui/client/channels.ts  频道
src/ui/client/admin.ts     后台工人/调度/审计
src/ui/client/logs-status.ts
src/ui/client/markdown.ts  浏览器侧白名单渲染
src/ui/client/board.ts     看板视图 + 卡片抽屉
src/ui/client/wiki.ts      百科列表/编辑器/历史/对比/回滚
src/ui/client/boot.ts      路由与启动
```

- 形态不变：仍是单 HTML + 内联脚本，无外部资源（CSP 不变）；客户端仍是同一个 IIFE，函数声明跨片段提升。
- 看板：横向列 + 卡片；移动是 **←/→ 按钮**（原生键盘可达），没有引入拖拽库（`ui.test.ts` 断言无 `draggable/dragstart`）；
  卡片抽屉可改标题/详情/负责人（保存带 rev，409 提示当前 rev 并刷新）、看活动流水、归档。
- 百科：列表 + 检索（`<mark>` 高亮）+ 编辑器（预览走同一白名单）+ 版本历史（查看/对比/回滚）+ 行级 diff（LCS，
  >800 行降级为全删全增）。
- 页面切换统一 `stopAllPolls()` 清事件流/轮询并关闭抽屉。

## 9. 契约与实现补列

未改 overall.md 的表/端点语义；以下为实现层新增（additive）：

- **数据表**：`board`、`board_column`（p5 的 `column`）、`card`、`card_activity`（活动流水，p5 T5.3 要求但 §5 delta 未列表名）、
  `wiki_page`、`wiki_revision`、`wiki_fts`（v12–v13）。
- **端点**（均在 `/v1/projects/{slug}` 下）：
  `GET/POST /boards`、`GET/PATCH /boards/{id}`（GET 返回快照 `{board,columns,cards,activity}`）、`POST /boards/{id}/archive`、
  `GET/POST /boards/{id}/columns`、`PATCH/DELETE /boards/{id}/columns/{columnId}`、
  `GET/POST /boards/{id}/cards`、`GET/PATCH /boards/{id}/cards/{cardId}`、`POST .../cards/{cardId}/move|archive`、
  `GET /boards/{id}/activity`；
  `GET/POST /wiki/pages`、`GET /wiki/pages/by-slug/{slug}`、`GET/PATCH /wiki/pages/{id}`、`POST .../archive|rollback`、
  `GET .../revisions`、`GET .../revisions/{rev}`、`GET /wiki/search`。
- **工具**（下划线，与 P2/P3 一致）：`board_create/board_list/board_add_card/board_move_card`、
  `wiki_create_page/wiki_update_page/wiki_read_page/wiki_search`。
- **事件**：`board/created|updated|archived|restored|column_added|column_updated|column_deleted|reordered`、
  `board/card_created|updated|moved|assigned|status_changed|deps_changed|archived`、
  `wiki/page_created|updated|slug_changed|archived|restored|rolled_back`。
- **没有新增错误码**：归档/冲突一律 `409 conflict` + `details.code`（`card_conflict`、`board_archived`、`card_archived`、
  `column_not_empty`、`dependency_incomplete`、`dependency_cycle`、`dependent_done`、`page_conflict`、`page_archived`）。

## 10. 验收矩阵

| # | 验收 | 证据 |
|---|---|---|
| 1 | 并发改卡：后提交者收到冲突与最新值，不丢更新 | `p5-concurrency.test.ts`：5 路同 rev PATCH → `[200,409,409,409,409]`；每个 409 的 `details.current` = 胜者内容（rev=2）；最终快照只有胜者写 |
| 2 | 百科每次保存新版本，回滚可用且历史不丢 | `wiki.test.ts` + `p5-concurrency.test.ts`：r1→r2→回滚 r3（旧内容），r2 仍可读；并发保存只 1 条成功、历史 2 条 |
| 3 | 搜索命中标题与正文，高亮准确 | `wiki.test.ts`：`[频道]`/`[预算]`（like）、`[按月结算]`/`[频道预算]`（trigram）；`p5-concurrency.test.ts`：保存后旧内容不再命中、新内容立即可搜 |
| 4 | 看板在 SPA 与工具侧行为一致（同一领域层） | `p5-e2e.test.ts`：真服务 + 真 `ServiceClient`，工具建板/加卡/移卡后，SPA 的 `GET /boards/{id}` 读到同一 id/rev/列；`ui.test.ts` 断言 SPA 走同一组 REST |
| 5 | 指派产生 `work_request(source=board)`，同 rev 重复指派不重复派工 | `board.test.ts`：`dedupeKey=card:{id}:2`、`priority=interactive`、同值重复/旧 rev 重复都不新增；`p5-e2e.test.ts` 工具路径同样断言 |
| 6 | 同列连插 50 张不触发重排，仅间隙耗尽重排一次 | `board.test.ts`：50 追加 0 条 `board/reordered`；10 次头插 0 条、第 11 次恰好 1 条（count=60） |
| 附加 | 1k 页检索 P95 < 300ms | `p5-concurrency.test.ts`（1000 页真实写入 + 20 次检索，P95 断言） |

## 11. 偏差与遗留

1. **表名/列名**：`board_column`、`order_key`（关键字规避）；对外 JSON 仍是 `column` 语义与 `order` 字段。
2. **重排不 +rev**：见 §2.2；只写 `board/reordered` 事件。
3. **活动流水**：p5 §5 delta 未列 `card_activity` 表名，但 T5.3 要求活动流水；实现为独立表（不塞事件流里查）。
4. **归档只读走 `409 conflict` + `details.code`**，没有像频道那样新增 `ERROR_CODES`（避免契约面扩大）。
5. **卡片归档不可恢复**（`PATCH archived:false` 已实现恢复路径；SPA 只提供归档按钮，恢复走 API/工具）；
   板归档有恢复按钮。
6. **频道提醒未做**（p5 标注可选）。
7. **SPA 未做真实浏览器自动化**：内联脚本语法（`vm.Script`）、关键元素/路由字符串、Markdown 双实现逐字节一致性、
   全部 REST 契约与端到端工具路径均有测试；像素级/键盘走查仍建议人工过一遍（见 p5 完成记录「遗留」）。
8. **`wiki_links` / 反向链接**：契约里提供了 `extractWikiLinks` 纯函数，但未建反链表与 UI（p5 标注可选）。
9. **1k 页检索测试耗时**约 15s（含 1000 次真实 HTTP 建页），整体 `check` 约 23s。

## 12. 验证清单

- `node scripts/check.mjs`：typecheck + eslint + vitest 全绿（45 文件 / 339 passed / 1 skipped）。
- P5 专项：
  - `packages/shared/test/board.test.ts`、`packages/shared/test/markdown.test.ts`
  - `packages/service/test/board.test.ts`、`wiki.test.ts`、`p5-concurrency.test.ts`、`ui.test.ts`
  - `packages/plugin/test/board-tools.test.ts`、`wiki-tools.test.ts`、`p5-e2e.test.ts`
- 迁移：v12/v13 在 `store/project.ts` 顺序执行；`migrate.test.ts` 覆盖空库建到最新版本。
