param([string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'OZ-Agent'))
$ErrorActionPreference = 'Stop'
$nodeCommand = Get-Command node -ErrorAction Stop
& $nodeCommand.Source -e 'if(Number(process.versions.node.split(".")[0])<22)process.exit(1)'
if ($LASTEXITCODE -ne 0) { throw 'Node.js 22 or later is required.' }
$sourceDir = $PSScriptRoot
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$InstallDir = (Resolve-Path $InstallDir).Path
if ($InstallDir -eq $sourceDir) { throw 'Choose a destination different from this extracted package.' }
foreach ($owned in @('catalog','qualification')) {
    $old = Join-Path $InstallDir $owned
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
}
foreach ($item in @('client','catalog','api','docs','qualification','skills','README.md','SKILL.md','AGENTS.md','NOTICE.md','config.example.json')) {
    Copy-Item -LiteralPath (Join-Path $sourceDir $item) -Destination $InstallDir -Recurse -Force
}
$launcher = Join-Path $InstallDir 'oz-agent.cmd'
Set-Content -LiteralPath $launcher -Value '@echo off', 'node "%~dp0client\oz.mjs" %*' -Encoding ascii
Write-Host "Installed $InstallDir"
Write-Host "Start: & '$launcher' up"
Write-Host "Status: & '$launcher' status"
