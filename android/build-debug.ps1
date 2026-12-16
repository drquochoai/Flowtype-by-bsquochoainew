# Build FlowType Android (debugNoMinify) from a drive letter without spaces.
# ndk-build (HeliBoard's C++ dictionary code) fails when the project path contains spaces,
# so the repo is mapped to W: with `subst` and Gradle runs there.
param([switch]$Install, [string]$Drive = "W:")
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$mapped = (subst) -match ("^" + [regex]::Escape($Drive) + "\\: => ")
if (-not $mapped) { subst $Drive $repo }
if (-not $env:JAVA_HOME) {
    $jdk = Get-ChildItem "C:\Program Files\Microsoft" -Directory -Filter "jdk-17*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($jdk) { $env:JAVA_HOME = $jdk.FullName }
}
$task = if ($Install) { "installDebugNoMinify" } else { "assembleDebugNoMinify" }
cmd /c "cd /d $Drive\android && $Drive\android\gradlew.bat $task --console=plain --no-configuration-cache"
exit $LASTEXITCODE
