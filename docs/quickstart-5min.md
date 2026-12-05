# 5 分钟上手（便携包）

> 目标（P7 验收 3）：在一台干净设备上「复制目录 → 跑安装脚本 → 10 分钟内建项目并让一个工人完成一次对话」。
> 本机实测：安装 + 建项目 + 工人对话协议闭环 **约 2 秒**（同一轮证据 1.9s）；不含模型调用与人手点击。证据 `doc/p7/evidence/portable-install.json`。
> 但「真实模型对话」需要 DSH 已登录 DeepSeek 账号并产生费用，自动演练只覆盖服务端协议链路，见文末「诚实边界」。

## 0. 前提（两件事）

1. **Windows 10/11 x64**。服务用 `node:sqlite`，不额外装 Node——脚本会自动找 PATH 里的 `node`，找不到就用 DeepSeek Harness 自带的 Node 运行时（`resources/runtime/.../node.exe`）。
2. **DeepSeek Harness 已安装并至少启动过一次**。安装脚本要从 `~/.dsh/profiles/desktop` 复制四个文件作模板；没有 desktop profile 时会给出明确报错。若 DSH 装在非默认位置，设置 `DSH_INSTALL_DIR`（目录需含 `resources/app.asar`）。

## 1. 复制目录（约 1 分钟）

把整个 `iflow-<version>` 目录拷到目标机任意位置，**路径可以含空格**（已在 `C:\...\iflow portable 测试 dir\` 演练）。

需要一起拷的只有这个目录；数据目录（`IFLOW_HOME`）默认在 `%USERPROFILE%\.iflow`，**不在**便携目录里。

## 2. 运行安装脚本（约 10 秒）

```powershell
cd "D:\your path\iflow-0.1.0"
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

- 默认注册到 profile `iflow-dev`；要换：`.\install.ps1 -Profile iflow -IflowHome "D:\iflow data"`。
- **不能装到 `desktop`**：安装脚本默认拒绝（`-Profile desktop` 会直接报错）。`desktop` 是日用/Electron 专用 profile，
  装它必须先显式加 `--allow-desktop`，并建议先备份其 `cordis.patch.yml`；日常使用请固定用 `--profile iflow-dev` 启动。
- 只想看会发生什么：`.\install.ps1 -DryRun`。
- **幂等**：重复执行不会叠加 `cordis.patch.yml` 行，也不会重建链接（第二次显示 `unchanged`）。
- 安装做了什么：自检运行时/构建产物 → 需要时用 desktop 四文件创建 profile → 在 `profiles/<profile>/node_modules/@iflow/plugin` 建 junction → 写 `cordis.patch.yml` 的 iflow 行 → `--dump-config` 复核包含 `@iflow/plugin` → 复核 desktop 四文件哈希未变。
- 如果被 Windows 执行策略拦截（未签名脚本），用上面的 `-ExecutionPolicy Bypass`，或在当前会话执行 `Set-ExecutionPolicy -Scope Process Bypass`。

安装成功后会打印下一步。关键一行：

```
数据目录：<IFLOW_HOME>
```

## 3. 启动 DSH 并打开工作台（约 1 分钟）

> DSH 桌面程序固定启动 `desktop` profile，且不解析 `--profile`；`DeepSeek Harness.exe --profile ...`
> 的参数会被忽略。要跑 `iflow-dev` 请用下面的 CLI——它启动 DSH 的 Web UI（浏览器打开），不是桌面窗口。

```powershell
# 启动 iflow-dev（Web UI；会打印带 token 的地址并自动打开默认浏览器）
node .\scripts\dsh.mjs --profile iflow-dev --port 6110

# 不想自动开浏览器：加 --no-open，再手动打开它打印的地址
node .\scripts\dsh.mjs --profile iflow-dev --port 6110 --no-open
```

在 Web UI 输入框执行 `/iflow`：插件会拉起服务并打印**带一次性 token 的工作台地址**（`http://127.0.0.1:<随机端口>/ui?token=...`）。浏览器打开即是工作台；token 会换成 HttpOnly Cookie 并从 URL 去掉。

DSH 桌面窗口仍可用于 `desktop` profile，但那里没有 iflow；iflow 只存在于你安装的 profile（默认 `iflow-dev`）。

## 4. 建项目 → 建工人 → 建频道 → 对话（约 2 分钟）
**一条命令版**（服务已在跑时最省事）：

```powershell
node .\scripts\quickstart.mjs            # 建 demo 项目 + Alice + general 频道 + 一条 @Alice 欢迎消息
# 或：.\scripts\quickstart.ps1
```

它只通过公开 REST 造数据，重复执行会复用同名项目/工人/频道，不重复发欢迎消息；输出工作台/项目/频道/管理页链接。

手工版：

1. 工作台首页「新建项目」：slug 只能是小写字母/数字/连字符（2–63 位），例如 `demo`。
2. 项目页「新建工人」：填名称（如 `Alice`），preset 默认 `standard`、模型默认 `deepseek-flash`。
3. 「频道」页新建频道（例如 `general`），把 Alice 加为成员（监听级别默认 `mention`；要她收到每条消息就设为 `full`）。
4. 在频道里发一条 `@Alice 你好，做个自我介绍`。插件会：
   - 把消息落库（seq 单调）；
   - 由调度器生成 `work_request` 并 claim 租约；
   - 在宿主里 resume/followup 对应 DSH 会话（**这里才真正调用模型**）；
   - 把模型回复写回频道、把 usage 记入预算账本。
5. 工人管理页可看会话日志、中止/重启、调额；预算页能看到金额与周期花费。

## 4.1 项目目录与跨机器迁移

- 项目库：`<rootPath>/.iflow/data/iflow.db`；工人工作区：`.iflow/workspaces/<workerId>`；清单：`.iflow/project.json`。
- `.iflow/` 必须在仓库忽略列表里（本仓库已加）；`git clean -xdf` 仍会删它，重要数据靠 `backup.ps1`。
- 换机器/换盘：把仓库拷过去后，用本地 token 调一次
  `POST /v1/projects/import {"rootPath":"D:\\repo"}`，按清单恢复登记，**不重建库**。
- 目录里已有 `.iflow` 数据时，`POST /v1/projects` 返回 409 并提示改用 import（防止重建出第二个项目身份）。

## 5. 验证与卸载

```powershell
# 备份（服务可运行；VACUUM INTO 一致性快照）
.\scripts\backup.ps1 --home "$env:USERPROFILE\.iflow"

# 升级（升级前强制备份、失败自动回滚）
.\scripts\upgrade.ps1 --home "$env:USERPROFILE\.iflow" --dry-run

# 卸载：只移除注册与链接，数据保留
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1

# 卸载并删除数据（不可恢复）
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -Purge -Yes
```

卸载后 `IFLOW_HOME` 仍在；重新安装即可继续用。删 junction 用 rmdir 语义，不会递归删到 `packages/`。

## 诚实边界

- **真实模型对话**需要 DSH 已登录账号、模型可用且产生费用。P7 自动演练用的是**服务端协议等价**：建项目 → 建工人 → 登记会话 → 发消息 → 上报 usage → 预算可读 → 结束会话 → 对外 token 可用；不含模型调用。人手按上面第 4 步点一次即可完成真实对话。
- POSIX（`install.sh`、600 权限）只按语义提供，**未在 POSIX 真机验证**；见 [安全清单](security-checklist.md)。
- 安装脚本不碰 `desktop` profile：安装前后都会比对四个文件哈希。
