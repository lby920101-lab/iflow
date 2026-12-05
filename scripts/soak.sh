#!/usr/bin/env sh
# iflow soak（POSIX 入口）：长稳压测
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/soak.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/soak.mjs" "$@"
