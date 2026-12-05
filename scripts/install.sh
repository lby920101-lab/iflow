#!/usr/bin/env sh
# iflow install（POSIX 入口）：便携安装（创建 profile / junction / patch）
# 注意：未在 POSIX 真机验证（本机只有 Windows）；语义与 scripts/install.ps1 一致。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/install.mjs" "$@"
