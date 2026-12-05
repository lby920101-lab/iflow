# iflow 便携包安装入口（Windows）。
# 真正实现在 scripts\install.ps1 / scripts\install.mjs；本脚本把 PowerShell 风格参数翻成 node 参数。
#
# 用法:
#   .\install.ps1                                   # 装到默认 profile iflow-dev、默认 DSH_HOME
#   .\install.ps1 -Profile iflow -IflowHome "D:\iflow data"
#   .\install.ps1 -DshHome "C:\Users\me\.dsh" -DryRun
#
# 若执行策略阻止脚本：
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
param(
  [string]$Profile = 'iflow-dev',
  [string]$DshHome = '',
  [string]$IflowHome = '',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$nodeArgs = @('--profile', $Profile)
if ($DshHome) { $nodeArgs += @('--dsh-home', $DshHome) }
if ($IflowHome) { $nodeArgs += @('--iflow-home', $IflowHome) }
if ($DryRun) { $nodeArgs += '--dry-run' }

& (Join-Path $PSScriptRoot 'scripts\install.ps1') @nodeArgs
exit $LASTEXITCODE
