# ADR-6：P7 加固与便携交付实现决策

- 日期：2026-12-05
- 状态：**已实现**
- 基线：`main` @ `d303dfd`（P7 计划：7 批次、诚实验收约束）
- 契约源：`doc/plan/overall.md` §3.4/§3.6/§7/§8；`doc/plan/phases/p7-hardening.md` §4.1/§5/§6/§7
- 结论一句话：**数据安全优先的收口**——备份只走 `VACUUM INTO`、升级前强制备份且失败自动回滚、便携包与数据目录解耦（`IFLOW_HOME` 可覆盖）、卸载默认保留数据；做不到真机注入的故障用等价注入并明确标注「模拟」；依赖高危项升级修复而不是记录豁免。

## 1. 范围

P7 的 7 个批次（T7.1–T7.8）。**不新增业务功能**；发现问题回退到对应阶段修，或记入「已知问题」。本 ADR 只记录 P7 的交付语义与取舍。

## 2. 备份：为什么固定 VACUUM INTO（T7.4）

- 数据面 WAL 模式下，已提交事务可能仍在 `-wal`；裸拷 `.db` 会丢尾部。演练实测：同一库裸拷 1187 条 vs `VACUUM INTO` 1200 条。
- 每个库：`VACUUM INTO` → `integrity_check` → `sha256` → 逐表行数；清单先写 `in-progress`，全部通过才置 `ok`。
- 文件面（`files/`）在库快照之后复制，逐文件 sha256；`runtime.json` 不进备份（一次性 token 随进程失效）。
- 备份目录禁止位于 `IFLOW_HOME` 内（防递归）；控制面孤儿库单独备份、不静默遗漏。
- 恢复：先校验快照 → 拒绝覆盖运行中的 home → 非空目标必须 `--force`（旧目录改名保留，不删）→ 复制后逐库校验行数/schema/token/预算 → **默认重写 `root_path`** 到目标 home（便携迁移），原地恢复用 `--keep-paths`。
- 取舍：文件面不是事务性的（db 快照之后复制），所以 manifest 记录哈希、恢复时校验；备份期间写大文件可能落后于快照，文档写明。

## 3. 升级：窗口、强制备份、自动回滚（T7.4）

- 兼容窗口 **v7 → 当前 v14**：低于 v7 或高于当前版本一律拒绝（不猜、不降级）。
- 升级前**强制**备份，没有 `--no-backup` 开关；备份失败即中止。
- 旧库通过 `runMigrations(db, list, target)` 构造/迁移：`packages/service/src/store/{project,control}.ts` 导出迁移计划，脚本不手写 DDL 猜 schema。
- 每版本一个事务（`withTransaction`：DDL + `_meta.schema_version` 同事务），失败回滚该版本。
- 覆盖顺序：先项目库、后控制面；迁移后校验完整性、版本、逐表行数（老表必须一致，新表允许 0 行）与关键值抽查。
- 任一失败 → 用升级前快照自动恢复（`keepPaths`），报告回滚结果；修复后可重试。演练包含「注入 `_meta` 触发器让 v14 失败 → 回滚 v13 → 修复 → 重试成功」。
- 有服务在运行 → 拒绝升级；回滚靠快照，不依赖 SQLite 的 `wal` 历史。

## 4. 便携包与 IFLOW_HOME（T7.3）

目录契约（`packages/service` + `packages/plugin` + 服务托管 SPA + 脚本 + 文档 + 依赖 + `PORTABLE.json` 哈希清单）：

```
iflow-<version>/
  install.ps1 uninstall.ps1 install.sh uninstall.sh package.json README.md
  packages/{shared,service,plugin}/{package.json,dist[,client]}
  node_modules/{@iflow/shared,zod}
  scripts/（含 lib/p7、所有 .mjs/.ps1/.sh 入口）
  docs/
  PORTABLE.json
```

- 运行期解析：`node_modules/@iflow/shared` + `node_modules/zod` 平铺在包根；插件的 `@deepseek-ai/*` 由 DSH 提供（插件不 import 它们）。
- `IFLOW_HOME` 优先级：`install.ps1 -IflowHome`（写进 patch 的 `service.home`）> 环境变量 `IFLOW_HOME` > `~/.iflow`。路径含空格可用（YAML 单引号、全程绝对路径）。
- 干净设备：profile 不存在时用 **desktop 四文件**作模板创建（不改 desktop、不复制 node_modules）；安装前后复核 desktop 哈希。
- 幂等：junction 已指向同目录则不改；`cordis.patch.yml` 的 iflow insert 块按「注释 + 块」整体匹配，重复安装为 `unchanged`，换 `service.home` 时原地更新而不是追加。
- 安装自检：Node 版本 + `node:sqlite` 可用、构建产物完整、能定位 DSH 安装、`--dump-config` 含 `@iflow/plugin`。
- 脚本入口：`.ps1` 用 UTF-8 **BOM**（Windows PowerShell 5.1 需要）+ 显式传 `-ScriptPath`（不依赖函数里的 `$PSScriptRoot`）；`.sh` 只做 `exec node`，**未在 POSIX 真机验证**。

