# P0 调研与证据

本目录只放 P0 期的调研产物与验证证据；结论以 [ADR-1](../../docs/adr/ADR-1-验证结论.md) 为准。

| 文件 | 内容 |
|---|---|
| [dsh-plugin-api.md](dsh-plugin-api.md) | 宿主 cordis 插件：最小插件、生命周期/日志、工具与命令注册、profile 装载、HMR 边界 |
| [dsh-client-api.md](dsh-client-api.md) | 客户端半身：`dsh.client` 契约、手写注册 wrapper、`sidebar.footer.action` 入口、构建要求 |
| [dsh-agent-api.md](dsh-agent-api.md) | 会话控制：`ctx.agents.create/resume`、`followup/steer/cancel`、冷恢复落盘、usage 事件与幂等键 |
| [evidence/v1.json](evidence/v1.json) | V1 插件加载/入口/重启成本/desktop 哈希 |
| [evidence/v2.json](evidence/v2.json) | V2 握手/健康检查/单实例/硬杀重启 |
| [evidence/v3.json](evidence/v3.json) | V3 会话创建/steer/interrupt/冷恢复（收尾中） |
| [evidence/v4.json](evidence/v4.json) | V4 usage 采集与幂等键（收尾中） |
| [evidence/v5.json](evidence/v5.json) | V5 工作台 token/CSP |
| [evidence/v5-ui.html](evidence/v5-ui.html) | V5 服务托管的占位页快照 |
| [evidence/v6.json](evidence/v6.json) | V6 凭据文件与 Windows ACL |

> `.dsh-extract/`（从 `app.asar` 解包的 0.2.1-rc.2 源码，约 290MB）不入库，由 `spike/lib/extract-tree.mjs` 现取现用。
