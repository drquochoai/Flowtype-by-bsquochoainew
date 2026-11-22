# REA read-only audit runner (not executed in this conversation).
# Run with PowerShell 7+ on a trusted developer machine.
# This script does not install REA globally, register MCP, modify target apps, or download target binaries.
# npx may fetch/cache the official REA npm package on first use.
param(
  [Parameter(Mandatory=$true)][ValidateSet('desktop','javascript','android')][string]$Kind,
  [Parameter(Mandatory=$true)][string]$TargetPath,
  [string]$OutputDirectory = './rea-results',
  [string]$ReaVersion = '6.9.0'
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $TargetPath)) { throw "Target does not exist: $TargetPath" }
$target = (Resolve-Path -LiteralPath $TargetPath).Path
$nodeVersion = (& node --version)
Write-Host "Node version: $nodeVersion"
Write-Warning 'REA requires Node 22.23.4+ (22.x), 24.22.1+ (24.x) or 26.12.1+; check requirements before running.'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$label = "$Kind-$stamp"
$log = Join-Path $OutputDirectory "$label.json"
$meta = Join-Path $OutputDirectory "$label.meta.txt"
@(
  "target=$target",
  "kind=$Kind",
  "run_at=$(Get-Date -Format o)",
  "node=$nodeVersion",
  "rea_package=$ReaVersion",
  "operator=$env:USERNAME",
  "machine=$env:COMPUTERNAME"
) | Set-Content -Path $meta -Encoding utf8
if ((Get-Item -LiteralPath $target) -is [System.IO.FileInfo]) {
  "sha256=$((Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash)" | Add-Content -Path $meta
}
$command = switch ($Kind) {
  'desktop' { 'inspect-desktop-application' }
  'javascript' { 'analyze-javascript-application' }
  'android' { 'inspect-android-package' }
}
# Prevent native/Android provider assumptions: availability is checked by REA CLI itself.
Write-Host "Running REA $ReaVersion $command against $target"
& npx -y "rea-agents@$ReaVersion" $command $target --json 1> $log
$exit = $LASTEXITCODE
"exit_code=$exit" | Add-Content -Path $meta
if ($exit -ne 0) { throw "REA failed ($exit). See $meta and $log. Check rea doctor --json and provider prerequisites." }
Write-Host "REA output: $log"
Write-Host "Metadata: $meta"
