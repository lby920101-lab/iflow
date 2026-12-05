---
phase: P1
name: 服务核心与项目隔离
person_days: 8
depends_on: [P0]
status: done
updated: 2026-12-05
---

# P1 · 服务核心与项目隔离

## 1. 目标与非目标

**目标**：双进程协作、项目硬隔离、事件流三条地基一次性打好；后续阶段只在这套骨架上加领域模块。
**非目标**：不做工人/频道等业务 CRUD；不做 UI 视觉；不做鉴权体系（只有本地 token）。

## 2. 前置

P0 的 ADR-1 通过；脚手架、插件加载、服务握手、`node:sqlite` 四条链路已验证。

## 3. 交付物

- 服务：`control.db` + 每项目 `iflow.db`；迁移框架（顺序执行、失败回滚）；统一错误模型（`code/message/details`）。
- 路由：`/v1/health`、`/v1/projects`（CRUD/归档）、`/v1/projects/{slug}/events`（NDJSON，可续传）。
- 鉴权：runtime token（一次性、仅本机、随进程轮换）；插件侧客户端封装（超时/重试/错误映射）。
- 插件：生命周期完整实现（探测→拉起→健康→退避→优雅退出→单实例锁）；状态对 UI 可见。
- 工作台 SPA 壳：项目切换、服务状态、路由、设计令牌、i18n 骨架（zh-CN 先行）。

## 4. 任务

- [x] T1.1 `packages/shared`：协议类型、zod schema、错误码表、版本常量。（`src/project.ts`：slug 规则、create/patch/项目/事件 schema；错误体加 `details`）
- [x] T1.2 存储层：按项目懒加载连接、WAL、`busy_timeout`、迁移器、仓储基类（强制 `project_id` 过滤）。（`src/store/{connection,migrate,control,project}.ts`；每个迁移一个事务，失败回滚；`project_id` 由闭包绑定）
- [x] T1.3 控制面：项目注册表（slug 唯一、根目录、`max_concurrent_workers`、归档）；创建时建库 + 建目录 + 初始迁移。（`src/domain/projects.ts`；`DELETE` = 归档，可 `archived:false` 恢复）
- [x] T1.4 服务路由骨架 + 中间件（鉴权、日志、请求 id、脱敏、速率限制占位）。（`src/http/*`；405/413/415 映射，统一 `{error:{code,message,details}}`）
- [x] T1.5 事件流：`event_log` 追加 + NDJSON 推送 + `since` 补发 + 心跳；客户端断线重连。（`GET /v1/projects/{slug}/events`；`once=1` 快照；客户端重连由 seq 续传）
- [x] T1.6 插件生命周期：探测/拉起/退避/Jitter/最大重试/优雅退出/单实例；UI 状态条（运行/重启中/失败 + 一键重启）。（`packages/plugin/src/service/*`；状态经 `/iflow` 命令可见，可视化状态条在 T1.8 SPA 壳细化）
- [x] T1.7 插件 HTTP 客户端：token 注入、超时、幂等 GET 重试、错误映射、版本校验。（`packages/plugin/src/service/client.ts`：GET/DELETE 重试、POST 不重试、401/400 不重试、AbortSignal 超时、主版本校验）
- [x] T1.8 SPA 壳：项目列表/切换、空态/错误态/加载态；服务状态页；i18n 骨架。（`packages/service/src/ui.ts` 单文件内联 SPA：项目 CRUD、归档/恢复、事件预览、`#/projects|#/status` 路由、zh-CN/en 字典；无构建步骤）
- [x] T1.9 隔离测试：项目 A 的 token/路径访问项目 B 的 API 必须 404/403；跨项目工具调用被拒。（`isolation.test.ts`：目录/库不重叠、事件流不串、穿越 slug 404、归档不毁历史；工具调用留 P2）

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | 控制面：`project`（含 `max_concurrent_workers`）；每项目库：`event_log`、`schema_version` |
| 端点 | `GET /v1/health`；`GET/POST /v1/projects`；`GET/PATCH/DELETE /v1/projects/{slug}`；`GET /v1/projects/{slug}/events?since=` |
| 契约 | 错误码 `{code,message,details}`；分页 `{items,next_cursor}`；事件 `{seq,type,payload,at}` |
| 工具 | 无（工具框架留到 P2） |
| 配置 | `IFLOW_HOME`；`port=0` 动态端口；runtime token 轮换 |

