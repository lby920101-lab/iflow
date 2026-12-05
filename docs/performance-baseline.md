# 性能基线（P7 T7.2）

> 目标：对照 `doc/plan/overall.md` §7.3 的六项指标出数字；不达标只记优化项，**不调低指标**。
> 证据：`doc/p7/evidence/bench.json`（`node scripts/bench.mjs` 生成）。复现命令：`node scripts/bench.mjs`。

## 1. 环境

| 项 | 值 |
|---|---|
| OS | Windows 10.0.26200（win32 x64） |
| Node | v24.18.1（Electron 自带等价运行时） |
| CPU / 内存 | 12 核 / 15.8 GiB |
| 存储 | 本机 SSD，SQLite WAL |
| 拓扑 | 单机；服务独立进程 + 本地回环 HTTP；`node:sqlite` |
| 数据 | 一个项目、一个频道 10k 消息；另建并发/事件流频道 |

## 2. 结果（2026-12-05，构建 0.1.0）

| # | 指标（overall §7.3） | 目标 | 实测 | 结论 |
|---|---|---|---|---|
| 1 | 项目并发工人 | 默认 4，可配 8 不劣化 | 8 个并发 claim 全部获批，第 9 个排队；并发安全（8 张租约、requestIds 唯一），释放名额后第 9 个获批 | ✅ |
| 2 | 单频道 10k 消息列表分页 | P95 < 150ms | **P95 17.1ms**（100 页 × limit=100，全量翻完） | ✅ |
| 3 | 单频道全文检索 | P95 < 300ms | **P95 69.4ms**（6 类查询 × 5 轮 = 30 次） | ✅ |
| 4 | 事件流 | 1k msg/min 不丢、不重复 | **1000/1000** 事件（60s 持续写入）；seq 去重 1000、连续无缺口；心跳正常；解析错误 0 | ✅ |
| 5 | 服务冷启动 | < 800ms | **467ms**（3 次最大；另两次 370ms） | ✅ |
| 6 | 内存（空项目） | < 150MB | **71.3MB** RSS；10k 消息库 75.7MB | ✅ |
| 附 | 8 客户端并发读写 | 错误率 0 | 291 req/s，0 错误，P95 36.8ms | ✅ |

补充数字（同一轮压测）：10k 消息写入（50 并发批）**37.6 秒**（≈266 条/秒，含 FTS 索引），库 **12.1MB**；并发客户端 288 请求。

## 3. 方法

- **并发 8**：`maxConcurrentWorkers=8`，9 个工人各入队 1 条 work，9 个 claim 并发发出；断言恰好 8 个 200、1 个 204；随后 settle 8 张租约再 claim 第 9 个。
- **分页**：从最新页用 `beforeSeq` 游标翻完 100 页，逐请求计时取 P95；同时校验总行数。
- **检索**：`q` 为 3 字以上短语（trigram 路径），6 类查询重复 5 轮取 P95；每类首轮断言有命中。
- **事件流**：先读 `event_log` 最大 seq，订阅 `GET /events?since=<seq>` 解析 NDJSON，再以 1 条/60ms 的节奏写 1000 条（≈1k/min），断言 `message.created` 数量/去重/连续性。
- **冷启动**：直接 spawn `packages/service/dist/main.js`，从进程启动到解析 `IFLOW_READY` 行的毫秒差；3 次取最大。
- **内存**：空 `IFLOW_HOME`（只有 control.db）启动后 1.5s 读 `tasklist` 工作集。

## 4. 说明与优化记录

- **冷启动有一次真实回归并已修复**：安全审计把 `zod` 从 v3 升到 v4.6.7 后，zod v4 有 106 个 JS 模块（≈893KB），服务启动要逐个解析，冷启动从 ~350ms 涨到 **1.0–1.3s（超标）**。
  修法是构建期把 `@iflow/shared` 与它的依赖（zod）用 esbuild 打成一个 ESM 文件（`dist/index.node.js`，853KB，运行时只解析 1 个模块）：单文件 import 实测 **51–60ms**（原 400–800ms），冷启动回到 **467ms**。
  该打包是纯构建优化，不改业务代码；类型声明仍由 tsc 生成。**没有调低 800ms 指标**。
- **没有其他未达标项**，以下是与指标相关的实现事实：
  - 分页走 `(channel_id, seq)` 索引 + 游标，不做 OFFSET；10k 规模 P95 远低于目标。
  - 检索 3 字以上用 FTS5 trigram，2 字用 LIKE 兜底；10k 消息 P95 74.6ms。
  - 事件流是 NDJSON 轮询推送（P1 起），1k/min 无丢失；更高频率的背压优化仍留给后续（见「已知问题」）。
  - 冷启动包含 WAL 打开、迁移检查、启动对账（租约回收/定时补偿）；10k 库仍 347ms。
- **`IFLOW_RATE_LIMIT`**：仅压测/演练脚本使用（默认 1200 次/分钟不变），否则 10k 播种会被 429 打断。生产不要调高。
- 本基线不含模型调用（token/费用不在指标内）；工人“并发跑”用调度 claim 与 HTTP 并发代表，真实模型 turn 的延迟取决于 DeepSeek API。
- 结果与机器/磁盘相关；换机后建议重跑 `node scripts/bench.mjs` 并覆盖本文件数字。

## 5. 复现

```powershell
node scripts/bench.mjs            # 约 2 分钟，写 doc/p7/evidence/bench.json
.\scripts\bench.ps1               # 同上（Windows 入口）
node scripts/bench.mjs --json     # 只输出 JSON
```
