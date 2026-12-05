---
phase: P0
name: 技术验证与工程脚手架
person_days: 7
depends_on: []
status: in_progress
updated: 2026-12-05
---

# P0 · 技术验证与工程脚手架

## 1. 目标与非目标

**目标**：把计划里所有「依赖 DSH 未验证能力」的假设一次性证伪或证实，产出 ADR-1；同时立起可编译、可加载、可调试的工程骨架。
**非目标**：不写业务功能；不做 UI 视觉；不建真实项目数据。

## 2. 前置

无。本机已装 DSH（Electron 44 / Node 24.21，`node:sqlite` 实测可用）。

## 3. 交付物

- 工程脚手架：pnpm workspace（`packages/plugin`、`packages/service`、`packages/shared`），TypeScript 严格模式、vitest、`scripts/dev.mjs`（构建 + 链接进 DSH profile + 打印重启步骤）。
- 最小 cordis 插件（能被 DSH profile 加载、能打开工作台入口）。
- 最小服务（`node:http` + `node:sqlite`，`/v1/health`，`/ui` 静态页）。
- `docs/adr/ADR-1-验证结论.md`：逐条记录 V1–V6 的结论与后续约束。

## 4. 任务

- [x] T0.0 仓库初始化（`git init`、`.gitignore`、README、`spike/` 与 `packages/` 骨架）与 `iflow-dev` 开发 profile 就绪（启动方式见 V1）。
- [ ] T0.1 盘点 DSH 版本与依赖：锁定 `@deepseek-ai/*@0.2.1-rc.2`、`cordis ~4.0.5`；确认 profile 加载方式（`cordis.patch.yml` 增行）。
- [ ] **V1 插件可加载**：本地包 link 进 `%USERPROFILE%\.dsh\profiles\<profile>`，重启后 `ctx` 生效、日志可见；记录 HMR 边界。
- [ ] **V2 服务可拉起**：`ELECTRON_RUN_AS_NODE=1` + `process.execPath` 启动；`127.0.0.1:0` 监听 + runtime 文件握手 + `/v1/health`；验证 kill 后重启无残留端口/锁。
- [ ] **V3 工人会话可控**：脚本创建会话（指定 cwd / preset / model），投递消息、`steer` 运行中的 turn、`interrupt`、冷恢复；确认与 `dsh-experimental-agent-team` 的关系（复用 or 参考）。
- [ ] **V4 usage 可采**：拿到每 step 的 model/token/耗时；确认幂等键可用；验证压缩/长会话后统计是否仍完整。
- [ ] **V5 工作台可打开**：服务托管 SPA 在浏览器可用，插件入口（命令/菜单）能带 token 打开；确认 Electron 内嵌视图复用同一页面的可行性（可选）。
- [ ] **V6 凭据文件**：账户密码仅作身份区分时，验证「可留空」与「600/ACL 最小权限」两条路径；记录 Windows 与 POSIX 差异。
- [ ] T0.2 产出 ADR-1（含 D1–D10 的确认/修订）、目录约定、编码规范、提交规范。
- [ ] T0.3 质量门：`npm run check`（typecheck + lint + test）一条命令跑通。

## 5. 本阶段 delta

| 类型 | 内容 |
|---|---|
| 数据表 | 无（可用一个 `_meta` 表验证迁移链路） |
| 端点 | `GET /v1/health`；`GET /ui`（静态） |
| 契约 | `runtime.json` 字段（port/token/pid/version）；`IFLOW_READY` 握手行格式 |
| 工具 | 一个 `iflow_ping` 验证 `ctx.tools.register` 链路（不保留） |
| 配置 | profile patch 片段；`IFLOW_HOME` 目录约定 |

## 6. 验收

1. 全新机器按 `README` 三步内跑起最小插件 + 最小服务；
2. V1–V6 全部有书面结论，不存在「待验证」项；
3. ADR-1 评审通过，D1–D10 无推翻性变更（有变更则回改 `overall.md`）。

## 7. 风险

- 实验包 API 不稳定 → 结论只用于适配层，不直接依赖实验包内部实现；
- `node:sqlite` 在 Electron 子进程与宿主行为不同 → V2/V4 各跑一次。

## 8. 上下文边界

- **必读**：`overall.md` §1.3、§3、§4、§5；本文件；DSH 包 README（`dsh-tools`、`dsh-agent`、`dsh-experimental-agent-team`、`dsh-host-webserver`）。
- **可写**：`packages/*`、`docs/adr/`、`scripts/`、`README.md`。
- **不要读**：P1–P7 阶段文件（尚无依赖）；服务领域代码（尚不存在）。

## 9. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | — |
| 偏差 | — |
| 遗留 | — |
| 决策变更 | — |
| ADR 链接 | — |
