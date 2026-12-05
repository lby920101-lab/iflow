# 故障排查

> 先定位三件事：**服务在不在跑**（`runtime.json` + `/v1/health`）、**数据目录是哪个**（`IFLOW_HOME`）、**服务日志说了什么**（DSH 日志/`/iflow` 状态）。
> 需要贴给别人排查时，用诊断包：`GET /v1/projects/{slug}/admin/diagnostics`（已 redact，不含凭据与消息正文）。

## 1. 安装 / 启动

### 找不到 Node 运行时（脚本打印 exit 78）
脚本先找 PATH 里的 `node`，再找 DSH 自带运行时。装好 DSH 即可；若 DSH 在非默认位置，设置 `DSH_INSTALL_DIR`（目录必须含 `resources/app.asar`）。

### `profile "xxx" 不存在，且 desktop 模板缺少文件`
安装脚本用 `~/.dsh/profiles/desktop` 的四个文件作模板。先启动一次 DeepSeek Harness（生成 desktop profile），或用 `-Profile` 指向已有 profile。

### 无法加载 install.ps1：未对文件进行数字签名
Windows 执行策略拦截。用 `powershell -ExecutionPolicy Bypass -File .\install.ps1`（推荐），或当前会话 `Set-ExecutionPolicy -Scope Process Bypass`。

### 安装成功但 `/iflow` 说服务管理未启用
- 看 `--dump-config` 是否包含 `@iflow/plugin`：`node scripts/dsh.mjs --profile <profile> --dump-config`。
- 若 profile 的 `node_modules/@iflow/plugin` 是真实目录而不是 junction，脚本会跳过并告警：人工确认后删除再重装。
- 改完 patch/链接要**重启 DSH** 才生效（HMR 不监视 profile 之外的源码）。

### 服务退出码 75（已有实例在跑）
同一 `IFLOW_HOME` 只允许一个实例。`runtime.json` 里的 pid 存活即拒绝。先停旧实例；若 pid 已死而文件残留，新实例会自动覆盖，不用手工删。

### 服务启动失败，日志含 `EADDRINUSE`
端口被占。默认 `IFLOW_PORT=0`（系统分配），插件会自己挑；只有手工指定固定端口才会撞。释放占用进程或改回 0。

### 服务启动失败，日志含 `readonly` / `unable to open database file` / `EACCES`
数据目录不可写（只读盘、ACL 拒绝、权限不足）。恢复写权限后重启。混沌演练里用 NTFS 拒绝写模拟过该路径：失败后不会留下半初始化库，恢复权限即可正常启动。

### 运行中突然 503「服务正在退出」
服务收到 shutdown（插件 dispose、人工 `/v1/shutdown`、升级/备份脚本要求停服）。等它退出后重启 DSH。

### `runtime.json` 损坏（手工编辑/断电）
新实例会忽略并重写；旧 token 失效是正常的。不要手工修 token，重启即可。

## 2. 网络 / 鉴权

### 401「缺少或错误的本地 token」
工作台地址里的 token 一次性；换浏览器/清 Cookie 后要重新从 `/iflow` 拿地址。`/v1/*` 不接受 URL 查询 token，只接受 `Authorization: Bearer` 或同源 Cookie。

### 403「对外 token 不能访问内部端点」
这是防提权设计：`iflow_...` token 只能访问 `/v1/ext/*`。内部端点用本地 token（`runtime.json`）。

### 429「请求过于频繁」
全局 1200 次/分钟、`/dispatch/*` 独立 600/分钟、ext 按 token 令牌桶。等 `retry-after` 秒。压测/演练用 `IFLOW_RATE_LIMIT` 临时调高（**只用于本地压测**，生产别调）。

### 第三方脚本 401「对外 token 已吊销 / 无效」
token 明文只在创建时返回一次；丢了就新建 + 吊销旧的（没有 rotate 端点）。吊销是幂等的。

## 3. 频道 / 消息 / 检索

### 发消息 403
发送者不是频道成员（或频道已归档）。把工人加进频道，或把 `createdBy` 指为成员。

### 检索不到刚发的消息
- 3 字以上走 trigram；**2 字**走 LIKE 兜底；1 字不检索。
- 查询按短语匹配（引号包裹），`工单 9999` 要求连续出现；分词不连续时用更短的片段。
- 归档频道仍可检索，但不能再发。

