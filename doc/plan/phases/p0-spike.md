---
phase: P0
name: 技术验证与工程脚手架
person_days: 7
depends_on: []
status: done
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
- [x] T0.1 盘点 DSH 版本与依赖：锁定 `@deepseek-ai/*@0.2.1-rc.2`、`cordis ~4.0.5`；确认 profile 加载方式（`cordis.patch.yml` 增行）。实测：`--dump-config` 含 `@iflow/plugin`；`desktop` 由 CLI 拒绝，不能也不需改。
- [x] **V1 插件可加载**（最小插件 + `iflow-dev` profile）
  - [x] V1.1 定位 profile 选择机制：**CLI 参数** `dsh --profile iflow-dev`（等价原文命令见 ADR-1 §1）；无需替换 desktop。
  - [x] V1.2 最小插件加载成功：`[iflow] plugin loaded name=iflow …`；`ctx.effect` 生命周期钩子生效（cordis 4.0.5 无 `ready`/`dispose` 事件）。
  - [x] V1.3 入口可见且可触发：宿主 `/iflow` 命令 + 客户端 `sidebar.footer.action` 槽位；点击写 `[iflow] entry clicked` 并弹占位提示；不依赖服务。
  - [x] V1.4 `desktop` 全程零改动：四文件 sha256 前后一致（脚本每次装配都复核）。
  - [x] V1.5 HMR / 重启边界：profile 外源码需重启；冷启动 ≈3.3s、重启就绪 ≈3.0s（写入 ADR-1 §1）。
- [x] **V2 服务可拉起**：`ELECTRON_RUN_AS_NODE=1` + `process.execPath` 启动；`127.0.0.1:0` 监听 + runtime 文件握手 + `/v1/health`；kill 后重启无残留端口/锁（单实例退出码 75）。
- [x] **V3 工人会话可控**：脚本创建会话（指定 cwd / preset / model），投递消息、`steer` 运行中的 turn、`interrupt`、冷恢复；确认与 `dsh-experimental-agent-team` 的关系（复用 or 参考）。实测：create/followup/steer/cancel/resume 全通过；preset 未挂（留 P2）；Team 参考不依赖。
- [x] **V4 usage 可采**：拿到每 step 的 model/token/耗时；确认幂等键可用；验证压缩/长会话后统计是否仍完整。实测：`assistant/message.data.usage` 齐备；`sessionId+seq` 唯一；重试/压缩未诱导（ADR-1 §7）。
- [x] **V5 工作台可打开**：服务托管 SPA 在浏览器可用（token 同源 Cookie、CSP 无外链）；Electron 内嵌视图按 Q6 不做。
- [x] **V6 凭据文件**：可留空 + 600/ACL 最小权限；Windows 下 600 无效、用 `icacls /inheritance:r`，POSIX 差异已记录。
- [x] T0.2 产出 ADR-1（含 D1–D10 的确认/修订）、目录约定、编码规范、提交规范。→ `docs/adr/ADR-1-验证结论.md`
- [x] T0.3 质量门：`npm run check`（typecheck + lint + test）一条命令跑通（18 个测试通过）。

**V1 停止条件**：V1.2 或 V1.3 不成立时**不进入 V2**——先把结论与备选方案写进 ADR-1，再回来调整计划（可能影响 D9「插件只放入口」与安装方式）。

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
| 实际工时 | 约 2.5 小时墙钟（AI 辅助执行，含 6 项真机验证；原估算 7 人日面向人工评审与文档打磨） |
| 偏差 | ① 未做「Electron 内嵌视图复用同一页面」（Q6 允许独立页面，按可选裁剪）；② V3 未挂 preset/工具/系统提示词（留 P2）；③ V4 未诱导重试、未做压缩/长会话（留 P2/P4）；④ 「GUI 内肉眼可见」只验证到 bundle 提供与注册成功，未做浏览器截图 |
| 遗留 | ① `model_price` 需 cache-read 单价（已回改 overall.md §5 与 P4 delta）；② 插件启动横幅是 P0 观测手段，P1 接正式诊断后关闭；③ spike 在 `~/.dsh/sessions` 留下验证会话，未清理 |
| 决策变更 | D4 账本幂等键 `sessionId+turnId+stepId` → `sessionId+event.seq`；D4 计价口径分列 cache-read；新增「日志可见性」「resume 对账」「spike 注入方式」三条约束（ADR-1 §4） |
| ADR 链接 | [ADR-1](../../../docs/adr/ADR-1-验证结论.md)｜评审：2026-12-05 用户确认结论并批准进入 P1（遗留项已分诊到 P1/P2/P4/P7） |
| 验收 | ① 三步跑起已写入 README 并实测；② V1–V6 均有书面结论与证据；③ ADR-1 评审通过（遗留项不阻塞 P1，已按阶段承接）→ **P0 置 `done`** |
