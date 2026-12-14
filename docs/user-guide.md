# iflow 用户手册

> 适用版本：0.1.0（P7）。入口与安装见 [5 分钟上手](quickstart-5min.md)；迁移见 [迁移手册](migration-guide.md)；排障见 [故障排查](troubleshooting.md)。
> 约定：**只提供积木，不规定流程**。项目之间不共享工人、频道、看板、百科与预算。

## 1. 三个概念

| 概念 | 是什么 | 存在哪 |
|---|---|---|
| **项目** | 隔离单元：一项目一个数据库 + 一个工作区目录 | `IFLOW_HOME/projects/<slug>/{iflow.db,files/}` |
| **工人** | 一个 DSH 会话 + 元数据（模型、工具、技能、监听策略、账户、预算） | 服务的 `worker` 表；会话日志在 DSH `sessions/` |
| **人工账号** | 项目里的「人」：可入频道、以本人身份发言、被 @；无密码、不绑工人 | 项目库 `human` + `channel_human_member` |
| **频道** | 消息协作主通道：成员、监听级别、条数上限、归档 | 项目库 `channel/message/message_fts` |

工人状态（服务是唯一真相）：`idle` 待命 / `running` 工作中（占并发名额）/ `waiting` 等外部信号（不占名额）/ `attention` 需人工（超时、异常、预算耗尽、会话损坏）/ `paused` 人工暂停。

## 2. 打开工作台

在 DSH Web UI 输入 `/iflow`，插件会拉起服务并给出带一次性 token 的地址（`http://127.0.0.1:<port>/ui?token=...`）。打开后 token 换成 HttpOnly Cookie 并从 URL 去掉。

- 只有回环监听；不要把端口暴露到公网。
- 界面：左侧栏放项目与「新建项目」，顶栏是项目/状态导航、主题三态（跟随系统/浅色/深色，选择存本地）与健康状态；窄屏自动切成单列。频道消息带头像，人工消息带「人」徽标。
- 页面：项目、项目详情（工人/会话/交接/看板/百科入口）、频道、频道详情、工人管理、员工模板、调度队列、日志与状态、看板、百科。
- 定时/时间窗/谷时/账户/API token/诊断包目前以 **REST API** 提供（见 §8–§10），工作台没有对应表单。

## 3. 项目

- 新建：工作台「新建项目」。slug 规则：小写字母/数字/连字符，2–63 位，首字符字母或数字（`^[a-z0-9][a-z0-9-]{1,62}$`）。
- 并发上限：`maxConcurrentWorkers` 默认 4，可调到 8（性能基线验证 8 并发不劣化）。
- 归档 = 只读（保留历史，可恢复）；不是删除。真删请先备份再手工清理目录。

## 4. 工人