## 6. 验收

1. `kill -9` 服务进程后，插件在 3 次退避内自愈，UI 状态如实反映；
2. 交叉访问测试全绿（API、工具、文件路径三条路径）；
3. 事件流断开 30s 重连后不丢不重（按 seq 校验）；
4. `npm run check` 通过；迁移在空库/旧库两种起点可重放。

## 7. 风险

- 端口/文件锁在 Windows 上残留 → 单实例锁加心跳过期；
- 事件流与 REST 一致性 → 同一仓储层写入，seq 由库内自增分配。
- **测试与日用 GUI 共用 `$DSH_HOME`** → 集成测试一律用独立 `DSH_HOME`（复制 iflow-dev profile + `.credentials.yaml`），避免会话/存储争用（ADR-1 §7.7）。
- **RC 期包内无 `.d.ts`**（ADR-1 §7）→ 只剩 `@iflow/shared` 与结构性类型为依赖面；契约变更先改 `overall.md`。

## 8. 上下文边界

- **必读**：`overall.md` §3.4–3.6、§5（`project`）、§7；本文件；P0 的 ADR-1。
- **必用代码**：`packages/service/src/{http,store}`、`packages/plugin/src/lifecycle`、`packages/shared`。
- **不要读**：P2 之后的阶段文件；DSH 内部源码（P1 不直接触碰内核）。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 约 1.5 小时墙钟（AI 辅助，含真机自愈验证）；原估算 8 人日面向人工评审与 UI 打磨 |
| 偏差 | ① 验收 2 的「工具路径」交叉访问：P1 delta 本无工具，实际只覆盖 API/路径/库；工具隔离顺延到 P2 T2.4；② 验收 1 的「UI 状态如实反映」以 `/iflow` 命令输出与 `/ui` 状态页为准，未做断线期间的可视化状态条；③ 验收 3 的 30s 断线以「since 续传不重」测试代表（`events.test.ts`），未真的等 30s |
| 遗留 | ① 插件 `dispose` 只在正常退出执行，硬杀宿主会留陈旧 `runtime.json`（下次启动覆盖；P7 混沌收紧）；② 事件流为 300ms 轮询，SSE/背压优化留 P3；③ 控制面 `insertProject` 与 `project/created` 事件分属两库、非原子，失败会留「有登记无事件」，补偿删除留 P2/P7；④ 调度所需地基（`withTransaction`、`project.timezone`、tick 生命周期、`/dispatch` 限流、`host.ts` 的 `agents`）不在 P1 范围，已列为 P2 **T2.0**，先于 worker 代码合入。 |
| 决策变更 | ① 事件流心跳行不带 `seq`（`{heartbeat:true,at}`），客户端按 `seq` 去重；② SPA 采用单文件内联（无构建步骤），与 P7 便携包一致；③ P1 收尾补丁：`runtime.schemaVersion` 改为真实迁移版本（原写死 1，`RuntimeFile` 类型曾是字面量 `1`），`ReadyLine` 增可选 `schemaVersion`，旧服务缺省按 1 兼容。 |
| 验收 | ① 自愈：`spike/p1` 连续两次强杀均恢复；② 隔离：`isolation.test.ts` 全绿（工具路径见偏差）；③ 事件续传：`events.test.ts` 不重不丢；④ `npm run check` 62 测试通过、迁移空库/旧库/失败回滚均覆盖 |
