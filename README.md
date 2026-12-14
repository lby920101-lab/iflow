# iflow

dsh 多 Agent 协作扩展：一个 dsh 插件 + 一个本地独立服务，提供多 AI 工人协作的积木——工人、技能/工具、模型与金额预算、项目/账户/频道/百科/看板/API/UI。

**只提供积木，不规定流程；单机运行，项目间硬隔离。**

> 当前状态：**P0–P13 全部完成，P14 进行中**（2026-12-05）。P14 已交付：`iflow-collab/board/wiki` 三个技能、7 个工人模板（含 pm/researcher/qa）、`board_update_card`、频道页 Slack/Teams 风格第一版；真机 @pm 40 秒建出看板 + 3 卡 + wiki 页。新增的 chat/工人工具需重启 DSH 宿主后可见。
> 已知边界：POSIX 凭据 600/大小写/`install.sh` 未真机验证；长稳未跑满 72h；真实断电/满盘/改时钟用等价注入（详见 [P7 执行记录](doc/p7/README.md)）。

## 文档

- 5 分钟上手（便携包安装）／用户手册：[docs/quickstart-5min.md](docs/quickstart-5min.md) ｜ [docs/user-guide.md](docs/user-guide.md)
- 迁移换设备：[docs/migration-guide.md](docs/migration-guide.md) ｜ 备份/恢复/升级：[docs/backup-restore.md](docs/backup-restore.md)
- 故障排查：[docs/troubleshooting.md](docs/troubleshooting.md)
- 质量证据：性能 [docs/performance-baseline.md](docs/performance-baseline.md) ｜ 混沌 [docs/chaos-matrix.md](docs/chaos-matrix.md) ｜ 安全 [docs/security-checklist.md](docs/security-checklist.md)
- 需求与计划：[doc/requirement.md](doc/requirement.md)、[总体计划](doc/plan/overall.md)、[阶段索引](doc/plan/phases/README.md)
- 架构决策：[ADR-1](docs/adr/ADR-1-验证结论.md) … [ADR-5](docs/adr/ADR-5-P6对外API与MCP.md)、[ADR-6 P7](docs/adr/ADR-6-P7加固与便携交付.md)｜P7 记录：[doc/p7/README.md](doc/p7/README.md)

## 目录

```
doc/        需求与阶段计划（doc/p0 调研、doc/p7 P7 记录与证据）
docs/       ADR 与用户文档（安装/迁移/排障/性能/混沌/安全）
packages/   plugin（dsh 侧）/ service（独立进程 + SPA）/ shared（协议）
skills/     随附 DSH skills（iflow-collab/board/wiki/lifecycle），用 scripts/install-skills.mjs 安装
scripts/    构建、装配、质量门 + P7 运维脚本（backup/restore/upgrade/install/pack/chaos/bench/soak/security）
dist-portable/  打包产物（gitignore）；`node scripts/pack.mjs` 生成
```

## 快速开始

### 用便携包（目标机，推荐）

```powershell
cd "D:\your path\iflow-0.1.0"
powershell -ExecutionPolicy Bypass -File .\install.ps1          # 注册 profile + junction + patch
node .\scripts\dsh.mjs --profile iflow-dev --port 6110        # 启动 iflow-dev（Web UI，自动开浏览器）
# Web UI 输入 /iflow → 打开工作台 → 建项目/工人/频道
```

详见 [5 分钟上手](docs/quickstart-5min.md)。卸载：`.\uninstall.ps1`（默认保留数据，`-Purge -Yes` 才删）。

### 从仓库开发

前提：DSH 已安装（默认 `D:\dsh`，可用 `DSH_INSTALL_DIR`/`DSH_EXE` 覆盖）。

```powershell
node scripts/pnpm.mjs install       # 或 corepack enable pnpm && pnpm install
node scripts/install-skills.mjs --force   # 安装 iflow skills（用户级 ~/.dsh/skills）
node scripts/dev.mjs                # 构建 + 链接进 iflow-dev profile + --dump-config 校验
node scripts/dsh.mjs --profile iflow-dev --port 6110 --no-open
```

### 质量门与 P7 验证

```powershell
npm run check                                  # tsc -b + eslint + vitest（367 tests）
node scripts/quickstart.mjs                    # 服务在跑时：一条命令建项目/工人/频道
node scripts/backup.mjs --drill                # 备份/恢复演练（18 项）
node scripts/upgrade.mjs --drill               # v7/v10/v13 升级 + 失败回滚
node scripts/chaos.mjs                         # 混沌矩阵（6 用例 / 61 检查）
node scripts/bench.mjs                         # 性能六项（约 2 分钟）
node scripts/install.mjs --drill               # 便携安装/卸载/数据保留演练
node scripts/security.mjs                      # 安全清单探针 + 依赖审计
node scripts/soak.mjs --minutes 60             # 1h 长稳（写 doc/p7/evidence/soak.json）
node scripts/pack.mjs                          # 生成 dist-portable/iflow-<version>
```

## 开发前提

- DSH（Electron 44 / Node 24，`node:sqlite` 可用）；插件侧 peer `cordis ~4.0.5`
- pnpm（`node scripts/pnpm.mjs` 包装 DSH 自带 pnpm）
- 开发 profile：`~/.dsh/profiles/iflow-dev`，**不要动日用的 `desktop`**（`dev.mjs`/`install.mjs` 每次前后比对四个文件哈希）
- 数据目录默认 `%USERPROFILE%\.iflow`，可用 `IFLOW_HOME` 覆盖；数据与凭据不进仓库

## 约定

- 每个里程碑打 tag：`p0-done`、`m1-done`……
- 契约（数据模型 / 端点 / 错误码）只在 `doc/plan/overall.md` 维护，阶段文件只写 delta
- 阶段收尾：填「完成记录」、更新 [`doc/plan/phases/README.md`](doc/plan/phases/README.md) 状态