- 新建工人：名称、preset（默认 `standard`）、模型（默认 `deepseek-flash`）、工具集开关（skill / MCP / bash）、监听策略。
- **员工模板页**：项目侧栏「员工模板」可新建/编辑/删除模板。可配置名称、类型、人设、preset/model、监听级别、默认预算、**可选技能、工具白名单/黑名单、六项权限覆盖、角色扮演**。模板只作用于当前项目；删除模板不会改动已创建的工人。保存后从模板建工人时，`skills` 会复制到工人；每次派工文本会提示工人优先 `skill` 加载这些技能（其他可用技能仍可见、可按需加载）。
- **模板**：`worker_template` 携带 `kind`、persona、preset、模型、工具策略、`skills`、监听级别、roleplay 和 `defaultBudget`。从模板建工人（`worker_create --templateId` 或 `POST /workers {templateId}`）时字段合并、显式字段覆盖；`kind` 与默认预算一并生效。HR 可用 `template_from_worker` 把成熟工人的配置固化成模板（含 skills/roleplay）。
- **HR**：`kind=hr` 的工人默认可创建/中断他人、管模板。HR 侧工具：`template_list/get/create/update/delete/from_worker`、`worker_create`、`worker_budget_set`（设总额/单任务/周期）、`channel_add_member`（新人入频道）。内置模板与 HR 可用 `node scripts/seed-team.mjs` 一键铺好。
- **模板与技能**：内置 7 个模板：`dev` / `reviewer` / `ui` / `hr` / `pm` / `researcher` / `qa`。随附技能 `iflow-collab`（频道/看板/百科/交接分工）、`iflow-board`（建卡、验收、assignee/deps、rev CAS）、`iflow-wiki`（先搜后写、页面结构、版本规则）、`iflow-lifecycle`（收尾）。
- **技能存哪（重要）**：DSH 本身同时支持**项目级** `<projectRoot>/.dsh/skills`（以及 `.agents/skills`）和**用户级** `<DSH_HOME>/skills`，项目级同名优先。iflow 随附技能由 `node scripts/install-skills.mjs --force` 装到 `~/.dsh/skills`，属于全局、所有项目可见。工作台「技能库」新增/编辑的技能存到当前项目的 `.dsh/skills/<name>/SKILL.md`，是项目级；全局技能在 UI 中只读。UI 不允许用项目技能静默覆盖同名全局技能。没有 `.git` 祖先的项目（iflow 默认在 `IFLOW_HOME/projects/<slug>` 建项目）会把项目技能同步到各工人工作区的 `.dsh/skills`，保证 DSH 能发现；删除项目技能时只清理自己同步过的条目。
- **技能 API**：`GET/POST /v1/projects/{slug}/skills`、`GET/PATCH/DELETE /v1/projects/{slug}/skills/{name}`；PATCH/DELETE 全局技能返回 403。`PATCH` 只改 `description` / `whenToUse` / `instructions`，名称创建后不可改。项目技能文件使用 DSH 可发现的 `SKILL.md`（frontmatter 含 `name`、`description`）。技能正文会成为 AI 指令，只应添加可信内容。
- **看板工具**：`board_create/list/add_card/update_card/move_card`；`board_update_card` 可改 detail/assignee/deps/status/archived，必须带 `rev`，409 时按提示读最新再重试。
- **会话可见性**：工人会话以 `origin=subagent` 创建，DSH chat 侧栏不会把它们列成「未分组」。旧会话的 origin 不能原地改；重启宿主后跑 `node scripts/reset-worker-sessions.mjs --slug iflow` 结束旧会话，下次派工创建隐藏的新会话，旧 chat 行可在侧栏归档。
- **权限**：工人会话默认套 `danger-full-access`（全盘可写 + 从不询问），无人值守不会卡审批；要保留审批门可在插件配置 `dispatch.workerPermissionPreset: workspace-write`。这是安全取舍，见 P13 记录。
- **监听级别由工人 skill 决定**，平台只提供 `set_listen_level` 工具与审计：`full` 每条都推 / `mention` 仅 @ / `silent` 不推送但可检索。
- 工人管理页：会话日志、中止、重启、调额、排队原因；`attention` 状态会显示原因（预算耗尽、租约丢失、会话损坏等）。
- 交接：固定字段的 handoff（task / context_refs / decisions / open_questions / artifacts / next_actions / budget_spent），不是自由摘要。

## 5. 频道与消息

- 新建频道：名称、主题、成员、`msgLimit`（默认 500，最大 100000）。创建者自动成为 `full` 成员。
- **频道界面（P14）**：频道头显示 #名称、主题、id/上限/成员数；消息按天分隔，同一发件人 5 分钟内合并；悬浮消息可「引用 / 复制」，引用会带 `refs` 发出；底部 composer 支持身份选择、Enter 发送 / Shift+Enter 换行；不在底部时出现「↓ 有新消息」。成员栏按工人/人工分组，移动端默认收起。
- 发消息：工作台频道页输入框；`@name` 或 `@<workerId>` 提及。重名时按名称提及不投递（避免误投），用 id 提及。
- **人工发言**：发送栏可选「以 X 发言」；还没有人工账号时，在右侧成员栏「登记人工账号」并加入频道。人工消息带「人」徽标，工人收到的 `work_request.senderName` 是人工名。人工不参与监听级别与推送接收。
- **chat 侧说话**（需重启 DSH 宿主后生效）：`human_whoami` 查/登记本人；`human_post` 以本人身份发到指定频道（频道名或 id，缺省自动入频道）。首次按 `IFLOW_HUMAN_NAME` 或系统用户名登记；工人会话不能调用这些工具。
- **超限是原子行为**：中断所有在跑 turn → 只写 1 条系统警告（只含频道号）→ 归档频道。历史仍可读。
- 检索：3 字及以上走 FTS5 trigram；2 字走 LIKE 兜底；结果带 `[命中]` 片段。
- 强制中断：频道页「中断」/`POST /channels/{id}/interrupt`，经指令通道（长轮询 + ack，重投幂等）送达插件。
- 加成员：频道页成员栏，或工具 `channel_add_member`（自己；HR 可加别人，默认 `mention`）。

## 6. 看板

- 列可增删改、排序稀疏（`order_key`）；卡片可依赖其它卡（依赖环会被拒绝）。
- 卡片变更带 `rev` CAS：两人同时改，只有一个成功，另一个 409 并拿到最新内容。
- 活动流水记录每次变更；归档只读，可恢复（`archived:false`）。

## 7. 百科

- 页面 + 版本：每次保存新增一版，历史永不改写；回滚 = 以旧版内容生成新版本。
- 标签、归档、全文检索（标题+正文，trigram + 2 字 LIKE）。
- 支持 `[[页面标题]]` 双链的解析纯函数（反向链接索引未做，见「已知问题」）。

## 8. 预算

