# 安全清单（P7 T7.6 + T7.8）

> 探针：`node scripts/security.mjs`（Windows 入口 `scripts\security.ps1`）。证据：`doc/p7/evidence/security.json`、原始审计 `doc/p7/evidence/dependency-audit.json`。
> 复核时间：2026-12-05；环境：Windows 10.0.26200 / Node 24.18.1。
> **签字口径**：`pass` = 本机实测通过；`unverified` = 本机无法验证（已写明原因，不冒充通过）；`fail` = 未决问题（当前为 0）。

## 1. 清单

| # | 要求 | 验证方式 | 结果 |
|---|---|---|---|
| cred-1 | 账户密码文件仅当前用户可读 | `icacls <secret>`：只有当前用户 ACE，无 `Authenticated Users`/`Everyone`/`BUILTIN\Users` | ✅ pass |
| cred-2 | 账户 API/诊断包不含密码正文与 `secretRef` | 列表 + 诊断包响应全文不含密码/密钥路径 | ✅ pass |
| cred-3 | 日志不含密码/token 明文 | 服务 stdout/stderr（排除 `IFLOW_READY` 握手行）不含密码/本地 token/ext token | ✅ pass |
| cred-4 | 数据库不落密码/明文 token | 扫 `.db` + `-wal` 字节：无密码、无 ext token 明文 | ✅ pass |
| cred-5 | 对外 token 只存 sha256 | 3 行 token：hash 均为 64 位十六进制、不含明文；列表只有前缀 | ✅ pass |
| authz-1 | ext token 不能访问内部端点 | `GET /v1/projects`、`GET /v1/projects/{slug}` 均 403 | ✅ pass |
| authz-2 | read scope 不能写 | `POST /v1/ext/channels` → 403（`requiredScope: write`） | ✅ pass |
| authz-3 | write scope 可写（正向对照） | `POST /v1/ext/channels` → 201 | ✅ pass |
| authz-4 | 吊销后 token 立即失效 | `POST /admin/tokens/{id}/revoke` 后 `GET /v1/ext/workers` → 401 | ✅ pass |
| authz-5 | 本地 token 不能走 ext 通道 | `GET /v1/ext/workers`（本地 Bearer）→ 403 | ✅ pass |
| authz-6 | ext token 只看自己项目 | 两个项目各建工人；ext 列表只返回本项目的 Alice | ✅ pass |
| path-1 | 项目 slug 拒绝穿越/大写/过短 | `../evil`、`..%2Fevil`、`Demo`、`a`、`x/y` → 400 | ✅ pass |
| path-2 | 路径穿越不命中文件 | 项目/频道/百科 slug 与 `/ui/..%2F..%2Fetc%2Fpasswd` 均 404/400 | ✅ pass |
| path-3 | `/v1/*` 不接受 URL 查询 token | `?token=` → 401（只允许 `/ui` 首屏一次性注入） | ✅ pass |
| xss-1 | Markdown 渲染转义脚本/事件属性/危险协议 | 原始 HTML 转义为文本；`javascript:` 链接被剥离；无 `<script>`/`<img onerror>` | ✅ pass |
| xss-2 | 工作台带 CSP、禁嵌入、不注入用户内容 | `script-src`、`frame-ancestors 'none'`；HTML 不含消息/百科内容 | ✅ pass |
| xss-3 | 消息接口返回 JSON 不拼 HTML | `content-type: application/json` | ✅ pass |
| deps-1 | 依赖漏洞审计（无高危/严重） | `pnpm audit --json`（用 DSH 自带 pnpm）：**0 漏洞**（info/low/moderate/high/critical 全 0） | ✅ pass |
| deps-2 | 依赖清单与 lockfile 完整 | `pnpm-lock.yaml`（含 zod 4.6.7、vitest 4.1.12、esbuild 0.25.12）；直接依赖均有声明 | ✅ pass |
| multi-1 | 同一 `IFLOW_HOME` 只一个实例 | 第二实例退出码 75，第一实例仍健康 | ✅ pass |
| multi-2 | 两实例共享 `$DSH_HOME` 并发读会话日志 | 两个 `IFLOW_HOME` + 同一 `DSH_HOME`，20 次交替并发读同一 JSONL：全部 200、事件数一致 | ✅ pass |
| multi-3 | 服务对 `$DSH_HOME` 只读 | 并发后 `sessions/` 文件清单与哈希不变 | ✅ pass |
| posix-1 | POSIX 凭据 600 | 代码 `fs.chmodSync(0o600)`；本机 Windows 无法验证 | ⚠ unverified |
| posix-2 | POSIX 大小写敏感路径 | NTFS 不区分大小写无法真机验证；语义缓解：slug 只允许小写（path-1 已验证大写 400） | ⚠ unverified |
| posix-3 | `install.sh` POSIX 真机执行 | 只按语义提供（`node install.mjs` 封装），无 POSIX 环境 | ⚠ unverified |

