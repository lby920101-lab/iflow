#!/usr/bin/env sh
# iflow upgrade（POSIX 入口）：数据面升级（升级前强制备份、失败回滚）
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/upgrade.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/upgrade.mjs" "$@"
