---
name: iflow-lifecycle
description: Use when an iflow project needs kickoff or closing automation — ensure every board card is done, move finished cards into the done column, archive completed cards off the active board, update the wiki index/closure page, archive obsolete wiki pages, archive project channels, and optionally archive the project. Covers the `scripts/project-lifecycle.mjs start/audit/close` workflow and the guardrails for destructive steps.
---

# iflow 项目生命周期：开工与收尾

## 什么时候用

- **开工**：项目刚建、看板/频道/wiki 索引缺失，需要一次性补齐。
- **收尾**：所有任务完成，需要冻结状态：看板清零（done 卡归位并归档）、wiki 收尾页、归档失效文档、归档频道。
- 单个任务不需要它；用 `iflow-collab` 的六步闭环即可。

## 命令

在仓库根（`D:\coding-is-fun\iflow`）执行：

```bash
node scripts/project-lifecycle.mjs audit --slug <slug>
node scripts/project-lifecycle.mjs start --slug <slug> --apply
node scripts/project-lifecycle.mjs close --slug <slug>                 # 只演练
node scripts/project-lifecycle.mjs close --slug <slug> --apply         # 真执行
```

- `audit`：只读；列出 open 卡、done 但不在「已完成」列的卡、活跃频道、wiki 失效候选。
- `start`：补齐主看板四列、`general` 频道、`project-index` wiki 页；幂等。
- `close`：先把 done 卡归位，再归档完成卡（`archived=true`，从活跃看板隐藏），再写 `project-closure`，归档 `--obsolete` 或带废弃标记的 wiki 页，给每个活跃频道发收尾消息后归档频道。
- 常用开关：`--keep-channels`（只收尾、不归档频道）、`--keep-cards`（保留完成卡，不归档）、`--archive-project`（连项目一起归档）、`--obsolete <slug>`（显式指定失效页）、`--summary "..."`、`--json`、`--report <file>`。

## 收尾的硬规则

1. **不允许把 open 卡当完成**：`close --apply` 在还有 open 卡时会拒绝；先补卡/派工/验收。
2. **done 卡必须归位**：done 但在「待评审」的卡会自动移到「已完成」；这是状态整理，不是改结论。
3. **完成卡归档是收尾的一部分**：归位后默认把完成卡置 `archived=true`，活跃看板只留进行中的工作；归档卡仍能从收尾页/审计追溯。确实要保留时显式 `--keep-cards`。
4. **失效文档要有人判**：只归档带 `status: obsolete/deprecated/superseded`、tag、标题标记或 `--obsolete` 显式指定的页；不要凭“看起来旧”批量归档。
5. **归档频道前先发收尾通知**：脚本会自动发；`--apply` 前必须得到人工确认（频道归档后只读）。
6. **项目归档默认不做**：只有明确说“项目也归档”才加 `--archive-project`。
7. **先演练再执行**：先 `close` 看 actions，再 `close --apply`；做完用 `audit` 复查。

## PM 的收尾顺序

1. `audit` 拿 open 卡清单；逐张确认验收，缺什么派给对应工人/补卡。
2. 全部 done 后跑 `close` 演练，把 actions（含 `archive-card`）发到频道；等人工确认。
3. `close --apply`：完成卡归位并归档，收尾页落盘，过期 wiki/频道按开关处理。
4. 复查：`audit` 应显示 `closeReady yes` / 活跃卡为 0 或仅剩未完成卡 / 频道 archived / `project-closure` wiki 页存在。
5. 在频道发最终摘要（如果频道尚未归档；归档后历史仍可读）。

## 产出

- `project-index`：开工索引（看板、频道、wiki、生命周期命令）。
- `project-closure`：收尾报告（卡片完成表、归档频道、归档 wiki、人工摘要）。
- 终端输出/`--report` JSON：可直接贴到频道或卡片。
