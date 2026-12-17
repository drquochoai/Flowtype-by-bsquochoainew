# FlowType Android — PHÁT HÀNH 1 CLICK lên Google Play.
#  tăng phiên bản (0.2.0 → 0.2.1) → ghi chú phiên bản → commit → tag android-v0.2.1 → push
#  → GitHub Actions (android-play.yml) build, ký, upload lên Google Play (track alpha = Closed testing) → theo dõi tới khi xong.
param([ValidateSet("patch", "minor", "major", "none")][string]$Bump = "patch")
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

Set-Location $Repo
$Gradle = Join-Path $Android "app\build.gradle.kts"

Step "Kiểm tra"
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Fail "Chưa có GitHub CLI (gh)." }
$dirty = git status --porcelain
if ($dirty) { Write-Host ($dirty -join "`n"); Fail "Còn thay đổi chưa commit — commit (hoặc stash) trước rồi chạy lại." }
$secrets = (gh secret list 2>$null) -join "`n"
foreach ($s in "FT_KEYSTORE_BASE64", "FT_KEYSTORE_PASSWORD", "PLAY_SERVICE_ACCOUNT_JSON") {
    if ($secrets -notmatch "(?m)^$s\s") { Fail "Thiếu GitHub secret $s — chạy task '📱 Android: Thiết lập Google Play (1 lần)'." }
}
$branch = (git rev-parse --abbrev-ref HEAD).Trim()
git fetch -q origin $branch
if ((git rev-list --count "HEAD..origin/$branch") -ne "0") { Fail "Nhánh $branch trên GitHub có commit mới hơn — git pull trước." }
Ok "nhánh $branch, cây sạch, đủ secrets"

$text = [IO.File]::ReadAllText($Gradle)
if ($text -notmatch 'val ftVersionName = "(\d+)\.(\d+)\.(\d+)"') { Fail "Không đọc được ftVersionName trong build.gradle.kts" }
$a = [int]$Matches[1]; $b = [int]$Matches[2]; $c = [int]$Matches[3]
$old = "$a.$b.$c"
switch ($Bump) { "major" { $a++; $b = 0; $c = 0 } "minor" { $b++; $c = 0 } "patch" { $c++ } }
$new = "$a.$b.$c"
$tag = "android-v$new"
if (git tag -l $tag) { Fail "Tag $tag đã tồn tại — chọn phiên bản khác." }

$notesFile = Join-Path $Android "distribution\whatsnew\whatsnew-vi-VN"
$cur = if (Test-Path $notesFile) { (Get-Content $notesFile -Raw -Encoding UTF8).Trim() } else { "" }
Write-Host ""
Write-Host "Phiên bản:  $old  →  $new   (versionCode $($a*10000+$b*100+$c), tag $tag, nhánh $branch)" -ForegroundColor White
Write-Host "Ghi chú hiện tại: $cur"
$notes = Read-Host "Ghi chú phiên bản mới (tiếng Việt, ≤500 ký tự; Enter = giữ nguyên)"
$notesEn = ""
if ($notes) { $notesEn = Read-Host "Bản tiếng Anh (Enter = dùng chung bản tiếng Việt)" }
Read-Host "Nhấn Enter để PHÁT HÀNH lên Google Play (Ctrl+C để hủy)" | Out-Null

Step "Commit + tag + push"
if ($Bump -ne "none") {
    $text = $text -replace 'val ftVersionName = "[\d.]+"', "val ftVersionName = `"$new`""
    [IO.File]::WriteAllText($Gradle, $text, (New-Object Text.UTF8Encoding $false))
}
if ($notes) {
    [IO.File]::WriteAllText($notesFile, $notes + "`n", (New-Object Text.UTF8Encoding $false))
    $en = if ($notesEn) { $notesEn } else { $notes }
    [IO.File]::WriteAllText((Join-Path $Android "distribution\whatsnew\whatsnew-en-US"), $en + "`n", (New-Object Text.UTF8Encoding $false))
}
git add -- $Gradle (Join-Path $Android "distribution\whatsnew")
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -q -m "Android v$new"; if ($LASTEXITCODE -ne 0) { Fail "commit lỗi" } }
git tag -a $tag -m "FlowType Android $new"
git push -q origin $branch
if ($LASTEXITCODE -ne 0) { Fail "push nhánh lỗi" }
git push -q origin $tag
if ($LASTEXITCODE -ne 0) { Fail "push tag lỗi" }
Ok "Đã đẩy $tag"

Step "GitHub Actions đang build + upload (khoảng 8–12 phút)…"
$run = $null
for ($i = 0; $i -lt 20 -and -not $run; $i++) {
    Start-Sleep -Seconds 3
    $run = gh run list --workflow android-play.yml --event push --limit 5 --json databaseId,headBranch -q ".[] | select(.headBranch == `"$tag`") | .databaseId" 2>$null | Select-Object -First 1
}
if (-not $run) { Warn "Chưa thấy lượt chạy — xem tab Actions trên GitHub."; exit 0 }
gh run watch $run --exit-status --interval 15
if ($LASTEXITCODE -ne 0) { Fail "Workflow lỗi — xem: gh run view $run --log-failed" }
Write-Host ""
Write-Host "✓ FlowType Android $new đã lên Google Play (track trong PLAY_TRACK, mặc định Closed testing)." -ForegroundColor Green
Write-Host "  Play Console → Test and release để xem; Google có thể mất vài giờ để duyệt." -ForegroundColor Green
