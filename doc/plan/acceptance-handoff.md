---
status: draft
owner: lead
updated: 2026-12-08
depends_on: [P17, cost-governance]
person_days: 2
---

# 验收与返工交接（提交 ≠ 完成）

> 一句话：卡片只有验收通过才算完成；完成交接就是卡片本身（固定段落 + 活动流），不是新文档；返工按验收延迟分两条路——快审留在原会话，慢审用"打回原因"开新会话。

## 1. 目标与非目标

目标：

- 工人提交后进入可验收状态，验收人（人 / 另一个工人）**只读卡片**就能完成验收。
- 验收通过才结束会话；打回不结束（会话还热时）。
- 慢审返工时，新会话首投带上次打回原因，不依赖旧对话。

非目标（本阶段不做）：

- 临时工 / subagent 派工与成本归集。
- 自动生成交接摘要（先手工 + 卡片结构，验证后再自动化）。
- 扩展 `CardStatus` 枚举（仍是 `open`/`done`）。
- 看板 UI 大改（只加动作文案；评审状态用列表达）。

## 2. 决策（已拍板，执行时不要重开）

**D1 提交 ≠ 完成。** 提交后卡进评审列（本项目主看板已有「待评审」），`status` 仍为 `open`；只有验收通过才置 `done`。

- 不新增 `CardStatus`：存储层把非 `done` 一律归为 `open`（`packages/service/src/store/board.ts:121`），改枚举会波及 UI、依赖判断和回退约束。
- 评审列复用现有「待评审」；没有时按「待验收」名在「已完成」之前创建。不做库迁移。

**D2 提交证据必填。** 结构化字段：commit、改动文件、验证命令与结果、未验证清单（可为空但必须显式）。渲染进卡 detail 的「提交证据」段；缺验证直接拒绝。

**D3 验收人 ≠ 作者。** `board_review_card` 在服务端拒绝 `actor ===` 最近一次 `submitted` 的 actor（提交人）。提交后把 `assignee` 改派给评审人不影响作者判定（改派只是元数据）。工人不能直接把卡置 `done`（除非最近一次实质状态变更是 accepted review）。人工（`actor=user`/human）可直接置 `done`，视为人工验收。

**D4 快审返工不结束会话。** reject 只改卡（回「进行中」+ `reviewed` 活动）。同一卡下一次派工 `taskKey=card:<id>` 不变，`shouldSwitchTask` 不会切（`packages/plugin/src/dispatch/runner.ts:708`），返工自然落回同一会话，完整现场还在。

**D5 慢审返工用引导包。** 会话已关时，下一次派工的首投带「上次打回」段（原因 / 证据指针 / attempt），不贴旧对话。

**D6 验收通过才收尾。** accept 时服务给**最近一次 `submitted` 的 actor（作者）**入队 `session_end` 指令（`reason='card:<id>'`，复用现有列，不加字段）；不能用当前 assignee——提交后会改派 reviewer 去验收，按 assignee 会关掉评审会话。插件只在 `sessions.info(worker).taskRef === 'card:<id>'` 时结束该会话；正在跑本卡则等 turn 结束，跑别的卡则忽略。

**D7 交接载体是卡片，不是新表。** 卡 detail 固定段落 + 活动流就是交接；`handoff_create` 保留给真正的"换人"（A→B），不作为每卡必填。

**D8 C1/C3 分工（2026-12-08 拍板）。** C1 只在 accept 分支保留 `session_end` 入队调用点（复用现有列，不加字段），不实现指令本身；指令枚举、`phase_done`、runner 按 kind 分支、延迟 end 全部由 C3 实现，C1 合入后再起 C3。C1 不因 C0 未落库而 hold（两者无依赖，dev 串行做）。

## 3. 契约

### 3.1 卡片动作

`CARD_ACTIONS`（`packages/shared/src/board.ts:86`）增加 `submitted`、`reviewed`。

- `submitted.detail`: `{ evidence: { commit?, files: string[], verification: string[], unverified: string[] } }`
- `reviewed.detail`: `{ verdict: 'accepted' | 'rejected', note: string, evidenceRefs: string[], attempt: number }`

### 3.2 工具

- `board_submit_card(boardId, cardId, rev, evidence)`：追加/替换 detail 的「提交证据」段 → 复用「待评审」列（缺失时创建「待验收」）→ 移动 → 写 `submitted`。
- `board_review_card(boardId, cardId, rev, verdict, note, evidenceRefs?)`：
  - 拒绝 `actor ===` 最近一次 `submitted` 的 actor（提交人）；提交后改派 `assignee` 给评审人仍可验收；
  - accepted：`status=done`、移「已完成」、写 `reviewed(attempt)`、入队 `session_end`；
  - rejected：`status=open`、移「进行中」、写 `reviewed(attempt+1)`。
  - 只接受「最近一次影响验收状态的活动是 `submitted`」的卡：改派/编辑不使提交失效；移动、状态变更、归档或已验收后必须重新提交，防止跳过提交直接验收。

