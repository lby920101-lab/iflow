---
phase: P12
name: 自举：iflow 驱动 iflow 开发
person_days: 1
depends_on: [P11]
status: done
updated: 2026-12-05
---

# P12 · 自举：iflow 驱动 iflow 开发

## 1. 目标

验证「人在频道里派活 → iflow 工人接活 → 改代码/跑测试 → 在频道汇报 → 人评审并提交」这条自举链路真的能跑，而不是只在文档里成立。

## 2. 现场

- 项目 `iflow 自身`（root = 本仓库）；模板 `dev/reviewer/ui/hr`；工人 `dev`（standard / deepseek-flash / 模板 persona）、`hr`、`reviewer`；人工 `83584` 在 `general`。
- 第一个真实任务：在 P11（commit `9054317`）基础上做**三态主题切换**（跟随系统/浅色/深色、localStorage、零构建、补测试、`npm run check` 全绿）。

## 3. 过程与证据

| 步骤 | 证据 |
|---|---|
| 人工以 `kind=human` 发任务并 @dev | `general` #5，`deliveredTo=[dev]` |
| 调度器唤醒 dev，dev 在仓库里改代码 | 约 290s；`git diff --stat` 6 文件 +292/−12；新增 `ui/client/theme.ts` |
| dev 自跑质量门 | 报告 `npm run check` 422 passed（我复跑一致：422 passed / 1 skipped） |
| dev 在频道汇报 | `general` #6：改动、diff stat、check 结果、手动验证步骤 |
| 人工评审 + 提交 | 复核 diff/CSS/测试；重启服务验证 `/ui` 含 `theme-switch`/`data-theme`/双来源深色 token，0 外链；提交 `5236e07` |
| 成本 | dev 累计花费 33 分（含此前几次 turn）；单任务预算 500 分内 |

## 4. 结论与边界

**结论**：链路成立。工人不是只回消息，而是真的在仓库里改代码、跑测试、按模板边界汇报；人保留「评审 + 提交」这一道闸。

**边界（重要）**：
1. 本次跑的仍是**旧插件**（P10 新增的 `channel_add_member`/`worker_budget_set` 等要重启 DSH 宿主才可见）；任务只依赖 read/edit/bash/message_send，所以不受影响。
2. 工人工作区默认是 `<project>/.iflow/workspaces/<id>`，但它能读/写绝对路径下的仓库；`dev` 的 workspacePath 在 P8 `init` 时被设为仓库根，等于直接改主工作区。**这是当前最危险的一点**：自举任务应使用独立 worktree/分支，或至少让工人只提 PR/补丁。
3. 没有「工人提交/推送」的权限设计；本次由人评审后提交，符合预期，但缺少强制门（例如工人禁止 `git commit`）。
4. 日志索引此前 404 的问题已在 P10 修复；本轮工人会话日志可读。

## 5. 后续

1. 自举任务默认在独立分支/worktree 上做，人能一键丢弃；
2. 给工人加「禁止 commit/push」的工具策略或沙箱（现在只是 prompt 约定）；
3. 重启宿主后，用新工具把「HR 招人 + 入职 + 预算」全自动跑一遍；
4. 用 `reviewer` 对 `5236e07` 做一次真实评审，再让 `dev` 按评审意见改一轮，形成闭环。
