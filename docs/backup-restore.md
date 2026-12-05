# 备份、恢复与升级

> 脚本：`scripts/backup.mjs` / `restore.mjs` / `upgrade.mjs`（Windows 入口 `.ps1`，POSIX 入口 `.sh` 未在真机验证）。
> 证据：`doc/p7/evidence/backup-restore.json`、`doc/p7/evidence/upgrade.json`。

## 1. 为什么必须用 VACUUM INTO

SQLite 处于 WAL 模式：已提交的事务可能仍在 `-wal` 文件里，主库文件还没被 checkpoint。**直接热拷 `.db` 会丢 WAL 尾部**。演练里同一个库：

| 方式 | 消息行数 |
|---|---|
| 裸拷 `.db`（错误示范） | **1187**（丢 13 条） |
| `VACUUM INTO`（备份实现） | **1200**（完整） |

所以 `backup.mjs` 对每个库执行 `VACUUM INTO`（在一个读事务里重建目标库），并对快照再做 `integrity_check`、`sha256`、逐表行数校验；服务运行中也能得到一致快照。

## 2. 备份

```powershell
# 默认备份到 <IFLOW_HOME 同级>/<home>-backups/<时间戳>-<label>/
.\scripts\backup.ps1

# 指定目录/标签
.\scripts\backup.ps1 --home "D:\iflow data\home" --out "E:\backups\iflow-20261205" --label manual

# 校验已有备份（哈希/完整性/行数/schema）
.\scripts\backup.ps1 --verify "E:\backups\iflow-20261205"

# 自检演练：起服务造数据 → 运行中备份 → 裸拷对照 → 恢复到新 home → 校验
node scripts/backup.mjs --drill
```

备份目录结构：

```
<backup>/
  backup.json                 # 清单：格式版本、schema、每库 sha256/行数、文件清单、serviceRunning
  control.db                  # VACUUM INTO 快照
  projects/<slug>/iflow.db    # 每项目快照
  projects/<slug>/files/...   # 工作区/凭据（逐文件 sha256）
```

规则与建议：

- 备份目录**不能**放在 `IFLOW_HOME` 内（会递归）；脚本直接拒绝。
- `runtime.json` 不进备份：一次性 token 随进程失效，恢复后重新握手。
- 文件面（`files/`）在数据库快照之后复制，逐文件记录哈希；备份期间尽量别写工作区大文件。
- 清单先写 `status=in-progress`，全部校验通过才置 `ok`；不完整的备份恢复时会被拒绝。
- 控制面未注册的「孤儿库」会单独列出并备份（`projects/<slug>.orphan/`），不静默遗漏。

## 3. 恢复

```powershell
# 恢复到新目录（迁移场景；默认把项目 root_path 重写到目标 home）
.\scripts\restore.ps1 --from "E:\backups\iflow-20261205" --home "D:\new-home"

# 原地恢复（保留控制面里的绝对 root_path）
.\scripts\restore.ps1 --from <dir> --home <home> --keep-paths --force

# 只看计划，不写文件
.\scripts\restore.ps1 --from <dir> --home <home> --dry-run
```

语义：

- 目标 home 有服务在跑 → **拒绝**（避免读到半恢复状态）。
- 目标 home 已有数据且没给 `--force` → **拒绝**；给了 `--force` 会把旧目录改名为 `<home>.pre-restore-<时间戳>` 保留，不删除。
- 复制后逐库校验：`integrity_check`、schema 版本、逐表行数、token 行数、预算行数；任一不符即失败，并尝试把旧目录还原回去。
- 恢复不恢复明文 token/密码；它们本来就在库里（token 只有哈希）或文件里（密码文件随 `files/` 恢复）。

演练结果（`node scripts/backup.mjs --drill`，18 项全过）：运行中备份 128ms/1.6MB、恢复后 1200 条消息 seq 1..1200 无重复、全文检索命中、预算 135 分前后一致、账户密码文件存在、**对外 token 恢复后仍可用**（sha256/前缀一致）。

## 4. 升级

```powershell
# 预演：只列要迁移的库与版本
.\scripts\upgrade.ps1 --home "$env:USERPROFILE\.iflow" --dry-run

# 真升级：升级前强制备份，逐库迁移，失败自动回滚
.\scripts\upgrade.ps1 --home "$env:USERPROFILE\.iflow"
```

- **升级前强制备份**（不可跳过）；备份放在 `<home>-backups/<时间戳>-pre-upgrade/`。
- 每版本一个事务（`runMigrations`）：`_meta.schema_version` 与 DDL 同事务，失败回滚该版本。
- 迁移后校验：`integrity_check`、目标版本、逐表行数（老表行数必须一致，新表允许 0 行）、抽查关键值。
- 任一失败 → 用升级前快照自动恢复（`--keep-paths`），报告回滚结果；修复注入点后可重试。
- 兼容窗口：**v7 → v14**。低于 v7 拒绝（提示先用旧版本导出/从备份恢复）；高于当前版本拒绝（不做降级）。
- 有服务在运行 → 拒绝升级（先停服务）。

升级演练（`node scripts/upgrade.mjs --drill`）：

| 场景 | 结果 |
|---|---|
| v7 → v14 | 数据完整，服务可读旧消息/检索/新消息写入 |
| v10 → v14 | 预算 5000 分/花费 12 分、账户凭据引用保留 |
| v13 → v14 | 看板/卡片、百科 2 版、定时保留 |
| 注入 v14 迁移失败 | 自动回滚到 v13；数据行数不变；修复后重试成功 |
| 已是最新版本 | 不重复备份、不迁移 |

## 5. 日常建议

- 升级前脚本已自动备份；手工大改（迁移设备、批量归档）前也备份一次。
- 每周至少跑一次 `backup.mjs --verify`，每月做一次 `--drill` 恢复演练。
- Windows 计划任务示例：每天 03:00 执行
  `powershell -ExecutionPolicy Bypass -File "<iflow>\scripts\backup.ps1" --label daily`
- 备份保留策略：至少保留最近 7 天 + 最近一次升级前快照。

## 6. POSIX

`backup.sh` / `restore.sh` / `upgrade.sh` 只是 `node <同名>.mjs` 的薄封装，按语义编写，**未在 POSIX 真机验证**。
