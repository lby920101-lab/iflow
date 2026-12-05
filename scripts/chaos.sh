#!/usr/bin/env sh
# iflow chaos（POSIX 入口）：混沌矩阵
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/chaos.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/chaos.mjs" "$@"
