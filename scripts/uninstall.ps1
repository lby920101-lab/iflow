# iflow uninstall（Windows 入口；核心逻辑在 scripts/uninstall.mjs，参数原样透传）
# 用法: .\scripts\uninstall.ps1 --profile iflow-dev [--purge --yes]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'uninstall.mjs') -Arguments $args
