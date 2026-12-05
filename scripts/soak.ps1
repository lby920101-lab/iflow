# iflow soak（Windows 入口；核心逻辑在 scripts/soak.mjs，参数原样透传）
# 用法: .\scripts\soak.ps1 --minutes 60
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'soak.mjs') -Arguments $args
