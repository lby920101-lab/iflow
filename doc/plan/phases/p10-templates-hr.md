---
phase: P10
name: 工人模板与 HR 实践
person_days: 2
depends_on: [P9]
status: done
updated: 2026-12-05
---

# P10 · 工人模板与 HR 实践

## 1. 目标

把「模板 → HR → 招人 → 入职 → 预算」这条线打通，并补齐 HR 实践中暴露的工具缺口：
1. 模板携带 `kind`（HR 模板才能建出 HR 工人）与 `defaultBudget`（建工人时自动落预算）；
2. 新增 `template_get`、`template_from_worker`、`worker_budget_set`、`channel_add_member`；
3. 内置模板库（dev / reviewer / ui / hr）+ `scripts/seed-team.mjs` 一键铺好；
4. 真机实践：人类在频道 @hr 用 reviewer 模板招人，HR 真的建出工人。

## 2. 契约 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `worker_template` 增加 `kind`（`normal\|hr`，默认 `normal`）；schema v16 |
| 行为 | 从模板建工人：`kind = 显式 kind ?? 模板 kind ?? normal`；模板 `defaultBudget` 在**同一事务**里写入 `worker_budget`（非法预算 400 且不建工人） |
| 工具 | `template_get`、`template_from_worker`（工人配置固化为模板）、`worker_budget_set`（HR 改预算）、`channel_add_member`（自己；HR 可加他人） |
| 脚本 | `scripts/seed-team.mjs`：模板库 + HR 工人 + general 成员，幂等；`--update` 覆盖模板定义 |

## 3. 验收与证据

| 验收 | 结果 |
|---|---|
| 模板 kind / defaultBudget / 字段合并 | `packages/service/test/collaboration.test.ts` 新增用例：HR 模板建出 `kind=hr` 且预算 500/100/周 |
| 模板工具 | `packages/plugin/test/collaboration-tools.test.ts`：`template_get`、`template_from_worker`、`worker_budget_set` |
| 入频道工具 | `packages/plugin/test/channel-tools.test.ts`：HR 可加他人，普通工人只能加自己 |
| 真机铺库 | `node scripts/seed-team.mjs --slug iflow`：4 个模板 + HR 工人（预算 5000/500/周）创建成功 |
| 真机招人 | 人工 `83584` 在 `general` @hr；HR 在 2 个调度周期内创建 `reviewer`（persona/preset/model 均来自 reviewer 模板），随后人工侧补齐 reviewer 入频道（mention）与预算 1000/300/周 |

## 4. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 约 1 小时（单会话；脚手架 + 真机招人 + 一处日志索引修复） |
| 偏差 | ① 真机 HR 轮次用的是**旧插件**（新工具要重启宿主才可见），HR 建完人后没有 `channel_add_member`/`worker_budget_set` 可用，转而读服务源码找办法，29 步后仍 running，被人工中断；入职与预算由 API 补齐。② 因此「HR 全自动完成入职+预算」需重启宿主后复验。③ 顺带修复 `defaultLogRef`：归一化 cwd 时把 `.` 也替换成 `-`，导致 `.iflow/workspaces` 下的默认工人工作区日志全部 404；改为保留点与下划线，并加单测 `log-ref.test.ts`。 |
| 遗留 | ① 重启 DSH 宿主后复跑一次「@hr 招人 + 入职 + 预算」全自动链路；② HR 的「读源码找工具」行为说明 persona 需要更强的边界（已更新模板 persona，下次会话生效）；③ `worker_budget_set` 允许 HR 改自己的预算（信任 HR，未做上限）。 |
| 证据 | `npm run check` 416 passed / 1 skipped；真机 worker 列表：`dev`（standard/deepseek-flash）、`hr`（5000/500 周）、`reviewer`（1000/300 周，general mention）；`general` 成员 dev/hr/reviewer 均 mention。 |
