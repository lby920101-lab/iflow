# iflow bench（Windows 入口；核心逻辑在 scripts/bench.mjs，参数原样透传）
# 用法: .\scripts\bench.ps1 [--json]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'bench.mjs') -Arguments $args
