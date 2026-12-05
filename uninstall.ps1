# iflow 便携包卸载入口（Windows）。
# 默认只移除 profile 注册（cordis.patch.yml 的 iflow 行）与插件链接，保留 IFLOW_HOME 数据。
# 显式 -Purge -Yes 才删除数据目录。
#
# 用法:
#   .\uninstall.ps1                       # 保留数据
#   .\uninstall.ps1 -Purge -Yes           # 删除 IFLOW_HOME（不可恢复）
#   .\uninstall.ps1 -Profile iflow -IflowHome "D:\iflow data" -DryRun
param(
  [string]$Profile = 'iflow-dev',
  [string]$DshHome = '',
  [string]$IflowHome = '',
  [switch]$Purge,
  [switch]$Yes,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$nodeArgs = @('--profile', $Profile)
if ($DshHome) { $nodeArgs += @('--dsh-home', $DshHome) }
if ($IflowHome) { $nodeArgs += @('--iflow-home', $IflowHome) }
if ($Purge) { $nodeArgs += '--purge' }
if ($Yes) { $nodeArgs += '--yes' }
if ($DryRun) { $nodeArgs += '--dry-run' }

& (Join-Path $PSScriptRoot 'scripts\uninstall.ps1') @nodeArgs
exit $LASTEXITCODE
