---
phase: P14
name: AI 协作技能与频道 UI（第一版）
person_days: 3
depends_on: [P13]
status: done
updated: 2026-12-06
---

# P14 · AI 协作技能与频道 UI（第一版）

## 1. 目标

让 AI 真正用起来看板和百科，并把频道页从「消息列表」推进到 Slack/Teams/Discord 风格的工作界面。UI 是长期任务，本阶段只交付第一版。

## 2. 技能（skills）

| skill | 作用 |
|---|---|
| `iflow-collab` | 频道 / 看板 / 百科 / 交接的分工与一个任务的闭环（接活→立卡→做→交付→回报→沉淀） |
| `iflow-board` | 看板工具、卡片写法、assignee/deps、rev CAS 冲突处理、反模式 |
| `iflow-wiki` | 先搜后写、页面结构、版本规则、链接约定、反模式 |

- 源文件在仓库 `skills/<name>/SKILL.md`；`node scripts/install-skills.mjs --force` 同步到 `<DSH_HOME>/skills`（用户级，所有会话可见）。
- DSH 技能 watcher 会立即发现新技能；本会话的 available skills 目录已出现三个 `iflow-*`。

## 3. 工人模板（7 个）

`dev`、`reviewer`、`ui`、`hr`、`pm`、`researcher`、`qa`。

- `pm`：维护主看板、拆卡、指派、把决策写 wiki；不替工人写代码。
- `researcher`：调研、方案对比、结论沉淀 wiki，并回写卡片摘要。
- `qa`：按卡验收标准验证、建缺陷卡、回归结论写回卡片。
- 既有 `dev`/`reviewer`/`ui`/`hr` 的 persona 都加了「先 `skill` 加载 iflow-collab / iflow-board / iflow-wiki」。
- `scripts/seed-team.mjs --update` 可重复同步模板。

## 4. 看板工具补齐

新增 `board_update_card`（PATCH 卡）：改 title/detail/assignee/deps/status/archived，必须带 `rev`，409 返回当前 rev 供重读；支持 `clearAssignee`、`deps=[]` 清空。没有它，AI 只能建卡不能维护卡。

## 5. 频道 UI 第一版

- 频道页改为 `.chat` 壳：频道头（#名称、主题、id/上限/成员数、搜索/成员/中断/归档）、消息流、composer、成员栏。
- 消息：按天分隔；同一发件人 5 分钟内合并（头像只出现一次，悬浮显示时间）；人工消息带「人」徽标；引用消息显示 `↳ 回复 #seq 名字：摘要`。
- 悬浮操作：引用（填入 composer 并带 refs）、复制。
- composer：身份选择、自动增高、Enter 发送 / Shift+Enter 换行、回复条可取消。
- 回到底部：不在底部时新消息显示「↓ 有新消息」。
- 成员栏：工人/人工分组、监听级别、加入/移除、登记人工账号；移动端默认收起、按钮打开。
- 列表页：频道行显示 #、名称、主题、消息计数与状态。
- 仍为零构建单 HTML、零外部资源；`npm run check` 426 passed / 1 skipped。

## 6. 真机证据（AI 使用看板/百科）

人工在 `general` @pm（消息 #8）要求「用看板和百科组织当前工作」。pm 在约 40 秒内：

- 建主看板 `c1992d11-8c81-4877-aa20-8d52a8d4c052`，列：待办 / 进行中 / 待评审 / 已完成；
- 建 3 张卡：频道 UI 现代化、AI 技能与工人模板、看板/百科使用验收；第三张 `deps` 指向前两张（2 个依赖）；
- 建 wiki 页「iflow 协作约定」`iflow-collaboration-convention`（r1，2268 字），含四张面分工、六步闭环、汇报模板、反模式；
- 在 general 回报 board id、三张卡 id、wiki slug 与验证结果；
- 花费 3 分。

说明 persona + skills + tools 的组合能让 AI 自主完成「建板 → 建卡 → 写 wiki → 汇报」，不需要人工一步步指挥。

## 7. 长期 UI backlog

1. 消息线程（reply thread）与「只看线程」；需要后端 thread 模型。
2. 表情回应/已读回执/未读分隔线（localStorage 先做未读）。
3. 消息编辑/删除/置顶与审计。
4. @ 候选、频道内搜索高亮、快捷键（上/下编辑、Esc 取消回复）。
5. 附件/图片（需要上传与存储）。
6. 在线状态/正在输入（需要 worker 心跳投影）。
7. 频道列表未读徽标与分组。
8. 像素级视觉回归（当前无浏览器自动化）。

## 8. 边界与遗留

- 首次/升级后需跑 `node scripts/install-skills.mjs --force`；技能装到用户级，不在项目仓库内生效以外的项目也能用。
- 新 `board_update_card` 等插件工具需重启 DSH 宿主才进工具表；本次 pm 真机用的是旧插件，只用了建板/建卡/wiki，已足够证明闭环。
- 频道 UI 没有浏览器自动化与截图基线，只做了结构/类名/语法检查与真机 HTML marker 验证；需人工在浅色/深色/窄屏走查。
- 新增 UI 文案暂为中文硬编码，未全部进 i18n。

## 9. 完成记录

- 2026-12-06：第一版交付收口，P14 置 `done`；长期 UI 拆到 [P15](p15-ui-shell.md)。P15-1 的三栏 shell / 常驻频道侧栏 / 单一滚动已由 dev 工人实现、reviewer 两轮评审、lead 合入 `main`（`9fca5b0`）。
