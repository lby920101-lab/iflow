#!/usr/bin/env sh
# iflow security（POSIX 入口）：安全清单探针
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/security.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/security.mjs" "$@"
