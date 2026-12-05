#!/usr/bin/env sh
# iflow bench（POSIX 入口）：性能基线
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/bench.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/bench.mjs" "$@"
