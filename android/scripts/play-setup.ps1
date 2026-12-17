# FlowType Android — thiết lập Google Play (chạy MỘT lần). Xem PUBLISH-TO-GOOGLE-PLAY-AUTOMATIC.md
#  1. Tạo upload key (keystore) ở %USERPROFILE%\.flowtype\  (dùng lại nếu đã có)
#  2. Ghi android\keystore.properties (git-ignored) để build bản release trên máy này
#  3. Đặt GitHub secrets cho workflow android-play.yml (qua gh, giá trị đi qua file tạm, không hiện ra màn hình)
#  4. Đặt secret PLAY_SERVICE_ACCOUNT_JSON từ file JSON của service account
# Không bao giờ in mật khẩu / khóa ra màn hình.
param([string]$ServiceAccountJson = "")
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

$KeyDir = Join-Path $env:USERPROFILE ".flowtype"
$Jks = Join-Path $KeyDir "flowtype-upload.jks"
$KeyProps = Join-Path $KeyDir "keystore.properties"
$Alias = "flowtype-upload"
New-Item -ItemType Directory -Force $KeyDir | Out-Null

# ---------------------------------------------------------------- 1. upload key
Step "1/4  Upload key (khóa ký ứng dụng để upload lên Play)"
if ((Test-Path $Jks) -and (Test-Path $KeyProps)) {
    Ok "Đã có: $Jks (dùng lại)"
    $props = @{}
    Get-Content $KeyProps | Where-Object { $_ -match "^\s*([^#=]+)=(.*)$" } | ForEach-Object { $props[$Matches[1].Trim()] = $Matches[2].Trim() }
    $Pass = $props["storePassword"]
} else {
    $jdk = Find-Jdk
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $Pass = ([Convert]::ToBase64String($bytes)) -replace "[+/=]", "x"
    $env:FT_TMP_PASS = $Pass
    & "$jdk\bin\keytool.exe" -genkeypair -keystore $Jks -storetype PKCS12 -alias $Alias -keyalg RSA -keysize 4096 -validity 10000 `
        -storepass:env FT_TMP_PASS -keypass:env FT_TMP_PASS -dname "CN=FlowType, O=FlowType, C=VN" 2>&1 | Out-Null
    Remove-Item Env:\FT_TMP_PASS
    if (-not (Test-Path $Jks)) { Fail "keytool không tạo được keystore." }
    $jksPath = $Jks -replace "\\", "/"
    [IO.File]::WriteAllText($KeyProps, "storeFile=$jksPath`nstorePassword=$Pass`nkeyAlias=$Alias`nkeyPassword=$Pass`n")
    Ok "Đã tạo: $Jks"
    Warn "SAO LƯU thư mục $KeyDir (USB / trình quản lý mật khẩu). Mất khóa này thì phải xin Google đặt lại upload key."
}

# ---------------------------------------------------------------- 2. local signing
Step "2/4  Ký bản release trên máy này"
Copy-Item $KeyProps (Join-Path $Android "keystore.properties") -Force
Ok "android\keystore.properties (đã nằm trong .gitignore, không bị commit)"

# ---------------------------------------------------------------- 3. GitHub secrets
Step "3/4  GitHub secrets cho workflow tự động"
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Fail "Chưa có GitHub CLI (gh). Cài: winget install GitHub.cli rồi gh auth login" }
gh auth status 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "gh chưa đăng nhập. Chạy: gh auth login" }
Push-Location $Repo
function Set-Secret($name, $value) {
    $tmp = [IO.Path]::GetTempFileName()
    try {
        [IO.File]::WriteAllText($tmp, $value)   # no trailing newline
        cmd /c "gh secret set $name < `"$tmp`"" 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { Fail "Không đặt được secret $name" }
        Ok "secret $name"
    } finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
}
Set-Secret "FT_KEYSTORE_BASE64" ([Convert]::ToBase64String([IO.File]::ReadAllBytes($Jks)))
Set-Secret "FT_KEYSTORE_PASSWORD" $Pass
Set-Secret "FT_KEY_ALIAS" $Alias
Set-Secret "FT_KEY_PASSWORD" $Pass

# ---------------------------------------------------------------- 4. service account
Step "4/4  Service account của Google Play (file .json tải từ Google Cloud)"
if (-not $ServiceAccountJson) {
    Write-Host "    Kéo thả file .json vào đây rồi Enter (Enter trống = bỏ qua, chạy lại sau):"
    $ServiceAccountJson = (Read-Host "    File").Trim().Trim('"').Trim("'")
}
if ($ServiceAccountJson) {
    if (-not (Test-Path $ServiceAccountJson)) { Fail "Không thấy file: $ServiceAccountJson" }
    $sa = Get-Content $ServiceAccountJson -Raw | ConvertFrom-Json
    if ($sa.type -ne "service_account" -or -not $sa.client_email) { Fail "File này không phải khóa service account (thiếu type=service_account)." }
    Set-Secret "PLAY_SERVICE_ACCOUNT_JSON" (Get-Content $ServiceAccountJson -Raw)
    Ok "Email service account (mời email này trong Play Console → Users and permissions):"
    Write-Host "      $($sa.client_email)" -ForegroundColor White
    Warn "Nên xóa file .json khỏi thư mục Downloads sau khi xong (secret đã lưu trên GitHub)."
} else {
    Warn "Bỏ qua — chạy lại task này khi đã có file .json."
}
Pop-Location

Write-Host ""
Write-Host "Xong. Tiếp theo: task '📱 Android: Build AAB cho lần upload đầu tiên' (xem PUBLISH-TO-GOOGLE-PLAY-AUTOMATIC.md, bước 6)." -ForegroundColor Green
