# FlowType — bản Tauri (Rust + WebView2)

Bản Electron cũ ở `../app` **vẫn còn nguyên** (nhánh git `main`, tag `electron-v0.5.0-final`).
Bản này dùng **chung giao diện** `../app/src`. Chỉ có hai phần khác:
- `src/bridge.ts`: cung cấp `window.flowtype` cho giao diện, gửi lệnh sang Rust thay vì Electron.
- `src-tauri/src/main.rs`: thay cho `../app/electron/main.cjs`.

## Chạy
```bash
npm install            # một lần
npm run dev            # chạy thử (Vite + Rust, tự tải lại khi sửa giao diện)
npx tauri build --no-bundle   # chỉ build exe: src-tauri/target/release/flowtype.exe
npx tauri build        # build exe + bộ cài NSIS
```
Cần Rust (rustup) và Visual Studio Build Tools 2022 (C++), đã cài ngày 22/11/2026.
Dữ liệu (config, keys.dat, log) nằm ở `%APPDATA%\app.flowtype.tauri`, tách riêng khỏi bản Electron. Lần đầu chạy, app tự nhập key từ `../app/.env` hoặc từ file `.env` đặt cạnh exe.

## Bản portable
`release/FlowType-Tauri-0.6.0-portable.exe` (~4 MB, một file, không cần cài) = bản sao của
`src-tauri/target/release/flowtype.exe`. Cần WebView2 Runtime (Windows 10/11 thường có sẵn).
Dữ liệu vẫn lưu ở `%APPDATA%pp.flowtype.tauri` (không nằm cạnh exe).

## Đo ngày 22/11/2026
| | Electron 0.5 | Tauri 0.6 |
|---|---|---|
| File chạy | 362 MB (thư mục), bộ cài 111 MB | **~4 MB** (một file exe, đã gồm giao diện) |
| Mở → Rust sẵn sàng / giao diện sẵn sàng | ~0,5–0,9 s (portable thêm ~8 s giải nén) | **~0,6 s / ~0,8 s** |
| RAM | ~150–250 MB | exe ~30 MB + WebView2 (dùng chung với hệ thống) |

## Cấu trúc phía Rust (`src-tauri/src`)
- `main.rs`: cấu hình, kho key, log, thanh nổi, dán, khay, lệnh IPC (cùng tên kênh với Electron).
- `hotkey.rs`: đọc phím tắt + hook bàn phím cấp thấp (WH_KEYBOARD_LL) — thay uiohook + globalShortcut.
- `win.rs`: Win32 (focus, Ctrl+V, vị trí thanh nổi theo pixel thật, clipboard mọi định dạng, tự chạy).
- `media.rs`: FFmpeg (tìm / tải bằng curl.exe + tar.exe), tách PCM 16 kHz, cắt đoạn Opus/FLAC.
- `ekeys.rs`: đọc kho key của bản Electron (safeStorage = AES-256-GCM, khóa trong "Local State").
- `../src/metrics.ts`: phần tính toán trang Hiệu năng (chép từ `app/electron/metrics.cjs`).

## Đã chuyển đủ (22/11/2026)
- Cấu hình (cùng quy tắc kiểm tra như `setConfig` của Electron), kho key DPAPI, log (xóa sau 7 ngày)
- Phím tắt: nhiều tổ hợp cùng lúc, phím đơn `Ctrl phải`/`Alt phải`…, ghi phím mới, bật/tắt/xóa,
  kiểu giữ để nói và bấm bật/tắt, nhấn phím khác cùng `Ctrl phải` → hủy (là phím tắt thường)
- Tổ hợp phím bị "nuốt" (app đang gõ không nhận), che phím Alt/Win để không mở menu/Start
- Esc, phím số 1…9 trả lời lựa chọn trên thanh nổi (không gõ vào ô đang dùng)
- Menu chọn nhanh chế độ đầu ra (mặc định `Shift+Alt+Space`) + nút chip trên thanh nổi
- **Biên tập nhanh clipboard** (chỉ bản Tauri, mặc định `Ctrl+Alt+E`, đổi/tắt ở trang Phím tắt): bôi đen → `Ctrl+C` → bấm phím → biên tập AI đoạn trong clipboard (theo cài đặt Biên tập AI, chạy cả khi Biên tập AI đang tắt) rồi dán đè; bản đã biên tập ở lại clipboard; `Esc` hủy; tối đa 20 000 ký tự
- Thanh nổi: 6 vị trí + tùy chỉnh, kéo thả để đặt chỗ, không lấy focus, xuyên chuột trừ vùng nút
- Dán: kiểm tra cửa sổ đích, ghi + xác minh clipboard, Ctrl+V, khôi phục clipboard cũ (mọi định dạng)
- Bảng hỏi khi Biên tập AI lỗi, lựa chọn dán / sao chép
- Khay: đầu ra, tự dán, khởi động cùng Windows, sao chép văn bản gần nhất, biểu tượng khi đang nghe
- Khởi động cùng Windows (HKCU\…\Run, chạy ẩn với `--hidden`)
- Chỉ một bản chạy cùng lúc (mở lần hai → hiện cửa sổ chính)
- Nhật ký hiệu năng + gợi ý + báo cáo
- Âm thanh & Video: FFmpeg, mở file, tách âm, đọc PCM nhị phân, cắt đoạn, lưu kết quả, kéo thả file
- Lần đầu chạy: tự nhập key từ bản Electron và từ `.env`

## Khác Electron
- Không có chế độ smoke test (`npm run smoke`) — kiểm tra bằng CDP + phím/chuột thật.
- Phím tắt luôn bắt bằng hook nên không còn trạng thái "bị app khác giữ".
