# FLOWTYPE — MASTER PRODUCT & ENGINEERING PLAN v2.0

**Ngày:** 14/11/2026 | **Ngôn ngữ sản phẩm:** Việt + Anh | **Trạng thái:** bản thiết kế triển khai, chưa có sản phẩm chạy thật.

> **Tuyên bố về bằng chứng:** Đã nghiên cứu mã nguồn/tài liệu công khai của Handy và tài liệu Wispr Flow, REA, Google, Android, Apple, Tauri. Chưa chạy được REA CLI/MCP để kiểm tra binary/APK runtime trong môi trường cuộc trò chuyện: Node hiện có 22.16.0 < mức yêu cầu 22.23.4; npm registry không phân giải DNS; không có bản cài đích. Không mô tả kết luận chưa thử nghiệm như kết quả đo/REA. Các đợt khảo sát REA sau này dùng script sẵn trong pack này.

## 0. TÓM TẮT QUYẾT ĐỊNH

- **Sản phẩm:** công cụ nhập văn bản bằng giọng nói mang tính hệ thống: chọn ô nhập liệu → kích hoạt → nói → văn bản được chèn vào đúng vị trí → tiếp tục việc khác.
- **Máy chủ AI:** Google AI Studio `gemini-3.5-transcribe-live`; truyền âm thanh qua WSS, không chạy model ASR/LLM cục bộ. Internet bắt buộc.
- **Nền tảng:** Windows, Android, macOS, Linux; iOS có roadmap kỹ thuật riêng do giới hạn keyboard/microphone.
- **Một mã nguồn:** một monorepo với Rust core + UI TypeScript/Svelte + các adapter native theo nền tảng. Không có một binary dùng cho tất cả OS.
- **Khung:** **Tauri 2 + Rust** là lựa chọn chính (ADR-001). Handy có sẵn mô hình Tauri/Rust và nhiều bài học về tray, hotkey, paste. Không fork toàn bộ Handy rồi giữ phụ thuộc Whisper; khởi tạo mới và chọn tái sử dụng phần MIT sau source audit. So sánh Flutter ở P0 nếu Tauri Android Service tích hợp Rust không ổn.
- **Android:** bubble phủ Gboard, quyền overlay + Accessibility có giải thích rõ; **IME** thay thế là phương án đáng tin hơn về `InputConnection` và phát hành Play nếu bubble gặp trở ngại. Không thể cài nút tùy ý *bên trong* Gboard bằng API công khai.
- **iOS:** extension không thu micro; phải có app chính. Không hứa 1-chạm như Android. Xử lý như cổng kỹ thuật P2/P3.
- **Ưu tiên tuyệt đối:** tính đúng đắn nhập liệu (không chèn sai ô / không xóa văn bản / không chèn đôi) > tốc độ > độ đẹp UI > tiện ích AI nâng cao.
- **MVP:** Windows + Android, theo thứ tự probe rủi ro Windows insertion → Gemini WSS → Android bubble/IME.

## 1. TRIẾT LÝ PRODUCT & NGHIÊN CỨU NGƯỜI DÙNG

### 1.1 Người dùng đích và Jobs-to-be-Done

| Persona | Công việc | Vấn đề lớn nhất | Cách đo thành công |
|---|---|---|---|
| Nhân viên văn phòng Windows | email, Word, CRM | chuyển qua lại cửa sổ/clipboard | đọc 1 câu, dán đúng ô, không mất định dạng |
| Android Gboard | nhắn tin/Zalo/Gmail/Chrome | không muốn đổi keyboard; màn hình nhỏ | bubble xuất hiện đúng lúc, dễ bấm bằng một tay |
| Máy yếu 4–8 GB RAM | thiết bị cũ/laptop | model tải lớn, chạy chậm | không tải weights; cold/warm memory đo trên máy thật |
| Bác sĩ/nhà nghiên cứu | thuật ngữ Việt–Anh, thông số | nhầm số, đơn vị, thuật ngữ | không tự sửa liều/số; glossary và xác nhận trước chèn |
| Người lớn tuổi/khả năng vận động hạn chế | thao tác ít, nhìn rõ | không nhớ shortcut, quyền phức tạp | onboarding 1 lần, nút lớn, phản hồi nghe/nhìn rõ |
| Người viết nhiều ngôn ngữ | Việt/Anh trộn | sai dấu và tên riêng | accuracy đo riêng cho code-switch và proper nouns |

### 1.2 Nguyên tắc trải nghiệm

1. Chỉ một hành động để bắt đầu đọc; trên desktop không cần mở cửa sổ.
2. Thanh ghi âm không lấy focus hay chặn typing app; hiển thị trạng thái rõ ràng RECORDING/FINALIZING/ERROR.
3. Không tự gửi email, chat, form, lệnh terminal; Enter/Send là hành động riêng có xác nhận.
4. Không tự ghi âm nền, không tự chạy phiên khi mở ô nhập; micro chỉ bật bằng hành động người dùng.
5. Phiên âm tạm **chỉ preview**, bản final mới insert (trừ composing mode IME được chứng minh an toàn).
6. Hủy phải có hiệu lực ngay: Esc ở desktop; nút × trên mobile; không insert sau cancel.
7. Nếu không đủ quyền/không còn focus: giữ kết quả trong popup, **Copy** hoặc **Retry**; không bỏ mất lời vừa đọc.
8. Không cưỡng ép tạo tài khoản để thử BYOK ở desktop; chế độ vận hành đại trà có auth/token broker.
9. Tôn trọng nội dung nhạy cảm: password/banking mặc định không hoạt động; context awareness tắt mặc định.
10. Thể hiện cloud data use rõ trước lần đầu thu; offline hiển thị 'Cần Internet', không nói sai về quyền riêng tư.

### 1.3 North-star & chất lượng

- North-star: **số lần nhập liệu hoàn tất thành công mà không cần sửa thủ công / 100 lượt dictation**.
- Thành công phụ: tốc độ thao tác, tỉ lệ paste đúng ô, correction rate theo nhóm câu, churn vì quyền, tiêu thụ pin, chi phí/ngày, crash-free sessions.
- Hạn chế số lượng popup; lỗi lặp 3 lần → đề xuất phương thức khác; cho user rút lại mọi quyền.

## 2. ĐỐI CHIẾU HANDY / WISPR FLOW

