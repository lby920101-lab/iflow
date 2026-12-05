# P0 验证（spike）

P0 的验证代码放在这里：**不加入构建、不发布、验证完「毕业或删除」**。

## 规则

1. 一个验证一个目录，`node spike/<v>/run.mjs` 直接跑；脚本会自己拉起/关闭进程，不依赖构建产物以外的工具链。
2. 一个验证一个 commit，结论写进 commit message（例：`spike(V3): steer 可行，冷恢复需显式 resume`）。
3. 结论汇总到 `docs/adr/ADR-1-验证结论.md`，ADR 直接引用 commit。
4. 验证通过后：可复用部分挪进 `packages/`（保留 commit 引用），其余删除；`spike/` 不长期存在。

## 验证清单

| ID | 验证内容 | 状态 | 命令 | 证据 |
|---|---|---|---|---|
| V1 | 插件能被 `iflow-dev` profile 加载，入口与日志可见，HMR 边界清楚 | **done** | `node spike/v1/run.mjs` | `doc/p0/evidence/v1.json` |
| V2 | 服务可由 `ELECTRON_RUN_AS_NODE` 拉起，端口/令牌握手，kill 后可重启 | **done** | `node spike/v2/run.mjs` | `doc/p0/evidence/v2.json` |
| V3 | 工人会话可控：创建、投递、steer、interrupt、冷恢复 | **done** | `node spike/v3/run.mjs` | `doc/p0/evidence/v3.json` |
| V4 | usage 可采：每 step 的 model/token/耗时，幂等键可用 | **done** | `node spike/v4/run.mjs` | `doc/p0/evidence/v4.json` |
| V5 | 工作台可打开：SPA 在浏览器可用，插件入口能带 token 打开 | **done** | `node spike/v5/run.mjs` | `doc/p0/evidence/v5.json` |
| V6 | 凭据文件：可留空、600/ACL 最小权限、Windows 与 POSIX 差异 | **done** | `node spike/v6/run.mjs` | `doc/p0/evidence/v6.json` |
| P1 | 插件生命周期：自动拉起、杀进程自愈、无孤儿、陈旧 runtime 覆盖 | **done** | `node spike/p1/run.mjs` | `doc/p1/evidence/p1-lifecycle.json` |

## 当前结论

V1–V6 **全部真机通过**（结论与证据见 ADR-1 §2）。

- 插件：profile `cordis.patch.yml` 一条 `insert` + junction 链接即可加载；生命周期钩子是 `ctx.effect`（cordis 4.0.5 没有 `ready`/`dispose` 事件）；GUI 入口用「宿主 `/iflow` 命令 + 客户端 `sidebar.footer.action` 槽位」。
- 服务：`ELECTRON_RUN_AS_NODE=1` + Electron 自带 Node 24 跑 `node:sqlite`；`IFLOW_READY` 握手 + `runtime.json`；单实例退出码 75；硬杀后无残留端口/锁。
- 会话：`ctx.agents.create/resume` + `followup/steer/cancel` 可用；`cancel` 后 `turn/end.reason={kind:'aborted',reason:{kind:'user'}}`；冷恢复会追加一条 `session/end-seed`。
- usage：`assistant/message.data.usage` 齐备，model 在 `message.source.model`；`sessionId+seq` 唯一；取消的请求无 usage。
- 工作台：`/ui` 由服务托管，`?token=` 首访换 `HttpOnly; SameSite=Strict` Cookie；CSP 无外链。
- 凭据：可留空；Windows 上 `600` 不生效，必须 `icacls /inheritance:r /grant:r "<user>:F"`。
- P1 生命周期：插件自动拉起服务、杀进程两次均自愈、关宿主无孤儿、陈旧 `runtime.json` 不阻塞重启（`spike/p1`）。

一键复跑：`node scripts/spike-all.mjs`（V3/V4 会真实调用 deepseek-flash）。
