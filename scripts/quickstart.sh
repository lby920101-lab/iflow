#!/usr/bin/env sh
# iflow quickstart（POSIX 入口）：一条命令建项目/工人/频道。未在 POSIX 真机验证。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/quickstart.mjs" "$@"
