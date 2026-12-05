---
phase: P11
name: 现代化工作台 UI（零构建）
person_days: 1.5
depends_on: [P10]
status: done
updated: 2026-12-05
---

# P11 · 现代化工作台 UI（零构建）

## 1. 目标与非目标

**目标**：在不引入构建链、不加载任何外部资源的前提下，把工作台从「工具风」重做成现代应用外壳：左侧栏 + 顶栏 + 内容区、设计 token、明暗两套主题、响应式、消息头像与气泡。
**非目标**：不改任何 API/契约；不引入 React/Vue/Vite；不做主题手动切换（跟随系统）；不重写各页面的交互逻辑。

## 2. 改动面

| 文件 | 改动 |
|---|---|
| `packages/service/src/ui/index.ts` | 新壳：`.app > .sidebar + .main`；品牌区、项目列表、健康 chip/locale 移入侧栏底部；顶栏导航；保留全部既有 id（`new-project`/`project-list`/`list-state`/`health-chip`/`locale`/`nav-*`）与脚本拼接顺序 |
| `packages/service/src/ui/styles.ts` | 全量重写：CSS 变量（surface/border/accent/shadow）、`prefers-color-scheme` 暗色、卡片/按钮/表单/徽标、频道消息头像与气泡、看板/百科/后台/队列、900/760px 响应式、`prefers-reduced-motion` |
| `packages/service/src/ui/client/channels.ts` | 消息行加头像（首字）与 `msg-content` 包裹；保留 64px 行高与虚拟滚动 |
| `packages/service/test/ui.test.ts` | 新增外壳断言（app/sidebar/brand/topbar/token/暗色/avatar） |

**不变的硬约束**：单 HTML、内联 `<style>`/`<script>`、无外部字体/图标/图片；`renderWorkbench` 返回的脚本仍通过 `vm.Script` 语法校验；UI 测试继续断言「无 http(s) 外链」。

## 3. 验收

1. `npm run check` 全绿（417 passed / 1 skipped）；
2. 服务热重启后 `GET /ui` 能取到新壳（`class="app"`、`class="sidebar"`、`--surface`、暗色媒体查询、`.avatar`）；
3. 既有页面/交互字符串不变，脚本可解析；
4. 无外部资源。

## 4. 完成记录

| 项 | 内容 |
|---|---|
| 实际工时 | 约 40 分钟（CSS 重写 + 壳结构 + 头像 + 测试） |
| 证据 | `ui.test.ts` 10 项通过；`npm run check` 417 passed；真机重启服务后 `/ui` 返回 200、117KB，上述 marker 全部命中 |
| 偏差 | ① 没有浏览器自动化，像素级走查未做；结构与类名做了静态核对（客户端 `className` → CSS 选择器全覆盖，补了 `.drawer.open`）。② 主题切换未做手动开关，跟随系统；③ 页面内的信息架构（项目详情按钮排布等）保持原交互，只换视觉。 |
| 遗留 | ① 需要人工在浅色/深色/窄屏各过一遍（工作台 URL 见侧栏）；② 无视觉回归基线（截图）纳入 CI；③ `top-hint` 文案未国际化。 |
