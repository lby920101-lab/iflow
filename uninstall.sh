#!/usr/bin/env sh
# iflow 便携包卸载入口（POSIX）。默认保留 IFLOW_HOME；删除需 --purge --yes。未在 POSIX 真机验证。
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/scripts/uninstall.mjs" "$@"
