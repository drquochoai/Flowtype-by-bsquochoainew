# Nhật ký thay đổi

## Chưa phát hành

### Biên tập AI nhanh và ít lỗi hơn
- **Nguyên nhân lỗi cũ** (đo từ log và đo lại ngày 22/11):
  - Gemma 4 26B trả lỗi 503 "high demand" cho khoảng 60 % yêu cầu.
  - Ứng dụng thử lại Gemma tới 4 lần liên tiếp, mỗi lần cắt sau 9 giây.
  - Một đoạn đọc dài (2.000+ ký tự) cần hơn 9 giây để viết xong, nên lần nào cũng bị cắt. Người dùng chờ 30 giây rồi nhận lỗi.
- **Danh sách model theo thứ tự ưu tiên**, sửa được trong *Biên tập AI → Mô hình & tốc độ*. Thứ tự mặc định theo kết quả đo: Gemini 3.5 Flash-Lite → 3.1 Flash-Lite → Gemma 4 26B → Gemini 3 Flash → Flash-Lite mới nhất → Gemma 4 31B.
- **Gửi song song 1, 2 hoặc 3 model** (mặc định 2). Model nào trả xong trước thì dùng; các model còn lại bị hủy ngay.
- **Model lỗi được thay ngay.** Model báo quá tải hoặc hết lượt được thay bằng model kế tiếp, không phải chờ. Ở các lần đọc sau, model đó tạm bị bỏ qua: 15 giây, rồi 30 giây, rồi lâu hơn, tối đa 3 phút. Nếu sau 3,5 giây chưa model nào bắt đầu trả chữ, ứng dụng gửi thêm một model.
- **Nhận kết quả dạng luồng (streaming).** Ứng dụng chỉ cắt một yêu cầu khi model không trả chữ nào sau 12 giây, hoặc ngừng giữa chừng quá 8 giây. Văn bản dài đang được viết sẽ không còn bị cắt.
- **Thanh nổi hiện tiến trình**: model nào đang chạy và đã chờ bao nhiêu giây.
- **Thông báo lỗi nói rõ lý do của từng model**, ví dụ "3.5 Flash-Lite quá tải (503) · Gemma hết lượt (429)".
- **Nút ✨ Biên tập lại** ở mỗi mục trong *Lịch sử* và trên trang *Đọc chính tả* khi biên tập lỗi. Ứng dụng biên tập lại từ bản gốc rồi sao chép kết quả; bạn nhấn Ctrl+V để dán.
- **Đo thực tế với ứng dụng mới**:
  - Gửi 2 model: 6/6 lần thành công, 1–3 giây; một đoạn dài mất 7,9 giây.
  - Gửi 1 model: 6/6 lần thành công, 0,7–2,7 giây.
- **Cài đặt cũ được giữ.** Model bạn từng chọn mà không có trong danh sách mặc định sẽ được đặt lên đầu.

### Khởi động
- `npm start` không còn chạy `tsc` (nhanh hơn ~5 giây). Kiểm tra kiểu dữ liệu bằng `npm run typecheck`; `npm run build` và `npm run dist` vẫn chạy `tsc`.
- Gói cài chỉ giữ file ngôn ngữ `vi` và `en-US` của Chromium, nhỏ hơn ~48 MB. Bản portable giải nén nhanh hơn tương ứng.
- Log ghi thời gian khởi động: dòng `Khởi động xong`.

## 0.5.0 — bản phát hành cộng đồng đầu tiên

### Mới
- **Chọn nhanh dịch hay không dịch.** Trong lúc nói, thanh nổi có hàng nút **Gốc · ✨ AI · → English · → 中文…**; bấm là áp dụng ngay cho câu đang nói và được lưu. Ngoài ra có phím tắt mở menu chọn nhanh (mặc định `Shift+Alt+Space`) và mục **Đầu ra** trong menu khay. Ngôn ngữ hiện trong menu chọn ở *Biên tập AI*.
- **Dịch đầu ra khi biên tập AI.** Bạn nói bằng một ngôn ngữ và nhận văn bản đã biên tập bằng ngôn ngữ khác. Có 25 ngôn ngữ; tiếng Ả Rập, Do Thái và Ba Tư tự căn phải-sang-trái. Chọn ngôn ngữ ở *Biên tập AI → Prompt biên tập*, hoặc chọn nhanh ở trang Đọc chính tả.
- **Âm thanh & Video → văn bản:**
  - *Gửi dần* (Gemini Live, giới hạn tỉ lệ hạn mức để vẫn đọc chính tả được).
  - *Gửi cả file* (Flash / Flash-Lite, có mốc thời gian và người nói).
  - *Video → phụ đề SRT/VTT*, có dịch và song ngữ.