## 5. 卸载语义（T7.3 / 验收 6）

- 默认只移除 profile 注册（`cordis.patch.yml` 的 iflow 块）与插件 junction；`IFLOW_HOME` 数据保留并打印位置。
- `-Purge -Yes` 才删数据：缺 `-Yes`、有服务在跑、目标疑似盘符根/家目录一律拒绝。
- 删链接是 **rmdir/unlink 语义**：只删链接本身；删除后校验链接目标仍在（`packages/plugin/package.json` 存在），绝不递归删 `packages/`。
- 安装清单 `profiles/<profile>/iflow-install.json` 记录 portableRoot / IFLOW_HOME / 链接与 patch 路径，供卸载读取。

## 6. 混沌：等价注入与「模拟」标注（T7.1）

| 故障 | 做法 | 标注 |
|---|---|---|
| 断电 | 写入中 SIGKILL 服务（不 dispose、不 checkpoint），重启回放 | 模拟 |
| 宿主被杀 | 服务硬杀 + 不重启 + 损坏 runtime.json + 新宿主启动；同 home 第二实例 | 模拟（不杀真实 DSH 宿主） |
| 端口占用 | 真实占用端口再启动 | **真机注入** |
| 磁盘只读 | NTFS 拒绝当前用户写权限 | 模拟 |
| 满盘 | 文件面 ACL 拒绝写 + 项目库副本 `PRAGMA max_page_count` 触发 SQLITE_FULL | 等价注入 |
| 时钟跳变 | 直接改库内 `next_run_at`/`expires_at`，不改系统时钟 | 模拟 |

每项记录：注入方式、预期、恢复步骤、数据校验（`integrity_check`、外键、消息=msg_count=FTS、seq 连续唯一、next_seq）。完成记录不写「已通过真机故障」。

## 7. 依赖与安全（T7.6 / T7.8）

- 依赖审计：`npm audit` 对 pnpm 项目报 `ENOLOCK`（如实记录）；实际用 DSH 自带 pnpm 执行 `pnpm audit --json`，原始输出入证据。
- 发现并修复：`zod` high（升级 4.6.7，运行时）、`vitest`/`@vitest/mocker`/`tinypool` critical+moderate（升级 4.1.12，dev）；修复后 0 漏洞、373 测试全过。
- 升级 zod 带来的冷启动回归用「构建期打包」解决：`@iflow/shared`+zod 打成单文件（esbuild，devDependency，审计无漏洞），冷启动回到 467ms；没有调低 800ms 指标。
- 安全探针（`scripts/security.mjs`）逐项实测：密码文件 ACL 仅当前用户、API/日志/诊断包零明文、token 只存 sha256、ext 提权 403、scope、吊销 401、路径穿越 400/404、Markdown XSS 转义、CSP、多实例 75、共享 `$DSH_HOME` 只读并发。
- POSIX 600 / 大小写 / `install.sh` 无法在本机验证 → 标 `unverified`，不勾成通过。
- 已知接受项：`runtime.json` 的 Windows 权限依赖 `IFLOW_HOME` 目录 ACL（默认在用户目录）；本地单用户、无 TLS、只回环。

## 8. 长稳与性能（T7.7 / T7.2）

- 72h 不可行（单机日常使用会打断）→ **1h 重载**（持续写 + 随机日常操作 + 每 10min 备份 + 每 20min 重启 kill/graceful 交替 + 每分钟指标）+ 结束时恢复最近备份校验；另跑一次 5 分钟 `IFLOW_SOAK=1` 压测。完成记录写明「未跑满 72h」。
- 性能六项按 overall §7.3 出数字，不调低目标；不达标只记优化项。压测需要 10k 播种/1k/min，新增 `IFLOW_RATE_LIMIT` 环境变量（默认 1200/min 不变，仅脚本使用）。
- 冷启动优化：zod v4 模块图（106 文件）让服务启动从 ~350ms 涨到 1.0–1.3s；改为构建期 bundle `@iflow/shared`+zod（单文件 853KB，import 51–60ms），实测 467ms。打包只影响运行时模块数，类型声明与源码结构不变。

## 9. 证据与复现

全部脚本可重跑，证据在 `doc/p7/evidence/`：backup-restore、upgrade、chaos、bench、portable-install、security、soak、dependency-audit。

```powershell
npm run check
node scripts/backup.mjs --drill
node scripts/upgrade.mjs --drill
node scripts/chaos.mjs
node scripts/bench.mjs
node scripts/install.mjs --drill
node scripts/security.mjs
node scripts/soak.mjs --minutes 60
node scripts/pack.mjs
```

## 10. 未决与风险

- POSIX 真机未验证（600/大小写/install.sh）。
- 真断电还取决于磁盘缓存与文件系统；SIGKILL 只是等价。
- 满盘用 SQLite 层注入，不验证 OS 级 ENOSPC 的所有路径。
- 事件流仍 300ms 轮询（P3 遗留），1k/min 达标但未做 SSE/背压。
- 频道扇出无 outbox（P3 遗留）；定时/窗口/账户/token 无 UI 表单（P4/P6 遗留）。
