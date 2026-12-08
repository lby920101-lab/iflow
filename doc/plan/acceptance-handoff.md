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
- 残留会话自愈（2026-12-08）：DSH home 被重置 / 换机 / 恢复备份后，`worker_session` 可能残留 `endedAt=null` 而会话日志已不存在，`attach` 的 `agents.resume` 必报 `SessionPersistenceNotFoundError`。`ensureSession` 捕获该错误后先 `POST .../sessions/:sessionId/end`（`exitReason=restarted`）收尾，再走新建（带引导包）；**其它 resume 错误照旧上抛**，不得被这条兜底吞掉。

### 3.5 卡片 detail 模板（唯一副本）

模板正文与填写规则统一放 [`card-template.md`](card-template.md)，`iflow-collab` / `iflow-board` 技能只引用、不复制。四段固定为：

- `## 目标`
- `## 验收标准`（`- [ ]` 可执行项）
- `## 决策与踩坑`
- `## 提交证据`（commit / 文件 / 验证 / 未验证）

建卡即带四段；提交只替换「提交证据」段。

## 4. 卡片拆分

| 卡 | 内容 | 依赖 | 人日 | 验收 |
|---|---|---|---|---|
| C0 会话策略开关 | `worker_update` 暴露 `sessionPolicy`（当前工具没这个参数，perTask 开不了）；给 dev / reviewer 开 `perTask` | — | 0.1 | 工具参数生效；`worker.sessionPolicy.perTask=true` |
| C1 契约与门禁 | shared 动作枚举；service submit/review 端点与 activity；plugin 两个工具；作者置 done 拒绝；attempt；提交后改派 reviewer 仍可验收 | — | 0.8 | board 单测覆盖三条路径（accept / reject / 作者自验被拒）+ 工人直接 done 被拒 + 改派后 reviewer 可验收 |
| C2 引导包返工段 | bootstrap 读最近 rejected review；预算与裁剪；单测 | C1 | 0.4 | 有/无 review 两态；超限裁剪顺序正确 |
| C3 验收收尾 | `session_end` 指令、`phase_done`、manager 延迟 end、runner 按 kind 分支、测试 | C1 | 0.5 | 只结束 taskRef 匹配的会话；跑本卡时 turn 后 end；不打断别的卡 |
| C4 协议与演练 | 卡片模板、`iflow-collab` 技能补「提交/验收/返工」、模板默认段落、e2e 脚本、度量 | C0–C3 | 0.3 | demo 卡 6 步状态迁移全对；新工人照文档能跑 |

执行顺序：**C0 先落（10 分钟）**，然后 **C1 单独做**（契约会变，别并行），C2 / C3 在 C1 合入后并行，C4 收尾。

### 本批交付卡（iflow 主看板 `c1992d11-8c81-4877-aa20-8d52a8d4c052`）

| 卡 | cardId | 状态 |
|---|---|---|
| C0 会话策略开关 | `3942ec40-1860-45ef-9544-9f1826fbffc0` | done |
| C1 契约与门禁 | `3bf59c33-b8b1-4dd8-92d4-c2b8b15a89cd` | done |
| C2 引导包返工段 | `9102bd42-b315-482c-bd15-a77e6dbb43ba` | done |
| C3 验收收尾 | `cdde1a0c-d4bd-4240-bd83-ef264e2cb387` | done |
| C4 协议与演练 | `7f57cb03-29fb-4e82-9d3e-5c78fe8abcce` | 本卡 |

看板列复用现有「待评审」；不新建列、不扩 `CardStatus`。

### 可直接建卡的标题

- `[验收] worker_update 暴露 sessionPolicy 并给 dev/reviewer 开 perTask`
- `[验收] 卡片提交/验收契约与门禁（submitted/reviewed + 两个工具）`
- `[验收] 引导包增加「上次打回」段`
- `[验收] 验收通过后结束工人会话（session_end 指令）`
- `[验收] 协议落地：卡模板 + iflow-collab 技能 + 端到端演练`

## 5. 端到端演练（C4 交付物）

**前置（必须）：重启 DSH 宿主。** `/v1/health` 的 `pid`（应与 `runtime.json.pid` 一致）是**服务**进程，不是宿主；判据取它的**父进程**（DSH 宿主）启动时间：先 `Get-CimInstance Win32_Process -Filter "ProcessId = <服务 pid>" | Select ParentProcessId` 拿到宿主 pid，再 `Get-Process -Id <宿主 pid> | Select StartTime`，必须晚于 plugin/service dist 下最新 `.js` 的 mtime（当前 `packages/service/dist/domain/board.js` 20:33、`packages/plugin/dist/dispatch/runner.js` 20:20；只看 `.js`，不看 `.map`/`.tsbuildinfo`）。`runtime.json.startedAt` 只反映服务，只重启服务时会变新，不能作数；`--dry-run` 的预检会按上述父进程判据直接 exit 2。服务与插件同进程，旧构建下 accept 不会真正入队 `session_end`；重启会断所有工人会话，由人工执行，重启后再派工。已 accept 的卡片不补发指令，必须用新卡重走 submit→review。

