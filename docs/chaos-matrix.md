# 混沌矩阵（P7 T7.1）

> 脚本：`node scripts/chaos.mjs`（Windows 入口 `scripts\chaos.ps1`）。证据：`doc/p7/evidence/chaos.json`。
> **诚实标注**：本机只有 Windows，且是单机开发环境。真断电、真实满盘、改系统时钟、杀真实宿主进程都做不到安全注入，
> 因此这些项用**等价注入**并在表里标「模拟」；只有端口占用是真机故障注入。不要把下表读成「已通过真机故障」。

## 结果总览（6 项 / 61 项检查，全过，11.3s）

| 用例 | 类型 | 检查 | 结果 |
|---|---|---|---|
| power-loss 硬杀服务（断电模拟） | 模拟 | 15/15 | ✅ |
| kill-host 宿主进程消失 | 模拟 | 11/11 | ✅ |
| port-occupied 端口占用 | **真机注入** | 7/7 | ✅ |
| disk-readonly 磁盘只读 | 模拟（NTFS 拒绝写） | 11/11 | ✅ |
| disk-full 满盘 | 等价注入（ACL + SQLITE_FULL） | 7/7 | ✅ |
| clock-jump 时钟跳变 | 模拟（改库内时间戳） | 10/10 | ✅ |

每次故障后的统一数据校验（不变量）：`PRAGMA integrity_check = ok`、`PRAGMA foreign_key_check` 无违规、
消息行数 = 频道 `msg_count` = FTS 行数、`seq` 连续唯一（1..N）、`next_seq = 最大 seq + 1`。

## 1. power-loss · 硬杀服务（模拟断电）

- **注入**：写入进行中（200 条已确认 + 30 条并发在途）用 `TerminateProcess`（SIGKILL）杀掉服务，不执行 dispose、不 checkpoint。
- **预期**：已提交事务全部保留；在途请求有确定结果但不产生半条消息；重启后 WAL 可回放、seq 连续、FTS 与频道计数一致。
- **恢复步骤**：重新启动服务（插件 supervisor 自动拉起，或 `/iflow`）。
- **实测**：进程被杀（pid 9624）、遗留 runtime.json 的 pid 已失效；重启健康；消息 230 = msg_count 230 = FTS 230；seq 1..230 唯一；预算 9000 分/已花 90 分仍可读；对外 token 仍 200；检索命中“断电前已确认 99”。
- **说明**：SIGKILL 验证的是「进程突然消失」；真实断电还取决于磁盘缓存/文件系统，本机无法安全验证。

## 2. kill-host · 宿主进程消失（模拟）

- **注入**：硬杀服务并保持不重启（模拟宿主随服务消失）；把 `runtime.json` 写成损坏 JSON（模拟崩溃残留）；再启动“新宿主”；最后并发起同 home 第二实例。
- **预期**：陈旧/损坏 runtime.json 不阻塞启动；旧一次性 token 失效（401）；同 home 第二实例退出码 75 且不影响第一个；数据完整。
- **恢复步骤**：重启 DSH（插件自动拉起服务）；陈旧 runtime 由新实例覆盖。
- **实测**：旧 token 401；新实例健康；数据 30/30/30、seq 1..30；第二实例 `exit=75`（existing instance detected）；第一实例仍健康。
- **说明**：没有杀真实 DSH 宿主（会连本会话一起杀），用“服务硬杀 + 不重启 + 损坏 runtime”等价模拟。

## 3. port-occupied · 端口占用（真机注入）

- **注入**：先用本地 TCP 服务占住端口，再让 iflow 服务 `IFLOW_PORT` 指向它。
- **预期**：快速失败（退出码 1，错误含 `EADDRINUSE`）；不写 runtime.json、不留半初始化控制面；释放端口后同一 home 正常启动。
- **恢复步骤**：释放占用端口的进程；或保持 `IFLOW_PORT=0` 让系统分配。
- **实测**：436ms 失败、退出码 1、错误含 `listen EADDRINUSE 127.0.0.1:56281`；无 runtime.json；释放后同端口启动成功并可建项目。

## 4. disk-readonly · 磁盘只读（模拟）

- **注入**：用 NTFS 拒绝当前用户写权限模拟只读盘（**不是**真实只读介质/写保护）。
- **预期**：启动失败并指出不可写；数据文件字节不变（无半写）；恢复写权限后正常启动且消息可读。
- **恢复步骤**：恢复目录写权限（`icacls <dir> /remove:d <user>`），再启动。
- **实测**：退出码 1 + `unable to open database file`；control/project 库 sha256 前后一致；恢复权限后健康、40 条消息不变量全过、API 可读 10 条。

## 5. disk-full · 满盘（等价注入）

- **注入**：两段等价注入——① 凭据目录拒绝写（真实文件 I/O 失败，POST 建账户）；② 项目库副本 `PRAGMA max_page_count=<当前页>` 触发 `SQLITE_FULL`。
- **预期**：请求失败但不留库内脏行/半成品密钥文件；`SQLITE_FULL` 时事务回滚无半条写入；恢复后写入正常。
- **恢复步骤**：清理磁盘或恢复 ACL；生产需要真实扩容（模拟里上限随连接关闭自动恢复）。
- **实测**：建账户 500、账户数 0→0、无 `.secret` 残留；恢复权限后可建；`database or disk is full`；event_log 34→34（回滚）；提高页上限后 35。
- **说明**：没有写满系统盘（会破坏本机），也没有管理磁盘配额；这是 SQLite 层的等价注入。

## 6. clock-jump · 时钟跳变（模拟）

- **注入**：直接改库内 `schedule.next_run_at` 到 2 小时前、`dispatch_lease.expires_at` 到 1 小时前（**不改系统时钟**）。
- **预期**：过期 once 定时补跑且只跑一次；未来定时（2030）不提前触发；过期租约被启动扫描回收；重复启动幂等。
- **恢复步骤**：无需人工：重启服务即完成补跑与回收；重复启动幂等。
- **实测**：过期定时生成 1 条 work_request；未来定时 0 条；activeLeaseCount 0；数据不变量全过；再次重启仍 1 条（不重复补跑）。

## 如何复现

```powershell
node scripts/chaos.mjs                       # 全部 6 项，约 10 秒
node scripts/chaos.mjs --case power-loss     # 单项
.\scripts\chaos.ps1                          # Windows 入口
```

脚本会自己建临时 `IFLOW_HOME`、起停服务、注入故障、校验并清理；证据写到 `doc/p7/evidence/chaos.json`。
