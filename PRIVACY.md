# Chính sách quyền riêng tư — FlowType (Android)

*Cập nhật: 17/12/2026* · [English below](#privacy-policy--flowtype-android)

FlowType là bàn phím Android (dựa trên HeliBoard, mã nguồn mở) có thêm tính năng **nói thay gõ** và **biên tập bằng AI** qua Google Gemini, dùng **API key của chính bạn**.

## Dữ liệu nào rời khỏi điện thoại, khi nào

| Dữ liệu | Khi nào gửi | Gửi tới đâu |
|---|---|---|
| Âm thanh giọng nói | **Chỉ khi bạn chạm 🎤** và trong lúc đang nghe | Google Gemini API (Live API), bằng API key của bạn |
| Đoạn chữ cần biên tập / dịch | Chỉ khi bạn bật **✨ AI** hoặc dùng mục **✨ FlowType** khi bôi đen chữ | Google Gemini API, bằng API key của bạn |
| API key | Khi kiểm tra key lúc bạn bấm Lưu và khi gọi Gemini | Google (generativelanguage.googleapis.com) |

Mọi kết nối đều mã hóa (HTTPS/WSS). Việc Google xử lý dữ liệu theo [Điều khoản Gemini API](https://ai.google.dev/gemini-api/terms) và [Chính sách quyền riêng tư của Google](https://policies.google.com/privacy).

## Dữ liệu chỉ nằm trên máy

- **Những gì bạn gõ bằng phím**: không bao giờ được gửi đi. Từ điển cá nhân, lịch sử gợi ý từ và lịch sử clipboard chỉ lưu trên máy.
- **API key**: mã hóa bằng Android Keystore (AES-256-GCM), không bao giờ được ghi vào log.
- Cài đặt của ứng dụng.

## Những gì FlowType không làm

- Không có máy chủ riêng; nhà phát triển **không nhận** bất kỳ dữ liệu nào của bạn.
- Không quảng cáo, không phân tích hành vi (analytics), không theo dõi, không bán dữ liệu.
- Không bật micro khi bạn chưa chạm 🎤 (trừ khi bạn tự bật tùy chọn “Tự nghe ngay khi mở bàn phím”; ô mật khẩu không bao giờ bật micro).

## Quyền ứng dụng

- **Micro (RECORD_AUDIO)**: để nói thay gõ.
- **Internet**: để gửi âm thanh / chữ tới Gemini khi bạn yêu cầu.

## Xóa dữ liệu

Gỡ ứng dụng hoặc vào *Cài đặt → Ứng dụng → FlowType → Bộ nhớ → Xóa dữ liệu* sẽ xóa toàn bộ dữ liệu trên máy (gồm API key).

## Liên hệ

Mở issue tại https://github.com/drquochoai/Flowtype-by-bsquochoainew/issues

---

# Privacy Policy — FlowType (Android)

*Updated: 2026-12-17*

FlowType is an Android keyboard (based on the open-source HeliBoard) with **voice typing** and **AI editing** via Google Gemini, using **your own API key**.

**Leaves the device only when you ask:** voice audio (only while dictating after you tap 🎤) and text you choose to AI-edit / translate (✨ AI or the “✨ FlowType” text-selection action) are sent over HTTPS/WSS to the Google Gemini API with your API key. Google processes it under the [Gemini API terms](https://ai.google.dev/gemini-api/terms) and [Google Privacy Policy](https://policies.google.com/privacy).

**Stays on the device:** everything you type with the keys (never transmitted), personal dictionary, word history, clipboard history, settings, and your API key (encrypted with Android Keystore, never logged).

**FlowType does not:** run its own servers or receive any of your data, show ads, use analytics or tracking, or sell data. The microphone is used only after you tap 🎤 (or if you enable “listen when the keyboard opens”; never in password fields).

**Permissions:** microphone (voice typing), internet (Gemini requests you start).

**Delete data:** uninstall, or Settings → Apps → FlowType → Storage → Clear data.

**Contact:** https://github.com/drquochoai/Flowtype-by-bsquochoainew/issues
