# iflow 脚本的 Node 解析（Windows）。
#
# 优先 PATH 里的 node；找不到时用 DeepSeek Harness 自带的 Node 运行时
# （便携包不要求系统另装 Node，overall §3.6 / p7 §5）。
#
# 用法（每个入口脚本）：
#   . (Join-Path $PSScriptRoot 'lib\p7\node.ps1')
#   Invoke-IfLowScript -ScriptPath (Join-Path $PSScriptRoot 'backup.mjs') -Arguments $args

function Resolve-IfLowNode {
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }

  $candidates = @()
  if ($env:DSH_INSTALL_DIR) { $candidates += $env:DSH_INSTALL_DIR }
  $candidates += 'D:\dsh'
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'DeepSeek Harness') }
  $x86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($x86) { $candidates += (Join-Path $x86 'DeepSeek Harness') }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness') }

  foreach ($dir in $candidates) {
    if (-not $dir -or -not (Test-Path $dir)) { continue }
    $exe = Join-Path $dir 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
    if (Test-Path $exe) { return $exe }
  }

  return $null
}

function Invoke-IfLowScript {
  param(
    [Parameter(Mandatory = $true)][string]$ScriptPath,
    [string[]]$Arguments = @()
  )
  $node = Resolve-IfLowNode
  if (-not $node) {
    Write-Error "找不到 Node 运行时。安装 DeepSeek Harness，或把 node 加入 PATH；也可设置 DSH_INSTALL_DIR 指向 DSH 安装目录。"
    exit 78
  }
  if (-not (Test-Path $ScriptPath)) {
    Write-Error "脚本不存在: $ScriptPath"
    exit 1
  }
  & $node $ScriptPath @Arguments
  exit $LASTEXITCODE
}
