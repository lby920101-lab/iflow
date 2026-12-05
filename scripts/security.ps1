# iflow security（Windows 入口；核心逻辑在 scripts/security.mjs，参数原样透传）
# 用法: .\scripts\security.ps1 [--json]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'security.mjs') -Arguments $args
