# iflow restore（Windows 入口；核心逻辑在 scripts/restore.mjs，参数原样透传）
# 用法: .\scripts\restore.ps1 --from <备份目录> --home <IFLOW_HOME> [--force]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'restore.mjs') -Arguments $args
