# P1 执行记录：服务核心与项目隔离

阶段计划：[p1-service-core.md](../plan/phases/p1-service-core.md)｜契约源：[overall.md](../plan/overall.md)

## 已完成

| 任务 | 落地 | 测试 |
|---|---|---|
| T1.1 协议 | `packages/shared/src/project.ts`（zod schema + 类型 + 错误 details） | `packages/shared/test/project.test.ts` |
| T1.2 存储 | `packages/service/src/store/*`（WAL/外键/busy_timeout、连续迁移、`project_id` 闭包绑定） | `migrate.test.ts`、`projects.test.ts` |
| T1.3 控制面 | `packages/service/src/domain/projects.ts`（注册表、建库/建目录/迁移、归档） | `projects.test.ts` |
| T1.4 路由/中间件 | `packages/service/src/http/*`（鉴权、request-id、日志、脱敏、限流占位、统一错误） | `redact.test.ts`、`service.test.ts` |
| T1.5 事件流 | `GET /v1/projects/{slug}/events`（NDJSON、since 补发、实时推送、心跳；`once=1` 快照） | `events.test.ts` |
| T1.6 插件生命周期 | `packages/plugin/src/service/*`（探测/拉起/退避/健康/优雅退出/单实例复用） | `supervisor.test.ts` + [spike/p1](../spike/p1/run.mjs) |
| T1.7 插件 HTTP 客户端 | `packages/plugin/src/service/client.ts`（token、超时、幂等 GET 重试、错误映射、版本校验） | `client.test.ts` |
| T1.8 SPA 壳 | `packages/service/src/ui.ts`（项目列表/新建/详情/归档、`#/status`、事件预览、zh-CN/en） | `ui.test.ts`、`service.test.ts` |
| T1.9 隔离 | 目录/库不重叠、事件流不串、穿越 slug 404、归档不毁历史 | `isolation.test.ts` |

## 偏差与后续

- 工具路径隔离顺延到 P2 T2.4（P1 delta 本无工具）。
- 事件流为 300ms 轮询 + NDJSON；SSE/背压优化留 P3。
- 硬杀宿主可能留下陈旧 `runtime.json`，下次启动覆盖（P7 混沌收紧）。
- 「30s 断线重连」以 `since` 续传测试代表，未真的等 30s。

## 真机证据

[evidence/p1-lifecycle.json](evidence/p1-lifecycle.json)（`node spike/p1/run.mjs`）：

- 宿主加载插件后自动拉起服务（`registrations=service,command:iflow`），`/v1/health` 200；
- 连续两次强杀服务进程，插件均在退避窗口内换新 pid 恢复；
- 关闭宿主后服务端口关闭，无孤儿进程；
- 宿主被硬终止留下的陈旧 `runtime.json` 不阻塞下次启动（stale pid 覆盖）；
- desktop profile 四文件哈希不变。

## 已知边界

- 插件 `dispose` 只在正常退出时执行；硬杀宿主可能留下陈旧 `runtime.json`（下次启动覆盖，P7 混沌再收紧）。
- 事件流为**轮询 + NDJSON**（300ms 粒度）；SSE/背压优化留 P3（消息风暴场景）。
- `/v1/projects/{slug}/events` 的心跳行是 `{heartbeat:true,at}`，不带 `seq`，客户端按 `seq` 去重。
