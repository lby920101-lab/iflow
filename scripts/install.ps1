# iflow install（Windows 入口；核心逻辑在 scripts/install.mjs，参数原样透传）
# 用法: .\scripts\install.ps1 --profile iflow-dev --iflow-home "D:\iflow data"
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'install.mjs') -Arguments $args
