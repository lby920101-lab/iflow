# iflow chaos（Windows 入口；核心逻辑在 scripts/chaos.mjs，参数原样透传）
# 用法: .\scripts\chaos.ps1 [--case power-loss,disk-full]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'chaos.mjs') -Arguments $args
