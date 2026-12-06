---
phase: P15
name: 工作台三栏与频道侧栏
person_days: 3
depends_on: [P14]
status: in_progress
updated: 2026-12-06
---

# P15 · 工作台三栏与频道侧栏

## 1. 目标

把工作台从「频道列表页 → 频道详情页」的两级跳转，改成 **项目栏 / 频道侧栏 / 聊天区** 常驻三栏；聊天区只保留消息流一个滚动容器，composer 固定底部；成员从固定右栏改为侧栏 + 抽屉。保持零构建单 HTML、零外部资源、vanilla。

设计依据：wiki `ui-redesign-design` r6、`channel-page-wireframes` r5、`ui-acceptance-checklist` L1–L17；框架结论见 `frontend-framework-eval` r4（保持 vanilla；Preact 为唯一下次候选）。

## 2. 拍板结论（人工，2026-12-06）

| 编号 | 决策 |
|---|---|
| Q1 私信 | 阶段 1 只做成员抽屉；`kind='dm'` 懒创建 + schema 16→17 后置到阶段 2 |
| Q2 看板/百科/工人并入 tab | 阶段 1 不并；保留全页 + 常驻频道侧栏 |
| Q3 未读 | 先本地 `seenMsgCount` + 15s 刷频道列表；后端游标后置 |

## 3. P15-1 已交付（2026-12-06）

- 三栏：项目栏 248（<1360 折 56 图标）+ 频道侧栏 240（<1360）/260（≥1360）+ 聊天区；<900 双抽屉。
- 频道侧栏：频道/未读/归档、工人与人工状态、项目导航（看板/百科/工人/调度/日志）。
- 频道页：head 52、单滚动 `msg-stream`、composer 固定；删两处 `calc(100vh - N)` 与 `min-height:420/360`；成员改抽屉（`aria-modal` + `inert`）。
- 路由：项目详情 → 上次频道；`/channels` → 首个频道；无频道空态 + 新建。
- 可访问性：skip-link 改为按钮（避免 hash 路由误跳）、`detailToken` 防切频道竞态、侧栏刷新保留焦点/展开态/滚动。
- 消息 Markdown：频道消息走 `renderMarkdownSafe` 白名单渲染（禁 raw HTML、链接 `_blank`），列表/代码/引用/标题/行内代码/**GFM 表格**/**嵌套列表**/**任务列表**/**删除线**有独立样式；搜索命中仍显示纯文本 snippet。
- 评审：reviewer 两轮，P0（skip-link 误跳）已修并 CDP 验证；P1 6 条已处理。

提交：`bb3223d`（会话唯一 id）、`622e9c2`（实现）、`f0916a8`（评审修复）、`9fca5b0`（P0/宽度/skip-link），已 ff-only 合入 `main`。

## 4. 验收

- `npm run check`：431 passed / 1 skipped。
- CDP：1280×800 / 1024×768 / 390×844 三档均 `docScrollHeight == innerHeight`、无横向溢出、composer 在视口内、`msg-stream` 唯一滚动；面板宽 984 / 728 / 390。
- 截图：`.cache/accept-{1280x800,1024x768,390x844}.png`（临时证据，不入库）。

## 5. 后置（阶段 2）

- Q1 私信协议（`kind='dm'` + schema 17）、Q2 主面板 tab、Q3 后端未读游标。
- 1280–1359 项目栏「默认 56 + 手动展开并记忆」。
- 侧栏刷新只更新 badge（避免全量重建）、spike 布局探针入库、视觉回归。
- 归档过的 DSH worker 会话仍会被 iflow 复用并触发 `turn/end blocked`；建议后续在 SessionManager 检测 blocked 后结束旧会话/重建。

## 6. UI 阶段收尾自动化（2026-12-06）

- 新增 `scripts/project-lifecycle.mjs`（start / audit / close，默认 dry-run，`--apply` 才写）与 `iflow-lifecycle` 技能；PM 模板 persona 加入收尾职责。
- 新增 `--phase / --cards / --channels / --closure-slug / --title / --obsolete`，支持只收尾一个阶段而不是整个项目。
- 由 PM 角色 `pm-ops` 执行 UI 阶段收尾：`--phase "UI 开发" --cards <5 张 UI 卡> --channels ui-redesign --closure-slug ui-dev-closure`。
- 结果：UI 5/5 done；`#ui-redesign` archived；`#general` **保持 active**；`ui-dev-closure` r1；误建的 `project-closure` 归档；`project-index` r3；项目本身仍 active。
- 教训：`close` 默认是项目级；阶段收尾必须显式传 `--phase/--cards/--channels`，否则会归档所有频道。

## 7. 完成记录

- 2026-12-06：P15-1 上线；P15 整体仍 `in_progress`（阶段 2 未开）。
- 设计/计划由 iflow 工人完成：pm 拆卡、researcher 框架实测、ui 线框、reviewer 两轮评审；产物在 wiki/主看板，实现由 dev 工人完成，lead 复核/修复/合并。
