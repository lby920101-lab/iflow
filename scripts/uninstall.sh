#!/usr/bin/env sh
# iflow uninstall（POSIX 入口）：卸载（默认保留 IFLOW_HOME）
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/uninstall.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/uninstall.mjs" "$@"
