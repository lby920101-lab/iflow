# iflow quickstart（Windows 入口；核心逻辑在 scripts/quickstart.mjs，参数原样透传）
# 用法: .\scripts\quickstart.ps1 [--slug demo] [--worker Alice]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'quickstart.mjs') -Arguments $args
