# FlowType Android

Một ứng dụng, hai cách dùng — chạy song song với Gboard (Gboard không cho cài plugin):

| | Cách dùng | Thành phần |
|---|---|---|
| ② **Bàn phím giọng nói** | Đang gõ Gboard → chạm 🌐 → FlowType **nghe ngay** (không cần chạm micro) → nói → chạm ■ → chữ được chèn. Chạm ⌨ để về Gboard. | `FlowImeService` (InputMethodService) |
| ① **Bôi đen → ✨ FlowType** | Bôi đen chữ trong mọi ứng dụng → ⋮ → ✨ FlowType → AI viết lại → **Thay thế** | `ProcessTextActivity` (ACTION_PROCESS_TEXT) |

Bàn phím: ✨ AI bật/tắt biên tập · 🌐 dịch nhanh (Giữ → EN → VI → 中文 → 日本 → 한국; giữ chip = về Giữ) · ⌫ ↵ , . ? ! dấu cách. Đang biên tập mà chạm micro = chèn bản gốc ngay. Ô mật khẩu không tự bật micro.

## Kiến trúc (`app/src/main/java/app/flowtype/android/`)

- `LiveClient.kt` — Gemini Live qua WebSocket (OkHttp), cùng giao thức với bản Windows (`gemini-3.5-transcribe-live`, `inputAudioTranscription {}`, `audioStreamEnd`).
- `Dictation.kt` — mở micro **ngay lập tức** (AudioRecord 16 kHz), giữ âm thanh trong RAM trong lúc kết nối; chốt câu giống engine desktop (generationComplete / final + 700 ms yên lặng / hạn 3,5 s / watchdog 12 s). Hết lượt/sai key → tự thử key kế tiếp.
- `Polish.kt` — biên tập AI: prompt giống desktop (định dạng chữ thuần), chuỗi model + **hedge** (sau 3 s chưa xong thì chạy thêm model, tối đa 3 song song; model lỗi được thay ngay).
- `Prefs.kt` — cài đặt + API key mã hóa AES-GCM bằng Android Keystore.
- `MainActivity.kt` — 4 bước cài đặt có dấu ✓, giải thích nằm sau ⓘ (chạm).

## Build

Cần Android SDK (36) + JDK 17. `local.properties` trỏ tới SDK (không commit).

```
cd android
gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk (~1,5 MB)
gradlew installDebug         # cài lên máy/thiết bị đang cắm (adb)
```

Bản release (`assembleRelease`) đang ký bằng debug key — cần keystore riêng trước khi phát hành.

## Kiểm thử không cần micro (chỉ bản debug)

- `files/fake_mic.pcm` (PCM16 16 kHz mono) trong `/sdcard/Android/data/app.flowtype.android/` → bàn phím phát file này thay cho micro.
- `files/inject_keys.txt` → mở app sẽ nạp key rồi **xóa file ngay**.
Cả hai bị bỏ qua ở bản release (kiểm tra cờ debuggable).

Đã kiểm chứng trên máy ảo Android 16 (2026-12-15): Gboard 🌐 → FlowType tự nghe → Gemini Live chèn chữ; ✨ AI (~2 s thường, ~8 s khi model đầu bị treo); dịch sang tiếng Việt; lần nói thứ hai tự thêm dấu cách; ⌨ về Gboard; menu bôi đen ✨ FlowType → Thay thế. **Chưa** thử với micro thật trên điện thoại thật.
