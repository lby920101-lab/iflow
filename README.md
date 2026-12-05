# iflow

dsh 多 Agent 协作扩展：一个 dsh 插件 + 一个本地独立服务，提供多 AI 工人协作的积木——工人、技能/工具、模型与金额预算、项目/账户/频道/百科/看板/API/UI。

**只提供积木，不规定流程；单机运行，项目间硬隔离。**

> 当前状态：规划与仓库骨架完成，P0 技术验证待执行，**尚无运行代码**。

## 文档

- 需求：[doc/requirement.md](doc/requirement.md)
- 总体计划（架构 / ADR / 数据模型 / 里程碑）：[doc/plan/overall.md](doc/plan/overall.md)
- 阶段计划（P0–P7 分文件）：[doc/plan/phases/README.md](doc/plan/phases/README.md)

## 目录

```
doc/        需求与计划
spike/      P0 验证脚本：不参与构建，验证后「毕业或删除」
packages/   正式代码：plugin（dsh 侧）/ service（独立进程）/ shared（协议）
scripts/    构建、安装、开发辅助
```

## 开发前提

- DSH（Electron 44 / Node 24.21，`node:sqlite` 可用）
- pnpm（经 corepack 提供：`corepack enable pnpm`）
- 开发用 profile：`~/.dsh/profiles/iflow-dev`，**不要用日用的 `desktop` profile**
- 数据目录默认 `%USERPROFILE%\.iflow`，可用 `IFLOW_HOME` 覆盖；数据与凭据不进仓库

## 约定

- 每个里程碑打 tag：`p0-done`、`m1-done`……
- spike 每项验证一个 commit，结论写进 commit message 与 `docs/adr/ADR-1-验证结论.md`
- 契约（数据模型 / 端点 / 错误码）只在 `doc/plan/overall.md` 维护，阶段文件只写 delta