### 消息发不进去：409/403 且频道已归档
超限是原子行为：中断 → 1 条系统警告 → 归档。历史可查；需要继续讨论就新建频道。

### 重名工人 @ 不到
按名称提及遇到重名不投递（防误投），用 `@<workerId>`。

## 4. 工人 / 调度

### 工人在排队但不动
- 项目并发名额满（默认 4，可调 8）：看工人管理页/`/dispatch/queue` 的 activeLeaseCount。
- `waiting`：等工人消息/用户决策/时间窗；信号到了会自动转 `idle` 重新排队。
- `attention`：看 `attentionReason`（预算耗尽/租约丢失/会话损坏/超时）。调额或重启后恢复。
- 时间窗生效时请求是 `deferred`，SPA 显示“下次窗口开始时间”；要立即跑一次用 `dispatch-now`。

### 插件被杀/宿主崩溃后工人状态不对
服务启动会回收过期租约并重排；`running` 的会话由插件冷恢复对账。重复派工按 `work_request.id` 幂等。

### 预算一直是 0 分
- 账本按 `session_id + event_seq` 幂等；同一 step 的重复上报不会重复计。
- 金额四舍五入到分：极小的 token 用量可能显示 0 分（micros 仍精确入账）。
- 谷时倍率会乘在单价上；检查 `price_window`。
- 日终对账差异只告警，不自动改账；需要时用 `POST /usage/adjust` 调账（走审计）。

## 5. 备份 / 恢复 / 升级

### 备份报「缺少控制面数据库」
`IFLOW_HOME` 指错了，或从没启动过服务。`--home` 指向含 `control.db` 的目录。

### 备份报「备份目录已存在且非空」
换一个 `--out`（或删掉旧目录后重跑）。脚本不会覆盖已有备份。

### 恢复报「目标 home 已有数据」
确认要覆盖后加 `--force`；旧目录会改名为 `<home>.pre-restore-<时间戳>` 保留，不会直接删。

### 恢复报「目标 home 有服务在运行」
先关 DSH 或在 `/iflow` 状态里停服务。不要热恢复。

### 升级报「数据面 vX 低于支持的最低版本 v7」
从备份恢复，或用 v7 以上的旧程序先升级。不支持降级。

### 升级失败
报告里会给出失败库与自动回滚结果。确认旧目录/回滚成功后修复原因（例如手工注入的触发器、磁盘错误），再重试；升级前快照仍在 `<home>-backups/<时间戳>-pre-upgrade/`。

### 升级后数据“少了”
先看 `upgrade.mjs --dry-run` 的计划与实际报告里的 `tablesPreserved`；行数比较只对老表生效（新表允许 0 行）。如确有缺失，用升级前快照恢复（`restore.ps1 --from ... --keep-paths --force`）。

## 6. 卸载

### 卸载后数据还在？
这是默认行为：只移除 profile 注册与链接。需要连数据一起删：`uninstall.ps1 -Purge -Yes`。

### `-Purge` 被拒绝
没给 `-Yes`，或目标数据目录有服务在跑，或目标看起来是盘符根/家目录（防御性拒绝）。停服务、确认路径后重试。

### 删 junction 会删到 packages/ 吗？
不会。卸载只删链接本身（rmdir 语义），并校验链接目标仍存在。

## 7. 日志与诊断

- 服务日志在宿主 stdout/stderr；DSH 日志窗口或 `/iflow` 状态里能看到最近错误。
- `#/status` 页面：健康、版本、schema、pid、事件流预览。
- 单项目诊断包：`GET /v1/projects/{slug}/admin/diagnostics`（JSON）或 `?format=ndjson`。
- 对外 API 故障：看 `GET /v1/projects/{slug}/admin/audit` 的 `ext/*` 记录（鉴权失败也审计）。

## 8. 已知限制（不是 bug）

- POSIX 的 600 权限与大小写敏感、`install.sh` 未在 POSIX 真机验证。
- 真实断电/满盘/改系统时钟用等价注入验证（见 [混沌矩阵](chaos-matrix.md)），不是真机故障。
- 长稳只跑了 1 小时，未跑满 72h。
- 未做真实浏览器自动化；键盘/抽屉等交互建议人工过一遍。
- 频道扇出失败只记日志，不自动补投。
