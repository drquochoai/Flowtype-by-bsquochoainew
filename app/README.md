# FlowType by bsquochoainew

**Nói là thành chữ** — bấm phím tắt ở bất kỳ ô nhập nào (Word, Zalo, Chrome, Gmail, VS Code…), nói, rồi văn bản được chèn đúng chỗ con trỏ. Ứng dụng dành cho Windows 10/11 và dùng AI của Google (Gemini / Gemma qua AI Studio) bằng API key miễn phí của chính bạn.

## Tính năng

- **Đọc chính tả mọi nơi.** Có hai kiểu dùng: giữ phím rồi nói, hoặc bấm một lần để bắt đầu và bấm lần nữa để dừng. Có thể đặt nhiều phím tắt cùng lúc. Bấm `Esc` để hủy.
- **Biên tập AI.** AI sửa ngữ pháp và dấu câu, bỏ từ đệm ("ừ", "à"…), xử lý câu tự sửa ("10 giờ à không 10 rưỡi" → "10:30") và tự tạo danh sách. Có ba kiểu định dạng đầu ra:
  - **Đẹp:** in đậm và danh sách thật khi dán vào Word, Gmail, Docs.
  - **Markdown.**
  - **Chữ thuần.**
- **Chọn nhanh dịch hay không dịch.** Trong lúc nói, bấm nút **Gốc / ✨ AI / → English / → 中文…** ngay trên thanh nổi, hoặc bấm `Shift+Alt+Space` để mở menu chọn nhanh. Lựa chọn được áp dụng ngay và được lưu.
- **Dịch đầu ra.** Ví dụ bạn nói tiếng Việt và nhận văn bản tiếng Anh, Trung, Nhật, Hàn, Ả Rập… (25 ngôn ngữ). Tiếng Ả Rập, Do Thái và Ba Tư tự căn phải-sang-trái.
- **Âm thanh & Video → văn bản.** Hỗ trợ mp3, m4a, wav, mp4, mkv… với độ dài tùy ý, theo ba cách:
  1. **Gửi dần (Gemini Live):** chỉ dùng một phần hạn mức, nên vẫn đọc chính tả song song được.
  2. **Gửi cả file (Flash / Flash-Lite):** nhanh, có mốc thời gian và tên người nói.
  3. **Video → phụ đề `.srt` / `.vtt`:** có thể dịch sang ngôn ngữ khác hoặc làm phụ đề song ngữ.
- **Nhiều API key, tự xoay vòng:**
  - Key hết lượt trong phút: tạm nghỉ, hết phút thì dùng lại.
  - Key hết lượt trong ngày: chờ Google đặt lại hạn mức.
  - Key sai: tự tắt.
- **Lịch sử, thống kê hiệu năng và nhật ký** để tự kiểm tra hoặc gửi khi báo lỗi.

## Cài đặt

1. Tải một trong hai bản ở trang Releases:
   - `FlowType-Setup-x.y.z.exe`: bộ cài.
   - `FlowType-x.y.z-portable.exe`: chạy luôn, không cần cài.
2. Windows SmartScreen có thể cảnh báo vì ứng dụng chưa được ký số. Bấm **More info → Run anyway**.
3. Ứng dụng chạy nền ở **khay hệ thống** (góc phải thanh taskbar). Đóng cửa sổ chỉ ẩn ứng dụng. Muốn thoát hẳn, chuột phải vào biểu tượng ở khay rồi chọn **Thoát FlowType**.

Trước khi cài bản mới, hãy thoát hẳn bản cũ.

## Lấy API key (miễn phí)

1. Vào <https://aistudio.google.com/apikey> và đăng nhập bằng tài khoản Google.
2. Bấm **Create API key** rồi sao chép key. Key có dạng `AIza…` hoặc `AQ.…`.
3. Mở FlowType, vào **Cài đặt → API key AI Studio**, dán key rồi bấm **Thêm key**.

Có thể dán nhiều key cùng lúc, mỗi dòng một key. Muốn đặt tên cho key thì viết `Tên: key`.

> ⚠ **Lưu ý về hạn mức và điều khoản**
> - Hạn mức miễn phí của Google tính **theo dự án (project)**, không tính theo key. Nhiều key tạo trong cùng một project vẫn dùng chung một hạn mức.
> - Việc tạo nhiều tài khoản hoặc dự án chỉ để vượt giới hạn miễn phí có thể vi phạm [Điều khoản Gemini API](https://ai.google.dev/gemini-api/terms). Bạn tự chịu trách nhiệm với cách dùng key của mình.
> - Ở gói miễn phí, Google có thể dùng dữ liệu bạn gửi lên để cải thiện sản phẩm. **Đừng đọc thông tin nhạy cảm** (mật khẩu, số thẻ, hồ sơ bệnh nhân…) khi dùng key miễn phí.

## FFmpeg (chỉ cần cho trang Âm thanh & Video)

Trang Âm thanh & Video cần FFmpeg để đọc file.

- Nếu máy đã cài FFmpeg (có trong `PATH`), ứng dụng tự dùng bản đó.
- Nếu chưa có, bấm **Tải FFmpeg tự động** trong ứng dụng (khoảng 100 MB). Ứng dụng tải bản dựng của gyan.dev, nguồn được ffmpeg.org giới thiệu, về thư mục dữ liệu của nó.

FFmpeg không được đóng gói sẵn trong FlowType.

## Quyền riêng tư

- Âm thanh **chỉ được gửi tới Google** (Gemini API) bằng key của bạn. FlowType không có máy chủ riêng và không thu thập dữ liệu.
- API key được mã hóa bằng Windows DPAPI, chỉ tài khoản Windows của bạn giải mã được, và không bao giờ được ghi vào log.
- Mặc định, nhật ký và thống kê **không chứa nội dung bạn nói**, chỉ ghi số ký tự và thời gian.
- Dữ liệu nằm ở `%APPDATA%\FlowType\`. Xóa thư mục này sẽ xóa sạch key, lịch sử, log và cài đặt.

## Giới hạn đã biết

- Không dán được vào ứng dụng đang chạy bằng quyền Administrator (Windows chặn). Khi đó hãy dùng nút **Sao chép** trên thanh nổi.
- Ứng dụng không tự nhận biết ô mật khẩu, nên đừng đọc vào ô mật khẩu hoặc OTP.
- Chỉ hỗ trợ Windows. Cần kết nối Internet.

## Báo lỗi

Vào **Nhật ký → Sao chép log** rồi dán vào phần mô tả lỗi. Log không chứa key, và mặc định không chứa nội dung bạn nói.

## Dành cho nhà phát triển

Xem [RUN.md](RUN.md) để biết cách build từ mã nguồn, chạy kiểm thử và đóng gói. Các thay đổi theo phiên bản có trong [CHANGELOG.md](CHANGELOG.md).
