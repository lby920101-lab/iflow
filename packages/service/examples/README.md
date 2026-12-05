# iflow 对外 API 接入指南（P6）

> 面向第三方脚本 / 其他 agent。服务默认只监听 `127.0.0.1`，不提供公网暴露/TLS/OAuth。
> 契约唯一源：`packages/service/src/http/ext/registry.ts`（OpenAPI 由它生成）。

## 1. 先创建一个对外 token（只能走本地通道）

对外 token **不能自建**：必须用本地 runtime token 调内部管理端点，明文只在创建响应里出现一次。

```bash
# Linux / macOS / Git Bash
curl -sS -X POST "http://127.0.0.1:<port>/v1/projects/<slug>/admin/tokens" \
  -H "Authorization: Bearer <local-token>" \
  -H "Content-Type: application/json" \
  -d '{"name":"ci-bot","scopes":["read","write"]}'
```

```powershell
# PowerShell
$body = @{ name = 'ci-bot'; scopes = @('read','write') } | ConvertTo-Json
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:<port>/v1/projects/<slug>/admin/tokens" `
  -Headers @{ Authorization = "Bearer <local-token>" } `
  -ContentType 'application/json' -Body $body
```

响应：

```json
{
  "id": "…",
  "name": "ci-bot",
  "prefix": "1a2b3c4d",
  "scopes": ["read", "write"],
  "createdAt": "2026-12-05T08:00:00.000Z",
  "lastUsedAt": null,
  "revokedAt": null,
  "token": "iflow_1a2b3c4d_<43 位 base64url>"
}
```

- `token` 只在这里出现一次；服务端只存 sha256，列表/诊断包只显示 `prefix`。
- 吊销：`POST /v1/projects/<slug>/admin/tokens/<tokenId>/revoke`（幂等）。
- 轮换 = 新建一个 + 吊销旧的。
- token 与项目绑定：`/v1/ext/*` 不需要也不能指定 slug。

## 2. scope 矩阵

| scope | 能力 | 典型用途 |
|---|---|---|
| `read` | 全部 GET（workers/budget/channels/messages/boards/wiki/openapi/whoami） | 看板镜像、报表、MCP 只读 |
| `write` | read + 建频道、发消息、移卡 | CI 通知、自动化协作 |
| `admin` | write + 调额（`PATCH /v1/ext/workers/:id/budget`） | 预算运维脚本 |

约束（硬性）：

- 写操作必须显式 scope；`read` token 的写请求一律 `403` 并写 `ext/auth_failed` 审计。
- **admin ≠ token 管理**：任何 ext token 都不能创建/吊销 token；`/v1/projects/*`、`/admin/*`、`/ui` 对 ext token 一律 `403`（防提权）。
- scope 采用 `read < write < admin` 层级：`admin` token 同时具备读与写。

## 3. 对外端点（最小投影，19 条）

| 方法 | 路径 | scope | 说明 |
|---|---|---|---|
| GET | `/v1/ext/whoami` | read | token 身份、scope、绑定项目 |
| GET | `/v1/ext/openapi.json` | read | OpenAPI 3.1（由路由注册表生成） |
| GET | `/v1/ext/workers` | read | 工人列表（不含工作区路径/工具策略） |
| GET | `/v1/ext/workers/:workerId` | read | 单个工人 |
| GET | `/v1/ext/budgets` | read | 全部工人预算（金额单位：分） |
| GET | `/v1/ext/workers/:workerId/budget` | read | 单个工人预算 |
| GET | `/v1/ext/channels` | read | 频道列表（`includeArchived`） |
| GET | `/v1/ext/channels/:channelId` | read | 频道详情 |
| GET | `/v1/ext/channels/:channelId/messages` | read | 消息分页；`q` 走全文检索 |
| GET | `/v1/ext/boards` | read | 看板列表 |
| GET | `/v1/ext/boards/:boardId` | read | 看板快照（board+columns+cards） |
| GET | `/v1/ext/boards/:boardId/cards` | read | 卡片列表（可按列） |
| GET | `/v1/ext/wiki/pages` | read | 百科页面列表 |
| GET | `/v1/ext/wiki/pages/:pageId` | read | 页面当前版本 + 历史摘要 |
| GET | `/v1/ext/wiki/search` | read | 百科全文检索 |
| POST | `/v1/ext/channels` | write | 建频道（以本机用户身份） |
| POST | `/v1/ext/channels/:channelId/messages` | write | 发消息 |
| POST | `/v1/ext/boards/:boardId/cards/:cardId/move` | write | 移卡（带 `rev` CAS） |
| PATCH | `/v1/ext/workers/:workerId/budget` | admin | 调额（写审计） |

新增对外端点必须先在 `registry.ts` 登记；契约测试会断言 spec 与实现双向一致。

## 4. 限流与错误

- 三条通道完全分开：内部全局 `1200/min`、`/dispatch/*` `600/min`、对外 API **按 token 120/min**（令牌桶）。
- 超限返回 `429` + `Retry-After`（秒）+ `x-ratelimit-limit`；ext 流量不占内部桶，内部流量也不占 ext 配额。
- 鉴权失败 `401`（未知/吊销 token）或 `403`（scope 不足/访问内部端点），并写 `ext/auth_failed` 审计。
- 统一错误体：`{"error":{"code":"…","message":"…","details":…}}`。

## 5. 示例脚本

```bash
# Node（零依赖，Node 18+ 自带 fetch）
IFLOW_API_URL=http://127.0.0.1:<port> IFLOW_TOKEN=iflow_xxx_yyy \
  node packages/service/examples/node/access.mjs

# Python（只用标准库）
IFLOW_API_URL=http://127.0.0.1:<port> IFLOW_TOKEN=iflow_xxx_yyy \
  python packages/service/examples/python/access.py
```

两个脚本都完成「whoami → 建频道 → 发消息 → 查预算」，输出 JSON，不打印 token。

## 6. MCP Server（stdio）

构建后（`npm run build`）用独立入口运行，不依赖 DSH 宿主：

```json
{
  "mcpServers": {
    "iflow": {
      "command": "node",
      "args": ["D:/coding-is-fun/iflow/packages/service/dist/mcp/main.js"],
      "env": {
        "IFLOW_API_URL": "http://127.0.0.1:<port>",
        "IFLOW_TOKEN": "iflow_xxx_yyy"
      }
    }
  }
}
```

- 环境变量：`IFLOW_API_URL`（或 `IFLOW_URL` / `IFLOW_PORT`）+ `IFLOW_TOKEN`（或 `IFLOW_API_TOKEN`）。
- 工具集 = 上述读子集 + 按 scope 开放的写工具；`read` token 下写工具既不在 `tools/list` 中，直接调用也返回 `isError`。
- `stdout` **只写 JSON-RPC 帧**；日志一律 `stderr`，客户端不会解析崩。
- 传输：JSON-RPC 2.0 按行分帧（stdio），协议版本 `2024-11-05`。

## 7. 审计、OpenAPI 与诊断

- 审计：`GET /v1/projects/<slug>/admin/audit?type=ext/*&since=<ISO>&until=<ISO>&limit=100`（本地 token）。
  - 只记**写操作**（`ext/request`）与**鉴权失败**（`ext/auth_failed`）；GET 只在内存计数聚合。
- OpenAPI：`GET /v1/ext/openapi.json`（任意 read token）。
- 诊断包：`GET /v1/projects/<slug>/admin/diagnostics[?format=ndjson]`（本地 token）。
  - 导出前统一 redact：不含 token 明文、sha256、账户密码、工作区路径。