**结论：25 项中 22 项实测通过、3 项 POSIX 未验证、0 项失败；无高危未决项。**

## 2. 依赖审计（T7.6）

初次审计发现高危并已修复：

| 包 | 原版本 | 问题 | 处理 | 现在 |
|---|---|---|---|---|
| `zod` | ^3.25.76 | 1× high（超大受限集合导致内存耗尽，`<4.6.6` 无 v3 补丁） | 升级到 **4.6.7**（运行时依赖；367 个测试全过） | 0 漏洞 |
| `vitest` / `@vitest/mocker` / `tinypool` | 3.2.7 | 2× critical + 3× moderate（路径穿越、原型污染 RCE 等，均为 dev 依赖） | 升级到 **4.1.12**（`@vitest/mocker` 4.1.12、tinypool 修复版） | 0 漏洞 |

- `npm audit` 对 pnpm 项目报 `ENOLOCK`（无 package-lock.json）——如实记录，不算“通过”；
- 实际审计用 DSH 自带 pnpm（`resources/runtime/.../pnpm.cjs audit --json`），原始输出在 `doc/p7/evidence/dependency-audit.json`；
- 复核：`node scripts/security.mjs` 的 `deps-1` 会重新跑审计并在出现 high/critical 时判 fail。
- 修复 zod 引起的冷启动回归时新增 `esbuild`（devDependency，构建期打包 `@iflow/shared`+zod 单文件）；审计仍为 0 漏洞。

## 3. POSIX 结论（T7.8）

| 项 | 结论 |
|---|---|
| 凭据 600 | 代码按语义写（`chmodSync(0o600)`，Windows 走 `icacls /inheritance:r /grant:r <user>:F` 且已实测 ACL 只当前用户）。**未在 POSIX 真机验证**。 |
| 大小写敏感 | NTFS 无法验证。语义上已消除风险：项目 slug 只用小写字母/数字/连字符；所有路径用 `path.resolve` 绝对化，不依赖大小写。 |
| `install.sh` | 只做 `exec node install.mjs "$@"`，与 `install.ps1` 同一套逻辑；**未执行**。 |
| 其它 | 服务监听固定 `127.0.0.1`；token 走 Header/Cookie；未做 TLS（单机回环，非目标）。 |

## 4. 多实例 / 共享 DSH_HOME 结论（T7.8）

- **单实例**：`runtime.json` 的 pid 存活检查 + 同进程 `activeHomes`；同 home 第二实例退出码 75。
- **多 home 共享 `$DSH_HOME`**：服务只 **读** DSH 会话日志（按 `logRef`，限定在 `<DSH_HOME>/sessions` 下），不写。
  两个服务并发读同一 JSONL 20 次：全部 200、事件数一致，`$DSH_HOME` 文件清单/哈希不变。
- 插件侧的多宿主共享会话目录（两个 DSH 同时跑）不在本服务控制范围；DSH 自身是否支持并发由宿主决定，文档按“一个 DSH 宿主 + 一个 iflow 服务实例”交付。

## 5. 已知限制 / 接受项（不是未决高危）

- **`runtime.json` 的 Windows 权限**：`mode 600` 在 Windows 不映射为 ACL。实测临时目录下 ACL 只有当前用户；但若把 `IFLOW_HOME` 放在共享盘/公共目录，token 可能被同机其他用户读到。建议放在 `%USERPROFILE%` 下（默认）或给数据目录收紧 ACL。
- **本地单用户模型**：无账号体系/RBAC；任何能读 `runtime.json` 的同机用户都能控制服务。单机非目标外场景。
- **无 TLS / 只回环**：默认 `127.0.0.1`；不要把端口暴露公网（R5）。
- **账户密码明文**：按需求 Q3，仅身份区分；文件 ACL + API/日志脱敏，不加密、不轮换。
- **`IFLOW_RATE_LIMIT`**：压测开关；生产不要调高（默认 1200/min）。
- **未做**：依赖供应链签名、SAST 扫描器、渗透测试；`npm audit` 之外的 CVE 库未接入。