1. 建卡（assignee=dev，detail 含验收标准）。
2. 派工 → dev 改动 + 验证 + `board_submit_card`。
3. reviewer `board_review_card(rejected, note='缺边界用例')`，并把返工要求写进卡 detail（热会话返工看不到活动流里的 note）。
4. 再派工 → dev 首投含「上次打回」→ 补用例 → submit。
5. reviewer accept → 卡 done；dev 会话收到 `session_end` → `ended_at` 非空、`exit_reason=phase_done`。
6. 下一个任务新建会话；引导包只含卡 + rework，不含旧对话。

**脚本（可重复跑）**：`scripts/e2e-acceptance.mjs`，先预检再驱动 1–6 步。

```bash
node scripts/e2e-acceptance.mjs --dry-run          # 只预检：服务/构建新鲜度/板/工人，不建卡
node scripts/e2e-acceptance.mjs --yes              # 真跑：建卡并唤醒 dev，结束时打印卡 id 与会话
node scripts/e2e-acceptance.mjs --yes --worker dev --reviewer reviewer --timeout 300
```

- 脚本通过服务 REST 驱动：建卡（assignee=dev，会唤醒真实 dev 会话）→ 等真实 `submitted` → 作者自验被拒 → reject → 再派工 → 等第二次 `submitted` → accept → 轮询提交人 `worker_session` 直到 `exit_reason=phase_done`；再查下一任务的引导包确认无「上次打回」。
- 改动与提交由真实 dev 会话完成，脚本只等 `submitted`、不冒充提交人；评审由脚本以 reviewer 身份调 API，且不改派 `assignee`（改派会唤醒真实 reviewer，和脚本的 review 撞车）；「提交后改派仍可验收」由 C1 单测覆盖，真实 reviewer 流程按 §5 手动跑。
- 第 4 步的「首投含上次打回」由脚本查 `GET /workers/:id/bootstrap?taskKey=card:<id>` 的 `rework` 段来验：快审（会话还热）不会新建会话，这一段就是慢审新会话会拿到的内容；要验真实新会话，在 reject 后重启宿主或让工人切到别的任务再切回，再跑脚本的后续步骤。
- 脚本默认要求 `--yes`（会唤醒工人、产生 token），`--force` 才允许工人非 idle；预检发现 `dist` 比宿主（`/v1/health` 服务 pid 的父进程）启动时间新（未重启宿主）会直接失败，避免旧构建假阴性。

## 6. 度量（不建新表）

先固定口径和采集位置；等跑过几轮再决定是否加字段/视图。全部来自现有 `card_activity`、`dispatch_command`、`worker_session`。

| 指标 | 口径 | 采集位置 | 现状 |
|---|---|---|---|
| attempt | 卡最近一次 `reviewed` 的 `detail.attempt`；首次提交后审核记 1，每次打回 +1 | `card_activity`：`action='reviewed'`，`detail_json.attempt` | 可直接查 |
| rework 比例 | 至少被打回一次的卡 / 至少被审核一次的卡 | `card_activity`：按 `card_id` 分组，`action='reviewed'` 且 `detail_json.verdict='rejected'` | 可直接查 |
| 验收时延 | 最近一次 `submitted.at` → 随后一次 `reviewed.at`，按 accepted / rejected 分列 p50 / p90 | `card_activity`：同卡 `action in ('submitted','reviewed')` 按 `at` 排序 | 可直接查 |
| 验收后会话关闭率 | accept 后 N=5 分钟内，提交人出现 `exit_reason='phase_done'` 的会话数 / accept 数 | `dispatch_command`：`kind='session_end'`、`reason='card:<id>'`、`worker_id=提交人`、`created_at≈review.at`；再对 `worker_session.ended_at/exit_reason` | 需 join，暂人工 |
| 返工首 turn 重探索 | 新会话首 turn 内探索类工具调用数（`board_list` / `wiki_search` / `read` / `grep` / `glob` 等） | `worker_session.last_log_ref` 指向的 DSH session NDJSON；按 turn 切分统计工具调用 | 需日志解析，暂人工 |

口径备注：

- `worker_session` 没有 `card_id` / `taskRef` 列，会话与卡的关联只能靠 `dispatch_command.reason=card:<id>` + 时间最近的会话，属**近似**；要精确归因需加字段，本批不加表、不改 schema。
- 「返工首 turn」只对慢审新会话有意义；快审同会话返工不计入该指标。
- 以上不做实时看板，先按需查库；数据量上来再抽视图或定时报表。

## 7. 风险

- 评审列名：优先「待评审」，其次「待验收」；都改名会导致找不到 → 报错并提示，不静默回退。
- 门禁误伤人工流程 → `actor=user`/human 放行。
- `session_end` 与 perTask 切换重复 end → `end` 幂等。
- 工人忘记 submit → 工具描述 + 技能约定 + review 工具拒绝未提交卡。（实测已发生 2 次：C2 rev6、C3 首提均为「手动移列」缺 `submitted`，C4 必须验这条。）
- 会话日志丢失 → 派工 resume 失败：已由 `ensureSession` 的残留会话自愈兜底（识别 `SessionPersistenceNotFoundError` → 结束残留行 → 新建并带引导包），代价是丢一次上下文；识别不到该错误类型的宿主版本仍退回人工 `scripts/reset-worker-sessions.mjs`。实测 2026-12-08 home 重置后 `@all` 五连 dead，即此场景。
- 索引说明：`doc/plan/phases/README.md` 尚未补 P16/P17，本文件与 `card-template.md` 先独立存在，待补齐阶段文件后并入阶段索引；本批不补 P16/P17 阶段文件。
