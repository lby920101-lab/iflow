# iflow backup（Windows 入口；核心逻辑在 scripts/backup.mjs，参数原样透传）
# 用法: .\scripts\backup.ps1 --home "$env:USERPROFILE\.iflow" [--out <dir>]
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'backup.mjs') -Arguments $args
