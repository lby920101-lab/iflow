# ADR-5：P6 对外 API 与 MCP 实现决策

- 日期：2026-12-05
- 状态：**已实现**
- 基线：`main` @ `34829c0`（P6 计划细化：批次、提权防护、MCP stdout 约束）
- 契约源：`doc/plan/overall.md` §2.3（Q7）、§3.5、§5（`api_token`）；`doc/plan/phases/p6-api-mcp.md` §4.1/§5/§6
- 结论一句话：**对外 API 是领域层之上的一层最小投影**——token 只存 sha256、只回前缀，ext token 按「类型 × 路径前缀」白名单隔离在 `/v1/ext/*`，配额按 token 独立令牌桶；OpenAPI 由路由注册表生成并双向契约测试；MCP 是 stdio 薄适配，stdout 只走 JSON-RPC。

## 1. 范围

P6 的 7 个批次（T6.1–T6.7）。不引入新契约字段之外的概念：REST 仍是主入口，MCP 可裁剪；不做 OAuth/TLS/SDK 生成/公网暴露。

## 2. token 模型（T6.1）

### 2.1 表（数据面 v14）

`packages/service/src/store/project.ts` 新增：

```
api_token(
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,          -- iflow_ 之后 8 位十六进制
  hash TEXT NOT NULL,            -- sha256(完整 token)，十六进制
  scopes_json TEXT NOT NULL,     -- ["read","write","admin"] 子集
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  UNIQUE(project_id, prefix)
)
```

相对 overall §5 的字段清单，**只补了 `prefix` 与 `created_at`**：

- `prefix` 是「列表只显示前缀」的必要条件，也是按前缀索引查找的入口；secret 仍靠完整 sha256 + 常量时间比较；
- `created_at` 用于列表排序与审计追溯；
- 不存 `last_used_ip`、不存明文、不存派生密钥。

### 2.2 格式与生命周期

- 格式：`iflow_<8 位小写十六进制 prefix>_<32 字节 base64url secret>`；
  正则 `^iflow_([0-9a-f]{8})_([A-Za-z0-9_-]{40,80})$`（`packages/shared/src/api-token.ts`）。
- 创建：仅本地通道 `POST /v1/projects/{slug}/admin/tokens`；明文只在该响应出现一次。
- 列表：`GET /v1/projects/{slug}/admin/tokens` 只回 `prefix`，不含 `hash`。
- 吊销：`POST .../admin/tokens/{id}/revoke`，幂等；已吊销再吊销不重复写审计。
- 轮换 = 新建 + 吊销；不提供 `rotate` 语义端点（减少「旧 token 何时失效」的歧义）。
- `last_used_at`：成功鉴权后写，同一 token 60s 内只落库一次（避免每请求一次写放大）。
- 上限：每项目 100 个 token（防误建撑表）。

### 2.3 scope

`read < write < admin` 的层级判定（`grantsScope`）：

- `read`：全部 GET；
- `write`：read + 建频道/发消息/移卡；
- `admin`：write + 调额（`PATCH /v1/ext/workers/{id}/budget`）；
- **admin 不等于 token 管理**：token 管理只存在于内部 `/v1/projects/*` 通道，ext token 在中间件层就被拒绝。

## 3. 鉴权中间件与提权防护（T6.1/T6.7）

`packages/service/src/server.ts` 的鉴权顺序：

1. 读取 Bearer / `/ui` 首屏 query / Cookie 中的 token；
2. 先与本地 runtime token 常量时间比较；
3. 非本地且非空 → 按 `iflow_` 格式查所有项目库（token 自带项目归属，ext 请求不带 slug）；
4. 按「token 类型 × 路径前缀」判定：

| token 类型 | `/v1/ext/*` | 内部 `/v1/projects/*`、`/admin/*`、`/ui`、`/v1/health`、`/v1/shutdown` |
|---|---|---|
| 本地 runtime | 403（需 ext token） | 允许 |
| ext 有效 | 允许（再按 scope 判定） | **403** + `ext/auth_failed` 审计 |
| ext 已吊销 | 401 | 401 |
| 未知/格式不符 | 401 | 401 |

- 本地 token 也可以从 `/ui?token=` 换 Cookie；ext token 走该路径直接 403。
- 所有 ext 请求的项目上下文由 token 行决定：路由里没有 `slug` 参数，第三方无法跨项目。
- 复用了既有 `tokenEqual`（`crypto.timingSafeEqual`）；哈希比较同样用常量时间（`hashesEqual`），长度不同直接 false。

## 4. 对外路由与投影（T6.2/T6.3）

### 4.1 唯一源：路由注册表

`packages/service/src/http/ext/registry.ts` 的 `EXT_ROUTE_METAS` 同时是：

- 运行时路由（`createExtRoutes` 按 `operationId` 绑定 handler）；
- OpenAPI 生成输入（`buildOpenApi`）；
- MCP 工具/REST 对应关系的核对基准。

19 条端点：workers（2）、budget（2）、channels（3）、messages（1）、boards（3）、wiki（3）、whoami、openapi、写 4 条（建频道/发消息/移卡/调额）。**不镜像**内部 102 条路由；新增对外端点必须先在注册表登记，否则契约测试失败。

### 4.2 最小投影

`projections.ts` 用显式字段挑选（不 spread），剔除：

- `workspacePath`（本机路径）、`projectId`（项目由 token 绑定）；
- `params/tools/listenPolicy`（内部工具策略）；
- 预算 `spentMicros` 等内部精度字段（对外只用分）；
- 看板活动流水（第三方只需快照）。

### 4.3 写操作的协议约束

