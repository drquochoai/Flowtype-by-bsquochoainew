# FlowType by bsquochoainew

**Nói thay vì gõ — trên mọi ứng dụng Windows.**

Bạn đặt con trỏ vào bất kỳ ô nhập chữ nào (Word, Zalo, Messenger, Gmail, Excel, trình duyệt…), **giữ phím `Ctrl + Space` và nói**. Thả phím ra → chữ tự hiện vào ô đó. Không cần cài thêm gì, không cần biết lập trình.

---

## ⬇️ Tải về

👉 **[Bấm vào đây để tải bản mới nhất](../../releases/latest)**

Trong trang vừa mở, kéo xuống mục **Assets** và chọn **một** trong hai file:

| File | Nên chọn khi |
|---|---|
| **`FlowType-Setup-x.y.z.exe`** | ✅ **Khuyên dùng.** Bộ cài bình thường, có biểu tượng trong menu Start. |
| `FlowType-Portable-x.y.z.exe` | Không muốn cài: chỉ một file, bấm đúp là chạy (chép vào USB cũng được). |

Yêu cầu: Windows 10 hoặc 11 (64-bit), có micro và Internet.

---

## 🚀 Bắt đầu trong 3 bước

### Bước 1 — Mở app
Bấm đúp vào file vừa tải.

> **Nếu Windows hiện khung xanh "Windows protected your PC":** đây là cảnh báo bình thường với ứng dụng mới chưa mua chữ ký số. Bấm **More info** (Thông tin thêm) → **Run anyway** (Vẫn chạy).

### Bước 2 — Lấy "chìa khóa" miễn phí của Google (làm 1 lần)
FlowType dùng trí tuệ nhân tạo **Google Gemini** để nghe và chép lời. Bạn cần một mã gọi là *API key* (miễn phí):

1. Mở trang **<https://aistudio.google.com/apikey>** và đăng nhập bằng tài khoản Gmail.
2. Bấm **Create API key** (Tạo API key) → bấm biểu tượng sao chép để copy dãy ký tự bắt đầu bằng `AIza…`.
3. Quay lại FlowType → mục **⚙ Cài đặt** → ô **API key AI Studio** → dán vào → bấm thêm.

> Key được lưu mã hóa trên máy bạn và chỉ gửi tới Google. Đừng chia sẻ key cho người khác.

### Bước 3 — Nói thử
1. Mở Notepad (hoặc bất kỳ chỗ nào để gõ chữ) và bấm chuột vào đó.
2. **Giữ** `Ctrl + Space`, nói một câu, rồi **thả** phím.
3. Chữ sẽ xuất hiện sau khoảng 1 giây. Xong! 🎉

Lần đầu Windows có thể hỏi quyền dùng micro → chọn **Cho phép**.

---

## 💡 Cách hoạt động

```
 Bạn giữ phím và nói  →  FlowType ghi âm  →  Google Gemini đổi giọng nói thành chữ
        →  (tùy chọn) AI sửa câu cho gọn, đúng chính tả  →  chữ được dán vào ô bạn đang gõ
```

- Khi đang nghe, một **thanh nhỏ** hiện ở cuối màn hình. Bấm `Esc` để hủy.
- FlowType chạy ngầm ở **khay hệ thống** (góc phải dưới, cạnh đồng hồ). Đóng cửa sổ không tắt app; muốn thoát hẳn → chuột phải biểu tượng ở khay → Thoát.
- Hiểu tiếng Việt, tiếng Anh và nhiều thứ tiếng khác, kể cả nói lẫn lộn.

## ⌨️ Phím tắt mặc định

| Phím | Làm gì |
|---|---|
| **Giữ `Ctrl + Space`** | Nói → thả ra là chữ được dán vào |
| `Esc` | Hủy lần nói hiện tại |
| `Shift + Alt + Space` | Menu chọn nhanh kiểu kết quả (ví dụ: dịch sang tiếng Anh) |
| `Ctrl + Alt + E` | **Biên tập nhanh:** bôi đen một đoạn chữ bất kỳ → bấm phím này → AI viết lại cho mượt và thay vào chỗ cũ |

Đổi phím (ví dụ dùng một phím `Ctrl phải` cho tiện, hoặc kiểu "bấm để bật/bấm lần nữa để tắt") ở mục **⌨ Phím tắt**.

## 🧭 Các mục trong app

| Mục | Dùng để |
|---|---|
| 🎙 Đọc chính tả | Màn hình chính, nói thử ngay trong app |
| ⌨ Phím tắt | Đổi / thêm phím tắt |
| ✨ Biên tập AI | Bật để AI tự sửa câu, thêm dấu câu, định dạng, hoặc dịch sau khi bạn nói |
| 🎞 Âm thanh & Video | Chép lời từ file ghi âm / video (MP3, MP4…), xuất phụ đề |
| 🕘 Lịch sử | Xem lại và sao chép những gì đã nói |
| ⚙ Cài đặt | API key, micro, khởi động cùng Windows… |

## ❓ Gặp sự cố

| Hiện tượng | Cách xử lý |
|---|---|
| Nói xong không ra chữ | Kiểm tra đã dán API key ở **⚙ Cài đặt** chưa, và máy có Internet. |
| Báo lỗi micro | Windows → Settings → Privacy & security → Microphone → bật cho ứng dụng desktop. |
| Báo hết lượt / quá giới hạn | Key miễn phí có giới hạn mỗi phút/ngày. Đợi một lát, hoặc thêm nhiều key (app tự xoay vòng). |
| Không mở được app | Cần **Microsoft Edge WebView2** (Windows 10/11 thường có sẵn). Bản cài đặt sẽ tự tải nếu thiếu. |
| Phím tắt không ăn | Có thể app khác đang dùng `Ctrl + Space` (ví dụ bộ gõ). Đổi phím ở mục **⌨ Phím tắt**. |

**Gỡ cài đặt:** Windows → Settings → Apps → tìm "FlowType" → Uninstall. (Bản Portable: chỉ cần xóa file.)
Dữ liệu cài đặt nằm ở `%APPDATA%\app.flowtype.tauri` — xóa thư mục này nếu muốn xóa sạch.

## 🔒 Quyền riêng tư

- Âm thanh chỉ được gửi tới Google Gemini để chép lời, không gửi đi đâu khác.
- API key được mã hóa và lưu trên máy bạn.
- Lịch sử và nhật ký nằm trên máy bạn; nhật ký tự xóa sau 7 ngày.

---

## 👩‍💻 Dành cho nhà phát triển

Mã nguồn nằm trong [`app-tauri/`](app-tauri/README.md) (Tauri 2 + Rust + WebView2, giao diện TypeScript + Vite).

```bash
cd app-tauri
npm install
npm run dev      # chạy thử khi sửa code
npm run help     # xem tất cả lệnh
```

**Phát hành bản mới:** tăng `version` ở `app-tauri/package.json`, `app-tauri/src-tauri/tauri.conf.json`, `app-tauri/src-tauri/Cargo.toml` → commit → `git tag vX.Y.Z && git push origin vX.Y.Z`. GitHub Actions ([`.github/workflows/release.yml`](.github/workflows/release.yml)) tự build và đăng bộ cài + bản portable lên trang Releases.

Bản Electron cũ (v0.5.0) không còn trong `main`; xem nhánh [`electron`](../../tree/electron) hoặc tag `electron-v0.5.0-final`.

Tài liệu thiết kế ban đầu: [`MASTER_PLAN.md`](MASTER_PLAN.md), `backlog/`, `qa/`, `scripts/` (công cụ khảo sát REA).
