# @iflow/service

独立进程：HTTP/NDJSON、领域层、SQLite（`node:sqlite`）、调度、账本、全文索引、归档、对外 API、静态 SPA。

## 约束

- 只监听 `127.0.0.1`，端口由 OS 分配后写进 `runtime.json`。
- 一项目一库（`projects/<slug>/iflow.db`）；仓储层强制 `project_id` 过滤。
- 不落库：账户密码正文（只在 600 文件里）、本地 token 明文（只在 runtime 文件里）。
- 无第三方原生依赖，避免分发与编译成本。

## 状态

P1 起步：控制面/数据面 schema、迁移、路由骨架、事件流。