### 2.1 Handy — tính năng đã xác minh qua tài liệu và source công khai

- Tauri v2 + Rust; chế độ push-to-talk, toggle, hold-or-toggle; hotkey mặc định Windows/Linux Ctrl+Space, macOS Option+Space.
- Tray, khởi động ẩn, khởi động theo OS, overlay top/bottom/off, âm thanh, micro, mute.
- Paste `Ctrl+V`, `Ctrl+Shift+V`, `Shift+Insert`, direct typing, Linux external script; clipboard handling, timing, lịch sử và giới hạn lưu.
- `src-tauri/src/settings.rs` chứa enums shortcut/paste/clipboard; `src-tauri/src/shortcut/mod.rs` có backend Tauri global shortcut và Handy Keys. Đây là vùng nên audit source để xem có thể trích các module độc lập.
- MIT cho code, **không dùng tên/logo/biểu tượng thương hiệu Handy** khi fork hoặc redistributing.
- **Không mang sang:** trọng số Whisper/Parakeet, inference stack, model download, tự động lưu raw audio.

### 2.2 Wispr Flow — những hành vi UX công khai đáng học

- Android bubble *phía trên bàn phím hiện tại*, không phải extension Gboard; cần Display over other apps, Accessibility, microphone. Bubble ẩn tại trường nhạy cảm và một số app hạn chế.
- Bubble có kích thước/opacity/thu nhỏ; bảo trì tình trạng permission riêng; có notification/recovery khi service bị vô hiệu.
- Snippet: trigger giọng nói -> đoạn cố định, phát hiện trong câu, xử lý dấu câu/case và thứ tự ưu tiên khi trùng.
- Dictionary: tên riêng, từ sai, shared/personal; styles formal/casual theo nhóm ứng dụng.
- Command Mode: chọn đoạn -> nói yêu cầu -> model chỉnh văn bản. Cần xin phép đọc nội dung selection và không trộn với dictation.
- iOS custom keyboard có giới hạn microphone; không coi hành vi nội bộ Wispr là biết được nếu chưa có bằng chứng quan sát.

### 2.3 Điểm khác biệt của FlowType

- Vietnamese-first accuracy, glossary theo ngành, một nút 'Giữ nguyên mọi con số' cho hồ sơ quan trọng.
- Không cần AI local và không yêu cầu 2 GB/4 GB weights.
- Mọi kết quả interim/final có cơ chế chống dán đôi; paste transaction focus-safe.
- BYOK + cloud production token broker; người dùng xem ước tính chi phí theo phút.
- Export/import settings/glossary dạng JSON có schema version; local-only mặc định, đồng bộ tùy chọn tương lai.
- Hỗ trợ dễ dùng cho người ít kinh nghiệm công nghệ: quyền được giải thích một lần, repair card có bước cụ thể.

## 3. ARCHITECTURE DECISION RECORDS

### ADR-001 — Tauri 2 + Rust core thay cho Flutter-first

| Tiêu chí | Tauri 2 + Rust | Flutter + Dart |
|---|---|---|
| Tái sử dụng kiến thức/module Handy | Cao | Thấp |
| Desktop tray/hotkey/clipboard | Có nền hiện hữu, vẫn cần native audit | Cần plugin hoặc native code |
| Android overlay + Accessibility + IME | Kotlin bắt buộc | Kotlin bắt buộc |
| iOS keyboard extension | Swift bắt buộc | Swift bắt buộc |
| Core headless chạy khi UI đóng | Rust/JNI có khả năng; P0 phải thử | Dart background isolate hoặc native riêng |
| Kích thước bộ cài, RAM | Có tiềm năng nhỏ, phải đo | Có tiềm năng tốt, phải đo |
| Độ phức tạp team | Rust + TS + Kotlin + Swift | Dart + Kotlin + Swift + native desktop |

**Quyết định:** Tauri 2 + Rust + Svelte/TypeScript. Tạo `voice-core` là Rust crate KHÔNG phụ thuộc Tauri; Tauri chỉ là UI shell. Nhiệm vụ Android Services sử dụng `voice-core` qua JNI theo Tauri mobile plugin docs. **Go/no-go sau P0**: nếu khó khởi tạo engine từ Accessibility/overlay/IME ở trạng thái app UI không sống, giữ shared protocol và cân nhắc dùng Kotlin-native streaming engine trên Android thay vì cố ép Tauri.

### ADR-002 — Một repo, nhiều target adapters

```
                    User input / native trigger
                            |
  +-------------------------+--------------------------+
  |                   Rust voice-core                  |
  |  Session FSM | Audio queue | Gemini WSS | Events  |
  |  Transcript assembler | Glossary | Privacy Guard |
  |  Focus/Insert coordinator | Settings/Cost policy  |
  +-------------+-------------------------+------------+
                |                         |
         Tauri 2 shell              native adapters
     Svelte settings UI          Windows Win32 + shell
        tray & overlay           macOS Swift Accessibility
                                 Linux X11/portal/IME
                                 Android Kotlin services/IME
                                 iOS Swift main app/extension
                |
       Auth mode: BYOK (local) OR short-lived token broker
                |
                +--------- WSS Gemini Live (audio direct) ---
```

### ADR-003 — Audio và network

- Capture ở OS-native device API, resample *một lần*, PCM16 LE mono 16 kHz, chunk ~100 ms ≈ 1600 samples = 3.2 KB raw/chunk; khi base64 + JSON upload khoảng 2.6 MB/phút trước transport overhead (ước tính lý thuyết).
- Ring buffer RAM giới hạn (ví dụ 2–3 s pre-roll chỉ khi user khởi động, không thu nền). Bounded queue; khi chậm truyền quá giới hạn, báo 'Mạng chậm — dừng an toàn'; không tăng bộ nhớ vô hạn.
- WSS `gemini-3.5-transcribe-live`, `responseModalities=["TEXT"]`, `inputAudioTranscription={mode:"SMART",languageCodes:["vi-VN"],customVocabulary:...}`. Tự nhận biết tiếng Việt/Anh nếu `languageCodes:[]` được chọn.
- Streaming trả `interimInputTranscription` và `inputTranscription` cuối. Không suy đoán server trả IDs đã bảo đảm; client tự đặt `session_id`, `connection_generation`, `local_final_index`, `insert_transaction_id`.
- 10 phút tối đa/phiên Live: xem như hard limit; hiển thị cảnh báo trước ngưỡng, kết thúc tự nhiên ở pause, chốt/commit trước khi mở phiên mới; cấm reconnect im lặng làm dán trùng.
- VAD: manual `activityStart/activityEnd` khi push-to-talk; hybrid server start + client early end cho toggle/handsfree nếu đo thực thấy tốt; tránh cutoff từ đầu câu (pre-roll khi có user trigger).
- Không đưa transcript RAW hoặc secret vào telemetry; log chỉ metadata duration, close code, bitrates, outcome.

