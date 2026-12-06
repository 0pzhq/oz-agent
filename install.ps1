param([string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'OZ-Agent'))
$ErrorActionPreference = 'Stop'
$nodeCommand = Get-Command node -ErrorAction Stop
& $nodeCommand.Source (Join-Path $PSScriptRoot 'scripts/install.mjs') $InstallDir
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
