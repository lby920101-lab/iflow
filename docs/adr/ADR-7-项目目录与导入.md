# ADR-7：项目目录约定（`.iflow/`）与导入

## 1. 背景

P1 起，项目库固定在 `rootPath/iflow.db`，工人产物在 `rootPath/files/`。这带来两个问题：

1. 让 iflow 管理一个已有仓库时，库和产物会散落在仓库根；
2. `rootPath` 只存在 `control.db` 里，把仓库拷到别的机器/盘后登记失效，只能重建项目。

用户明确：**没有旧项目，不需要兼容旧布局**。

## 2. 决策

### 2.1 目录布局

```
<rootPath>/.iflow/
  project.json          # 清单（身份：格式/版本/id/slug/name/createdAt）
  data/iflow.db         # 项目库（+ WAL/SHM）
  workspaces/<workerId> # 工人默认工作区
  accounts/             # 账户凭据文件（600/ACL）
```

- 库位置唯一，**不做「库在 rootPath」的兜底**——避免两套位置后靠猜。
- `.iflow/` 必须被仓库忽略；本仓库 `.gitignore` 已加。
- 清单只放身份，不放机器路径，避免分享仓库时泄露本机信息。

### 2.2 创建与导入

- `POST /v1/projects`：建 `<rootPath>/.iflow/data`，先写清单、再建库；目录里已有 `.iflow` 数据时返回 409，提示改用 import（防止重建出第二个身份）。
- `POST /v1/projects/import { rootPath }`：读清单 → 校验 slug/id 未被登记 → 校验库内 `project_id` 与清单一致 → 只写 control 登记，不碰数据。
- 换机器/换盘：拷仓库 → import 即可恢复，不需要搬 `IFLOW_HOME`（除非也要保留全局 token/预算，那属于 `IFLOW_HOME` 备份范畴）。

### 2.3 配套改动

- 工人默认工作区：`.iflow/workspaces/<id>`（显式 `workspacePath` 仍可覆盖，用于「工人直接改仓库」）。
- 账户凭据：`.iflow/accounts/`。
- 备份：库单独 `VACUUM INTO`；文件面 = `.iflow` 下除 `data` 之外的全部（含清单、workspaces、accounts）。
- 恢复：库写回 `.iflow/data`，文件面写回 `.iflow`，清单随备份保留。
- 升级/混沌/性能脚本按同一约定定位库（`scripts/lib/p7/paths.mjs` 单一来源）。

## 3. 备选与否决

| 方案 | 否决原因 |
|---|---|
| 库继续留在 `rootPath`，只把产物收进 `.iflow/` | 仓库根仍有 `iflow.db`，且迁移时清单无法定位库 |
| 只加清单、数据留 `IFLOW_HOME` | 换机要同时搬两处；用户目标是「仓库自带项目」 |
| 兼容旧布局（存在即用） | 无旧项目；双分支会让「库到底在哪」变成运行时猜测 |

## 4. 后果

- `.iflow/` 在 git 忽略列表中；`git clean -xdf` 仍会删它（与其它忽略目录一致），备份是唯一保护。
- 项目库随仓库所在磁盘增长；单个项目库通常是 MB 级。
- `import` 只恢复登记，不校验清单与文件的完整对应；数据完整性依赖备份/校验工具。

## 5. 验证

- `packages/service/test/project-import.test.ts`：创建位置、清单内容、跨 home 导入、重复导入 409、缺清单 400、已有数据时 create 409。
- P7 演练复跑（临时证据）：备份/恢复 19 项、升级 62 项（含故障回滚）、便携 23 项、混沌 6 用例、性能 7 项全部通过。
