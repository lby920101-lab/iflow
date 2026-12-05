# P7 执行记录：加固与便携交付

> 阶段计划：[p7-hardening.md](../../doc/plan/phases/p7-hardening.md)｜契约源：[overall.md](../../doc/plan/overall.md) §3.4/§7/§8｜决策：[ADR-6](../../docs/adr/ADR-6-P7加固与便携交付.md)
> 执行时间：2026-12-05（单日 7 个批次）｜环境：Windows 10.0.26200 / Node 24.18.1 / 12 核 15.8GiB
> 证据目录：[evidence/](evidence/)（全部由脚本生成，可重跑）

## 已完成

| 任务 | 落地 | 验证 |
|---|---|---|
| T7.4 备份/恢复 | `scripts/backup.mjs`、`restore.mjs`（VACUUM INTO、manifest 哈希/行数、root_path 重写、`--force` 旧目录改名保留） | `node scripts/backup.mjs --drill`：18 项、6.5s；[evidence/backup-restore.json](evidence/backup-restore.json) |
| T7.4 升级/回滚 | `scripts/upgrade.mjs`（升级前强制备份、逐库 `runMigrations`、失败自动回滚）+ 导出迁移计划（`PROJECT_MIGRATIONS`/`CONTROL_MIGRATIONS`） | `node scripts/upgrade.mjs --drill`：v7/v10/v13→v14、失败注入→回滚→修复重试、noop；5.2s；[evidence/upgrade.json](evidence/upgrade.json) |
| T7.1 混沌 | `scripts/chaos.mjs`：硬杀（断电模拟）/宿主消失/端口占用/只读盘/满盘/时钟跳变 | 6 用例 61 检查全过、11.3s；[evidence/chaos.json](evidence/chaos.json)、[docs/chaos-matrix.md](../../docs/chaos-matrix.md) |
| T7.2 性能 | `scripts/bench.mjs`：并发 8、10k 分页/检索、事件流 1k/min、冷启动、内存 | 六项全达标；[evidence/bench.json](evidence/bench.json)、[docs/performance-baseline.md](../../docs/performance-baseline.md) |
| T7.3 便携包 | `scripts/pack.mjs` → `dist-portable/iflow-0.1.0/`（1449 文件/10.7MiB + PORTABLE.json 哈希清单）；`install.ps1`/`uninstall.ps1`（+ `.sh` 未验证） | 干净 DSH_HOME、含空格路径、重复安装幂等、卸载保留数据；21 项检查、10.6s；[evidence/portable-install.json](evidence/portable-install.json) |
| T7.6 依赖/安全 | 零明文、ext 提权、路径穿越、XSS、依赖审计（修 1 high + 2 critical） | 25 项：22 pass / 3 POSIX unverified / 0 fail；[evidence/security.json](evidence/security.json)、[docs/security-checklist.md](../../docs/security-checklist.md) |
| T7.8 POSIX/多实例 | 多 home 共享 `$DSH_HOME` 并发读、单实例 75；POSIX 语义写清并标注未验证 | 见 security 证据 multi-1..3 / posix-1..3 |
| T7.5 文档 | 用户手册、迁移手册、故障排查、备份恢复、性能、混沌、安全、5 分钟上手 | `docs/*.md`（7 篇）+ 本记录 |
| T7.7 长稳 | `scripts/soak.mjs`：1h 重载（持续写 + 日常操作 + 定时备份 + 定时重启 kill/graceful 交替 + 指标） | 见下方长稳结果；[evidence/soak.json](evidence/soak.json) |

## 验收对照（p7 §6）

| # | 验收 | 结论 | 证据 |
|---|---|---|---|
| 1 | 混沌矩阵全通过，故障后数据无丢失、无脏状态 | ✅ 6/6 用例、61/61 检查；每次故障后 `integrity_check=ok`、外键 0 违规、消息=msg_count=FTS、seq 连续 | `evidence/chaos.json` |
| 2 | 性能达到 overall §7.3 | ✅ 分页 P95 17.1ms（<150）、检索 P95 69.4ms（<300）、事件流 1000/1000（60s）、冷启动 467ms（<800）、内存 71.3MB（<150）、并发 8 不劣化 | `evidence/bench.json` |
| 3 | 干净设备：复制目录 → 安装 → 10 分钟内建项目 + 工人对话 | ✅ 等价演练：干净 DSH_HOME + 含空格路径；安装→建项目/工人/会话/消息/usage/预算→对外 token，**1.9s**；真实模型对话需人手点一次（见诚实边界） | `evidence/portable-install.json` |
| 4 | 安全清单全部勾选，无高危未决项 | ✅ 22 pass、3 POSIX unverified、0 fail；`pnpm audit` 0 漏洞 | `evidence/security.json` |
| 5 | v7/v10/v13 旧库升级后数据完整；升级前自动备份、失败可回滚 | ✅ 三版本数据/检索/预算/凭据/看板/百科全保留；注入失败→自动回滚 v13→修复重试成功 | `evidence/upgrade.json` |
| 6 | 卸载只移除注册与链接，数据默认保留（-Purge 才删） | ✅ 服务运行时拒绝卸载且不做修改；patch 行/junction 移除、`packages/` 完好、数据仍可被服务读取；`-Purge -Yes` 才删 | `evidence/portable-install.json` |