### ADR-004 — Output transaction an toàn

**Không đơn giản chỉ Ctrl+V.**

1. Lúc kích hoạt chụp `TargetSnapshot`: platform, window/pid, editor identity nếu có, role, secure flag, selection position/hash nếu có, timestamp; không đọc full text mặc định.
2. Nhận final, chuẩn hóa các ký tự Unicode và spacing mà không sửa số/đơn vị ngoài chủ đích; sinh `transaction_id`, khóa lần commit.
3. Trước khi insert, xác nhận target vẫn là ô được chụp và app chưa đổi focus/selection ngoài dự kiến; nếu không xác định được → preview + Copy.
4. Thử adapter an toàn nhất theo OS; nếu thất bại xác thực, không tự retry gây nhân đôi; hiển thị 'Không chắc đã dán — kiểm tra nội dung'.
5. Undo: chỉ xóa đoạn text do mình vừa chèn nếu native API xác minh selection/spans; nếu không, cung cấp hướng dẫn Undo native của app hoặc cho Copy Last; tuyệt đối không `Ctrl+Z` tự phát khi trạng thái không chắc.
6. Log hash không tái dựng được nội dung và outcome (không chứa âm thanh hoặc văn bản).

**Windows:** Hotkey RegisterHotKey/lower-level hooks khi hợp pháp; nhận diện Ctrl+Space bị hệ thống chiếm; giữ focus; clipboard multi-format snapshot phải có giới hạn; paste; restore clipboard CHỈ khi clipboard hiện vẫn là giá trị chúng ta đặt và sau thời gian/tín hiệu phù hợp. Clipboard restore quá sớm có thể dán văn bản cũ. Direct SendInput Unicode chỉ dùng khi test app hỗ trợ, không bảo đảm ở elevated/UIPI.

**Android overlay + Accessibility:** không dùng ACTION_SET_TEXT như phương thức chèn chung — có thể *thay thế toàn bộ nội dung* field. Ưu tiên ACTION_PASTE/selection và clipboard logic được kiểm thử; nhiều app chặn hoặc xử lý khác nhau. Khi không chắc → Copy. `ACTION_SET_TEXT` chỉ hợp lệ cho use-case 'thay toàn bộ field' đã xin xác nhận và có prestate, không phải default. Overlay không bao giờ chạy trong password/OTP/banking/secure hoặc editor không xác minh được.

**Android IME:** `InputMethodService.getCurrentInputConnection().commitText(text,1)` là đường chèn có scope rõ khi người dùng chủ động chọn bàn phím FlowType. `setComposingText` cho interim *chỉ* khi con trỏ/spans không thay đổi ngoài ý muốn, mặc định tắt.

**macOS:** Accessibility permission / AXUIElement; menu-bar app; fallback clipboard; để ý secure input và text selection.

**Linux:** X11 có thể dùng XTest/xdotool hoặc clipboard tùy môi trường; Wayland không thể hứa universal injection; sử dụng XDG Desktop Portal GlobalShortcuts nếu compositor cho phép, và fallback user configured compositor shortcut / clipboard / input method. Matrix theo GNOME/KDE/Sway/Hyprland.

**iOS:** custom Keyboard Extension dùng textDocumentProxy để chèn; extension không thu micro. App chính thu micro + App Group tùy consent, return-to-app từ extension thiếu public API ổn định. Gate App Store review, không đưa trải nghiệm tự động vào baseline.

## 4. GIAO DIỆN & FLOWS CHI TIẾT

### 4.1 Onboarding Windows (mục tiêu 3 thao tác sau khi chạy app)

- W0: Welcome: 'Nói là thành chữ trong mọi ứng dụng được hỗ trợ' + rõ cloud processing, 'Bắt đầu'.
- W1: Chọn micro và nói câu kiểm tra; meter hiện mức âm lượng, có test tai nghe/Bluetooth.
- W2: Thêm Gemini key cá nhân hoặc sign-in nhận token; thông báo mức chi phí, chọn sử dụng tài khoản.
- W3: Hotkey default Ctrl+Space; đăng ký thử, nếu OS/IME đang chiếm hiển thị 'Ctrl+Space đang được sử dụng' + nút chọn phím khác. Bắt buộc test thành công.
- W4: 'Gõ thử trong ô này'; giải thích 'Giữ để nói / buông để chèn'; nút Hủy; mặc định cho phép đổi hold/toggle.
- W5: 'Hoàn tất'; app chuyển tray; tùy chọn khởi động cùng Windows **không tự bật mặc định**.

### 4.2 Desktop dictation: microinteractions

- IDLE: chỉ tray, không cửa sổ modal; trạng thái 'Sẵn sàng'.
- KEY DOWN: âm ngắn + overlay nhỏ không lấy focus, icon mic rõ, waveform; sau 100–350 ms mục tiêu vào CAPTURING.
- USER SPEAKING: render interim tại overlay (truncated 2–3 dòng), không viết vào editor; khi có final câu nhỏ có thể commit từng segment theo tùy chọn, MVP nên commit cuối dictation để dễ đảm bảo đúng.
- KEY UP: hiển thị 'Đang hoàn tất…' với progress, nhận final trong deadline; sau đó chèn và toast 'Đã nhập 35 từ' không cản công việc.
- ESC: hủy, không giữ output trong editor. Nếu offline/expired token: dừng, hiển thị retry + copy nếu đã có final.
- TAP/TAP khi Toggle: một lần bắt đầu, một lần kết thúc. `hold-or-toggle` chỉ bật khi hành vi thật sự ổn định; threshold điều chỉnh trong Advanced, không bắt buộc user học chế độ phức tạp.
- LỠ ĐỔI Ô NHẬP: popup 'Bạn đang ở một ô khác. [Chèn vào ô này] [Sao chép] [Hủy]' — mặc định không tự chọn.
- IME composition: shortcut không phá bộ gõ Unikey/EVKey hoặc chế độ nhập tiếng Trung, thử với bộ gõ thực tế.

