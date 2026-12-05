# DSH 安装 / asar / profile 布局

> V1 的开工事实。已验证的写「已确认」，没验证的写「未验证」，不要在未验证项上猜。

## 1. 安装布局（已确认）

```
D:\dsh\
  DeepSeek Harness.exe          Electron 44.7.0 / 内置 Node 24.21.0 / SQLite 3.53.4
  resources\
    app.asar                    182,794,869 B，应用与依赖包都打在里面
    app.asar.unpacked\dsh\node_modules\...   仅原生模块（koffi、node-pty 等）
    runtime\                    运行时资源
C:\Users\<user>\.dsh\
  profiles\desktop\             当前 GUI 在用（勿改）
  profiles\iflow-dev\           本次新建，启动方式未验证
  sessions\ storages\ cache\    会话与状态，两个实例可能争用
  .credentials.yaml
```

`node:sqlite` 在 `ELECTRON_RUN_AS_NODE=1` 下可用（`DatabaseSync` 已实测）。

## 2. 读 asar（已确认格式）

头部结构：`u32@0 = 4`、`u32@4 = headerPickleSize`、`u32@8 = jsonLen`，JSON 从 **offset 12** 开始，
文件数据区起点 `baseOffset = 8 + u32@4`。表项里的 `offset` 是相对 `baseOffset` 的偏移。

```js
// 最小读法：列包 / 取文件
const fs = require('node:fs');
const fd = fs.openSync('D:\\dsh\\resources\\app.asar', 'r');
const h = Buffer.alloc(12); fs.readSync(fd, h, 0, 12, 0);
const size = h.readUInt32LE(4), len = h.readUInt32LE(8);
const region = Buffer.alloc(size); fs.readSync(fd, region, 0, size, 8);
let text = region.toString('utf8');
text = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
const header = JSON.parse(text);
const base = 8 + size;
// header.files['dsh'].files['node_modules']... 逐层取 size / offset
```

> 坑：不要直接 `JSON.parse(buffer.slice(12))` 或按 `u32@8` 长度截断，两者都会因为 pickle 前缀/对齐解析失败。
> 用上面「从 8 读到 8+size，再裁到第一个 `{` 与最后一个 `}`」的写法最稳。

包位置（都在 asar 内，不在磁盘）：
`dsh/node_modules/@deepseek-ai/<pkg>/`，例如 `dsh-tools`、`dsh-agent`、`dsh-experimental-agent-team`。

## 3. profile（部分确认）

`~/.dsh/profiles/<name>/` 四个文件：`package.json`（`dsh.profile.bundles`）、`cordis.yml`（入口列表，注释说别改）、
`cordis.patch.yml`（真正的 patch 层）、`pnpm-workspace.yaml`（hoisted + autoInstallPeers:false）。

已确认：`desktop` 的 `dependencies` 是空的，bundles 仍能加载 → bundle 从安装目录解析，不需要装进 profile。

**未验证：如何选择/启动一个非默认 profile。** 候选路径，按可能性排序：

1. CLI 参数（`dsh --profile` 之类）——但 `dsh` 不在 PATH，需先找启动器；
2. 环境变量（形如 `DSH_PROFILE`）；
3. 启动器/托盘里的 profile 切换；
4. 都没有：备份 `desktop/cordis.patch.yml` 后临时替换（**最后手段**，必须先备份）。

## 4. 版本与来源（已确认）

- `@deepseek-ai/*` 全部 `0.2.1-rc.2`，peer `@deepseek-ai/cordis ~4.0.5`；
- `publishConfig.access = public`，仓库 `github.com/deepseek-ai/deepseek-harness` → 依赖可直接从 npm 装；
- 实验包 `dsh-experimental-agent-team` 提供 inbox / steer / 冷恢复 / 共享任务板，**只作参考实现**，不作硬依赖（风险 R1）。