- 建频道/发消息强制以 `user` 身份（忽略 `createdBy/sender/kind`），避免第三方冒充工人；
- 移卡复用 `CardMoveSchema` 的 `rev` CAS（冲突 409 + 当前卡）；
- 调额复用 `BudgetService.update`，操作者记为 `ext:<prefix>`，审计可追溯到 token 前缀而非明文。

## 5. 限流（T6.2）

- 第三条通道：`ExtTokenBucketLimiter`，**按 tokenId** 的令牌桶，默认 120/min；
- 独立于全局 1200/min 与 `/dispatch` 600/min：ext 请求在进入内部路由前就分流，不碰内部桶；内部流量也不会给 ext 桶充值；
- 429 带 `Retry-After`（秒，向上取整）+ `x-ratelimit-limit/remaining`；
- 限流拒绝不写审计（既非写操作也非鉴权失败），只计数（`metrics.rateLimited`）。

## 6. 审计（T6.5）

- 写操作：`ext/request`，字段 `tokenId/tokenPrefix/method/path/operationId/scope/status`；
- 鉴权失败：`ext/auth_failed`，`reason` ∈ `scope_denied | internal_path_forbidden | revoked_token | invalid_token`；
- GET：不写事件，仅进程内计数聚合（`ExtMetrics`，按方法/scope/状态）；
- 审计事件永不包含 token 明文或 sha256；`tokenPrefix` 只是展示前缀；
- `/admin/audit` 扩展筛选：`type`（精确，`*` 结尾做前缀）、`since`、`until`、`limit`；默认类型包含 `admin/%`、`budget/%`、`ext/%`。

## 7. OpenAPI（T6.3）

- `buildOpenApi(EXT_ROUTE_METAS)` 生成 3.1 文档；每个 operation 带 `x-iflow-scope`、`security: bearerAuth`；
- 契约测试（`packages/service/test/openapi.test.ts`）双向断言：
  1. 注册表每条都在 spec 里（path + method + scope + 响应码）；
  2. spec 里每条都能命中运行时路由（用同一注册表构造的 matcher）；
  3. 不允许出现 `/v1/projects`、`/admin`、`/ui` 等内部路径。
- 运行时 `GET /v1/ext/openapi.json` 输出同一份文档（servers 用实际端口）。

## 8. MCP（T6.4）

- 独立入口：`packages/service/src/mcp/main.ts`（构建后 `dist/mcp/main.js`，`iflow-mcp` bin）；
- 只依赖 Node 标准库 + 共享类型，**不 import host/plugin**；
- 通过 HTTP 调 `/v1/ext/*`，env：`IFLOW_API_URL`/`IFLOW_URL`/`IFLOW_PORT` + `IFLOW_TOKEN`/`IFLOW_API_TOKEN`；
- stdio 传输：JSON-RPC 2.0 按行分帧，协议版本 `2024-11-05`；
- `initialize` 时调 `/v1/ext/whoami` 取得 scope，`tools/list` 只返回当前 scope 可见的工具；`tools/call` 对写工具再做一次 scope 判定（`isError: true`）；
- **stdout 只写 JSON-RPC 帧**；日志全部 `stderr`（有测试逐行 assert stdout 可解析且无日志行）。

## 9. 诊断包（T6.5）

`GET /v1/projects/{slug}/admin/diagnostics[?format=ndjson]`：

- 单 JSON 或 NDJSON（9 个 section：meta/service/project/workers/dispatch/tokens/audit/counts/metrics）；
- 导出前统一 `redactValue`；`redactText` 新增 `iflow_…` 明文与 64 位 sha256 的抹除；
- token 只出 `prefix`；不导出工作区路径、账户密码/引用、事件正文；
- 测试断言：runtime token、API token 明文、sha256、账户密码、workspacePath 均不在导出文本中。

## 10. 验收对照

> 机器可读证据：`docs/adr/evidence-p6.json`（`npm run check` 结果 + 真机冒烟 + 6 条验收映射）。

| # | 验收 | 实现/测试 |
|---|---|---|
| 1 | 第三方脚本仅凭 token 完成「建频道→发消息→查预算」 | `packages/service/test/ext-api.test.ts`（write token 全流程）+ `examples/{node,python}` |
| 2 | scope 不足、吊销后 401/403 且有审计 | `ext-api.test.ts`（`scope_denied` / `revoked_token`，查询 `admin/audit?type=ext/auth_failed`） |
| 3 | MCP 客户端能列工具并完成只读查询 | `packages/service/test/mcp.test.ts`（initialize → tools/list → tools/call） |
| 4 | OpenAPI 契约测试通过；诊断包无凭据明文 | `openapi.test.ts`；`diagnostics.test.ts` |
| 5 | ext token 访问内部端点 403，且不能建/轮换 token | `ext-api.test.ts`（8 条内部路径 + 两个 token 管理端点） |
| 6 | MCP stdout 只有 JSON-RPC；read scope 下写工具被拒 | `mcp.test.ts`（stdout 逐行解析 + `isError`） |

## 11. 偏差与遗留

- **偏差**：`api_token` 增加 `prefix/created_at` 两列（§2.1 已说明）；对外只读预算统一用「分」，不暴露 micros；未实现独立 `rotate` 端点，轮换 = 新建 + 吊销。
- **遗留（非目标）**：OAuth/第三方登录、TLS/公网暴露、按端点的细粒度权限、token 使用 IP 记录、MCP resources/prompts、MCP 深度特性（流式/采样）。
- **风险提示**：`/v1/ext/*` 默认只在回环地址可用；若将来绑定非回环地址，必须先补 TLS 与更严格的限流/审计策略。