### 4.3 Android Gboard bubble

- Sau khi user bật permission, bubble chỉ xuất hiện khi keyboard đang mở tại field thường, ẩn ở password/OTP/banking/secure.
- Bubble mặc định 44–52 dp (accessible touch target >=48dp), opacity 80%; drag-to-edge, thu nhỏ khi không dùng, vị trí nhớ theo orientation, tránh navigation bar, bàn phím, nút gửi.
- Tap = bắt đầu/dừng; long-press = push-to-talk nếu được bật; rung nhẹ khi start/end; waveform/ring màu theo trạng thái; chế độ 1 tay; có nút X/snooze dễ tìm.
- Khi dictation, không che ứng dụng và không ghi vào ô cho đến khi final; nếu đích không hỗ trợ, bottom sheet hiển thị văn bản để Copy và nút 'Thử bàn phím FlowType'.
- App chính có dashboard permission health với từng card: micro, overlay, accessibility, battery saver. Nút 'Sửa ngay' mở trang Settings phù hợp; không tự thao tác quyền.
- Bật/tắt bubble ngay từ Quick Settings tile *nếu* phù hợp với chính sách OS; không tự ghi âm từ background khi người dùng không tương tác.
- Đảm bảo xử lý Android 14+ foreground service microphone restrictions; service start từ tương tác foreground hợp lệ, notification theo quy định.
- Android IME là sản phẩm song song: 'Bàn phím Giọng nói' có nút chuyển keyboard picker và vài phím cơ bản như xóa, xuống hàng, dấu câu. Không tự đổi Gboard qua API không công khai.

### 4.4 macOS/Linux

- macOS: menu bar utility, Option+Space gợi ý; quyền Microphone và Accessibility được giải thích tại chỗ; khi quyền bị thu hồi app vẫn cho Copy.
- Linux: khởi động background qua desktop autostart, Wayland tự nhận session; nếu shortcut chưa đăng ký, hướng dẫn compositor-specific, không giả vờ 'đang nghe'.

### 4.5 iOS (thiết kế ràng buộc)

- Trong main app: ghi âm, preview, copy/share. Đây là baseline hoạt động.
- Keyboard Extension (experimental): nút chọn bàn phím và chèn văn bản khi app/OS cho phép; 'Microphone' dẫn user tới luồng app chính *nếu hợp lệ theo App Review*, không dùng private API để tìm host app hoặc tự nhảy về.
- Chỉ phát hành tính năng one-tap dictation trong keyboard nếu có bằng chứng app review hợp lệ và test runtime; nếu không, minh bạch 'iOS hỗ trợ qua ứng dụng chính, không tự chèn mọi nơi'.

## 5. TÍNH NĂNG CHI TIẾT VÀ ƯU TIÊN

### P0 — Không thể phát hành nếu thiếu
- Mic picker, Bluetooth device route, permission/error UX.
- SMART/VERBATIM, auto language/vi-VN/en-US, basic glossary, UTF-8/Unicode correctness.
- Global hotkey user customizable; desktop tray/status; Android bubble và/hoặc IME.
- Reconnect with explicit guard, no double commit, no wrong-target paste, manual Copy fallback.
- API BYOK hoặc auth broker token; error 401/403/429/expired/offline.
- Password/editor exclusion, no transcript/audio logs by default, privacy consent.
- Hủy phiên, visual recording indicator, no keyboard blocking.

### P1 — Tăng trải nghiệm hàng ngày
- Custom dictionary (global/technical/app-specific, export/import), dedicated terminology preserved (case, punctuation).
- Snippets: longest-match, no accidental substring expansions; deterministic local matcher, preview before multiline expansion when risky.
- Profile theo ứng dụng: Email Formal / Chat Casual / Medical Literal / Code Comments / General SMART.
- Re-paste Last (nếu user bật text retention), copy last, undo last only when safe.
- Basic local metrics/cost dashboard, crash recovery, update mechanism, per-device settings.
- Bubble scale/opacity/edge/hold/toggle/snooze; desktop overlay position/sound/haptic.

### P2 — Nâng cao
- Command Mode dùng **model text riêng** + explicit mode; select/rewrite/translate/outline. Không dùng Gemini Transcribe để tự suy luận lệnh hậu xử lý.
- Per-app read-context OPT-IN, giới hạn vài chục ký tự hoặc selected text, cho xem chính xác phần gửi lên đám mây.
- Number/Unit Guard cho hồ sơ y khoa, tài chính; highlight số nếu người dùng yêu cầu.
- Multi-language vocab ranking / frequent proper nouns; optional transcription fallback to non-live Gemini on user request.
- Context-aware formatting không được thay đổi semantic medically significant.
- Lịch sử tùy chọn local encrypted, retention, search; cloud sync opt-in.

### P3 — Enterprise
- SSO, quản lý chính sách dữ liệu, billing, audit logs không chứa content; admin-controlled glossary; regional data policy.
- Compliance review, accessibility AA, deployment managed devices.

## 6. KIẾN TRÚC CODE MONOREPO

```
flowtype/
  apps/desktop-tauri/
    src/                        # Svelte + TypeScript settings, overlay, onboarding
    src-tauri/                  # Tauri entry, tray, hotkey glue, updater
  crates/
    voice-core/                 # session FSM, orchestration, events, retries
    voice-gemini/               # WSS config, audio packets, response parsing
    voice-audio/                # buffer, resample interfaces, level meter
    voice-text/                 # transcript assembler, deterministic snippets
    voice-security/             # secrets abstraction, policy, redacted logging
    voice-settings/             # schema, migrations, import/export
    voice-testkit/              # mock transports, deterministic fixtures
  platforms/
    windows/                    # Win32 editor target & clipboard adapter
    macos/                      # Swift AX/accessibility helper
    linux/                      # X11, portal, composer-specific adapters
    android/
      app/                      # Kotlin shell, onboarding, background lifecycle
      bubble/                   # overlay and accessibility service
      ime/                      # custom InputMethodService
      jni/                      # rust bridge when UI not active
    ios/
      app/                      # Swift capture host
      keyboard-extension/       # textDocumentProxy + app group
  services/token-broker/        # key held server-side only, rate/cost control
  schemas/                     # typed request/response JSON, migrations
  tests/
    unit/ integration/ golden/ e2e/ mobile/ ui/ load/
  docs/ADR/ UX/ SECURITY/ QA/ REA/
  .github/workflows/           # native build/test matrix
```

