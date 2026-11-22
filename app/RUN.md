# FlowType — dành cho nhà phát triển

Hướng dẫn cho người dùng cuối nằm trong [README.md](README.md). File này dành cho người build từ mã nguồn hoặc phát hành bản mới.

## Yêu cầu
- Windows 10/11 x64, Node.js 20 trở lên, npm.
- `npm install`. Các module native `uiohook-napi` và `koffi` đã có sẵn bản dựng cho Electron, không cần cài Visual Studio.

## Chạy từ mã nguồn
```bash
cp .env.example .env      # điền VITE_GEMINI_API_KEY (không bắt buộc, có thể dán key trong app)
npm start                 # vite build rồi mở app (~4 s; kiểm tra kiểu: npm run typecheck)
```
Khi khởi động, app nhập key từ `.env` vào kho key đã mã hóa DPAPI, tại `%APPDATA%\FlowType\keys.dat`. Ứng dụng tìm `.env` ở thư mục dự án, thư mục hiện hành, và cạnh file `.exe`.

## Kiểm thử
| Lệnh | Việc làm |
|---|---|
| `npm run build` | Kiểm tra kiểu TypeScript và build giao diện vào `dist/` |
| `npm run smoke` | Mở app thật, tạo câu nói bằng Windows TTS rồi chạy qua toàn bộ quy trình: Gemini Live, biên tập, dịch (vi→zh/ar). In kết quả JSON rồi thoát. **Tốn hạn mức API.** |
| `npm run smoke -- --no-e2e` | Chỉ kiểm tra khởi động và kết nối, không gửi âm thanh |
| `FLOWTYPE_SMOKE_SHOTS=<thư mục> node scripts/smoke.mjs --no-e2e` | Như trên, kèm ảnh chụp mọi trang ở hai cỡ 960 và 560 px và các dropdown đang mở |
| `FLOWTYPE_SMOKE_MOUSE=1 node scripts/smoke.mjs --no-e2e` | Thử thanh nổi bằng **chuột thật** (SendInput): kéo vị trí, nút Xong, menu chọn nhanh, nút chế độ lúc đang nói. Con trỏ chuột sẽ tự di chuyển vài giây. Lưu ý: smoke dùng cấu hình thật trong `%APPDATA%\FlowType` và tự khôi phục sau khi chạy. |
| `FLOWTYPE_SMOKE_MEDIA=<file.mp4> node scripts/smoke.mjs --no-e2e` | Chạy thử trang Âm thanh & Video với một file thật |

## Đóng gói
```bash
npm run dist
```
Lệnh này tạo icon, build, rồi chạy electron-builder. Kết quả nằm trong `release/`:
- `FlowType-Setup-<version>.exe` (bộ cài NSIS)
- `FlowType-<version>-portable.exe`

**Tốc độ mở app:** bản portable giải nén toàn bộ app (~310 MB) vào `%TEMP%` **mỗi lần mở** rồi mới chạy (đo 22/11/2026: ~8 s trước khi FlowType bắt đầu chạy). Bản cài (`Setup`) mở trong ~0,5–1 s. Log ghi `Khởi động xong` với số ms từ lúc tiến trình FlowType bắt đầu; với bản portable, thời gian giải nén không nằm trong số này. `build.electronLanguages` chỉ giữ `vi` và `en-US` (bớt ~48 MB file ngôn ngữ của Chromium).

`.env` **không** được đóng gói vì `build.files` chỉ gồm `dist/`, `electron/` và `package.json`. Sau khi đóng gói, kiểm tra lại:
```bash
grep -rlE "AIza[0-9A-Za-z_-]{35}|AQ\.[A-Za-z0-9_.-]{30,}" dist electron release/win-unpacked/resources   # phải không in ra gì
```

## Danh sách kiểm tra trước khi phát hành
1. Tăng `version` trong `package.json` và ghi thay đổi vào `CHANGELOG.md`.
2. Chạy `npm run smoke` và kiểm tra kết quả có `"ok": true`.
3. Chạy `npm run dist`, rồi chạy lệnh grep ở trên để chắc chắn bản build không chứa key.
4. Thử bản `win-unpacked` hoặc bản portable trên một máy hay tài khoản Windows **chưa có** `%APPDATA%\FlowType`. App phải hướng dẫn dán key, không được báo lỗi.
5. (Khuyến nghị) Ký số file `.exe` để giảm cảnh báo SmartScreen.
6. Đăng `FlowType-Setup-*.exe` và `FlowType-*-portable.exe` lên trang Releases, dán phần tương ứng của CHANGELOG làm ghi chú phát hành. Không đăng `.blockmap`, `builder-debug.yml` hay thư mục `win-unpacked`.

## Cấu trúc
- `electron/`: tiến trình chính, gồm hook phím, dán, kho key DPAPI, cấu hình, log, metrics, FFmpeg.
- `src/engine/`: Gemini Live, biên tập AI, xoay vòng key (`keypool.ts`), xử lý file âm thanh (`media.ts`), phụ đề và dịch (`subtitles.ts`), ngôn ngữ (`langs.ts`).
- `src/app/`: giao diện chính, dùng Shoelace qua `ui.ts`. `src/overlay/` là thanh nổi.
- Dữ liệu người dùng nằm trong `%APPDATA%\FlowType\`: `config.json`, `keys.dat`, `logs/`, lịch sử và metrics.
