# iflow pack（Windows 入口；核心逻辑在 scripts/pack.mjs，参数原样透传）
# 用法: .\scripts\pack.ps1 [--out <dir>] [--no-smoke]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'pack.mjs') -Arguments $args
