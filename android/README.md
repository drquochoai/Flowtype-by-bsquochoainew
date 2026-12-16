# FlowType Android

Bàn phím Android **đầy đủ**, dùng thay hẳn cho Gboard: gõ phím, gợi ý từ, emoji, clipboard… cộng thêm **nói thay gõ** (Gemini Live) và **biên tập AI**.

Phần gõ phím dựa trên **[HeliBoard](https://github.com/Helium314/HeliBoard) 4.2** (mã nguồn mở, GPL-3.0, commit `0c60dff`). Vì vậy thư mục `android/` theo giấy phép **GPL-3.0** (xem `LICENSE`). README gốc của HeliBoard: `README-HeliBoard.md`.

| | Cách dùng |
|---|---|
| 🎤 **Nói thay gõ** | Chạm 🎤 ở góc phải thanh gợi ý → **nghe ngay** → nói → chạm ■ → chữ được chèn. Chip ✨ AI (biên tập), 🌐 (dịch nhanh), ⌨ về bàn phím. |
| ✨ **Bôi đen → ✨ FlowType** | Bôi đen chữ trong mọi ứng dụng → ⋮ → ✨ FlowType → AI viết lại → **Thay thế**. |

## Mã FlowType nằm ở đâu

- `app/src/main/java/app/flowtype/`: toàn bộ phần FlowType.
  - `FlowVoice.kt`: bảng nghe, phủ lên vùng phím (cùng kích thước nên bàn phím không bị nhảy). Chữ được chèn qua `LatinIME.onTextInput`, tức đúng đường của HeliBoard, nên gợi ý từ và con trỏ không bị lệch.
  - `Dictation.kt`, `LiveClient.kt`: micro và Gemini Live, dùng chung giao thức với bản Windows.
  - `Polish.kt`: biên tập AI, dùng chuỗi model kèm hedge.
  - `Prefs.kt`: API key được mã hóa bằng Android Keystore.
  - `MainActivity.kt`: màn hình cài đặt 4 bước, cũng là biểu tượng trên màn hình chính.
  - `ProcessTextActivity.kt`: mục ✨ FlowType trong menu khi bôi đen chữ.
- Các chỗ sửa trong mã HeliBoard đều có chú thích `FlowType:`. Tìm bằng `grep -rn "FlowType" app/src/main/java/helium314`.
  - `LatinIME.java`: phím 🎤 mở FlowVoice thay vì chuyển sang bàn phím giọng nói khác; có thêm hàm `flowCommitTypedWord()`.
  - `InputAttributes.java`, `KeyboardSwitcher.java`, `PopupKeysKeyboardView.java`: phím 🎤 luôn dùng được.
  - `SystemBroadcastReceiver.java`: bỏ đoạn tự tắt tiến trình, vì đoạn đó làm đóng luôn màn hình cài đặt FlowType.
  - `KeyboardWrapperView.kt`: đặt bảng nghe đúng chỗ ở chế độ gõ một tay.
  - `ToolbarUtils.kt`, `Defaults.kt`: mặc định ghim 🎤 và hiện viền phím, để trông giống Gboard.
  - `MainSettingsScreen.kt`: thêm mục "FlowType: giọng nói & AI".
- Tài nguyên của FlowType đều có tiền tố `ft_`, ví dụ `res/layout/ft_main.xml`, `res/values/ft_*.xml`, `res/drawable/ft_*`.
- `applicationId` = `app.flowtype.android`. Package Java vẫn giữ `helium314.keyboard.*`, vì thư viện C++ (JNI) gọi theo tên lớp.

## Build

Cần Android SDK (platform 37), NDK 29 và JDK 17. File `local.properties` trỏ tới SDK và không được commit.

⚠️ **ndk-build không chạy được khi đường dẫn có dấu cách** (repo này nằm trong `Flowtype by bsquochoainew`). Dùng script sau: script map repo sang ổ ảo `W:` rồi build ở đó.

```
powershell -ExecutionPolicy Bypass -File android\build-debug.ps1           # build bản debugNoMinify
powershell -ExecutionPolicy Bypass -File android\build-debug.ps1 -Install  # build + cài qua adb
```

File APK được tạo tại `app/build/outputs/apk/debugNoMinify/FlowType_<version>-debugNoMinify.apk`, nặng khoảng 37 MB vì chứa từ điển và thư viện cho 4 loại CPU.

Bản release (`assembleRelease`) tạm thời được ký bằng debug key. Cần một keystore riêng trước khi phát hành.

## Kiểm thử không cần micro (chỉ bản debug)

Đặt các file sau vào `/sdcard/Android/data/<applicationId>/files/`:

- `fake_mic.pcm` (PCM16, 16 kHz, mono): bảng nghe sẽ phát file này thay cho micro.
- `inject_keys.txt`: lần mở app kế tiếp sẽ nạp key rồi **xóa file ngay**.

Trên máy ảo có bàn phím cứng, cần chạy `adb shell settings put secure show_ime_with_hard_keyboard 1`, vì HeliBoard ẩn bàn phím ảo khi có bàn phím cứng.
