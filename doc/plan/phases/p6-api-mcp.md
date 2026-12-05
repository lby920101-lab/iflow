---
phase: P6
name: 对外 API 与 MCP
person_days: 9
depends_on: [P3]
status: done
updated: 2026-12-05
---

# P6 · 对外 API 与 MCP

## 1. 目标与非目标

**目标**：外部脚本/其他 agent 能安全接入；REST 为主，MCP 为薄适配（可裁剪）；审计可查。
**非目标**：不做 OAuth/第三方登录；不做公网暴露与 TLS 终止（默认只监听回环）；不做 SDK 生成。

## 2. 前置

P3 的频道/消息接口稳定；P4 的预算查询可用（对外只读）；P2 的工人查询可用。开工前先看清三件事：① 服务只有一条本地 runtime token（Bearer/Cookie），没有 scope 概念；② 限流已有「全局 1200/min + `/dispatch` 600/min」两条通道，P6 要加第三条按 token 计的 ext 通道；③ 内部路由已 102 条，对外只做最小投影，不要镜像。

## 3. 交付物

- 对外 API：`/v1/ext/*`，token（哈希存储、可吊销）、scope（`read/write/admin`）、限流、审计、OpenAPI 文档。
- MCP Server：stdio 传输，工具映射到既有领域层（不复制逻辑），默认只读，写操作按 scope 开关。
- 后台管理补齐：诊断包导出、审计筛选（列表/中止/重启/预算在 P4 已建）。
- 示例脚本（Node / Python 各一段）与接入文档。

## 4. 任务

- [x] T6.1 token 模型与中间件（哈希、scope、吊销、最后使用时间）。
- [x] T6.2 对外路由（复用领域层，不复制逻辑）；限流（令牌桶）+ 429 语义。
- [x] T6.3 OpenAPI 生成 + 契约测试（实现与文档一致）。
- [x] T6.4 MCP Server：stdio + 工具映射 + 只读/读写两档；与 REST 共用鉴权与审计。
- [x] T6.5 审计与诊断包（脱敏后导出）。
- [x] T6.6 示例脚本与接入文档。
- [x] T6.7 越权测试：scope 不足、跨项目、吊销后、限流触发，全部符合预期。

## 4.1 推进批次

| 批次 | 任务 | 可验证产出 |
|---|---|---|
| 1 | **T6.1** | token 表（v14）+ 中间件 + 本地 token 自举；token 只能由本地通道创建 |
| 2 | **T6.2（读）** | ext 读路径：workers / budget / channels / messages / boards / wiki |
| 3 | **T6.2（写）+ T6.5（审计）** | 最小写集（发消息、建频道、移卡、调额）+ `ext/request` 审计 |
| 4 | **T6.7** | 越权/跨项目/吊销/限流测试，随 1–3 同步写，不留到最后 |
| 5 | **T6.3** | 路由注册表 → 生成 OpenAPI + 双向契约测试 |
| 6 | **T6.4** | MCP stdio 入口：HTTP 调服务，stdout 只走 JSON-RPC |
| 7 | **T6.5 + T6.6** | 诊断包、审计筛选、示例脚本与接入文档 |

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | `api_token`（v14）；审计视图（基于 `event_log`） |
| 端点 | `/v1/ext/*`（**最小投影**：频道/消息/工人/预算/看板/百科的读 + 少量写）；`/v1/ext/openapi.json`；`/admin/tokens`；`/admin/audit`（筛选）；`/admin/diagnostics` |
| 工具 | MCP 工具集 = ext 读子集 + 按 scope 开放的写操作（不直接暴露内部 102 条路由） |
| 契约 | token 格式 `iflow_<prefix>_<secret>`（库存 sha256、只显示前缀）；scope 矩阵；429 + `Retry-After`；MCP **stdout 只允许 JSON-RPC** |

## 6. 验收

1. 第三方脚本仅凭 token 完成「建频道→发消息→查预算」；
2. scope 不足与吊销后请求全部 401/403，并有审计记录；
3. MCP 客户端能列出工具并完成一次只读查询；
4. OpenAPI 契约测试通过；诊断包不含任何凭据明文；
5. **提权防护**：ext token 访问 `/v1/projects`、`/admin/*`、`/ui` 一律 403，且**不能创建/轮换 token**；
6. **MCP 通道纯净**：stdout 只出现 JSON-RPC 行（无日志）；`read` scope 下只读工具可用、写工具被拒。

## 7. 风险

- 对外 API 变成第二套实现 → 强制复用领域层，路由只做协议转换（Code review 检查项）；
- 限流误伤本地 SPA → SPA 走内部通道，不占对外配额；
- MCP 规范变动 → 只实现 stdio + 基础工具语义，不做深度特性；
- **提权**：ext token 若能调内部端点或自建 token，scope 形同虚设 → 中间件按「token 类型 × 路径前缀」做白名单，写测试兜底；
- **OpenAPI 漂移**：手写 spec 必与实现不一致 → 以路由注册表为唯一源生成，契约测试双向断言；
- **审计洪泛**：每次 GET 都记事件会淹没事件流 → 只记写操作与鉴权失败，读操作计数聚合；
- **镜像 102 条内部路由**：对外全会变成兼容负担 → 只投影最小可用集，新增对外端点需显式登记。

## 8. 上下文边界

- **必读**：`overall.md` §2.3（Q7）、§3.5、§5（api_token）、§7；本文件。
- **必用代码**：`packages/service/src/server.ts`（鉴权与两条限流通道）、`packages/service/src/http/rate-limit.ts`、`packages/service/src/http/projects-router.ts`（102 条内部路由，**按需投影**）、`packages/service/src/domain/*`（只调用，不修改语义）、`packages/shared`。
- **不要读**：P5 的看板/百科实现细节（除对外投影需要）；插件宿主侧代码（P6 只做服务侧）。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | —（AI 代理按 7 个批次连续完成，未按人日计） |
| 偏差 | ① `api_token` 在 overall §5 字段外补 `prefix` / `created_at`（列表只显示前缀、按前缀查找）；② 对外预算统一用「分」，不暴露 micros；③ 不提供独立 rotate 端点，轮换 = 新建 + 吊销；④ MCP 工具 17 个（读 13 + 写 3 + admin 1），未做 resources/prompts。 |
| 遗留 | 非目标：OAuth/第三方登录、TLS 与公网暴露、按端点细粒度权限、token 使用 IP 记录、MCP 流式/采样等深度特性。 |
| 决策变更 | 无契约破坏性变更；scope 采用 `read < write < admin` 层级，token 管理只归本地通道（ADR-5 §2/§3）。 |

### 实现与验收锚点

- 核心代码：`packages/service/src/domain/api-tokens.ts`、`store/api-token.ts`、`http/ext/{registry,openapi,router,rate-limit,metrics,projections}.ts`、`mcp/{main,server,tools,http-client}.ts`、`domain/diagnostics.ts`。
- 测试：`packages/service/test/{ext-api,openapi,mcp,diagnostics}.test.ts`（覆盖 §6 的 6 条验收）。
- 文档：`docs/adr/ADR-5-P6对外API与MCP.md`；接入指南与示例：`packages/service/examples/`。
