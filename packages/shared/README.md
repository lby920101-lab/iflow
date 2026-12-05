# @iflow/shared

插件与服务共用的协议层：类型定义、zod schema、错误码、版本常量。

## 约束

- 不做 IO、不依赖 Node API，可在浏览器与 Node 两侧复用。
- 契约变更必须同步 `doc/plan/overall.md`（唯一契约源）。

## 状态

P0 起草；P1 随 T1.1 落地。
