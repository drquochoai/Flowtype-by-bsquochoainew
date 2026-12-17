# Đưa FlowType Android lên Google Play — tự động, 1 click

Làm **một lần** các bước 1–8. Từ đó trở đi, mỗi lần phát hành chỉ cần **1 click trong Zed** (bước 9).

```
Zed: "📱 Android: Phát hành lên Google Play (1 click)"
   └─ tăng phiên bản 0.2.0 → 0.2.1, hỏi ghi chú phiên bản, commit, tag android-v0.2.1, push
        └─ GitHub Actions (.github/workflows/android-play.yml, máy Linux của GitHub)
             ├─ build AAB + APK, ký bằng upload key (lấy từ GitHub secrets)
             ├─ upload AAB lên Google Play → track Closed testing (đổi được, xem bước 10)
             └─ đăng APK lên GitHub Releases (bản cài tay)
```

> **Tài khoản cá nhân (tạo sau 13/11/2023)**: Google bắt buộc **chạy thử kín (Closed testing) với ≥ 12 người, liên tục ≥ 14 ngày**
> rồi mới được *xin* phát hành công khai (Production). Thử mở (Open testing) không được tính.
> → Làm bước 1–8 càng sớm càng tốt để bắt đầu đếm 14 ngày.
> Nguồn: [Play Console Help — yêu cầu thử nghiệm cho tài khoản cá nhân](https://support.google.com/googleplay/android-developer/answer/14151465)

---

## Mục lục

| Bước | Việc | Ai làm | Thời gian |
|---|---|---|---|
| 0 | Chuẩn bị trên máy Windows | anh/chị | 5 phút |
| 1 | Tạo app trong Play Console | anh/chị | 5 phút |
| 2 | Khai báo *App content* (quyền riêng tư, Data safety…) | anh/chị | 30 phút |
| 3 | Trang cửa hàng (mô tả, ảnh) | anh/chị | 30 phút |
| 4 | Tạo *service account* (Google Cloud) để GitHub upload thay mình | anh/chị | 10 phút |
| 5 | Mời service account vào Play Console | anh/chị | 3 phút |
| 6 | Task Zed **Thiết lập Google Play (chạy 1 lần)**: tạo upload key + GitHub secrets | 1 click | 1 phút |
| 7 | Task Zed **Build AAB…** rồi upload **tay** bản đầu tiên vào Closed testing | anh/chị | 15 phút |
| 8 | Mời 12 người thử, chờ 14 ngày, xin Production | anh/chị | 14+ ngày |
| 9 | **Từ đây: 1 click** mỗi lần phát hành | 1 click | ~10 phút (máy chạy) |
| 10 | Sau khi được duyệt Production: chuyển track | 1 lệnh | 1 phút |
| — | [Xử lý lỗi](#xử-lý-lỗi-thường-gặp) · [Bảo mật](#bảo-mật--sao-lưu) | | |

**Thông tin cố định của app**

| | |
|---|---|
| Tên gói (package name) | `app.flowtype.android` — **không đổi được** sau lần upload đầu |
| Phiên bản | sửa ở **một chỗ**: `ftVersionName` trong `android/app/build.gradle.kts`; `versionCode` tự tính (0.2.1 → 201) |
| Target API | 37 (Google yêu cầu ≥ 36 cho app mới từ 31/8/2026 — [nguồn](https://support.google.com/googleplay/android-developer/answer/11926878)) |
| Chính sách quyền riêng tư | `PRIVACY.md` — URL: https://github.com/drquochoai/Flowtype-by-bsquochoainew/blob/main/PRIVACY.md |

---

## Bước 0 — Chuẩn bị trên máy Windows

Đã có sẵn trên máy này (chỉ kiểm tra):

- **JDK 17** (`C:\Program Files\Microsoft\jdk-17…`) và Android SDK — dùng để build.
- **GitHub CLI** đã đăng nhập: mở terminal, chạy `gh auth status` → phải thấy `Logged in to github.com`.
  Nếu chưa: `winget install GitHub.cli` rồi `gh auth login`.
- **Zed**: mở thư mục repo. Chạy task bằng `Alt+Shift+T` (hoặc `Ctrl+Shift+P` → *task: spawn*) → chọn task có biểu tượng 📱.
  Danh sách task nằm ở `.zed/tasks.json`.

---

## Bước 1 — Tạo app trong Play Console

1. Vào https://play.google.com/console → **Home** → **Create app**.
2. Điền:
   - **App name**: `FlowType – Bàn phím nói & gõ tiếng Việt` (≤ 30 ký tự; có thể đổi sau).
   - **Default language**: *Vietnamese – vi*.
   - **App or game**: *App*. **Free or paid**: *Free* (app Free không đổi sang Paid được).
   - Tích 2 ô cam kết (Developer Program Policies, US export laws) → **Create app**.

---

## Bước 2 — App content (bắt buộc trước khi gửi duyệt)

Play Console → menu trái **Policy and programs → App content** (hoặc Dashboard → *Set up your app*). Làm lần lượt:

| Mục | Trả lời |
|---|---|
| **Privacy policy** | dán URL `https://github.com/drquochoai/Flowtype-by-bsquochoainew/blob/main/PRIVACY.md` (file này phải đã push lên GitHub) |
| **Ads** | *No, my app does not contain ads* |
| **App access** | *All or some functionality is restricted* → **Add instructions**: “Voice typing and AI editing need a Gemini API key. Open FlowType → paste this key → Save: `<KEY THỬ NGHIỆM>`. Then pick FlowType as the keyboard and tap 🎤.” Dùng **một key riêng** chỉ để người duyệt thử (tạo ở aistudio.google.com/apikey, có thể xóa sau khi được duyệt). |
| **Content rating** | điền bảng hỏi: Category *Utility, Productivity, Communication or Other*; trả lời *No* cho bạo lực/tình dục/cờ bạc…; *Users can interact*: No; *Shares location*: No → nhận rating *3+ / Everyone* |
| **Target audience** | chọn **18 and over** (tránh các ràng buộc chính sách trẻ em) |
| **News apps** | *No* |
| **Data safety** | xem bảng dưới |
| **Government apps / Financial features / Health** | *No* / *None* |

**Data safety** (khai đúng như `PRIVACY.md`):

- *Does your app collect or share any of the required user data types?* → **Yes**
- *Is all data encrypted in transit?* → **Yes**
- *Do you provide a way for users to request that their data is deleted?* → **Yes** (xóa dữ liệu app / gỡ app; dữ liệu không lưu trên máy chủ nào của nhà phát triển)
- Kiểu dữ liệu:
  - **Audio → Voice or sound recordings**: *Collected* ✓ · *Shared* ✗ · *Processed ephemerally* ✓ · *Optional* (người dùng chủ động chạm 🎤) · Mục đích: **App functionality**
  - **App activity → Other user-generated content** (đoạn chữ gửi đi biên tập AI): *Collected* ✓ · *Shared* ✗ · *Processed ephemerally* ✓ · *Optional* · **App functionality**
- Những gì gõ bằng phím **không** rời khỏi máy → không khai.

> Lý do khai *Collected* chứ không *Shared*: dữ liệu được gửi tới Google Gemini để thực hiện chức năng người dùng yêu cầu (bên xử lý dịch vụ), không chuyển cho bên thứ ba vì mục đích khác. Anh/chị là người chịu trách nhiệm cuối cùng về nội dung khai báo — nếu đổi cách app xử lý dữ liệu, sửa cả `PRIVACY.md` lẫn mục này.

---

## Bước 3 — Trang cửa hàng (Store listing)

Play Console → **Grow users → Store presence → Main store listing**.

- **Short description** (≤ 80 ký tự):
  `Bàn phím gõ Telex/VNI + nói thay gõ bằng AI Gemini, tự sửa câu, dịch nhanh.`
- **Full description** (≤ 4000 ký tự), gợi ý:

  ```
  FlowType là bàn phím Android đầy đủ — gõ phím, gợi ý từ, emoji, clipboard — cộng thêm nói thay gõ và biên tập bằng AI.

  🇻🇳 Gõ tiếng Việt Telex và VNI chuẩn (đặt dấu đúng quy tắc, gõ lại để bỏ dấu), từ điển tiếng Việt và tiếng Anh có sẵn.
  🎤 Nói thay gõ: chạm 🎤, lời nói hiện ngay trong ô chat, bàn phím vẫn giữ nguyên. Nút ✕ Hủy bất cứ lúc nào.
  ✨ Biên tập AI: bỏ “ừ, à”, sửa dấu câu, viết lại trang trọng, gạch đầu dòng… hoặc nói tiếng Việt mà chèn ra tiếng Anh.
  ✨ Bôi đen chữ ở bất kỳ ứng dụng nào → ✨ FlowType → AI viết lại.

  🔒 Riêng tư: những gì bạn gõ không bao giờ rời khỏi máy. Âm thanh/chữ chỉ gửi tới Google Gemini khi bạn chạm 🎤 hoặc ✨, bằng API key của chính bạn (miễn phí tại aistudio.google.com). Không quảng cáo, không theo dõi.

  Mã nguồn mở (GPL-3.0), phần bàn phím dựa trên HeliBoard.
  ```
- **App icon**: PNG **512×512**, ≤ 1 MB.
- **Feature graphic**: PNG/JPG **1024×500**.
- **Phone screenshots**: ít nhất **2** ảnh (khuyên 4–8), tỉ lệ 9:16, cạnh ngắn ≥ 320 px — chụp bàn phím Telex, thanh nói, bảng ✨ AI, màn hình cài đặt.
- **Category**: *Productivity* (hoặc *Tools*). **Contact email**: email nhà phát triển của anh/chị.

> Không dùng tên, logo hay ảnh của Gboard / Google trong trang cửa hàng (vi phạm chính sách mạo danh).

---

## Bước 4 — Service account (để GitHub Actions upload thay anh/chị)

1. Vào https://console.cloud.google.com → thanh trên cùng chọn project → **New project** → tên `flowtype-play` → **Create** (chọn project vừa tạo).
2. **APIs & Services → Library** → tìm **Google Play Android Developer API** → **Enable**.
3. **IAM & Admin → Service Accounts → + Create service account**
   - Name: `play-uploader` → **Create and continue** → *không chọn role nào* → **Done**.
4. Bấm vào service account vừa tạo → tab **Keys → Add key → Create new key → JSON → Create**.
   File `flowtype-play-xxxx.json` được tải về (thường ở *Downloads*). **Đây là mật khẩu** — không gửi ai, không commit.
5. Ghi lại email của nó (dạng `play-uploader@flowtype-play.iam.gserviceaccount.com`) — task ở bước 6 cũng in ra email này.

> Nếu tổ chức Google Cloud chặn tạo key (*“Service account key creation is disabled”*): đó là chính sách `iam.disableServiceAccountKeyCreation` — với tài khoản cá nhân thường không gặp.

## Bước 5 — Mời service account vào Play Console

1. Play Console (cấp **tài khoản**, không phải trong app) → **Users and permissions → Invite new users**.
2. **Email address**: email service account ở bước 4.
3. Tab **App permissions → Add app** → chọn **FlowType** → tích:
   - *View app information and download bulk reports (read-only)*
   - *Release apps to testing tracks*
   - *Manage testing tracks and edit tester lists*
   - (Sau khi có Production, bước 10) *Release to production, exclude devices, and use Play App Signing*
4. **Apply → Invite user**. Service account được nhận ngay (không cần bấm chấp nhận), nhưng **quyền có thể mất vài giờ (đôi khi tới 24–36 giờ) mới có hiệu lực**.

---

## Bước 6 — Task Zed: “📱 Android: Thiết lập Google Play (chạy 1 lần)”

Chạy task, khi được hỏi thì **kéo thả file JSON** ở bước 4 vào terminal rồi Enter. Script `android/scripts/play-setup.ps1` sẽ:

1. Tạo **upload key** `%USERPROFILE%\.flowtype\flowtype-upload.jks` (RSA 4096, hạn ~27 năm, mật khẩu ngẫu nhiên). Chạy lại thì **dùng lại** key cũ, không tạo mới.
2. Ghi `android/keystore.properties` (đã nằm trong `.gitignore`) để build bản release trên máy.
3. Đặt **GitHub secrets** cho repo: `FT_KEYSTORE_BASE64`, `FT_KEYSTORE_PASSWORD`, `FT_KEY_ALIAS`, `FT_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON`.
   Giá trị đi qua file tạm rồi bị xóa — **không bao giờ in ra màn hình**.
4. In email service account để anh/chị đối chiếu với bước 5.

Kiểm tra: `gh secret list` phải thấy 5 secret trên.

> ⚠️ **Sao lưu ngay** thư mục `%USERPROFILE%\.flowtype\` (USB hoặc trình quản lý mật khẩu). Mất upload key thì vẫn cứu được (Play Console → *App integrity* → *Request upload key reset*), nhưng mất vài ngày.
> Sau khi xong có thể xóa file JSON trong *Downloads* — bản trên GitHub secrets là đủ.

---

## Bước 7 — Upload TAY bản đầu tiên (Closed testing)

Google API **không tạo được bản đầu tiên** cho app mới, nên lần đầu phải upload bằng tay:

1. Chạy task **“📱 Android: Build AAB cho lần upload đầu tiên”** (~5 phút lần đầu). Xong, Explorer mở sẵn `android\app\build\outputs\bundle\release\app-release.aab`.
2. Play Console → app FlowType → **Test and release → Testing → Closed testing**.
   Track mặc định tên **Closed testing – Alpha** (trong API gọi là `alpha` — workflow dùng đúng track này).
   Bấm **Manage track** (hoặc *Create track* nếu chưa có).
3. Tab **Countries / regions** → **Add countries** → chọn *Vietnam* (và nước khác nếu muốn).
4. Tab **Testers** → **Create email list** → tên `FlowType testers` → thêm ≥ 12 địa chỉ Gmail (một dòng một email, hoặc dùng Google Group) → **Save**.
   Điền **Feedback URL or email**. Ghi lại **link tham gia** (*Join on the web*) để gửi cho người thử.
5. **Create new release**:
   - Mục **App integrity / Play App Signing**: giữ mặc định *Google-generated key* → Google giữ khóa ký thật, upload key của mình chỉ để chứng minh danh tính.
   - **Upload** file `app-release.aab`.
   - **Release name**: `0.2.0`. **Release notes**: dán nội dung `android/distribution/whatsnew/whatsnew-vi-VN` trong thẻ `<vi-VN>…</vi-VN>`.
   - **Next → Save → Send for review** (hoặc *Start rollout to Closed testing*).
6. Dashboard sẽ báo những mục còn thiếu (bước 2, 3) — điền cho đủ rồi gửi duyệt. Lần đầu Google duyệt mất từ vài giờ đến vài ngày.

---

## Bước 8 — 12 người thử × 14 ngày → xin Production

1. Gửi **link tham gia** cho người thử. Mỗi người: mở link → *Become a tester* → cài FlowType từ Play.
2. Phải có **≥ 12 người đang tham gia (opted-in) liên tục 14 ngày**; người rời đi giữa chừng không được tính. Ngày nộp đơn vẫn phải còn ≥ 12 người.
3. Nhắc mọi người **dùng thật** (gõ Telex, thử 🎤) và gửi góp ý — Google xem cả mức độ tương tác.
4. Trong 14 ngày vẫn phát hành bản sửa lỗi bình thường bằng **1 click** (bước 9) — các bản này tự tới người thử.
5. Đủ 14 ngày: Dashboard → **Apply for production** → trả lời bảng hỏi (đã thử với ai, thu góp ý thế nào, đã sửa gì…). Google trả lời trong khoảng 7 ngày.

---

## Bước 9 — Phát hành 1 click (từ bản thứ 2 trở đi)

1. Commit hết thay đổi code như bình thường (task sẽ từ chối nếu còn thay đổi chưa commit).
2. Zed → `Alt+Shift+T` → **“📱 Android: Phát hành lên Google Play (1 click)”**.
3. Terminal hỏi:
   - **Ghi chú phiên bản** tiếng Việt (Enter = giữ ghi chú cũ), rồi bản tiếng Anh (Enter = dùng chung).
   - **Nhấn Enter để phát hành** (Ctrl+C để hủy).
4. Script tự: tăng `0.2.0 → 0.2.1` (`versionCode` 201) → commit `Android v0.2.1` → tag `android-v0.2.1` → push → **theo dõi GitHub Actions tới khi xong** (~8–12 phút).
5. Xong: bản mới có trên Play cho người thử (track `alpha`), APK có ở GitHub Releases (*pre-release*).

Biến thể:
- **“…tăng phiên bản phụ (0.x.0)”**: `0.2.1 → 0.3.0` cho bản có tính năng lớn.
- Chạy tay trên web: GitHub → **Actions → Android → Google Play → Run workflow** → chọn track, hoặc bỏ chọn *Upload* để chỉ build (file ở mục *Artifacts*).
- **“📱 Android: Xem lượt phát hành gần nhất”**: xem trạng thái các lần chạy.

> APK trên GitHub Releases ký bằng **upload key**, còn bản từ Play ký bằng **khóa của Google** → hai bản không cài đè lên nhau được; muốn đổi nguồn cài thì gỡ bản cũ trước.

---

## Bước 10 — Sau khi được duyệt Production

1. Bước 5: cấp thêm quyền *Release to production…* cho service account.
2. Đổi track mặc định của workflow (chạy 1 lần trong terminal ở thư mục repo):
   ```
   gh variable set PLAY_TRACK --body production
   ```
   Muốn quay lại phát hành cho người thử trước: `gh variable set PLAY_TRACK --body alpha`.
3. Gợi ý quy trình an toàn: giữ `PLAY_TRACK=alpha`, thử vài ngày, rồi trong Play Console bấm **Promote release → Production** cho bản đã ổn.

---

## Xử lý lỗi thường gặp

| Thông báo (trong log GitHub Actions / terminal) | Cách sửa |
|---|---|
| `Only releases with status draft may be created on draft app` | App chưa từng được duyệt. Chạy `gh variable set PLAY_STATUS --body draft`, phát hành lại, rồi vào Play Console bấm gửi duyệt bản nháp. Khi app đã được duyệt: `gh variable delete PLAY_STATUS`. |
| `The caller does not have permission` / `403` | Service account chưa được mời vào app (bước 5), thiếu quyền, hoặc quyền chưa có hiệu lực — chờ vài giờ rồi chạy lại workflow (Actions → *Re-run jobs*). |
| `Package not found: app.flowtype.android` | Chưa upload tay bản đầu tiên (bước 7). |
| `Version code 201 has already been used` | Đã có bản cùng số. Chạy lại task 1 click (nó tự tăng phiên bản). |
| `Tag android-v… không khớp ftVersionName …` | Tag tạo tay khác số trong `build.gradle.kts` — dùng task 1 click thay vì tạo tag tay. |
| `Thiếu secret …` | Chạy lại task **Thiết lập Google Play (chạy 1 lần)**. |
| `Còn thay đổi chưa commit` | Commit hoặc `git stash` rồi chạy lại. |
| `Nhánh … trên GitHub có commit mới hơn` | `git pull` rồi chạy lại. |
| Build lỗi `ndk` / `APP_BUILD_SCRIPT points to an unknown file` (trên máy) | Đường dẫn repo có dấu cách — các script đã tự build qua ổ `W:` (`subst`). Đừng chạy `gradlew` trực tiếp trong thư mục gốc. |
| Upload xong nhưng người thử không thấy bản mới | Play cần vài phút–vài giờ để xử lý / duyệt; kiểm tra *Publishing overview*. |

Xem log lỗi nhanh: `gh run view --log-failed` (lượt chạy gần nhất).

---

## Bảo mật & sao lưu

| Thứ | Nằm ở đâu | Có commit không |
|---|---|---|
| Upload key `flowtype-upload.jks` + mật khẩu | `%USERPROFILE%\.flowtype\` (sao lưu!) và GitHub secrets | ❌ không bao giờ (`*.jks`, `keystore.properties` đã trong `.gitignore`) |
| `android/keystore.properties` | chỉ trên máy | ❌ |
| File JSON service account | GitHub secret `PLAY_SERVICE_ACCOUNT_JSON` (xóa bản trong Downloads) | ❌ (`play-service-account*.json` trong `.gitignore`) |
| Khóa ký thật của app | Google giữ (Play App Signing) | — |

- Repo **public**: secrets của GitHub Actions không hiện trong log và không lộ cho người fork (workflow không chạy cho pull request).
- Nghi lộ JSON service account: Google Cloud → service account → *Keys* → xóa key → tạo key mới → chạy lại bước 6.
- Nghi lộ upload key: Play Console → *Test and release → App integrity* → *Request upload key reset*.

---

## Các file liên quan

| File | Vai trò |
|---|---|
| `.zed/tasks.json` | các task 📱 1 click |
| `android/scripts/play-setup.ps1` | bước 6 |
| `android/scripts/play-build-aab.ps1` | bước 7 |
| `android/scripts/play-release.ps1` | bước 9 |
| `.github/workflows/android-play.yml` | build + ký + upload trên GitHub Actions |
| `android/app/build.gradle.kts` | `ftVersionName`, cấu hình ký `upload` |
| `android/distribution/whatsnew/whatsnew-vi-VN`, `whatsnew-en-US` | ghi chú phiên bản (≤ 500 ký tự) gửi lên Play |
| `PRIVACY.md` | chính sách quyền riêng tư (URL dán vào Play Console) |

Tham khảo: [Play Console Help — Closed testing cho tài khoản cá nhân](https://support.google.com/googleplay/android-developer/answer/14151465) ·
[Yêu cầu target API](https://support.google.com/googleplay/android-developer/answer/11926878) ·
[Google Play Developer API — Getting started](https://developers.google.com/android-publisher/getting_started) ·
[Action upload-google-play](https://github.com/r0adkll/upload-google-play)