`voice-core` phải build độc lập không cần Tauri; dependency one-way. `apps/desktop-tauri` không được nắm business logic. Native adapters cung cấp contract cụ thể qua API ổn định, không gửi lệnh arbitrary.

### Rust interface gợi ý

```rust
pub trait AudioSource {
    fn start(&mut self, format: AudioFormat) -> Result<(), VoiceError>;
    fn stop(&mut self) -> Result<(), VoiceError>;
}

pub trait TargetEditor {
    fn capture_target(&self) -> Result<TargetSnapshot, InsertError>;
    fn is_still_same_target(&self, t: &TargetSnapshot) -> Result<bool, InsertError>;
    fn insert_once(&self, tx: &InsertTransaction) -> InsertOutcome;
}

pub trait StreamingTranscriber {
    fn connect(&mut self, auth: LiveAuth, config: TranscribeConfig) -> Result<(), VoiceError>;
    fn push_audio(&mut self, frame: AudioFrame) -> Result<(), VoiceError>;
    fn finish_turn(&mut self) -> Result<(), VoiceError>;
    fn cancel(&mut self);
}
```

Đây là thiết kế API, **không phải Rust code đã compile**. `insert_once` phải idempotent đối với cùng transaction trong một process/session, không tuyên bố exactly-once qua mọi ứng dụng external vì không có ack thống nhất.

### State machine và event contract

- States: `IDLE -> PREPARING -> CAPTURING -> STREAMING -> FINALIZING -> INSERT_GUARD -> INSERTING -> COMPLETED`. Nhánh `CANCELLED`, `FAILED`, `COPY_READY`.
- Events có `session_uuid`, `connection_generation`, `local_event_seq`, `kind`, `transcript`, `is_final`, `received_monotonic_at`. Nội dung transcript chỉ tồn tại trong RAM theo privacy policy.
- `Interim` **thay thế** preview hiện tại của utterance; không append.
- `Final` thêm đúng một lần vào session buffer dựa theo stream order và hash/counter local. Nếu server gửi cùng nội dung hai câu giống nhau hợp lệ, **không được drop theo hash văn bản đơn thuần**; gắn vị trí/turn/connection để phân biệt.
- `CommitIntent` sinh một id duy nhất khi user dừng; commit chỉ được phép khi target guard pass. Nếu no-ack/retry? không auto-retry, báo status uncertain.
- On cancel: generation token tăng, discard mọi late event của connection cũ.
- On 10-min rollover: segment boundary + final checkpoint; nếu mất kết nối, preview buffer và copy fallback; không splice tùy ý.

## 7. AUTH, PRIVACY, SECURITY

### 7.1 Các chế độ xác thực

**BYOK (MVP desktop):** người dùng nhập key AI Studio; lưu dưới OS keychain/DPAPI/KeyStore, không lưu plain JSON. Nếu key dùng trực tiếp từ app, cần cảnh báo có thể bị trích xuất từ thiết bị bị xâm nhập. Cấm đưa key vào crash logs, URL telemetry.

**Broker (phát hành đại trà):** sign-in, quotas → server sinh ephemeral token theo model/quyền → client WSS tới Google. Broker không nhận âm thanh. Token Google preview feature; P0 kiểm tra giới hạn cấu hình, thời hạn và production compatibility. Backend dùng rate-limit theo user/device, token mint có authentication, cost ceiling, abuse monitoring, rotate master key.

### 7.2 Data classification

| Dữ liệu | Mặc định | Nơi lưu | Có gửi cloud? |
|---|---|---|---|
| PCM audio | Không lưu sau phiên | RAM trong khi nói | Có, bắt buộc cho phiên âm |
| Text phiên âm | Không lưu lịch sử | RAM tạm | Gemini xử lý audio → kết quả |
| Dictionary | Có nếu user lưu | Thiết bị mã hóa khi phù hợp | Gửi custom vocabulary khi bật |
| App context | Tắt | Không đọc | Chỉ khi user bật Command Mode/context |
| API key | Có nếu BYOK | Secret vault | Dùng xác thực đến Google |
| Error metric | Opt-in | Minimal local | Nếu user bật telemetry |

Phân biệt rõ chính sách **free tier** và **paid tier** của Google. Không dùng free tier với dữ liệu bệnh nhân, thông tin cá nhân nhạy cảm, hồ sơ nội bộ khi chưa có căn cứ pháp lý/hợp đồng phù hợp. Không diễn giải 'không dùng để train' là 'không lưu dữ liệu'. Cần privacy notice, retention, data processing agreement và kiểm tra pháp luật áp dụng với tổ chức.

### 7.3 Security checks

- Threats: bị lộ API key, overlay phishing, auto-send accidental, clipboard leak, Accessibility excess read, malicious target swapping, replay/double insert, token abuse, service permissions, malicious update, mixed content, dependency supply chain.
- Mitigations: secure vault, restricted token, certificate verification + TLS, no OS security bypass, field-type exclusions, explicit consent, no automatic actions, encrypted local storage if enabled, signed releases, SAST/SCA, supply chain lockfiles/SBOM, telemetry scrubbing, fuzz parsing streaming events, backpressure bounds.
- Data deletion: one-click 'Xóa mọi lịch sử & từ điển' (local); account delete flow nếu backend; export JSON trước xóa nếu user muốn.

## 8. SETTINGS — CHI TIẾT VÀ DEFAULT