- **Nhiều API key, tự xoay vòng:**
  - Hết lượt/phút: nghỉ 1 phút.
  - Hết lượt/ngày: chờ Google đặt lại hạn mức.
  - Key sai: tự tắt.
  - Ứng dụng đếm số yêu cầu theo từng key.
- **FFmpeg:** dùng bản có sẵn trên máy, hoặc tải tự động khi cần. FFmpeg không được đóng gói kèm.

### Thay đổi
- Toàn bộ giao diện chuyển sang bộ thành phần **Shoelace** (web components): select, switch, tab, hộp thoại, nút… thống nhất một kiểu. Danh sách thả xuống không còn bị lỗi hiển thị.
- Hỗ trợ key AI Studio định dạng mới (`AQ.…`).
- Cài đặt ngôn ngữ cũ (lưu theo tên) tự chuyển sang mã ngôn ngữ.

### Sửa lỗi
- **"Dán vào ô hiện tại" không dán gì.** Nguyên nhân: các ứng dụng đồng bộ clipboard (RustDesk, Ditto, lịch sử clipboard…) chiếm hoặc ghi đè clipboard ngay sau khi FlowType ghi, nên bước kiểm tra lập tức thất bại. Giờ FlowType chờ rồi xác nhận lại, ghi lại nếu bị ghi đè (thử giả lập app chiếm clipboard: cách cũ 12/30, cách mới 30/30).
- **Phím số trên thanh nổi:** khi có bảng hỏi, bấm **1** = dán, **2** = sao chép, **Esc** = đóng (bảng lỗi biên tập: 1 thử lại · 2 bản gốc · 3 bỏ qua; menu chọn nhanh: 1, 2, 3… chọn chế độ). Phím số chỉ bị giữ khi bảng đang hiện, nên không bị gõ vào ô nhập và không làm mất focus.
- **Biên tập AI hay lỗi sau ~20 giây mà không báo.** Đo thực tế: máy chủ Gemma 26B của Google trả lỗi 500 cho 25–75 % yêu cầu (lỗi về rất nhanh, ~0,8 s, không phụ thuộc cách gửi); model dự phòng cũ Gemma 31B mất ~19 s mỗi lần và hay treo nên nuốt hết 20 s chờ. Giờ: thử lại Gemma nhanh tới 4 lần, rồi chuyển sang Gemini 3.1 Flash-Lite; mỗi lần gửi có giới hạn 9 s riêng. Nếu vẫn lỗi, thanh nổi báo rõ lý do kèm nút **↻ Thử lại / Dùng bản gốc / ✕** (Esc = dùng bản gốc); không còn tự chèn bản gốc trong im lặng.
- **Kéo thả thanh nổi và các nút trên thanh nổi không bấm được** sau lần đọc đầu tiên. Nguyên nhân: Windows nuốt cú nhấn chuột đầu tiên vào cửa sổ không nhận focus sau khi cửa sổ đó bị ẩn rồi hiện lại. Ngoài ra, ở màn hình có scale lẻ (125 %, 175 %), thanh nổi phình to dần trong lúc kéo. Đã sửa cả hai và kiểm tra bằng thao tác chuột thật.
- Dịch phụ đề bằng Gemma không còn lặng lẽ giữ nguyên bản gốc. Gemma trên AI Studio không hỗ trợ chế độ JSON, nên ứng dụng dùng cách khác cho Gemma; nếu một model lỗi thì tự chuyển sang model kế tiếp.

## 0.4.0
- Đặt tên "FlowType by bsquochoainew". Thêm tùy chọn vị trí thanh nổi, chế độ làm ấm micro, trang hiệu năng và gợi ý, và cho phép đặt nhiều phím tắt.
- Biên tập AI có ba kiểu định dạng (Đẹp / Markdown / Chữ thuần) và không còn dòng trống thừa. Model biên tập có thể chọn từ danh sách hoặc tự gõ tên.

## 0.2.x
- Bản đầu: đọc chính tả qua Gemini Live, lọc khoảng lặng, chèn vào ô đang gõ, nhật ký xử lý.
