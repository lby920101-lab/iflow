# iflow

dsh 多 Agent 协作扩展：一个 dsh 插件 + 一个本地独立服务，提供多 AI 工人协作的积木——工人、技能/工具、模型与金额预算、项目/账户/频道/百科/看板/API/UI。

**只提供积木，不规定流程；单机运行，项目间硬隔离。**

> 当前状态：**P0 执行完成，待 ADR-1 评审**。工程脚手架、最小插件、最小服务与开发装配脚本已落地；
> V1（插件可加载）、V2（服务可拉起）、V3（工人会话）、V4（usage 采集）、V5（工作台）、V6（凭据文件）六项已在真机验证通过（`node scripts/spike-all.mjs`）。
> 详见 [ADR-1](docs/adr/ADR-1-验证结论.md)。

## 文档

- 需求：[doc/requirement.md](doc/requirement.md)
- 总体计划（架构 / ADR / 数据模型 / 里程碑）：[doc/plan/overall.md](doc/plan/overall.md)
- 阶段计划（P0–P7 分文件）：[doc/plan/phases/README.md](doc/plan/phases/README.md)
- P0 验证结论：[docs/adr/ADR-1-验证结论.md](docs/adr/ADR-1-验证结论.md) ｜ DSH API 速查：[doc/p0/](doc/p0/)

## 目录

```
doc/        需求与计划（doc/p0/ 为 P0 期调研与证据）
docs/adr/   架构决策记录（ADR-1 起）
spike/      P0 验证脚本：不参与构建，验证后「毕业或删除」
packages/   正式代码：plugin（dsh 侧）/ service（独立进程）/ shared（协议）
scripts/    构建、装配、质量门
```

## 快速开始（P0）

前提：本机装好 DSH（默认 `D:\dsh`，可用 `DSH_INSTALL_DIR` / `DSH_EXE` 覆盖），且有 `iflow-dev` profile。

```powershell
# 1) 安装依赖（三种任选：corepack / 仓库内 pnpm 包装 / 直接调 DSH 自带 pnpm）
corepack enable pnpm
pnpm install
# 或者：node scripts/pnpm.mjs install

# 2) 构建 + 链接进 iflow-dev profile + 校验（不碰 desktop profile）
node scripts/dev.mjs

# 3) 启动 Web 应用（GUI），浏览器打开日志里的带 token 地址
node scripts/dsh.mjs --profile iflow-dev --port 6110 --no-open
#    侧栏底部出现 iflow 按钮；输入框里 /iflow 也能触发入口
```

质量门：

```powershell
npm run check      # tsc -b + eslint + vitest
```

P0 验证脚本（各自独立，会自己拉起/关闭进程）：

```powershell
node spike/v1/run.mjs   # 插件加载、入口、重启成本、desktop 零改动
node spike/v2/run.mjs   # 服务握手、健康检查、单实例、kill 后重启
node spike/v5/run.mjs   # 工作台 SPA + token 同源
node spike/v6/run.mjs   # 凭据文件可留空 + Windows ACL
```

## 开发前提

- DSH（Electron 44 / Node 24.21，`node:sqlite` 可用），插件侧锁定 `@deepseek-ai/*@0.2.1-rc.2`、`cordis ~4.0.5`
- pnpm（经 corepack 提供：`corepack enable pnpm`；或直接用 `D:\dsh\resources\runtime\primary-runtime\dependencies\pnpm`）
- 开发用 profile：`~/.dsh/profiles/iflow-dev`，**不要用日用的 `desktop` profile**（`node scripts/dev.mjs` 每次前后比对四个文件哈希）
- 数据目录默认 `%USERPROFILE%\.iflow`，可用 `IFLOW_HOME` 覆盖；数据与凭据不进仓库

## 约定

- 每个里程碑打 tag：`p0-done`、`m1-done`……
- spike 每项验证一个 commit，结论写进 commit message 与 `docs/adr/ADR-1-验证结论.md`
- 契约（数据模型 / 端点 / 错误码）只在 `doc/plan/overall.md` 维护，阶段文件只写 delta
- 编码/提交规范见 `docs/adr/ADR-1-验证结论.md` §5