| Tab | Setting | Default | Ghi chú |
|---|---|---|---|
| General | Language | Auto/Việt khi hệ thống vi-VN | Manual vi-VN/en-US |
| General | UI language | Theo OS | Tiếng Việt đầy đủ |
| General | Startup | OFF | User chủ động bật |
| Shortcuts | Dictation | Ctrl+Space Win/Linux; Option+Space mac | Phát hiện collision |
| Shortcuts | Mode | Push-to-talk | toggle/hybrid tùy chọn |
| Shortcuts | Cancel | Escape desktop | Android X |
| Audio | Device | System default | BT route-change handling |
| Audio | Audio cue | ON, âm nhẹ | Mute in meetings optional |
| Transcription | Mode | SMART | VERBATIM option |
| Transcription | Postprocess LLM | OFF | Không tăng phí mặc định |
| Transcription | Appends space | ON contextual | Không thêm space trước punctuation |
| Output | Paste method | Auto by app | Config per-app |
| Output | Auto-send/Enter | OFF | Không auto-send sensitive actions |
| Android | Bubble size | 1.0x | 0.7–1.3x, kéo vị trí |
| Android | Bubble opacity | 80% | Khả năng đọc tốt |
| Android | Hide secure apps | ON, locked | Không cho override ở password |
| Profile | Style | Normal SMART | Formal/Casual/Literal |
| Vocabulary | Medical glossary | OFF | Explicit opt-in |
| History | Save transcript | OFF | Local, configurable TTL |
| History | Save audio | OFF, không có trong MVP | Nếu thêm sau cần consent riêng |
| Privacy | Context awareness | OFF | Chỉ selected scope |
| Privacy | Telemetry | OFF | Crash metadata opt-in |
| Privacy | Cloud consent | Required before first record | Nói rõ audio gửi Google |
| Advanced | Debug log | OFF | Nội dung luôn redacted |
| Advanced | 10min rollover | Safe stop & resume | Không mất final |
| Advanced | Network retry | Controlled | Không auto insert lần hai |

## 9. REA EVIDENCE-BASED AUDIT (CHƯA CHẠY)

### 9.1 Nguyên tắc

- Nguồn Handy MIT: **source reading trước**; binary chỉ dùng kiểm chứng runtime khác biệt với source.
- Wispr proprietary: nghiên cứu UX/hành vi và declared permission trên bản sao hợp lệ, không sao chép mã hay circumvent DRM/antitamper/license.
- Chỉ có thể nói 'quan sát bằng REA' nếu có Evidence bundle/CLI stdout thật, hash executable, timestamp, tool version, host OS, target version, hạn chế quan sát.

### 9.2 Câu hỏi bắt buộc REA + thực nghiệm

| ID | Target | Câu hỏi | Kết quả cần thu |
|---|---|---|---|
| R01 | Handy source | backend hotkey nào có keydown/up, xử lý hybrid ra sao? | file, function, event map |
| R02 | Handy source/runtime | paste với clipboard restore có race condition nào? | user flow, code references, test matrix |
| R03 | Handy desktop | overlay có bao giờ steal focus? | focus before/after & Evidence |
| R04 | Handy desktop | cách recover không paste/elevated/Wayland? | fallback decisions |
| R05 | Wispr desktop | UX on error/focus lost/hotkey conflict/permission | reproduction, screenshots own captures |
| R06 | Wispr Android APK | overlay/accessibility/IME/services/foreground service declarations? | manifest Evidence + limitations |
| R07 | Wispr Android runtime | bubble position, hide fields, click flow, OEM behavior | observed transition matrix |
| R08 | Gemini Live harness | interim->final, pause, end turn, 10-min limit | sanitized event logs, latency |
| R09 | Android POC | paste vs ACTION_SET_TEXT destructive effect | before/after editor content |
| R10 | iOS POC | Keyboard -> app mic -> return legal/public API? | App Review gate/test result |

**Ràng buộc evidence:** Source code chứng minh implementation ở commit đó nhưng không chứng minh hành vi build đang phát hành; manifest chứng minh khai báo tĩnh chứ không chứng minh runtime; screenshot chứng minh một state chứ không suy luận thuật toán nội bộ.

### 9.3 Lệnh REA đã đối chiếu tài liệu (chỉ chạy tại host có REA)

```powershell
# Dùng Node.js tương thích, ở thư mục tin cậy ngoài repository mục tiêu.
npx -y rea-agents@6.9.0 doctor --client codex --json
npx -y rea-agents@6.9.0 setup --client codex --dry-run --json
# Chỉ cài MCP thật khi đã xem/duyệt thay đổi:
# npx rea-agents@6.9.0 setup --client codex

# Scan desktop install directory (KHÔNG tự chạy target):
npx -y rea-agents@6.9.0 inspect-desktop-application 'C:\Apps\MyApp' --detail complete --json
# Cho JavaScript/Electron: CHỈ KHI runtime đã xác minh là JS/Electron:
npx -y rea-agents@6.9.0 analyze-javascript-application 'C:\Apps\Example\resources\app.asar' --json
# Android APK: cần JADX pinned JAR + JDK đã cấu hình:
npx -y rea-agents@6.9.0 inspect-android-package 'C:\Authorized\Example.apk' --json
```

Script trong `scripts/rea_readonly_audit.ps1` nhận target cụ thể, kiểm tra phiên bản Node/REA, tạo output JSON timestamp+hash, tuyệt đối không tự cài agent registration hoặc chạm vào target. Các command có thể thay đổi theo bản REA; `--help` kiểm chứng trước khi chạy.

## 10. HỖ TRỢ NỀN TẢNG VÀ GO/NO-GO

| Platform | MVP path | Test gate | Giới hạn không che giấu |
|---|---|---|---|
| Windows 10/11 | native hotkey, paste guarded, tray, BYOK | Word, Notepad, Edge, Chrome, VS Code, chat | elevated/UAC, protected fields |
| Android 13+ | bubble + accessibility + active Gboard | Samsung, Pixel, Xiaomi, Zalo, Gmail, Chrome, notes | OEM battery, Play review, secure fields |
| Android IME | custom voice IME | 3 devices, IME picker, composing & commitText | phải chủ động đổi keyboard |
| macOS | menu bar, Accessibility, hotkey | Notes, Safari, Mail, Word | secure input / permissions |
| Linux X11 | tray, desktop shortcut, paste | Ubuntu GNOME X11, KDE X11 | differing desktop environments |
| Linux Wayland | scoped portal / compositor | GNOME/KDE/Sway target matrix | không có 'universal injection' |
| iOS | app ghi âm + copy; keyboard experimental | iPhone/iOS test App Review | extension không micro, return app không bảo đảm |

Go/no-go Android bubble phải hoàn thành **đúng quyền Play policy**, không đơn thuần chạy được bằng sideload.

## 11. TEST PLAN / QA

