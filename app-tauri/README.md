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

## Đo ngày 22/11/2026
| | Electron 0.5 | Tauri (bản thử) |
|---|---|---|
| File chạy | 362 MB (thư mục), bộ cài 111 MB | **3,8 MB** (một file exe, đã gồm giao diện) |
| Mở → giao diện sẵn sàng | ~0,5–0,9 s (portable thêm ~8 s giải nén) | **~0,8 s** |
| RAM | ~150–250 MB | exe 30 MB + WebView2 (dùng chung với hệ thống) |
| Biên tập AI (thử trong app) | 1–3 s | 0,9 s |
| Cửa sổ chính ẩn: hẹn giờ / âm thanh | bình thường | bình thường (30/30 nhịp, đồng hồ âm thanh đúng) |

## Đã chuyển sang Rust
- Cấu hình
- Kho key mã hóa DPAPI
- Log
- Phím tắt toàn cục: kiểu bấm bật/tắt và kiểu giữ để nói (nhận biết lúc buông phím)
- Esc để hủy hoặc dùng bản gốc
- Thanh nổi không lấy focus
- Dán vào ô đang gõ (clipboard có định dạng + Ctrl+V, khôi phục clipboard cũ)
- Bảng hỏi khi Biên tập AI lỗi
- Lựa chọn dán / sao chép trên thanh nổi
- Khay hệ thống

## Chưa chuyển
- Ghi tổ hợp phím mới và phím đơn kiểu `Ctrl phải`
- Menu chọn nhanh bằng phím
- Kéo thả thanh nổi
- Nhật ký hiệu năng
- Trang Âm thanh & Video (FFmpeg)
- Tự chạy cùng Windows
- Kéo thả file
