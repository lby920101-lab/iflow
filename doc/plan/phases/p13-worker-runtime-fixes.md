---
phase: P13
name: 工人运行时修复（会话可见性 / 权限预设 / 租约心跳）
person_days: 1
depends_on: [P12]
status: done
updated: 2026-12-05
---

# P13 · 工人运行时修复

来自实际使用的三个问题：worker 会话出现在 chat「未分组」、worker 卡审批、dev 对同一条消息回复两次。

## 1. 根因与修复

### 1.1 worker 会话出现在 chat /「未分组」

- DSH Web 侧栏按 Workspace 分组；没有 Workspace 归属的会话落到 `group.ungrouped`（未分组）。
- 侧栏的 `sessionVisible()` 对 `session.origin === 'subagent'` 直接返回 `false`（隐藏）。
- iflow 创建工人会话时只写了 `meta.cwd` / `meta.agentPreset`，没有 `origin`，所以每个工人都变成 chat 里的一条未分组会话。
- **修复**：`WorkerSessionManager.createOptions().meta` 增加 `origin: 'subagent'`。仅展示元数据，不改工具/调度。
- **边界**：`origin` 只能在创建时写入；已有的 3 个工人会话不会自动变。需要重启宿主后结束旧会话（下次任务创建新会话），旧 chat 行可在侧栏手动归档。

### 1.2 worker 卡审批

- DSH 权限 = 沙箱模式 + 审批策略。默认 `workspace-write` + `ask`：需要升级的操作会弹审批；工人会话无人回答 → 自动化卡住。
- **修复**：会话 setup 挂完 agent preset 后，应用 worker 权限预设 `danger-full-access`（full + never），由 `dispatch.workerPermissionPreset` 配置，默认 `danger-full-access`；想保留审批门可配 `workspace-write`。
- 宿主没有 `permissionPresets` 服务时只告警，不阻断会话创建（降级为宿主默认策略）。
- 安全含义：工人默认可写全盘。与 P12 记录的「工人直接改主工作区」叠加，后续应给工人独立 worktree/分支。

### 1.3 dev 回复两条（重复派单）

证据（project `iflow` 库）：

- 请求 `b622da81-…`：`attempts=2`，同一请求有两个 lease（`7e5bbe1a` 13:16:44、`ed0e4983` 13:21:49），两个 lease 的 `heartbeat_at` 都等于 `acquired_at`（**零次成功心跳**）。
- 第一个 lease TTL 5 分钟，在 13:21:44 到期；dev 的 turn 到 13:21:59 左右才结束，`settle` 晚于到期 → 服务重派 → dev 第二次 turn，于是 #6/#7 两条回复。

根因：心跳挂在 claim 轮询的 AbortSignal 上。worker 一旦进入 `running`，reconcile 会停掉 idle 轮询并 `abort` 该 signal；心跳被一起杀掉，租约不再续期。`sessions.send` 不监听该 signal，所以 turn 继续跑，但服务侧已到期重派。

**修复**：心跳改用独立的 `heartbeatStop` AbortController（只在 runner stop 时中止），与 claim 轮询解耦；新增回归测试「worker 变 running、轮询被停后心跳仍继续」。

## 2. 验收

| 项 | 证据 |
|---|---|
| 会话隐藏 | `meta.origin='subagent'` 断言（`session.test.ts`） |
| 权限预设 | `session.test.ts`：setup 调用 `permissionPresets.set(session,'danger-full-access')` |
| 心跳 | `dispatch-runner.test.ts`：running + 停轮询后仍有新心跳 |
| 全量 | `npm run check` 424 passed / 1 skipped |

## 3. 遗留

1. 需重启 DSH 宿主后新代码才生效；旧工人会话要在侧栏手动归档。
2. 旧会话的 `origin` 无法原地修改；结束旧会话后新任务会创建隐藏会话（可用 `scripts/reset-worker-sessions.mjs`）。
3. `danger-full-access` 是默认值，属安全取舍；后续为自举任务加独立 worktree/分支与「禁止 commit」硬约束。
