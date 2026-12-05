#!/usr/bin/env sh
# iflow 便携包安装入口（POSIX）。未在 POSIX 真机验证。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/scripts/install.mjs" "$@"
