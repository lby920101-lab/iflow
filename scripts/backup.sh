#!/usr/bin/env sh
# iflow backup（POSIX 入口）：在线一致快照（VACUUM INTO）
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/backup.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/backup.mjs" "$@"
