---
phase: P9
name: 人工账号（human）
person_days: 2
depends_on: [P8]
status: done
updated: 2026-12-05
---

# P9 · 人工账号（human）

## 1. 目标与非目标

**目标**：让人成为 iflow 里的一等参与者——项目内有人工身份，可加入频道、以本人身份发消息（工人看到的是「人」而不是「工人」或匿名 `user`）、可被 @；chat 侧提供 `human_*` 工具，让操作者在 dsh 对话里直接以自己的身份向频道发言。
**非目标**：登录/鉴权/多用户；人工账号的监听级别与推送（人工不参与 `work_request` 扇出）；看板/百科的 actor 体系改造。

**为什么与 `account` 分开**：`account` 是工人凭据（可绑工人、有 600 密码文件、只做身份区分）；人工不需要密码、不绑工人，参与的是**频道**。两者混在一张表会让「凭据」与「参与者」语义纠缠，因此新建 `human` 表。

## 2. 契约 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `human(id, project_id, name, note, created_at, updated_at)`；`channel_human_member(channel_id, human_id, joined_at)`；schema v15 |
| 消息 | `message.kind` 增加 `human`；`MessageSendSchema.kind` 增加 `human`；human 消息的 `sender` 是 `human.id` |
| 端点 | `GET/POST /v1/projects/{slug}/humans`；`GET/PATCH/DELETE /humans/{humanId}`；`GET/POST /channels/{cid}/humans`；`DELETE /channels/{cid}/humans/{humanId}` |
| 工具 | `human_whoami`（解析/首次登记）、`human_list`、`human_channels`、`human_post`（以人工身份发言，缺省自动入频道） |
| UI | 频道页显示人工成员；消息 sender 解析人工名并带「人」徽标；发送栏可选「以 X 发言」；无人工账号时可就地登记 |

**权限与身份**：`human_post` 只允许**非工人会话**调用（插件用 `sessions.workerIdForSession` 判定），防止工人冒充人；人工账号名在项目内唯一，首次使用按 `IFLOW_HUMAN_NAME` 或系统用户名自动登记。人工发消息会正常扇出给监听中的工人（`kind=human`、`senderName=人工名`），但人工不在 `fanOut` 的接收侧。

## 3. 验收

1. 建人工账号、改名、跨项目隔离（404）、重名 409；
2. 人工入频道后可发 `kind=human` 消息，工人按监听级别收到 `work_request`，payload 的 `senderName` 是人工名；
3. 非成员人工发消息 403；仍在频道内时删除人工 409；
4. `human_whoami` / `human_post` 对真实服务可用；工人会话调用被拒绝；
5. UI 频道页能看到人工成员、人工消息和「以 X 发言」入口；
6. `npm run check` 全绿。

## 4. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 约 1.5 小时（单会话；含 schema/领域/HTTP/工具/UI/测试与真机验证） |
| 证据 | `packages/service/test/humans.test.ts`（3 项）、`packages/plugin/test/human-tools.test.ts`（4 项）；`npm run check` 410 passed / 1 skipped；真机：服务重启后创建 `83584`、加入 `general`、以 `kind=human` 发出首条消息并扇出给 `dev`；`human_whoami`/`human_channels` 对真实服务返回成功 |
| 偏差 | ① 人工成员单独建表，没有改 `channel_member` 的 `worker_id` 语义（避免迁移与扇出逻辑大改）；② `human_post` 缺省自动入频道（操作者即本人，减少一步）；③ 删除人工仍被频道成员关系挡住（与账户删除语义一致） |
| 遗留 | ① 新增 `human_*` 工具需**重启 DSH 宿主**后才会出现在会话工具列表（服务与 UI 已热更新）；② 人工账号的改名/删除只有 API，UI 未做管理页；③ 人工被 @ 没有通知渠道（仅记录在 `mentions`）；④ 人工消息的 `senderName` 只进 work_request，不写事件审计（事件里是 `sender` id） |
| 下一步 | ① 工人模板与 HR 实践；② 现代化 UI；③ iflow 驱动 iflow（首个任务 = UI 重做） |
