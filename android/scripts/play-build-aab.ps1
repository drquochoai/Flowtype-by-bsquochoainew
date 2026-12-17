# FlowType Android — build bản AAB đã ký (upload key) trên máy này, để upload TAY lần đầu lên Play Console.
# (Các lần sau GitHub Actions tự build + upload.) Repo có dấu cách trong đường dẫn → build qua ổ W: (subst).
param([string]$Drive = "W:")
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Android = Split-Path -Parent $PSScriptRoot
$Repo = Split-Path -Parent $Android
function Step($t) { Write-Host ""; Write-Host "==> $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "    ✓ $t" -ForegroundColor Green }
function Warn($t) { Write-Host "    ! $t" -ForegroundColor Yellow }
function Fail($t) { Write-Host ""; Write-Host "✗ $t" -ForegroundColor Red; exit 1 }
function Find-Jdk {
    if ($env:JAVA_HOME -and (Test-Path "$env:JAVA_HOME\bin\keytool.exe")) { return $env:JAVA_HOME }
    $jdk = Get-ChildItem "C:\Program Files\Microsoft", "C:\Program Files\Eclipse Adoptium", "C:\Program Files\Java" -Directory -Filter "jdk-17*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $jdk) { Fail "Không tìm thấy JDK 17 (cài Microsoft OpenJDK 17)." }
    return $jdk.FullName
}

if (-not (Test-Path (Join-Path $Android "keystore.properties"))) { Fail "Chưa có android\keystore.properties — chạy task '📱 Android: Thiết lập Google Play (1 lần)' trước." }
$env:JAVA_HOME = Find-Jdk
$mapped = (subst) -match ("^" + [regex]::Escape($Drive) + "\\: => ")
if (-not $mapped) { subst $Drive $Repo }
Step "Build bundleRelease (lần đầu ~5 phút)…"
cmd /c "cd /d $Drive\android && $Drive\android\gradlew.bat bundleRelease --console=plain --no-configuration-cache"
if ($LASTEXITCODE -ne 0) { Fail "Build lỗi (xem log ở trên)." }
$out = Join-Path $Android "app\build\outputs\bundle\release\app-release.aab"
Ok "AAB: $out"
Write-Host "    Upload file này ở Play Console → Test and release → Closed testing → Create new release." -ForegroundColor White
explorer.exe "/select,`"$out`""
