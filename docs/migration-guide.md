# 迁移手册（换设备 / 换数据目录）

> 目标：把一个 iflow 的全部数据搬到另一台机器（或同一台机器的另一个盘），继续用。
> 备份/恢复/升级细节见 [备份、恢复与升级](backup-restore.md)；安装见 [5 分钟上手](quickstart-5min.md)。

## 1. 数据在哪

| 内容 | 位置 | 要拷吗 |
|---|---|---|
| 控制面（项目注册表、schema 版本） | `IFLOW_HOME/control.db` | ✅ |
| 每项目数据面 | `IFLOW_HOME/projects/<slug>/iflow.db` | ✅ |
| 工作区/账户凭据 | `IFLOW_HOME/projects/<slug>/files/` | ✅ |
| 运行时握手（一次性 token/pid） | `IFLOW_HOME/runtime.json` | ❌ 不拷（随进程失效） |
| 便携程序目录 | `iflow-<version>/`（服务 + 插件 + SPA + 脚本） | ✅ 整个目录 |
| DSH profile（`cordis.patch.yml`/junction） | `%USERPROFILE%\.dsh\profiles\<profile>` | ❌ 重装生成 |

`IFLOW_HOME` 默认 `%USERPROFILE%\.iflow`，可覆盖。

## 2. IFLOW_HOME 的优先级（重要）

1. `install.ps1 -IflowHome <path>`：把 `service.home` 写进 profile 的 `cordis.patch.yml`（**优先级最高**）。
2. 环境变量 `IFLOW_HOME`（插件启动服务时传入）。
3. 默认 `%USERPROFILE%\.iflow`。

> 换设备后不要依赖“碰巧相同的用户名”。要么用默认路径，要么给 `-IflowHome`，要么给服务进程设 `IFLOW_HOME`。路径含空格没问题（YAML 用单引号写、脚本全程用绝对路径）。

## 3. 换设备步骤（A → B）

### A 机：备份

```powershell
cd "A:\iflow\iflow-0.1.0"
.\scripts\backup.ps1 --home "$env:USERPROFILE\.iflow" --out "E:\transfer\iflow-backup"
.\scripts\backup.ps1 --verify "E:\transfer\iflow-backup"
```

确认 `backup.json` 里 `status: ok`，项目数/文件数与预期一致。

### 把两样东西拷到 B 机

1. `E:\transfer\iflow-backup\`（数据快照）
2. `A:\iflow\iflow-0.1.0\`（整个便携目录；含 `install.ps1`、`packages/`、`scripts/`、`docs/`）

### B 机：安装（不启动服务）

```powershell
cd "D:\tools\iflow-0.1.0"        # 路径可含空格
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Profile iflow -IflowHome "D:\iflow data\home"
```

### B 机：恢复数据

```powershell
.\scripts\restore.ps1 --from "E:\transfer\iflow-backup" --home "D:\iflow data\home"
```

恢复会：校验快照 → 复制 `control.db` / 各项目库 / `files/` → 把项目 `root_path` 重写到新 home → 逐库校验行数与 schema。目标非空时要 `--force`（旧目录改名保留）。

### B 机：启动并验收

```powershell
# iflow 自定义 profile 用 CLI 启动（DSH 桌面程序固定跑 desktop，不解析 --profile）
node .\scripts\dsh.mjs --profile iflow --port 6110
```

在 Web UI 执行 `/iflow` 打开工作台，逐项检查：

- [ ] 项目列表数量与 A 机一致；
- [ ] 随便进一个频道，消息条数/最近消息与 A 机一致，检索能命中历史；
- [ ] 工人列表、状态、会话日志可打开；
- [ ] 预算页金额与 A 机一致（账本随库迁移）；
- [ ] 账户 `hasPassword` 为真（密码文件随 `files/` 迁移）；
- [ ] 之前创建的对外 API token 仍可用（库里是哈希，明文只在创建时给过；第三方脚本沿用原 token）；
- [ ] 看板/百科/定时数据在。

### 清理

A 机若确定不再使用：先备份再卸载（`.\uninstall.ps1` 默认保留数据；`-Purge -Yes` 才删除）。**不要**直接删数据目录当卸载。

## 4. 同一台机器换数据目录

1. 停服务（关 DSH 或 `/iflow` 状态里确认停止）。
2. `restore.ps1 --from <备份> --home "D:\new-home"`。
3. 重跑 `install.ps1 -IflowHome "D:\new-home"`（更新 patch 里的 `service.home`；幂等）。
4. 启动 DSH 验证。旧目录确认无误后再删。

## 5. 升级（迁移的一部分）

- 数据面兼容窗口 **v7 → 当前 v14**；低于 v7 请从备份恢复而不是原地升级。
- **升级前自动备份**、失败自动回滚；见 [备份、恢复与升级 §4](backup-restore.md#4-升级)。
- 新设备上的旧数据（从老备份恢复出来的 v7/v10/v13 库）可以直接用当前程序启动——服务打开项目库时会自动迁移；更稳妥的做法是先跑一次 `upgrade.ps1 --dry-run` 看计划，再 `upgrade.ps1` 显式升级（强制备份 + 回滚保障）。

## 6. 卸载语义（验收 6）

```powershell
.\uninstall.ps1                 # 只移除 profile 注册（cordis.patch.yml 的 iflow 行）与插件 junction
.\uninstall.ps1 -Purge -Yes     # 额外删除 IFLOW_HOME 数据（不可恢复）
```

- 默认 **保留** `IFLOW_HOME`；脚本会打印数据目录位置。
- 删链接用 rmdir 语义，`packages/` 不会被递归删除（演练已验证 `packages/plugin/package.json` 仍在）。
- `desktop` profile 不动（安装/卸载前后比对四文件哈希）。

## 7. POSIX 迁移（未验证）

`install.sh` / `uninstall.sh` / `backup.sh` / `restore.sh` 已按语义提供（`node <同名>.mjs`），但**没有 POSIX 真机**：600 权限、大小写敏感、路径大小写差异未实测。迁移前先在一台 POSIX 机上跑 `backup.mjs --drill` 与 `install.mjs --drill` 自检。
