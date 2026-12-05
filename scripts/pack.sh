#!/usr/bin/env sh
# iflow pack（POSIX 入口）：打包便携目录
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/pack.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/pack.mjs" "$@"