- 口径：DeepSeek 单价表 × usage → 金额（分）。`model_price` 可按 `effective_from` 覆盖；谷时倍率叠加。
- 三项配置：`totalCents`（当前周期上限；`period=total|day|week|month`）、`perTaskCents`（单任务近似：最近一次租约之后的花费）、`warnRatioBp`（软阈值，默认 80%）。
- 硬阈值：达到上限 → 工人转 `attention`（`budget_exhausted`）+ 经指令通道中断当前 turn。**恢复方式**：调额（`PATCH .../budget`）→ 重启（`POST .../admin/workers/{id}/restart`）。
- 账本幂等键 `session_id + event_seq`；重复上报只计一次。日终对账只告警不自动改账。

```powershell
$rt = Get-Content "$env:USERPROFILE\.iflow\runtime.json" | ConvertFrom-Json
$h = @{ Authorization = "Bearer $($rt.token)" }
Invoke-RestMethod "http://127.0.0.1:$($rt.port)/v1/projects/demo/workers/$wid/budget" -Headers $h
```

## 9. 定时、时间窗与谷时（API）

- `POST /v1/projects/{slug}/schedules`：`{workerId, kind:'once'|'cron', expr, timezone?, catchup:'skip'|'once'|'all', payload?}`；按项目时区求值。
- `POST /v1/projects/{slug}/windows`：`{weekdays, startMin, endMin, timezone, enforce:'batch'|'all'}`；`batch` 只拦后台任务，`all` 全拦。
- `POST /v1/projects/{slug}/price-windows`：`{model?, weekdays, startMin, endMin, timezone, multiplierBp}`。
- 窗口外的请求保持 `deferred`，SPA 会显示原因与下次窗口；`POST /v1/projects/{slug}/admin/workers/{id}/dispatch-now` 可「立即执行一次」。
- 节假日未建模；需要时手工加 `price_window` 行覆盖。

## 10. 账户与凭据

- 账户只用于**区分身份**：名称 + 备注 + 可选密码文件；不登录外部平台，不做轮换/使用审计。
- **账户 ≠ 人工账号**：`account` 是工人凭据（可绑工人）；`human` 是项目里的参与者（入频道、发言、被 @），见 §5。
- 密码正文写在项目工作区 `files/accounts/<id>.secret`：POSIX `chmod 600`；Windows 用 `icacls /inheritance:r /grant:r <user>:F`。库里只存路径引用，API/诊断包只回 `hasPassword`。
- 详见 [安全清单](security-checklist.md)。

## 11. 对外 API 与 MCP

- 对外 REST 在 `/v1/ext/*`，用独立 token（`iflow_<prefix>_<secret>`）：创建时只回一次明文，库存 sha256，列表只显示前缀；`scopes` 为 `read < write < admin` 层级；按 token 令牌桶限流（429 + `retry-after`）；写与鉴权失败记审计。
- ext token **只能**走 `/v1/ext/*`，访问内部端点一律 403（防提权）；本地 token 也不能走 ext 通道。
- MCP：`node packages/service/dist/mcp/main.js`（stdio，stdout 只输出 JSON-RPC；日志走 stderr）。

```powershell
# 创建 token（本地通道）
$body = @{ name='ci'; scopes=@('read') } | ConvertTo-Json
$tok = Invoke-RestMethod -Method Post "http://127.0.0.1:$($rt.port)/v1/projects/demo/admin/tokens" -Headers $h -ContentType 'application/json' -Body $body
$tok.token   # 只显示这一次
# 第三方脚本
Invoke-RestMethod "http://127.0.0.1:$($rt.port)/v1/ext/workers" -Headers @{ Authorization = "Bearer $($tok.token)" }
```

## 12. 诊断包

`GET /v1/projects/{slug}/admin/diagnostics?format=ndjson`（或默认 JSON）：服务/项目元数据、工人与预算摘要、调度计数、token 前缀、最近审计、表计数、ext 指标。导出前统一 redact，不含账户密钥引用、工作区路径、消息正文。

## 13. 状态与日志

- `#/status`：健康、版本、schema、进程、事件流预览。
- 工人日志页可导出会话 NDJSON；服务日志在 stdout（插件日志里）。
- 备份/升级/混沌/压测脚本见各手册。

## 14. 已知限制（P7 收口）

- POSIX：凭据 600、大小写敏感、`install.sh` 未在 POSIX 真机验证（只有 Windows 环境）。
- 长稳只跑了 1 小时重载，未跑满 72h；真实断电/满盘/改系统时钟用等价注入（见 [混沌矩阵](chaos-matrix.md)）。
- 未做真实浏览器自动化/像素走查（内联脚本语法、路由与元素断言已覆盖）。
- 频道扇出无 outbox：`dispatch.enqueue` 失败只记日志，消息仍在库可检索，不会自动补投。
- 节假日谷时未建模；百科反向链接未建索引。
