# FlowType by bsquochoainew

Ứng dụng đọc chính tả cho Windows: giữ (hoặc bấm) phím tắt rồi nói → Gemini Live chuyển giọng thành chữ → (tùy chọn) Biên tập AI → dán vào ô đang gõ.

| Thư mục | Bản | Ghi chú |
|---|---|---|
| [`app-tauri/`](app-tauri/README.md) | **Tauri 2 + Rust + WebView2 — bản chính** (v0.6.0) | exe ~4 MB. `npm run help` để xem các lệnh |
| `app/` | Electron (v0.5.0) | Giao diện `app/src` dùng chung cho cả hai bản. Bản Electron cuối: nhánh `electron`, tag `electron-v0.5.0-final` |

Phần dưới là gói đặc tả ban đầu (handover package).

---

# FlowType — handover package

The main file is `MASTER_PLAN.md` (Vietnamese). The package is a product-and-engineering specification only; it does not contain a working application, tested REA evidence, or proprietary competitor binaries.

## Contents
- `MASTER_PLAN.md` — architecture, UX, security, platforms, requirements, risks, release and acceptance tests.
- `scripts/rea_readiness.ps1` — REA CLI diagnostics and **dry-run** MCP setup.
- `scripts/rea_readonly_audit.ps1` — evidence-generating, read-only CLI analysis of a selected directory/JS artifact/authorized APK.
- `qa/EVIDENCE_TEMPLATE.md` — provenance and evidence standard.
- `backlog/epics.csv` — backlog by priority, dependencies, estimate and acceptance.

## Quick use (Windows)
1. Install a supported Node.js version; run `node --version` (REA needs 22.23.4+/24.22.1+/26.12.1+ in supported major lines).
2. In PowerShell, run `./scripts/rea_readiness.ps1 -Client codex` or `-Client hermes`. Internet/npm access is needed on first run.
3. Obtain target apps legitimately and only under their license. Never use cracked binaries.
4. Run `./scripts/rea_readonly_audit.ps1 -Kind desktop -TargetPath 'C:\Program Files\YourApp'`.
5. Review `rea-results/*.json` and fill `qa/EVIDENCE_TEMPLATE.md`. A directory scan cannot prove runtime behavior. Run actual UI/device tests too.
6. Hand `MASTER_PLAN.md` + evidence records to coding agent; start with Phase P0.

PowerShell execution policy may require opening the script in a permitted developer environment. The scripts intentionally do not change execution policy. `npx -y` may download and cache a package locally on first use, so review the official npm source before running.
