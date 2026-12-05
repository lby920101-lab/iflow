---
phase: P5
name: 看板与百科
person_days: 10
depends_on: [P1]
status: done
updated: 2026-12-05
---

# P5 · 看板与百科

> 可与 P4 并行。

## 1. 目标与非目标

**目标**：补齐两类协作积木——任务可视化（看板）与知识沉淀（百科），两者都可被工人通过工具读写。
**非目标**：不做甘特图/看板自动化规则；不做百科的富文本/图片上传；不做权限分级（项目内全员可读写）。

## 2. 前置

P1 的仓储、事件流、SPA 壳可用；看板/百科本体不依赖 P2–P4，但「卡片指派唤醒工人」要复用 P2 已落地的 `POST /work`（source=board）。两个现状要先处理：① `ui.ts` 已 1294 行（单文件内联 SPA，含频道与管理页），插新页面前先拆分；② 检索复用 `packages/shared/src/search.ts`（1–2 码点 LIKE、≥3 码点 trigram），不要另写一套。

## 3. 交付物

- 看板：多板、列（可排序/可增删）、卡片（标题/详情/负责人/依赖/状态）、CAS 并发控制、活动流水、归档。
- 百科：页面（Markdown）、版本化（rev 递增、可回滚）、标签、全文搜索（FTS5）、归档、反向链接（可选）。
- 工具集：`board.*`、`wiki.*`。
- SPA：看板（按钮移动 + 键盘可达，不引拖拽库）、卡片详情抽屉；百科编辑器（Markdown 预览）、版本对比。**先拆 `ui.ts` 再插页面**（按页面拆模块或静态资源，主文件保持薄壳）。

## 4. 任务

- [x] T5.1 看板表结构与顺序维护（`order` 稀疏分配，避免全表重排）。
- [x] T5.2 卡片 CAS：`rev` 校验，冲突返回当前值；依赖完成才可流转。
- [x] T5.3 活动流水与通知（指派/状态变更 → 事件流 → 频道提醒，可选）。
- [x] T5.4 百科版本：写入即新 rev、可回滚（生成新 rev 而非删历史）；归档只读。
- [x] T5.5 搜索：FTS5 索引 + 增量更新 + 高亮；1k 页 P95 < 300ms。
- [x] T5.6 工具与权限：读写分离；归档内容不可写。
- [x] T5.7 SPA：看板视图、卡片抽屉、百科编辑器/版本对比。
- [x] T5.8 测试：两 worker 并发改卡（CAS 拒绝）、版本回滚、搜索一致性。

## 4.1 推进批次

| 批次 | 任务 | 可验证产出 |
|---|---|---|
| 1 | **T5.1 + T5.2** | 看板表 + 列序稀疏分配 + 卡片 CAS（纯服务层，先写契约测试） |
| 2 | **T5.3** | 活动流水 + 指派走 `POST /work`（source=board）唤醒工人 |
| 3 | **T5.4 + T5.5** | 百科版本/回滚 + 检索（复用 shared/search.ts） |
| 4 | **T5.6** | 工具集（`board_*` / `wiki_*`，下划线命名） |
| 5 | **T5.7** | 拆 SPA → 看板视图 → 百科编辑器/版本对比 |
| 6 | **T5.8** | 并发 CAS、回滚、搜索一致性、端到端 |

顺序理由：先定 CAS 与 `rev` 语义，工具和 UI 都依赖它；SPA 拆解放到第 5 批，避免边写页面边改壳。

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `board`、`column`、`card`、`wiki_page`、`wiki_revision`、百科 FTS 索引 |
| 端点 | `/v1/projects/{slug}/boards`（CRUD）；`.../boards/{id}/columns`；`.../cards`（CRUD/移动）；`.../wiki/pages`（CRUD）；`.../wiki/pages/{id}/revisions`；`.../wiki/search` |
| 工具 | `board_create/list/add_card/move_card`；`wiki_create_page/update/read/search`（下划线命名，与 P2/P3 一致） |
| 契约 | `rev` 递增与 CAS 语义（冲突返回 409 + 当前值）；`order` 稀疏分配（初始 1024、取中点、间隙耗尽才重排）；检索复用 trigram + LIKE 兜底 |

## 6. 验收

1. 并发修改卡片：后提交者收到冲突与最新值，不丢更新；
2. 百科每次保存产生新版本，回滚可用且历史不丢；
3. 搜索能命中正文与标题，结果高亮准确；
4. 看板在 SPA 与工具侧行为一致（同一领域层）；
5. 卡片指派后被指派人收到 `work_request`（source=board），且重复指派同 rev 不重复派工；
6. 在同一列连续插入 50 张卡不触发全表重排（`order` 间隙足够），仅在耗尽时重排一次。

## 7. 风险

- 看板交互复杂拖慢进度 → 先按钮移动，拖拽列为增强；
- Markdown 渲染 XSS → 白名单渲染 + 链接协议限制（只允许 http/https/mailto 与相对路径）；
- **SPA 膨胀**：`ui.ts` 已 1294 行，直接插两页会突破可维护阈值 → 第 5 批先拆分再插页面；
- **中文检索踩空**：不复用 `shared/search.ts` 时，2 字词（如「频道」「预算」）在 trigram 下 0 命中；
- 卡片指派若不写 `work_request`，被指派人永远不会被唤醒（看板会变成纯展示）。

## 8. 上下文边界

- **必读**：`overall.md` §2.3（Q1：语义由本计划定稿）、§5（board/wiki）、§7.3；本文件。
- **必用代码**：`packages/service/src/store`（迁移到 v12+、`withTransaction`）、`packages/shared/src/search.ts`（FTS 策略）、`packages/service/src/domain/dispatch.ts`（`POST /work` 入队，勿直连会话）。
- **不要读**：P2/P3/P4 的领域实现（无依赖）。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 单个会话连续执行完 6 个批次（每批 `npm run check` 通过）；AI 辅助，未折算人日。 |
| 偏差 | ① 表名用 `board_column`、序数列用 `order_key`（`column`/`order` 是 SQLite 关键字），对外 JSON 仍是列与 `order` 语义；`card_activity` 独立成表承载活动流水。② 重排整列只改 `order_key`、不 +rev（`rev` 守卫内容），用 `board/reordered` 事件计数验收 6。③ 归档只读复用 `409 conflict` + `details.code`（`board_archived`/`card_archived`/`page_archived`），未新增 `ERROR_CODES`。④ SPA 在拆成 9 个客户端片段（单 HTML 内联脚本形态不变）后新增看板/百科两页；看板移动用按钮，不引拖拽库。⑤ 百科保存的 `rev` CAS 是可选的（工具/脚本可显式 last-write-wins，历史仍保留）。 |
| 遗留 | ① 未做真实浏览器自动化/像素走查：内联脚本语法、路由与元素断言、Markdown 双实现逐字节一致性、REST 契约与工具端到端均有测试，键盘/抽屉交互建议人工过一遍。② 频道提醒（p5 §4 T5.3 标注可选）未做。③ 百科反向链接只提供 `extractWikiLinks` 纯函数，未建反链表与 UI（p5 标注可选）。④ 卡片恢复有 API（`archived:false`），SPA 只给归档按钮。 |
| 决策变更 | 契约无破坏性变更；新增的 v12/v13 表、端点、事件与实现取舍见 `docs/adr/ADR-4-P5看板与百科.md`（§7 检索复用、§8 SPA 拆分、§9 补列、§11 偏差）。 |
