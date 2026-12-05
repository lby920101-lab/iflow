# iflow upgrade（Windows 入口；核心逻辑在 scripts/upgrade.mjs，参数原样透传）
# 用法: .\scripts\upgrade.ps1 --home "$env:USERPROFILE\.iflow" [--dry-run]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'upgrade.mjs') -Arguments $args