### 11.1 Corpus accuracy (≥300 câu đề xuất)
- 60 câu ngắn thông thường (giọng vùng miền);
- 50 câu tự sửa, từ đệm, nghỉ giữa câu;
- 40 câu tên riêng/thuật ngữ;
- 40 câu Việt–Anh code-switch;
- 40 câu số, %, đơn vị, thời gian và số âm;
- 40 câu môi trường ồn/Bluetooth/điện thoại;
- 30 câu long-form/danh sách.

Gắn transcript tham chiếu bằng người, đánh giá WER/CER, diacritics WER, accuracy số–đơn vị, entity accuracy, punctuation F1, first-token latency, release-to-final latency. Tách metrics SMART vs VERBATIM vì một số thay đổi (bỏ từ đệm) là hành vi cố ý.

### 11.2 Integration matrix
- Desktop: Notepad, Word, Excel textbox, Gmail web, Zalo PC, Teams/Slack, VS Code, Chrome, terminal, app elevated, màn hình khóa, Unikey/EVKey, nhiều màn hình, desktop sleep/wake.
- Android: Gboard + Zalo, Gmail, Chrome, Messages, Notes, chat, URL bar, phần mềm ngân hàng, password/OTP, landscape, split-screen, foldable, Bluetooth, OEM battery saver.
- macOS: Mail, Notes, Safari, Office, password fields, accessibility permission revoke.
- Linux: GNOME X11/Wayland, KDE X11/Wayland, compositor hotkeys, clipboard utilities.
- iOS: Notes/Safari/Messages, secure fields, custom keyboard blocked apps, return-to-host failure.

### 11.3 Failure injection / regression
- 401/403 key revoked, 429 quota, 5xx Google, WebSocket close 1006, packet delay, WIFI->LTE, mic denied, device unplug, pause >2s, user presses cancel at moment final arrives, focus changed, app closes mid-session, clipboard modified by external user, 10min boundary, copy/paste race, service killed/restarted, OS updates.
- Assertion MUST: cancelled session **never** inserts, unknown commit **never auto-retries**, secure app **never** records silently, final text not duplicated, original content not erased.
- 1000 randomized transitions for FSM tests + property-based tests of transcript assembler, with mock WSS and targeted editor simulation.

### 11.4 Mục tiêu cần đo (không phải số đã đạt)
- Warm hotkey->capture p95 ≤350ms trên máy test; audio start cue chính xác.
- First interim ≤1.2s p95 và final after end ≤1.5s p95 trên mạng test xác định (không cam kết mọi mạng).
- Supported editor insertion success ≥99% trong matrix; **0** silent overwrite và **0** unexpected double insertion ở regression suite.
- Battery/memory: đo 30 phút idle + 10 phút dictation; không tuyên bố giới hạn RAM trước khi benchmark.
- Accessibility: VoiceOver/TalkBack; nút ít nhất 48dp trên Android; high contrast, keyboard nav.
- Latency+cost+upload bytes per minute ghi lại theo model release/version.

## 12. ROADMAP / ESTIMATE

Ước tính cho nhóm **2–3 kỹ sư** có kinh nghiệm Rust/native mobile, làm song song; chỉ tham khảo, cần sửa sau P0:

| Phase | Nội dung | Ước tính | Go/no-go |
|---|---|---|---|
| P0 (Spike) | REA/source map, Gemini WSS, Windows insert, Android bubble+IME, auth feasibility | 2–3 tuần | POC mỗi luồng & report rủi ro |
| P1 (MVP) | Rust core, Tauri UI, Windows + Android, config, security, clipboard-safe insertion | 6–9 tuần | 20 user pilot và QA matrix |
| P2 | macOS/Linux, styles/snippets/dictionary, quality & cost | 4–8 tuần | signed cross-platform beta |
| P3 | iOS experimental, Command Mode, billing, enterprise audit, release | 6–12+ tuần | Apple/Play acceptance |

Không làm mọi tính năng cùng lúc. Song song hợp lý: Dev A voice-core/WSS; Dev B Windows+macOS/Linux; Dev C Android native + Play compliance; UX/QA chia sẻ xuyên các phase.

### Epic/ownership
- E0 REA & Competitor Evidence (Research engineer)
- E1 Audio Capture/Streaming (Core engineer)
- E2 Auth/Security/Cost (Backend/security)
- E3 Target-safe Insertion Windows (Platform)
- E4 Android Bubble/IME (Platform)
- E5 Tauri UX/Onboarding/Settings (Frontend/UX)
- E6 macOS/Linux (Platform)
- E7 iOS extension feasibility (Native Apple)
- E8 QA/CI/Release (QA/DevOps)
- E9 Command Mode/Snippets/Profiles (Core/Product)

## 13. CI/CD, BUILDS, DISTRIBUTION

- GitHub Actions runner: `windows-latest`, `macos-latest`, `ubuntu-latest`; Android Gradle build using Java/NDK/Rust cross-compile; iOS builds require macOS Xcode and provisioning.
- Lock Cargo/JS/Gradle dependencies. Static tests + contract tests every PR. Native integration on actual runners; external app UI tests require dedicated test VMs/devices.
- Packaging: Windows signed MSI/EXE; macOS signed/notarized DMG; Linux AppImage/deb/rpm as supported by dependencies; Android AAB signed/play review; iOS TestFlight/App Store subject to entitlement/policy.
- Updater signed metadata and rollback; feature flags/kill switch for experimental injection; release channels alpha/beta/stable.
- SBOM (software bill of materials), release hashes SHA256, source provenance, changelog, privacy documentation.
- Never include Google API key in CI artifacts/build output. Prod token broker secrets use cloud secret manager.

## 14. PRODUCT RISKS / MITIGATIONS

| Risk | Severity | Mitigation/Gate |
|---|---|---|
| Android Play rejects Accessibility use | CRITICAL | policy review early; clear disclosure; fallback IME |
| Wrong field/accidental overwrite | CRITICAL | focus guard, no ACTION_SET_TEXT default, copy fallback |
| Token leakage/abuse costs | HIGH | restricted ephemeral token + quotas + auth; BYOK vault |
| iOS keyboard microphone impossible | CRITICAL for iOS UX | main app copy flow; do not promise automatic transcription everywhere |
| Gemini live 10-min cap | HIGH | finalize + explicit rollover with dedup and UI |
| Network offline/no coverage | HIGH | instant error, edit/copy confirmed text; no local ASR assumed |
| Paste race clipboard restoration | HIGH | clipboard sequence guard, measured delay/ack, regression |
| Model introduces factual errors | HIGH for medical/finance | literal profile; no auto-edits numbers; human review |
| Tauri mobile/service background bugs | HIGH | P0 JNI engine from Android service; Kotlin fallback |
| Linux Wayland incompatibility | MEDIUM/HIGH | portal/compositor matrix, copy fallback |
| High data use on cellular | MEDIUM | real-time mobile data meter, user data mode & warning |
| Privacy/compliance for patient text | HIGH | paid tier/agreements assessment; data minimization & consent |

