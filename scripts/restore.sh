#!/usr/bin/env sh
# iflow restore（POSIX 入口）：从备份恢复（默认重写 root_path）
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/restore.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/restore.mjs" "$@"
