# P0 验证（spike）

P0 的验证代码放在这里：**不加入构建、不发布、验证完「毕业或删除」**。

## 规则

1. 一个验证一个目录，`node spike/<v>/run.mjs` 直接跑，不依赖构建产物。
2. 一个验证一个 commit，结论写进 commit message（例：`spike(V3): steer 可行，冷恢复需显式 resume`）。
3. 结论汇总到 `docs/adr/ADR-1-验证结论.md`，ADR 直接引用 commit。
4. 验证通过后：可复用部分挪进 `packages/`（保留 commit 引用），其余删除；`spike/` 不长期存在。

## 验证清单

| ID | 验证内容 | 状态 | 命令 |
|---|---|---|---|
| V1 | 插件能被 `iflow-dev` profile 加载，入口与日志可见，HMR 边界清楚 | pending | — |
| V2 | 服务可由 `ELECTRON_RUN_AS_NODE` 拉起，端口/令牌握手，kill 后可重启 | pending | — |
| V3 | 工人会话可控：创建、投递、steer、interrupt、冷恢复 | pending | — |
| V4 | usage 可采：每 step 的 model/token/耗时，幂等键可用 | pending | — |
| V5 | 工作台可打开：SPA 在浏览器可用，插件入口能带 token 打开 | pending | — |
| V6 | 凭据文件：可留空、600/ACL 最小权限、Windows 与 POSIX 差异 | pending | — |

## 当前结论

尚未开始。完成后在此填一段「一句话结论 + ADR 链接」，并把上表状态改为 done。