## 15. USER ACCEPTANCE CRITERIA — MẪU

**US-WIN-01** Windows: Khi đang gõ Gmail trong Chrome, giữ Ctrl+Space, nói “Chào anh, tôi xác nhận lịch hẹn ngày thứ tư.”, buông phím; app ghi đúng câu vào cùng ô, không gửi mail, không làm mất clipboard cũ; nếu ô focus đổi, KHÔNG tự dán.

**US-WIN-02** Ctrl+Space bị Unikey/IME chiếm: onboarding hiển thị conflict, user chọn tổ hợp khác; app không đăng ký phím bất thành mà vẫn nói “sẵn sàng”.

**US-AND-01** Android: Gboard đang bật, bubble xuất hiện trong ô nhắn tin bình thường; tap nói -> final chèn vào chỗ con trỏ. Bubble ẩn khi chuyển vào password/OTP. Hỗ trợ X hủy.

**US-AND-02** Android: app không cho paste hoặc Accessibility service tắt; user nhận Copy fallback, hướng dẫn sửa quyền, không mất transcript trong khi popup đang mở.

**US-ASR-01** Nói “bệnh nhân dùng 5 mg, à không 50 mg”; mode SMART chỉ nhận đúng ngữ cảnh theo kết quả model nhưng UI cho xem preview, unit guard không tự đổi số sau khi model trả final.

**US-SEC-01** Thu hồi mic giữa phiên: stop, báo lỗi; không crash hoặc ghi âm tiếp nền; không chèn đoạn chưa final.

**US-SESSION-01** Ngắt WebSocket ở 9:59 và reopen: không tự chèn hai lần một câu; chỉ bắt đầu phiên mới khi trạng thái cũ đã safe-finalized hoặc user xác nhận.

**US-COST-01** Người dùng xem phút dùng, có cảnh báo 80% budget; vượt budget thì hỏi xác nhận trước mở phiên mới.

## 16. TIÊU CHÍ BÀN GIAO CHO CODING AGENT

Mỗi issue phải có: Goal, user story, precise acceptance, API contract, test fixture, affected platform, security/permission check, rollback path, measured result and PR evidence. Mỗi issue chưa được merge nếu chỉ chạy unit test bằng mock nhưng chưa có platform integration cần thiết.

**Thứ tự agent:** Research/REA → System architect → Core engineer → Windows/native → Android native → UX/frontend → QA/security → Release. Handoff giữa các agent bằng evidence files/ADR/PR, không dựa vào ký ức chat. Không bắt agent thay đổi kiến trúc lớn nếu chưa tạo ADR mới.

### Phase 0 Go/No-Go Checklist

- [ ] REA chính thức cài/chạy trên Node tương thích; có doctor output.
- [ ] Handy source audit có path/function/commit và license notice.
- [ ] Wispr public UX audit + (nếu có legal binaries) REA evidence manifest/desktop.
- [ ] Gemini API key riêng test được audio streaming và interim/final tiếng Việt.
- [ ] Windows focus-safe paste không làm mất clipboard, không tự gửi.
- [ ] Android bubble works trên ít nhất 2 OEM; field exclusion và Play policy được xác minh.
- [ ] Android IME insert trực tiếp một câu hoàn chỉnh qua InputConnection.
- [ ] Rust core chạy từ Android service khi Tauri UI không foreground hoặc có fallback kế hoạch.
- [ ] Security consent and paid-tier data policy reviewed.
- [ ] Có benchmark latency/memory/cost thực tế trước khi công bố quảng cáo.

## 17. NGUỒN ĐÃ KIỂM TRA (LẬP KẾ HOẠCH, KHÔNG PHẢI REA EVIDENCE)

- REA official: https://github.com/morluto/rea
- REA installation/doctor: https://github.com/morluto/rea/blob/main/docs/getting-started/installation.md
- REA desktop package inspection: https://github.com/morluto/rea/blob/main/docs/desktop-applications.md
- REA Android: https://github.com/morluto/rea/blob/main/docs/guides/android/android-analysis.md
- Handy source + license: https://github.com/cjpais/Handy
- Handy settings source: https://github.com/cjpais/Handy/blob/main/src-tauri/src/settings.rs
- Handy shortcut source: https://github.com/cjpais/Handy/blob/main/src-tauri/src/shortcut/mod.rs
- Handy general: https://handy.computer/docs/general
- Handy paste methods: https://handy.computer/docs/paste-methods
- Wispr Android setup: https://docs.wisprflow.ai/articles/8858845757-setup-wispr-flow-on-android-android-settings
- Wispr Command: https://docs.wisprflow.ai/articles/4816967992-how-to-use-command-mode
- Wispr snippets: https://docs.wisprflow.ai/articles/5784437944-create-and-use-snippets
- Wispr style: https://docs.wisprflow.ai/articles/2368263928-how-to-setup-flow-styles
- Gemini Live: https://ai.google.dev/gemini-api/docs/live-api/live-transcribe
- Gemini ephemeral tokens: https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens
- Gemini price: https://ai.google.dev/gemini-api/docs/pricing
- Tauri mobile plugins: https://v2.tauri.app/develop/plugins/develop-mobile/
- Android IME: https://developer.android.com/develop/ui/views/touch-and-input/creating-input-method
- Android Accessibility SET_TEXT: https://developer.android.com/reference/android/view/accessibility/AccessibilityNodeInfo.AccessibilityAction
- Google Play Accessibility policy: https://support.google.com/googleplay/android-developer/answer/10964491
- Apple keyboard limits: https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/CustomKeyboard.html

**Kết luận:** Nên đi tiếp P0 theo thứ tự network+insertion+Android policy; lựa chọn Tauri 2/Rust làm bản chính, một core dùng chung, native adapters riêng, ưu tiên tốc độ, an toàn nhập văn bản, trải nghiệm đơn giản hơn việc chạy nhiều model cục bộ.