## 长稳（T7.7）

- **1 小时重载**：60.0 分钟、3600 条消息、持续写 + 随机日常操作（检索/百科/看板/预算/usage/调度）+ 6 次在线备份 + **2 次重启（kill/graceful 交替）**，错误 **0**。
- 数据：最终 `integrity_check=ok`、外键 0 违规、消息数 = 频道计数；结束时恢复最近一次备份到新 home 并读回 **3001 条**（该备份的时点值，最终 3600 条）；RSS 在 30–77MB 间波动（重启后回落）。
- 5 分钟 `IFLOW_SOAK=1` 压测另跑一次：`channels.test.ts` 的 5 分钟 1k msg/min 用例通过（[evidence/soak-5min.txt](evidence/soak-5min.txt)）。
- 证据：[evidence/soak.json](evidence/soak.json)。**未跑满 72h**：单机日常使用会打断，按 p7 §7 缩放到 1 小时重载 + 指标报告。

## 偏差

1. **`IFLOW_RATE_LIMIT`**（新增环境变量）：压测/演练要 10k 播种与 1k/min 事件流，默认 1200/min 会 429。默认行为不变，仅脚本使用。属于为验证服务的必要可测性改动。
2. **迁移计划导出**：`packages/service/src/store/{project,control}.ts` 导出 `PROJECT_MIGRATIONS` / `CONTROL_MIGRATIONS`，让升级/演练用 `runMigrations(db, list, target)` 造旧库，避免脚本手写 SQL 猜 schema。
3. **`findInstallDir` 容错**：`DSH_INSTALL_DIR` 指向 SDK/检出目录（非安装目录）时不再直接失败，继续探测候选路径；否则便携安装在部分开发机会被无关环境变量挡住。
4. **依赖升级**：`zod ^3.25.76 → 4.6.7`（修 high）、`vitest 3.2.7 → 4.1.12`（修 2 critical + 3 moderate）。367 测试全过，接口行为未变。
5. **构建打包**：zod v4 有 106 个模块，升级后冷启动一度 1.0–1.3s 超标；构建期用 esbuild 把 `@iflow/shared`+zod 打成单文件 `dist/index.node.js`（853KB），冷启动回到 **467ms**。新增 devDependency `esbuild`、`scripts/build.mjs`；`npm run check`/`dev`/`pack` 都走同一构建。
6. **安装脚本额外允许仓库根运行**：`portableCheck` 在 pnpm workspace 下按各包 `node_modules` 链接检查依赖，便携包按根 `node_modules` 检查。
7. **`dev.mjs` 复用安装逻辑**：链接/patch/profile 创建抽到 `scripts/lib/p7/profile.mjs`，dev 与 install 同一套行为；dev 现在也能在 profile 不存在时用 desktop 模板创建。
8. **`/admin/diagnostics` 未改**：p7 §5 写「扩展导出范围」，但 P6 的诊断包已经包含 workers/dispatch/tokens/audit/counts/metrics，P7 没有需要新增的字段；避免为“delta”而加无用导出。

## 遗留（P7 不新增功能，均记为已知问题）

- POSIX 真机未验证：凭据 600、大小写敏感、`install.sh`（见安全清单 posix-1..3）。
- 真实断电/满盘/改系统时钟只能等价注入；`kill -9` 不等于拔电（磁盘缓存不可控）。
- 72h 长稳未跑；1h 重载通过。
- 频道扇出无 outbox：`dispatch.enqueue` 失败只记日志（P3 遗留，P7 未改变）。
- 真实浏览器自动化/像素走查未做（P5 遗留）；定时/窗口/账户/token 的 UI 表单未做（API 可用）。
- 事件流仍是 300ms 轮询 + NDJSON，未做 SSE/背压优化（P3 遗留）；1k/min 已达标。
- 百科反向链接未建索引（P5 遗留）；节假日谷时未建模（P4 遗留）。

## 决策变更

- 无契约破坏性变更。新增：升级兼容窗口 **v7 → 当前 v14**；备份/恢复/升级/卸载语义按 p7 §5 落地；`IFLOW_RATE_LIMIT` 仅压测用。
- 备份实现固定 `VACUUM INTO`；恢复默认重写 `root_path`（便携迁移），原地恢复用 `--keep-paths`。