### 3.3 引导包

新增 `rework` 段（≤600 字符），仅在卡 `open` 且最近一次 `reviewed` 为 `rejected` 时渲染：attempt、打回原因、证据指针。裁剪优先级：卡 > rework > wiki > 频道 > 文件（rework 比 wiki 后删）。

### 3.4 指令与退出原因

- `DISPATCH_COMMAND_KINDS`（`packages/shared/src/dispatch.ts:203`）增加 `session_end`。
- `WORKER_SESSION_EXIT_REASONS`（`packages/shared/src/worker.ts:196`）增加 `phase_done`。
- `executeCommand` 目前对所有指令先 `interrupt`（`packages/plugin/src/dispatch/runner.ts:272`），必须按 kind 分支：`session_end` 不 interrupt，且不结束 taskRef 不匹配的会话。

### 3.5 卡片 detail 模板（写入模板默认段落）

```md
## 目标
## 验收标准
- [ ] ...
## 决策与踩坑
## 提交证据
- commit：
- 文件：
- 验证：
- 未验证：无
```

## 4. 卡片拆分

| 卡 | 内容 | 依赖 | 人日 | 验收 |
|---|---|---|---|---|
| C0 会话策略开关 | `worker_update` 暴露 `sessionPolicy`（当前工具没这个参数，perTask 开不了）；给 dev / reviewer 开 `perTask` | — | 0.1 | 工具参数生效；`worker.sessionPolicy.perTask=true` |
| C1 契约与门禁 | shared 动作枚举；service submit/review 端点与 activity；plugin 两个工具；作者置 done 拒绝；attempt；提交后改派 reviewer 仍可验收 | — | 0.8 | board 单测覆盖三条路径（accept / reject / 作者自验被拒）+ 工人直接 done 被拒 + 改派后 reviewer 可验收 |
| C2 引导包返工段 | bootstrap 读最近 rejected review；预算与裁剪；单测 | C1 | 0.4 | 有/无 review 两态；超限裁剪顺序正确 |
| C3 验收收尾 | `session_end` 指令、`phase_done`、manager 延迟 end、runner 按 kind 分支、测试 | C1 | 0.5 | 只结束 taskRef 匹配的会话；跑本卡时 turn 后 end；不打断别的卡 |
| C4 协议与演练 | 卡片模板、`iflow-collab` 技能补「提交/验收/返工」、模板默认段落、e2e 脚本、度量 | C0–C3 | 0.3 | demo 卡 6 步状态迁移全对；新工人照文档能跑 |

执行顺序：**C0 先落（10 分钟）**，然后 **C1 单独做**（契约会变，别并行），C2 / C3 在 C1 合入后并行，C4 收尾。

### 可直接建卡的标题

- `[验收] worker_update 暴露 sessionPolicy 并给 dev/reviewer 开 perTask`
- `[验收] 卡片提交/验收契约与门禁（submitted/reviewed + 两个工具）`
- `[验收] 引导包增加「上次打回」段`
- `[验收] 验收通过后结束工人会话（session_end 指令）`
- `[验收] 协议落地：卡模板 + iflow-collab 技能 + 端到端演练`

## 5. 端到端演练（C4 交付物）

**前置（必须）：重启 DSH 宿主。** 服务与插件同进程，旧构建下 accept 不会真正入队 `session_end`；重启会断所有工人会话，由人工执行，重启后再派工。已 accept 的卡片不补发指令，必须用新卡重走 submit→review。

1. 建卡（assignee=dev，detail 含验收标准）。
2. 派工 → dev 改动 + 验证 + `board_submit_card`。
3. reviewer `board_review_card(rejected, note='缺边界用例')`。
4. 再派工 → dev 首投含「上次打回」→ 补用例 → submit。
5. reviewer accept → 卡 done；dev 会话收到 `session_end` → `ended_at` 非空、`exit_reason=phase_done`。
6. 下一个任务新建会话；引导包只含卡 + rework，不含旧对话。

## 6. 度量

每卡 attempt、rework 比例、验收时延、验收后会话关闭率、返工后首 turn 的"重探索"工具调用数。

## 7. 风险

- 评审列名：优先「待评审」，其次「待验收」；都改名会导致找不到 → 报错并提示，不静默回退。
- 门禁误伤人工流程 → `actor=user`/human 放行。
- `session_end` 与 perTask 切换重复 end → `end` 幂等。
- 工人忘记 submit → 工具描述 + 技能约定 + review 工具拒绝未提交卡。（实测已发生 2 次：C2 rev6、C3 首提均为「手动移列」缺 `submitted`，C4 必须验这条。）
- 索引说明：`doc/plan/phases/README.md` 尚未补 P16/P17，本文件先独立存在，待补齐后并入阶段索引。
