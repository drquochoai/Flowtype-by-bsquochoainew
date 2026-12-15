// FlowType main window: hosts the dictation engine (runs even while the
// window is hidden in the tray) + a sidebar app: dictation, hotkey, AI
// editing (Gemma), audio & insertion, history (RAM only), logs, settings.

import { writeValue, readValue, onChange, onInput, optionsHtml, button, setDisabled, tip, tipOptions, installTips } from "./ui"; // UI kit first: app.css overrides its theme
import "./app.css";
import { LANGS, KEEP, findLang } from "../engine/langs";

/** sl-option values cannot be empty: stands for "system default microphone". */
const SYS_MIC = "__sys";
import type { AppConfig, HotkeyStatus, LogLine, MetricsResponse, PublicConfig, RecentDictation, Stat } from "../bridge";
import { Engine, type DictationResult, type EngineSnapshot } from "../engine/engine";
import { Recorder } from "../engine/recorder";
import { LiveTranscriber } from "../engine/live";
import { PcmPlayer } from "../engine/pcm-player";
import { countWords } from "../engine/text";
import { installGlobalErrorLogging, log, setLogText } from "../engine/log";
import {
  DEFAULT_CHAIN,
  DEFAULT_POLISH_PROMPT,
  POLISH_MODELS,
  PROMPT_PRESETS,
  RECOMMENDED_MODEL,
  listTextModels,
  modelHealth,
  onHealthChange,
  polishText,
  type ModelOption,
  type PolishOptions,
  type PolishProgress,
  type PolishResult,
} from "../engine/polish";
import { FORMAT_OPTIONS, render, type Rendered } from "../engine/format";
import { analyzeReport } from "../engine/insights";
import { keyPool } from "../engine/keypool";
import { analyze, planPieces, FileJob, LiveFileJob, type PcmSource } from "../engine/media";
import { toSrt, toSubtitleCues } from "../engine/subtitles";
import { keysCardHtml, initKeysCard } from "./keys-page";
import { mediaPageHtml, initMediaPage } from "./media-page";

const bridge = window.flowtype;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => Array.from(document.querySelectorAll<T>(sel));

let pub: PublicConfig | null = null;
let apiKey = "";
interface HistoryItem {
  text: string;
  raw?: string; // original transcript when Gemma edited it
  html?: string; // rich version (AI formatting)
  at: Date;
  polishMs?: number;
  /** AI edit failed (reason) — the item holds the original */
  failed?: string;
}
const history: HistoryItem[] = []; // RAM only — never persisted (§7.2)
let sessionSentMs = 0;
let sessionCapturedMs = 0;
let sessionPolishTokens = 0;

const cfg = (): AppConfig => pub!.config;

// ---------------------------------------------------------------- engine
const engineConfig = () => ({
  live: {
    apiKey,
    model: cfg().model,
    advanced: cfg().advanced,
    transcribeMode: cfg().transcribeMode,
    vocab: cfg()
      .vocab.split(/[,\n]/)
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 1000),
  },
  deviceId: cfg().deviceId,
  silenceFilter: cfg().silenceFilter,
  tailMs: Number(cfg().tailMs ?? 350),
});
// The "start" cue plays when the mic is REALLY capturing (first frame), not at
// key-press: speaking on the beep can no longer lose the first word.
const onMicLive = () => {
  if (cfg().sound) cue(880);
};
const engine = new Engine(engineConfig, { onState, onLevel, onResult, onMicLive });

// ---------------------------------------------------------------- layout
const PAGES = [
  { id: "home", icon: "🎙", label: "Đọc chính tả" },
  { id: "hotkey", icon: "⌨", label: "Phím tắt" },
  { id: "polish", icon: "✨", label: "Biên tập AI" },
  { id: "media", icon: "🎞", label: "Âm thanh & Video" },
  { id: "audio", icon: "🎧", label: "Ghi âm & chèn" },
  { id: "history", icon: "🕘", label: "Lịch sử" },
  { id: "insights", icon: "📈", label: "Hiệu năng" },
  { id: "logs", icon: "🧾", label: "Nhật ký" },
  { id: "settings", icon: "⚙", label: "Cài đặt" },
] as const;
type PageId = (typeof PAGES)[number]["id"];

const sw = (key: keyof AppConfig, label: string, tipHtml = "", extra = "") => `
  <div class="sw-row" ${extra}>
    <span class="sw-text">${label}${tipHtml ? tip(tipHtml) : ""}</span>
    <sl-switch data-cfg="${key}"></sl-switch>
  </div>`;
/** Field label with an optional ⓘ. */
const lbl = (text: string, tipHtml = "") => `<label>${text}${tipHtml ? tip(tipHtml) : ""}</label>`;
/** Card title with an optional ⓘ. */
const ttl = (text: string, tipHtml = "", extra = "") => `<div class="card-title">${text}${tipHtml ? tip(tipHtml) : ""}${extra}</div>`;

const langOptions = () =>
  `<sl-option value="${KEEP}">Giữ nguyên ngôn ngữ đã nói</sl-option><sl-divider></sl-divider>` +
  LANGS.map((l) => `<sl-option value="${l.code}">${l.label}</sl-option>`).join("");

/** What each AI-edit style does (shown in the ⓘ next to "Phong cách"). */
const PRESET_HINTS: Record<string, string> = {
  default: "Sửa ngữ pháp, dấu câu, bỏ từ đệm — giữ nguyên ý và giọng văn của bạn. Hợp với hầu hết trường hợp.",
  formal: "Như Chuẩn hóa, thêm văn phong lịch sự, trang trọng cho email, công văn.",
  bullets: "Nhiều ý → danh sách gạch đầu dòng ngắn gọn. Một ý → câu bình thường.",
  light: "Chỉ thêm dấu câu, viết hoa, sửa lỗi chính tả rõ ràng. Không đổi từ ngữ.",
};

/** Every explanation of the app, shown behind ⓘ icons. */
const T = {
  autoPaste:
    "Nói xong, chữ được dán thẳng vào ô bạn đang gõ (Word, Zalo, Chrome…).<br>Chỉ dán khi cửa sổ đích vẫn là cửa sổ lúc bạn bắt đầu nói. Nếu bạn đã chuyển sang cửa sổ khác, chữ được giữ lại để bạn tự chọn chỗ dán.",
  polish:
    "Trước khi chèn, AI đọc lại câu bạn nói và:<ul><li>sửa ngữ pháp, chính tả</li><li>thêm dấu câu, ngắt đoạn</li><li>bỏ từ đệm, câu nói vấp (ừ, à, thì là…)</li><li>dịch nếu bạn chọn ngôn ngữ khác</li></ul>Chậm hơn khoảng 1–3 giây. Dùng chung API key AI Studio.",
  silence: "Chỉ gửi những đoạn có tiếng nói lên Gemini, bỏ khoảng lặng. Tiết kiệm hạn mức, ít nhiễu. <b>Nên bật.</b>",
  sound: "Bíp khi micro <b>thật sự</b> bắt đầu thu (nói ngay sau tiếng bíp là không mất chữ) và khi có kết quả.",
  lang:
    "Ngôn ngữ của văn bản được chèn.<ul><li><b>Giữ nguyên</b>: không dịch.</li><li>Chọn ngôn ngữ khác: AI biên tập rồi viết lại bằng ngôn ngữ đó (vd. nói tiếng Việt, chèn tiếng Anh).</li></ul>Cần bật <b>Biên tập bằng AI</b>. Tiếng Ả Rập, Do Thái, Ba Tư được dán theo chiều phải → trái.",
  hotkeys:
    "Bấm phím này khi con trỏ đang ở bất kỳ ô nhập nào để nói.<ul><li>Bật được nhiều phím cùng lúc, phím nào cũng bắt đầu đọc.</li><li><kbd>Esc</kbd>: hủy lần đọc.</li><li>Khi AI đang biên tập: <kbd>Esc</kbd> bỏ qua, chèn bản gốc.</li></ul>Chấm <b class='ok'>xanh</b> = hoạt động · <b class='warn'>vàng</b> = ứng dụng khác cũng dùng phím này · <b class='bad'>đỏ</b> = không đăng ký được.",
  addKey:
    "Bấm <b>Ghi phím</b> rồi nhấn tổ hợp muốn dùng, hoặc gõ tên phím rồi Enter: <code>Ctrl+Alt+D</code>, <code>Ctrl+Shift+F12</code>, <code>AltRight</code>.<br>Bấm một phím gợi ý ở trên để bật nó. Tối đa 8 phím bật cùng lúc.",
  menuHk:
    "Khi đang nói, thanh nổi có hàng nút <b>Gốc</b> (không biên tập) · <b>✨ AI</b> (biên tập, giữ ngôn ngữ) · <b>→ English</b>… (biên tập + dịch). Rê chuột vào và bấm, hoặc bấm phím này để mở menu rồi chọn bằng phím số <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd>…<br>Lựa chọn được lưu cho các lần sau. Menu khay hệ thống (chuột phải biểu tượng FlowType) cũng có mục <b>Đầu ra</b>.",
  quickHk:
    "Bôi đen một đoạn văn ở bất kỳ đâu rồi bấm phím này: FlowType tự sao chép, nhờ AI biên tập (theo cài đặt <b>Biên tập AI</b>) và dán đè lên. Bản đã biên tập ở lại trong clipboard.<ul><li>Không bôi đen gì → biên tập đoạn đang có trong clipboard.</li><li><kbd>Esc</kbd> để hủy.</li><li>Chạy được cả khi Biên tập AI cho đọc chính tả đang tắt.</li></ul>",
  tryIt: "Gõ hoặc dán một câu nói lộn xộn rồi bấm <b>Thử</b> để xem AI sửa thế nào với cài đặt hiện tại. Không chèn đi đâu cả.",
  parallel:
    "Văn bản được gửi cùng lúc cho các model đầu danh sách. Model nào trả xong trước thì dùng, các model còn lại <b>bị hủy ngay</b>.<ul><li><b>1</b>: tiết kiệm lượt dùng.</li><li><b>2</b>: nhanh và ổn định (khuyên dùng).</li><li><b>3</b>: nhanh nhất khi máy chủ hay quá tải.</li></ul>Nếu sau 3,5 s chưa model nào trả chữ, ứng dụng gửi thêm một model.",
  chain:
    "Thứ tự model được thử. Model báo quá tải được thay ngay bằng model kế tiếp và tạm bỏ qua ở các lần sau.<br>Hạn mức miễn phí <b>mỗi key</b>: Flash-Lite 15 lượt/phút, 500/ngày · Gemma 30/phút, 14.400/ngày · Gemini Flash 5/phút, 20/ngày. Một key hết lượt → tự chuyển key khác; mọi key hết lượt → chuyển model kế tiếp.",
  thinking:
    "<dl><dt>Không (khuyên dùng)</dt><dd>Nhanh, ~2 giây. Đủ tốt cho văn bản đọc chính tả.</dd><dt>Có</dt><dd>AI “suy nghĩ” trước khi viết: kỹ hơn nhưng chậm 15 giây trở lên.</dd></dl>",
  prompt:
    "Yêu cầu gửi cho AI mỗi lần biên tập. Văn bản bạn nói được gửi kèm trong thẻ <code>&lt;transcript&gt;…&lt;/transcript&gt;</code>.<br>Chọn <b>Phong cách</b> ở trên là cách dễ nhất; chỉ sửa ở đây khi muốn yêu cầu riêng (vd. “luôn xưng em”, “viết theo văn phong y khoa”).",
  quickLangs: "Các ngôn ngữ hiện thành nút <b>→ English</b>, <b>→ 中文</b>… trên thanh nổi khi đang nói, trong menu phím tắt và menu khay. Tối đa 6.",
  mic: "Micro dùng để đọc chính tả. <b>Mặc định hệ thống</b> = theo cài đặt âm thanh của Windows.",
  warmSec: "Sau mỗi lần đọc, micro được giữ mở thêm bao lâu (chế độ Thông minh). Đọc lần tiếp theo trong khoảng này sẽ bắt đầu tức thì.",
  tail: "Sau khi bạn dừng, vẫn thu thêm một chút để không cụt chữ cuối.<br><b>350 ms</b> là cân bằng tốt. Tăng nếu hay mất chữ cuối, giảm để chèn nhanh hơn.",
  overlayPos:
    "Thanh nhỏ hiện chữ trực tiếp khi bạn nói, trên màn hình đang có con trỏ chuột.<br>Nếu nó che ô đang gõ: chuyển lên trên, sang góc, chọn <b>Thu gọn</b>, hoặc chọn <b>Tùy chỉnh</b> rồi kéo tới chỗ trống.",
  margin: "Khoảng cách từ thanh trạng thái tới mép màn hình (không áp dụng khi vị trí là Tùy chỉnh).",
  restoreClip: "FlowType dán chữ bằng clipboard. Bật = sau khi dán, trả lại nội dung bạn đã sao chép trước đó.",
  trailing: "Thêm một dấu cách sau câu vừa chèn để nói tiếp liền mạch. Không thêm sau danh sách hay nhiều đoạn văn.",
  history:
    "30 lần đọc gần nhất, <b>chỉ trong RAM</b> — mất khi thoát ứng dụng.<ul><li>Bấm vào dòng đã biên tập để xem bản gốc.</li><li><b>✨ Biên tập lại</b>: gửi lại cho AI rồi sao chép kết quả.</li></ul>",
  last:
    "<dl><dt>Đã ghi</dt><dd>Thời lượng micro thu.</dd><dt>Gửi lên Gemini</dt><dd>Phần có tiếng nói thực sự được gửi.</dd><dt>Lọc lặng tiết kiệm</dt><dd>Phần im lặng không phải gửi.</dd><dt>Kết nối</dt><dd>Thời gian mở phiên Gemini Live (âm thanh được đệm, không mất chữ).</dd><dt>Dừng → có chữ</dt><dd>Từ lúc bạn dừng nói tới khi có chữ cuối.</dd><dt>Biên tập AI</dt><dd>Thời gian AI sửa câu.</dd></dl>",
  overview:
    "Tính trên tối đa 500 lần đọc gần nhất ghi trong nhật ký hiệu năng.<ul><li><b>Trung vị</b>: một nửa số lần nhanh hơn số này. <b>p90</b>: 9/10 lần nhanh hơn.</li><li><b>Thời gian chờ</b> = dừng nói → chữ được chèn (gồm biên tập AI và dán).</li><li><b>Tiết kiệm</b> ước tính so với gõ phím 40 từ/phút.</li></ul>",
  recent: "Số đo thật của từng lần đọc (mới nhất ở trên). “–” = không đo được hoặc không dùng. “✗” ở cột AI = biên tập lỗi, đã dùng bản gốc. Micro ấm được đánh dấu 🔥.",
  metrics: "Mỗi lần đọc lưu 1 dòng số liệu (thời gian, kết quả, cài đặt) trên máy này — <b>không</b> lưu chữ, âm thanh hay API key. Giữ 90 ngày.",
  aiAnalyze: "Chỉ báo cáo số liệu tổng hợp được gửi tới Gemini (dùng API key của bạn) — không có nội dung văn bản.",
  sugg: "Gợi ý tự động dựa trên số liệu của bạn. Bấm <b>Áp dụng</b> để đổi cài đặt tương ứng.",
  model: "Model chuyển giọng nói thành chữ theo thời gian thực. Chỉ đổi khi Google ra model mới.",
  vertex: "Chỉ dùng với Vertex AI. Key AI Studio sẽ <b>từ chối</b> các tùy chọn này.<dl><dt>SMART</dt><dd>Bỏ từ đệm.</dd><dt>VERBATIM</dt><dd>Nguyên văn từng chữ.</dd></dl>",
  privacy:
    "<ul><li>Micro chỉ thu khi bạn dùng phím tắt / nút micro. Với “micro ấm”, luồng micro giữ mở nhưng chỉ 0,25 s gần nhất nằm trong RAM và bị ghi đè liên tục — không gửi, không lưu.</li><li>Âm thanh gửi tới Google Gemini Live; nếu bật biên tập, văn bản gửi tới model AI đã chọn. File ở trang Âm thanh &amp; Video được gửi tới Gemini để phiên âm.</li><li>Không lưu âm thanh. Lịch sử chỉ trong RAM. Log không chứa nội dung trừ khi bạn bật.</li><li>Nhật ký hiệu năng chỉ có số liệu, lưu trên máy — tắt được ở trang Hiệu năng.</li></ul>",
  adv: "<dl><dt>Cơ bản</dt><dd>Chỉ hiện các cài đặt thường dùng — đủ cho hầu hết mọi người.</dd><dt>Nâng cao</dt><dd>Hiện thêm: mô hình AI, yêu cầu riêng cho AI, tinh chỉnh micro, hạn mức, trang Nhật ký…</dd></dl>",
};

const ADV_TAG = ' <span class="adv-tag">Nâng cao</span>';

function mount(): void {
  document.body.innerHTML = `
  <div id="shell">
    <nav class="side">
      <div class="brand"><div class="logo">F</div><div class="brand-text"><b>FlowType</b><small class="author">by bsquochoainew</small><small>Nói là thành chữ</small></div></div>
      <div class="nav">
        ${PAGES.map((p) => `<button class="nav-item" data-nav="${p.id}" title="${p.label}" ${p.id === "logs" ? "data-adv" : ""}><span class="ni">${p.icon}</span><span class="nl">${p.label}</span></button>`).join("")}
      </div>
      <div class="side-foot">
        <div class="hk-mini" id="hk-mini"></div>
      </div>
    </nav>

    <main class="content">
      <header class="topbar">
        <h1 id="page-title"></h1>
        <div class="top-tools">
          <span class="adv-wrap"><sl-switch id="adv-toggle" size="small">Nâng cao</sl-switch>${tip(T.adv)}</span>
          <div class="status-chip" id="chip"><span class="dot"></span><span id="chip-text">Sẵn sàng</span></div>
        </div>
      </header>
      <div id="banner"></div>

      <!-- ============ HOME ============ -->
      <section class="page" data-page="home">
        <div class="card hero">
          <div class="hk-line" id="hk-line"></div>
          <div class="hk-status" id="hk-status"></div>
          <div class="hero-row">
            <button id="mic" class="mic-btn" aria-label="Giữ để thử nói">
              <span class="ico">🎙</span><span id="mic-label">Giữ để thử</span>
            </button>
            <div class="hero-side">
              <div class="meter"><span id="level"></span></div>
              <div class="transcript" id="transcript"><span id="t-text"></span><span id="t-preview" class="preview"></span><span id="t-ph" class="placeholder">Đặt con trỏ vào ô nhập bất kỳ, bấm phím tắt và nói — hoặc giữ nút micro để thử tại đây.</span></div>
              <div class="polish-note" id="polish-note" hidden></div>
              <div class="row">
                <sl-button id="copy" variant="primary" disabled>📋 Sao chép</sl-button>
                <sl-button id="clear" variant="text" disabled>Xóa</sl-button>
                <span class="words" id="words"></span>
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          ${ttl("Bật nhanh")}
          <div class="quick">
            ${sw("autoPaste", "Tự dán vào ô đang gõ", T.autoPaste)}
            ${sw("polish", "✨ Biên tập bằng AI", T.polish)}
            ${sw("silenceFilter", "Lọc khoảng lặng", T.silence)}
            ${sw("sound", "Âm báo", T.sound)}
          </div>
          <div class="field quick-lang" id="home-lang">
            ${lbl("🌐 Ngôn ngữ kết quả", T.lang)}
            <sl-select data-cfg="polishLang" hoist>${langOptions()}</sl-select>
          </div>
        </div>
      </section>

      <!-- ============ HOTKEY ============ -->
      <section class="page" data-page="hotkey">
        <div class="card">
          ${ttl("Phím đọc chính tả", T.hotkeys)}
          <div class="hk-active" id="hk-active"></div>
          <div class="hk-status" id="hk-status-2"></div>
          <div class="field">
            ${lbl(
              "Cách dùng phím",
              tipOptions(
                "",
                [
                  { title: "Bấm bật / tắt (mặc định)", hint: "Bấm một lần để bắt đầu nói, bấm lần nữa để chèn chữ. Hợp khi nói dài, không phải giữ tay." },
                  { title: "Giữ để nói", hint: "Giữ phím trong lúc nói, buông ra là chèn. Nhanh cho câu ngắn." },
                ],
                "Phím một mình như <kbd>Ctrl phải</kbd>: nếu bạn nhấn thêm phím khác (vd. Ctrl phải + C), FlowType hiểu là phím tắt thường và tự hủy.",
              ),
            )}
            <sl-radio-group data-cfg="mode" size="small">
              <sl-radio-button value="toggle">Bấm bật / tắt</sl-radio-button>
              <sl-radio-button value="hold">Giữ để nói</sl-radio-button>
            </sl-radio-group>
          </div>
          <sl-details class="more" id="hk-more" summary="Thêm hoặc đổi phím">
            <div class="hk-sugg" id="hk-sugg"></div>
            <div class="row nowrap hk-add">
              <sl-button id="hk-record" variant="primary" size="small">⏺ Ghi phím</sl-button>
              <sl-input id="hk-text" class="grow" size="small" spellcheck="false" placeholder="hoặc gõ: Ctrl+Alt+D"></sl-input>
              <sl-button id="hk-apply" size="small">Thêm</sl-button>
              ${tip(T.addKey)}
            </div>
          </sl-details>
          <div class="small hk-err" id="hk-err"></div>
        </div>

        <div class="card">
          ${ttl("Phím phụ")}
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-name">Menu chọn nhanh: dịch hay không${tip(T.menuHk)}</span>
              <span class="kv-keys" id="menu-hk-keys"></span>
              <sl-button size="small" data-rec="menuHotkey">Đổi</sl-button>
              <sl-button size="small" variant="text" data-off="menuHotkey">Tắt</sl-button>
            </div>
            <div class="small hk-err" id="menu-hk-err"></div>
            <div class="kv-row" id="quick-card" hidden>
              <span class="kv-name">Biên tập đoạn đang bôi đen${tip(T.quickHk)}</span>
              <span class="kv-keys" id="quick-hk-keys"></span>
              <sl-button size="small" data-rec="quickEditHotkey">Đổi</sl-button>
              <sl-button size="small" variant="text" data-off="quickEditHotkey">Tắt</sl-button>
            </div>
            <div class="small hk-err" id="quick-hk-err"></div>
          </div>
        </div>
      </section>

      <!-- ============ POLISH ============ -->
      <section class="page" data-page="polish">
        <div class="card">
          ${sw("polish", "<b>Biên tập văn bản bằng AI trước khi chèn</b>", T.polish)}
        </div>

        <div class="card">
          ${ttl("Kết quả bạn muốn")}
          <div class="grid2">
            <div class="field">
              ${lbl(
                "✍ Phong cách",
                tipOptions(
                  "",
                  PROMPT_PRESETS.map((p) => ({ title: p.label, hint: PRESET_HINTS[p.id] ?? "" })),
                  "Muốn tự viết yêu cầu cho AI: bật <b>Nâng cao</b> (góc trên bên phải).",
                ),
              )}
              <sl-select id="polish-style" hoist>
                ${PROMPT_PRESETS.map((p) => `<sl-option value="${p.id}">${p.label}</sl-option>`).join("")}
                <sl-option value="custom" disabled>Yêu cầu riêng (Nâng cao)</sl-option>
              </sl-select>
            </div>
            <div class="field">
              ${lbl("🌐 Ngôn ngữ kết quả", T.lang)}
              <sl-select data-cfg="polishLang" id="polish-lang" hoist>${langOptions()}</sl-select>
            </div>
          </div>
          <div class="field">
            ${lbl(
              "📄 Kiểu chữ khi dán",
              tipOptions(
                "",
                FORMAT_OPTIONS.map((o) => ({ title: o.label, hint: o.hint })),
                "Dù chọn kiểu nào, các đoạn văn luôn liền nhau — không còn dòng trống thừa.",
              ),
            )}
            <sl-radio-group data-cfg="polishFormat" size="small">
              ${FORMAT_OPTIONS.map((o) => `<sl-radio-button value="${o.id}">${o.label}</sl-radio-button>`).join("")}
            </sl-radio-group>
          </div>
        </div>

        <div class="card">
          ${ttl("Thử ngay", T.tryIt)}
          <sl-textarea id="pt-in" rows="2" resize="vertical" placeholder="vd: ừ thì mai mình họp lúc mười giờ à không mười giờ rưỡi nha nhớ mang báo cáo"></sl-textarea>
          <div class="row">
            <sl-button id="pt-run" variant="primary" size="small">✨ Thử</sl-button>
            <sl-button id="pt-copy" size="small" hidden title="Sao chép kèm định dạng — dán thử vào Word/Gmail">📋 Chép kết quả</sl-button>
            <span class="muted small" id="pt-meta"></span>
          </div>
          <div class="pt-out" id="pt-out" hidden></div>
        </div>

        <div class="card" data-adv>
          ${ttl("Mô hình AI", "", ADV_TAG)}
          <div class="grid2">
            <div class="field">
              ${lbl("Gửi song song", T.parallel)}
              <sl-radio-group data-cfg="polishParallel" data-type="number" size="small">
                <sl-radio-button value="1">1 model</sl-radio-button>
                <sl-radio-button value="2">2 model</sl-radio-button>
                <sl-radio-button value="3">3 model</sl-radio-button>
              </sl-radio-group>
            </div>
            <div class="field">
              ${lbl("Suy nghĩ (thinking)", T.thinking)}
              <sl-radio-group data-cfg="polishThinking" data-type="bool" size="small">
                <sl-radio-button value="false">Không · nhanh</sl-radio-button>
                <sl-radio-button value="true">Có · chậm</sl-radio-button>
              </sl-radio-group>
            </div>
          </div>
          <div class="field">
            ${lbl(`Thứ tự ưu tiên <span class="muted small" id="polish-model-src"></span>`, T.chain)}
            <ol class="chain" id="polish-chain"></ol>
            <div class="row nowrap">
              <sl-select id="polish-model" class="grow" size="small" placeholder="+ Thêm model vào cuối danh sách" hoist></sl-select>
              <sl-button id="polish-model-refresh" size="small" variant="text" title="Tải lại danh sách model từ AI Studio">↻</sl-button>
              <sl-button id="polish-chain-reset" size="small" variant="text" title="Dùng thứ tự khuyên dùng (đo thực tế)">Mặc định</sl-button>
            </div>
            <sl-input id="polish-model-custom" size="small" spellcheck="false" placeholder="Nhập mã model, vd. gemini-3.5-flash — Enter để thêm" hidden></sl-input>
          </div>
          <div class="field">
            ${lbl("⚡ Ngôn ngữ trong menu chọn nhanh", T.quickLangs)}
            <sl-select data-cfg="quickLangs" id="quick-langs" multiple clearable max-options-visible="6" placeholder="Chưa chọn ngôn ngữ nào" hoist>${LANGS.map((l) => `<sl-option value="${l.code}">${l.label}</sl-option>`).join("")}</sl-select>
          </div>
        </div>

        <div class="card" data-adv>
          ${ttl("Yêu cầu riêng cho AI (prompt)", T.prompt, ADV_TAG)}
          <sl-textarea id="polish-prompt" class="prompt" spellcheck="false" rows="10" resize="vertical"></sl-textarea>
          <div class="row">
            <sl-button id="prompt-save" variant="primary" size="small">Lưu</sl-button>
            <sl-button id="prompt-reset" variant="text" size="small">Khôi phục mặc định</sl-button>
            <span class="muted small" id="prompt-state"></span>
          </div>
        </div>
      </section>

      <!-- ============ AUDIO & INSERT ============ -->
      <section class="page" data-page="audio">
        <div class="card">
          ${ttl("Micro")}
          <div class="field">
            ${lbl("Thiết bị", T.mic)}
            <sl-select id="device" value="${SYS_MIC}" hoist><sl-option value="${SYS_MIC}">Mặc định hệ thống</sl-option></sl-select>
          </div>
          <div class="field">
            ${lbl(
              "Khởi động micro nhanh",
              tipOptions(
                "Windows cần 0,2–0,5 s để mở micro — nói trong lúc đó sẽ mất chữ đầu. Micro ấm giữ luồng mở sẵn (chỉ 0,25 s gần nhất trong RAM, <b>không gửi đi</b> cho tới khi bạn bấm phím).",
                [
                  { title: "Tắt", hint: "Mở micro mỗi lần bấm. Riêng tư tối đa, chậm ~0,2–0,5 s." },
                  { title: "Thông minh (khuyên dùng)", hint: "Giữ micro mở một lúc sau mỗi lần đọc — đọc liên tiếp không trễ." },
                  { title: "Luôn sẵn sàng", hint: "Micro luôn mở khi FlowType chạy. Nhanh nhất; biểu tượng micro của Windows luôn sáng." },
                ],
              ),
            )}
            <sl-radio-group data-cfg="micWarm" size="small">
              <sl-radio-button value="off">Tắt</sl-radio-button>
              <sl-radio-button value="smart">Thông minh</sl-radio-button>
              <sl-radio-button value="always">Luôn sẵn sàng</sl-radio-button>
            </sl-radio-group>
          </div>
          <div class="grid2 field" data-adv>
            <div class="field" id="warm-sec-field">
              ${lbl("Giữ micro ấm sau mỗi lần đọc", T.warmSec)}
              <sl-select data-cfg="micWarmSec" data-type="number" hoist>
                <sl-option value="30">30 giây</sl-option>
                <sl-option value="60">1 phút</sl-option>
                <sl-option value="120">2 phút (khuyên dùng)</sl-option>
                <sl-option value="300">5 phút</sl-option>
                <sl-option value="600">10 phút</sl-option>
                <sl-option value="900">15 phút</sl-option>
              </sl-select>
            </div>
            <div class="field">
              ${lbl("Thu thêm sau khi dừng", T.tail)}
              <sl-select data-cfg="tailMs" data-type="number" hoist>
                <sl-option value="0">Tắt</sl-option>
                <sl-option value="200">200 ms</sl-option>
                <sl-option value="350">350 ms (khuyên dùng)</sl-option>
                <sl-option value="500">500 ms</sl-option>
                <sl-option value="800">800 ms</sl-option>
              </sl-select>
            </div>
          </div>
          <div class="sw-list">
            ${sw("silenceFilter", "Lọc khoảng lặng", T.silence)}
            ${sw("sound", "Âm báo", T.sound)}
          </div>
        </div>
        <div class="card">
          ${ttl("Chèn văn bản")}
          <div class="sw-list first">
            ${sw("autoPaste", "Tự dán vào ô đang gõ", T.autoPaste)}
            ${sw("restoreClipboard", "Khôi phục clipboard cũ sau khi dán", T.restoreClip, "data-adv")}
            ${sw("trailingSpace", "Thêm dấu cách sau đoạn chèn", T.trailing, "data-adv")}
          </div>
        </div>
        <div class="card">
          ${ttl("Thanh trạng thái khi nói", T.overlayPos)}
          <div class="grid2">
            <div class="field">
              ${lbl("Vị trí")}
              <sl-select data-cfg="overlayPos" id="overlay-pos" hoist>
                <sl-option value="bottom-center">Dưới — giữa</sl-option>
                <sl-option value="bottom-left">Dưới — trái</sl-option>
                <sl-option value="bottom-right">Dưới — phải</sl-option>
                <sl-option value="top-center">Trên — giữa</sl-option>
                <sl-option value="top-left">Trên — trái</sl-option>
                <sl-option value="top-right">Trên — phải</sl-option>
                <sl-option value="custom">Tùy chỉnh (kéo thả)</sl-option>
              </sl-select>
            </div>
            <div class="field">
              ${lbl(
                "Kiểu",
                tipOptions("", [
                  { title: "Đầy đủ", hint: "Hiện chữ đang nói theo thời gian thực và các nút chọn đầu ra." },
                  { title: "Thu gọn", hint: "Thanh nhỏ gọn, ít che màn hình nhất." },
                ]),
              )}
              <sl-radio-group data-cfg="overlayStyle" size="small">
                <sl-radio-button value="full">Đầy đủ</sl-radio-button>
                <sl-radio-button value="compact">Thu gọn</sl-radio-button>
              </sl-radio-group>
            </div>
          </div>
          <div class="field" id="overlay-margin-field" data-adv>
            ${lbl(`Cách mép màn hình: <b id="overlay-margin-v"></b>`, T.margin)}
            <sl-range min="0" max="400" step="4" data-cfg="overlayMargin" data-type="number" id="overlay-margin"></sl-range>
          </div>
          <div class="row">
            <sl-button id="overlay-place" size="small">✥ Kéo thả để đặt vị trí</sl-button>
            <sl-button id="overlay-preview" size="small" variant="text">👁 Xem thử</sl-button>
          </div>
        </div>
      </section>

      <!-- ============ MEDIA FILES ============ -->
      ${mediaPageHtml()}

      <!-- ============ HISTORY ============ -->
      <section class="page" data-page="history">
        <div class="card">
          ${ttl("Gần đây", T.history)}
          <ul class="history" id="history"><li class="muted small">Chưa có.</li></ul>
        </div>
      </section>

      <!-- ============ INSIGHTS ============ -->
      <section class="page" data-page="insights">
        <div class="card" id="last-card" hidden>
          ${ttl("Lần đọc gần nhất", T.last)}
          <div class="stats">
            <div><b id="s-cap">–</b><span>đã ghi</span></div>
            <div><b id="s-sent">–</b><span>gửi lên Gemini</span></div>
            <div><b id="s-save">–</b><span>lọc lặng tiết kiệm</span></div>
            <div><b id="s-conn">–</b><span>kết nối</span></div>
            <div><b id="s-fin">–</b><span>dừng → có chữ</span></div>
            <div><b id="s-pol">–</b><span>biên tập AI</span></div>
          </div>
          <div class="muted small" id="s-total"></div>
        </div>
        <div class="card">
          ${ttl("Tổng quan", T.overview, ' <span class="muted small" id="ins-range"></span>')}
          <div class="stats" id="ins-stats"></div>
        </div>
        <div class="card">
          ${ttl("Các lần đọc gần đây", T.recent)}
          <div class="tbl-wrap"><table class="recent" id="ins-recent"></table></div>
        </div>
        <div class="card">
          ${ttl("Gợi ý tối ưu", T.sugg)}
          <ul class="sugg" id="ins-sugg"><li class="muted small">Đang tải…</li></ul>
        </div>
        <div class="card" id="ins-ai-card" hidden>
          ${ttl("Phân tích của AI", T.aiAnalyze, ' <span class="muted small" id="ins-ai-meta"></span>')}
          <div class="pt-out" id="ins-ai-out"></div>
        </div>
        <div class="card">
          <div class="row log-tools">
            <sl-button id="ins-refresh" size="small">↻ Làm mới</sl-button>
            <sl-button id="ins-ai" size="small" variant="primary">🤖 Phân tích bằng AI</sl-button>
            <sl-button id="ins-copy" size="small" data-adv>📋 Chép báo cáo</sl-button>
            <sl-button id="ins-open" size="small" variant="text" data-adv>📂 Thư mục dữ liệu</sl-button>
            <sl-button id="ins-clear" size="small" variant="text" data-adv>Xóa dữ liệu</sl-button>
          </div>
          <div class="sw-list">
            ${sw("metrics", "Ghi nhật ký hiệu năng", T.metrics)}
          </div>
        </div>
      </section>

      <!-- ============ LOGS ============ -->
      <section class="page" data-page="logs">
        <div class="card">
          <div class="row log-tools">
            <sl-button id="log-open" size="small">📂 Mở thư mục log</sl-button>
            <sl-button id="log-copy" size="small">📋 Sao chép log</sl-button>
            <sl-button id="log-clear" size="small" variant="text">Xóa màn hình</sl-button>
            <sl-checkbox id="log-debug" size="small" checked>Chi tiết (debug)</sl-checkbox>
            <sl-checkbox data-cfg="logText" size="small">Ghi cả nội dung văn bản</sl-checkbox>
          </div>
          <div class="logview" id="logview"></div>
          <div class="muted small" id="log-path"></div>
        </div>
      </section>

      <!-- ============ SETTINGS ============ -->
      <section class="page" data-page="settings">
        ${keysCardHtml()}
        <div class="card">
          ${ttl("Ứng dụng")}
          <div class="sw-list first">
            ${sw("autostart", "Khởi động cùng Windows", "", 'id="autostart-row"')}
          </div>
          <div data-adv>
            <div class="field">
              ${lbl("Model phiên âm (Gemini Live)", T.model)}
              <sl-input data-cfg="model" spellcheck="false" size="small"></sl-input>
            </div>
            <sl-details class="adv" summary="Chỉ dành cho Vertex AI">
              <div class="row nowrap"><sl-checkbox data-cfg="advanced">Gửi chế độ / từ vựng riêng</sl-checkbox>${tip(T.vertex)}</div>
              <div class="grid2">
                <div class="field">
                  ${lbl("Chế độ")}
                  <sl-select data-cfg="transcribeMode" size="small" hoist>
                    <sl-option value="SMART">SMART (bỏ từ đệm)</sl-option>
                    <sl-option value="VERBATIM">VERBATIM (nguyên văn)</sl-option>
                  </sl-select>
                </div>
                <div class="field">
                  ${lbl("Từ vựng riêng")}
                  <sl-textarea data-cfg="vocab" rows="2" size="small" placeholder="FlowType, Zalo, paracetamol"></sl-textarea>
                </div>
              </div>
            </sl-details>
          </div>
        </div>
        <div class="card">
          ${ttl("Quyền riêng tư", T.privacy)}
          <div class="muted small">Âm thanh chỉ gửi đi khi bạn dùng phím tắt. Không lưu âm thanh, lịch sử chỉ trong RAM.</div>
          <div class="muted small foot" id="foot"></div>
        </div>
      </section>
    </main>
  </div>`;
}

// ---------------------------------------------------------------- navigation
function showPage(id: PageId): void {
  for (const s of $$("[data-page]")) s.hidden = s.dataset.page !== id;
  for (const b of $$("[data-nav]")) b.classList.toggle("active", b.dataset.nav === id);
  setText($("#page-title"), PAGES.find((p) => p.id === id)?.label ?? "");
  try {
    localStorage.setItem("flowtype.page", id);
  } catch {
    /* per-viewer convenience only */
  }
  if (id === "insights") void loadInsights();
  if (id === "media") mediaPage?.onShow();
  if (id === "settings") keysCard?.refresh();
  if (id === "logs") {
    const v = $("#logview");
    v.scrollTop = v.scrollHeight;
  }
}

/** Basic ↔ advanced settings: [data-adv] elements only show in advanced mode (per-viewer, localStorage). */
function setAdvanced(on: boolean): void {
  document.body.classList.toggle("adv-on", on);
  (document.querySelector("#adv-toggle") as (HTMLElement & { checked: boolean }) | null)!.checked = on;
  try {
    localStorage.setItem("flowtype.adv", on ? "1" : "0");
  } catch {
    /* ignore */
  }
  const cur = document.querySelector<HTMLElement>(".nav-item.active");
  if (!on && cur?.hasAttribute("data-adv")) showPage("home");
  // the media page's advanced "Gửi dần" tab: fall back to the text tab
  const tabs = document.querySelector<HTMLElement & { show?(n: string): void }>("#mf-tabs");
  if (!on && tabs?.querySelector("sl-tab[panel='live'][active]")) tabs.show?.("file");
}

// ---------------------------------------------------------------- state → DOM
let lastSnap: EngineSnapshot | null = null;
let polishAbort: AbortController | null = null;

function renderChip(): void {
  const s = lastSnap;
  const [label, cls] = polishAbort
    ? ["Đang biên tập…", "pol"]
    : s?.state === "RECORDING"
      ? [s.micLive ? "Đang nghe" : "Đang mở micro…", "rec"]
      : s?.state === "FINALIZING"
        ? ["Đang hoàn tất…", "fin"]
        : s?.error
          ? ["Lỗi", "err"]
          : ["Sẵn sàng", ""];
  $("#chip").className = `status-chip ${cls}`;
  setText($("#chip-text"), label);
}

function onState(s: EngineSnapshot): void {
  lastSnap = s;
  bridge?.sendState({ state: s.state, origin: s.origin, text: s.text, preview: s.preview, micLive: s.micLive });
  renderChip();

  const mic = $("#mic");
  mic.classList.toggle("recording", s.state === "RECORDING");
  setText(
    $("#mic-label"),
    s.state === "RECORDING" ? (s.micLive ? "Đang nghe" : "Mở micro…") : s.state === "FINALIZING" ? "Hoàn tất…" : "Giữ để thử",
  );

  if (s.state !== "IDLE") $("#polish-note").hidden = true;
  // Transcript: update only the nodes whose text actually changed (no flicker).
  showTranscript(s.text, s.preview);
  if (s.error) showBanner("err", s.error);
}

function showTranscript(text: string, preview = ""): void {
  setText($("#t-text"), text);
  setText($("#t-preview"), preview ? (text ? " " : "") + preview : "");
  $("#t-ph").hidden = !!(text || preview);
  const hasText = !!text.trim();
  $<HTMLButtonElement>("#copy").disabled = !hasText;
  $<HTMLButtonElement>("#clear").disabled = !hasText;
  setText($("#words"), hasText ? `${countWords(text)} từ` : "");
}

let levelTarget = 0;
let levelRaf = 0;
function onLevel(level: number): void {
  bridge?.sendLevel(level);
  levelTarget = level;
  if (!levelRaf) {
    levelRaf = requestAnimationFrame(() => {
      levelRaf = 0;
      $("#level").style.width = `${Math.round(levelTarget * 100)}%`;
    });
  }
}

async function onResult(r: DictationResult): Promise<void> {
  if (!r.cancelled) renderStats(r);
  if (!r.error) clearBanner();

  let text = r.text.trim();
  let raw: string | undefined;
  let pol: PolishResult | null = null;
  let polishMetric: Record<string, unknown> | undefined;
  let dismissed = false;
  let failReason = "";
  if (cfg().polish && text && !r.cancelled && !r.error && !r.uncertain) {
    const tp = performance.now();
    // On failure the user decides: retry, use the original, or insert nothing.
    for (let round = 1; ; round++) {
      const out = await runPolish(text, r.origin);
      if (!(out instanceof Error)) {
        pol = out;
        break;
      }
      failReason = out.message;
      const choice = await askPolishFailure(out.message, text, r.origin);
      log.info("polish", "Biên tập lỗi → người dùng chọn", { choice, round });
      if (choice === "retry") continue;
      dismissed = choice === "dismiss";
      break;
    }
    polishMetric = pol
      ? { ok: true, ms: pol.ms, model: pol.model, thinking: cfg().polishThinking, attempts: pol.attempts }
      : { ok: false, ms: Math.round(performance.now() - tp), model: cfg().polishModel, thinking: cfg().polishThinking };
  }
  // Lay the edited text out in the chosen format (also removes the blank lines
  // models put between paragraphs). The raw transcript is a single line already.
  let html: string | undefined;
  let inline = !text.includes("\n");
  if (pol) {
    const out = render(pol.text, cfg().polishFormat, !!findLang(cfg().polishLang)?.rtl);
    raw = text;
    text = out.text;
    html = out.html;
    inline = out.inline;
    showTranscript(text);
    showPolishNote(raw, pol);
  }
  setText($("#s-pol"), pol ? `${(pol.ms / 1000).toFixed(1)} s` : cfg().polish ? "bỏ qua" : "tắt");
  if (cfg().sound && !r.cancelled) cue(text ? 660 : 330);

  if (text) {
    history.unshift({ text, raw, html, at: new Date(), polishMs: pol?.ms, failed: !pol && failReason ? failReason : undefined });
    history.length = Math.min(history.length, 30);
    renderHistory();
    if (!pol && failReason) showPolishFailNote(history[0], failReason.slice(0, 160));
  }

  if (dismissed) {
    // nothing is inserted; the transcript is in History (and on the Dictation page)
    await bridge?.insert({ origin: r.origin, text: "", cancelled: true, metrics: { ...r.stats, settledBy: r.settledBy, polish: polishMetric } });
    showBanner("info", "Chưa chèn văn bản — bản gốc vẫn có trong Lịch sử.");
    return;
  }
  let insertText = text;
  // A trailing space helps when continuing a sentence; after a list/paragraphs it is noise.
  if (insertText && inline && cfg().trailingSpace) insertText += " ";
  const res = await bridge?.insert({
    origin: r.origin,
    text: insertText,
    html,
    uncertain: r.uncertain,
    cancelled: r.cancelled,
    error: r.error,
    // numbers only — main appends one line to the local performance journal
    metrics: { ...r.stats, settledBy: r.settledBy, polish: polishMetric },
  });
  if (r.origin === "hotkey" && res?.status === "self") {
    showBanner("info", "Bạn đang ở cửa sổ FlowType nên không tự dán — văn bản hiển thị ở trang Đọc chính tả.");
  }
}

/**
 * "Quick edit" hotkey (Tauri): the main process read the clipboard; AI-edit it with
 * the current AI-edit settings and hand it back to be pasted over the selection.
 * Runs even when AI edit for dictation is off. Esc / "raw" / "dismiss" = change nothing.
 */
async function quickEdit(text: string): Promise<void> {
  const src = text.trim();
  if (!src || polishAbort) {
    await bridge?.insert({ origin: "hotkey", quick: true, text: "", cancelled: true });
    return;
  }
  log.info("polish", "Biên tập nhanh clipboard", { chars: src.length });
  const tp = performance.now();
  let pol: PolishResult | null = null;
  for (let round = 1; ; round++) {
    const out = await runPolish(src, "hotkey");
    if (!(out instanceof Error)) {
      pol = out;
      break;
    }
    const choice = await askPolishFailure(out.message, src, "hotkey");
    log.info("polish", "Biên tập nhanh lỗi → người dùng chọn", { choice, round });
    if (choice !== "retry") break;
  }
  const polishMetric = pol
    ? { ok: true, ms: pol.ms, model: pol.model, attempts: pol.attempts }
    : { ok: false, ms: Math.round(performance.now() - tp), model: cfg().polishModel };
  if (!pol) {
    // skipped or failed: the clipboard still holds the original
    await bridge?.insert({ origin: "hotkey", quick: true, text: "", cancelled: true, metrics: { polish: polishMetric } });
    return;
  }
  const out = render(pol.text, cfg().polishFormat, !!findLang(cfg().polishLang)?.rtl);
  history.unshift({ text: out.text, raw: src, html: out.html, at: new Date(), polishMs: pol.ms });
  history.length = Math.min(history.length, 30);
  renderHistory();
  if (cfg().sound) cue(660);
  const res = await bridge?.insert({ origin: "hotkey", quick: true, text: out.text, html: out.html, metrics: { polish: polishMetric } });
  if (res?.status === "self") {
    showTranscript(out.text);
    showPolishNote(src, pol);
    await copy(out.text, out.html);
    showBanner("info", "✨ Đã biên tập đoạn trong clipboard và sao chép lại — nhấn Ctrl+V để dán.");
  }
}

/** AI rewrite. Returns the result, null when the user skipped it (Esc → original), or the Error. */
async function runPolish(text: string, origin: string): Promise<PolishResult | Error | null> {
  const ctl = new AbortController();
  polishAbort = ctl;
  renderChip();
  const t0 = performance.now();
  let prog: PolishProgress | null = null;
  // overlay line: which models are working + seconds elapsed (refreshed every second)
  const status = () => {
    const sec = Math.floor((performance.now() - t0) / 1000);
    const run = prog?.running.map(shortModel).join(" + ") ?? "";
    return [run, prog?.failed ? `${prog.failed} model lỗi` : "", sec >= 2 ? `${sec} s` : ""].filter(Boolean).join(" · ");
  };
  const push = () => bridge?.polishState({ active: true, origin, text, thinking: cfg().polishThinking, status: status() });
  push();
  const tick = setInterval(push, 1000);
  try {
    const r = await polishText(
      text,
      polishOpts({
        onProgress: (p) => {
          prog = p;
          push();
        },
      }),
      ctl.signal,
    );
    sessionPolishTokens += r.promptTokens + r.outputTokens + r.thoughtTokens;
    return r;
  } catch (err) {
    const msg = (err as Error).message;
    if (ctl.signal.aborted) {
      log.info("polish", "Người dùng bỏ qua biên tập → dùng bản gốc");
      return null;
    }
    log.warn("polish", "Biên tập thất bại → hỏi người dùng", { message: msg });
    return err instanceof Error ? err : new Error(msg);
  } finally {
    clearInterval(tick);
    polishAbort = null;
    bridge?.polishState({ active: false, origin });
    renderChip();
  }
}

/** All AI-edit settings in one place (overrides for the test box / smoke). */
function polishOpts(o: Partial<PolishOptions> = {}): PolishOptions {
  const c = cfg();
  return {
    apiKey,
    model: c.polishModel,
    chain: c.polishChain,
    parallel: c.polishParallel,
    thinking: c.polishThinking,
    prompt: c.polishPrompt,
    format: c.polishFormat,
    lang: c.polishLang,
    ...o,
  };
}

/** "gemini-3.5-flash-lite" → "3.5 Flash-Lite", "gemma-4-26b-a4b-it" → "Gemma 26B". */
function shortModel(id: string): string {
  const g = id.match(/^gemma-(\d+)-(\d+b)/i);
  if (g) return `Gemma ${g[2].toUpperCase()}`;
  return id
    .replace(/^gemini-/, "")
    .replace(/-preview$/, "")
    .replace(/flash-lite/, "Flash-Lite")
    .replace(/flash/, "Flash")
    .replace(/-/g, " ");
}

/**
 * Re-run the AI edit on a History item (after a failure, "use original", or
 * just to try again): updates the item and copies the result.
 */
async function reEdit(h: HistoryItem, btn?: HTMLElement): Promise<void> {
  if (polishAbort) return showBanner("info", "Đang có một lần biên tập chạy — chờ xong rồi thử lại.");
  const src = h.raw ?? h.text;
  if (btn) {
    setDisabled(btn, true);
    btn.textContent = "Đang biên tập…";
  }
  const r = await runPolish(src, "app");
  if (btn) {
    setDisabled(btn, false);
    btn.textContent = "✨ Biên tập lại";
  }
  if (!r) return;
  if (r instanceof Error) return showBanner("warn", `Biên tập lại chưa được: ${r.message}`);
  const out = render(r.text, cfg().polishFormat, !!findLang(cfg().polishLang)?.rtl);
  Object.assign(h, { text: out.text, html: out.html, raw: src, polishMs: r.ms, failed: undefined });
  renderHistory();
  if (h === history[0]) {
    showTranscript(out.text);
    showPolishNote(src, r);
  }
  await copy(out.text, out.html);
  showBanner("info", `✨ Đã biên tập lại bằng ${r.model} (${(r.ms / 1000).toFixed(1)} s) và sao chép — nhấn Ctrl+V để dán.`);
}

/** Home page note after a failed edit: why + a button to try again later. */
function showPolishFailNote(h: HistoryItem, why: string): void {
  const el = $("#polish-note");
  el.hidden = false;
  el.replaceChildren();
  const info = document.createElement("span");
  info.className = "warn-text";
  info.textContent = `⚠ Chưa biên tập được — ${why}`;
  const btn = document.createElement("button");
  btn.className = "link";
  btn.textContent = "✨ Biên tập lại";
  btn.onclick = () => void reEdit(h, btn);
  el.append(info, btn);
}

/**
 * AI edit failed: let the user pick. Dictations from the hotkey ask on the
 * overlay (the main window is usually hidden); the in-app mic asks in a banner.
 */
async function askPolishFailure(message: string, text: string, origin: string): Promise<"retry" | "raw" | "dismiss"> {
  if (cfg().sound) cue(330);
  if (origin === "hotkey" && bridge) return bridge.polishAsk(message, text);
  return new Promise((resolve) => {
    const b = $("#banner");
    b.replaceChildren();
    const a = document.createElement("sl-alert");
    a.setAttribute("variant", "warning");
    a.innerHTML = `<span slot="icon">⚠</span><b>Biên tập AI lỗi</b> — <span class="pf-msg"></span><div class="row pf-row"></div>`;
    a.querySelector(".pf-msg")!.textContent = message;
    let done = false;
    const pick = (c: "retry" | "raw" | "dismiss") => {
      if (done) return;
      done = true;
      a.remove();
      resolve(c);
    };
    const row = a.querySelector(".pf-row")!;
    const retry = button("↻ Thử lại", { variant: "primary", size: "small" });
    const raw = button("Dùng bản gốc", { size: "small" });
    const no = button("Bỏ qua", { variant: "text", size: "small" });
    retry.onclick = () => pick("retry");
    raw.onclick = () => pick("raw");
    no.onclick = () => pick("dismiss");
    row.append(retry, raw, no);
    b.append(a);
    a.setAttribute("open", "");
  });
}

function showPolishNote(raw: string, pol: PolishResult): void {
  const el = $("#polish-note");
  el.hidden = false;
  el.replaceChildren();
  const info = document.createElement("span");
  const lang = findLang(cfg().polishLang);
  info.textContent = `✨ Đã biên tập${lang ? ` và dịch sang ${lang.label.split(" — ")[0]}` : ""} bằng ${pol.model} · ${(pol.ms / 1000).toFixed(1)} s`;
  const btn = document.createElement("button");
  btn.className = "link";
  btn.textContent = "Xem bản gốc";
  let showingRaw = false;
  btn.onclick = () => {
    showingRaw = !showingRaw;
    showTranscript(showingRaw ? raw : pol.text);
    btn.textContent = showingRaw ? "Xem bản biên tập" : "Xem bản gốc";
  };
  el.append(info, btn);
}

function renderStats(r: DictationResult): void {
  const st = r.stats;
  $("#last-card").hidden = false;
  sessionSentMs += st.sentMs;
  sessionCapturedMs += st.capturedMs;
  setText($("#s-cap"), sec(st.capturedMs));
  setText($("#s-sent"), sec(st.sentMs));
  setText(
    $("#s-save"),
    st.capturedMs > 0 ? `${Math.max(0, Math.round((1 - st.sentMs / st.capturedMs) * 100))}%` : "–",
  );
  setText($("#s-conn"), st.connectMs ? `${st.connectMs} ms` : "–");
  setText($("#s-fin"), st.finalizeMs ? `${st.finalizeMs} ms` : "–");
  setText(
    $("#s-total"),
    `Từ lúc mở app: ghi ${sec(sessionCapturedMs)}, gửi ${sec(sessionSentMs)} âm thanh` +
      (sessionPolishTokens ? `, Gemma ${sessionPolishTokens.toLocaleString("vi-VN")} token.` : "."),
  );
}

function renderHistory(): void {
  const ul = $("#history");
  if (!history.length) {
    ul.innerHTML = `<li class="muted small">Chưa có.</li>`;
    return;
  }
  ul.replaceChildren(
    ...history.map((h) => {
      const li = document.createElement("li");
      const body = document.createElement("div");
      body.className = "h-body";
      const p = document.createElement("div");
      p.className = "h-text";
      p.textContent = h.text;
      const meta = document.createElement("div");
      meta.className = "muted small";
      meta.textContent =
        h.at.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) +
        ` · ${countWords(h.text)} từ` +
        (h.raw ? ` · ✨ biên tập ${((h.polishMs ?? 0) / 1000).toFixed(1)} s` : "") +
        (h.failed ? " · ⚠ chưa biên tập được (bản gốc)" : "");
      body.append(p, meta);
      if (h.raw) {
        const rawEl = document.createElement("div");
        rawEl.className = "h-raw small";
        rawEl.textContent = `Bản gốc: ${h.raw}`;
        rawEl.hidden = true;
        body.append(rawEl);
        p.onclick = () => (rawEl.hidden = !rawEl.hidden);
        p.title = "Bấm để xem bản gốc";
        p.classList.add("clickable");
      }
      const actions = document.createElement("div");
      actions.className = "h-actions";
      const btn = button("Chép");
      btn.onclick = () => void copy(h.text, h.html);
      actions.append(btn);
      const again = button("✨ Biên tập lại", { variant: h.failed ? "primary" : "default", title: "Gửi lại cho AI biên tập (từ bản gốc) rồi sao chép kết quả" });
      again.onclick = () => void reEdit(h, again);
      actions.append(again);
      if (h.raw) {
        const b2 = button("Chép bản gốc", { variant: "text" });
        b2.onclick = () => void copy(h.raw!);
        actions.append(b2);
      }
      li.append(body, actions);
      return li;
    }),
  );
}

// ---------------------------------------------------------------- config → DOM
function kbdHtml(label: string): string {
  return label
    .split(" + ")
    .map((k) => `<kbd>${escapeHtml(k.trim())}</kbd>`)
    .join(" + ");
}

const writeInput = writeValue;
const readInput = readValue;

function applyConfig(p: PublicConfig): void {
  pub = p;
  const c = p.config;
  for (const el of $$("[data-cfg]")) writeInput(el, c[el.dataset.cfg as keyof AppConfig]);

  const keys = p.hotkeyLabels.map(kbdHtml).join(` <span class="muted">hoặc</span> `);
  $("#hk-line").innerHTML =
    c.mode === "hold"
      ? `Giữ ${keys} ở ô nhập bất kỳ để nói, buông để chèn`
      : `Bấm ${keys} để bắt đầu nói, bấm lần nữa để chèn`;
  $("#hk-mini").innerHTML = `${c.mode === "hold" ? "Giữ" : "Bấm"} ${p.hotkeyLabels.map(kbdHtml).join("<br/>")}`;
  renderHotkeyList(p);
  renderHotkeyStatus(p.hotkeyStatus);
  // secondary hotkeys: show the keys, an error only when there is one
  const sideKey = (key: "menuHotkey" | "quickEditHotkey", err: string | undefined, keysSel: string, errSel: string) => {
    const spec = String(c[key] ?? "");
    $(keysSel).innerHTML = spec ? specHtml(spec) : `<span class="muted small">Đã tắt</span>`;
    setText($(errSel), err ? `⚠ ${err}` : "");
    const off = document.querySelector<HTMLElement>(`[data-off="${key}"]`);
    if (off) off.hidden = !spec;
    const rec = document.querySelector<HTMLElement>(`[data-rec="${key}"]`);
    if (rec) rec.textContent = spec ? "Đổi" : "Đặt phím";
  };
  sideKey("menuHotkey", p.menuHotkeyError, "#menu-hk-keys", "#menu-hk-err");
  // quick edit of the clipboard: only builds whose main process knows the setting (Tauri)
  const hasQuick = typeof c.quickEditHotkey === "string";
  $("#quick-card").hidden = !hasQuick;
  if (hasQuick) sideKey("quickEditHotkey", p.quickEditHotkeyError, "#quick-hk-keys", "#quick-hk-err");
  // the result language only matters when AI edit is on
  $("#home-lang").hidden = !c.polish;
  // AI-edit style = which preset the saved prompt equals
  const style = !c.polishPrompt ? "default" : (PROMPT_PRESETS.find((x) => x.prompt.trim() === c.polishPrompt.trim())?.id ?? "custom");
  $<HTMLSelectElement>("#polish-style").value = style;

  // Overlay / warm-mic controls.
  $("#warm-sec-field").hidden = c.micWarm !== "smart";
  $("#overlay-margin-field").hidden = c.overlayPos === "custom";
  setText($("#overlay-margin-v"), `${c.overlayMargin} px`);
  applyMicWarm();

  // Polish models: priority chain + "add" picker.
  renderModelSelect();
  renderChain();
  const promptEl = $<HTMLTextAreaElement>("#polish-prompt");
  if (document.activeElement !== promptEl && !promptDirty) promptEl.value = c.polishPrompt || DEFAULT_POLISH_PROMPT;
  if (!promptDirty) setText($("#prompt-state"), style === "custom" ? "Đang dùng yêu cầu riêng" : `Đang dùng mẫu “${PROMPT_PRESETS.find((x) => x.id === style)?.label ?? ""}”`);

  setLogText(c.logText);
  setText($("#log-path"), `File log: ${p.logDir}\\flowtype-<ngày>.log (giữ 7 ngày)`);
  const auto = $<HTMLInputElement>("#autostart-row sl-switch");
  auto.disabled = !p.packaged;
  $("#autostart-row").title = p.packaged ? "" : "Chỉ có ở bản đã cài đặt";
  setText($("#key-hint"), p.hasKey ? `Đang dùng: ${p.keyHint} — tự xoay vòng khi một key hết hạn mức.` : "Chưa có key — dán key AI Studio vào ô trên rồi bấm “Thêm key”.");
  setText(
    $("#foot"),
    `${p.appName} by ${p.appAuthor} · v${p.version} · hook ${p.native.hook ? "OK" : "lỗi"} · Win32 ${p.native.win32 ? "OK" : "lỗi"} · âm thanh 16 kHz mono PCM`,
  );
  if (!p.hasKey) showBanner("warn", "Chưa có Gemini API key. Mở mục Cài đặt để thêm.");
}

/** Warm-mic policy → recorder. "always" only after consent (never before the user agreed). */
function applyMicWarm(): void {
  const c = cfg();
  engine.setMicWarm({ mode: c.micWarm, holdMs: c.micWarmSec * 1000, deviceId: c.deviceId, allowed: c.consent && !!pub?.hasKey });
}

const VIA_LABEL: Record<string, [string, string]> = {
  shortcut: ["Đang hoạt động", "ok"],
  hook: ["Đang hoạt động", "ok"],
  contested: ["Ứng dụng khác cũng dùng phím này", "warn"],
  none: ["Không đăng ký được", "bad"],
};

/** "Shift+Alt+Space" → <kbd>Shift</kbd> + <kbd>Alt</kbd> + <kbd>Space</kbd> (pretty names). */
function specHtml(spec: string): string {
  return spec
    .split("+")
    .filter(Boolean)
    .map((k) => `<kbd>${escapeHtml(PRETTY[k] ?? k)}</kbd>`)
    .join(" + ");
}

async function toggleHotkey(spec: string, on: boolean): Promise<void> {
  const r = await bridge!.enableHotkey(spec, on);
  setText($("#hk-err"), r.ok ? "" : (r.error ?? "Không đổi được"));
  if (r.config) applyConfig(r.config);
}

/**
 * Only the combos in use are shown (chip + status dot + ✕). Suggestions and
 * the user's own combos wait inside "Thêm hoặc đổi phím": one click turns one on.
 */
function renderHotkeyList(p: PublicConfig): void {
  const on = p.hotkeyOptions.filter((o) => o.enabled);
  const off = p.hotkeyOptions.filter((o) => !o.enabled);
  const chip = (o: (typeof on)[number], active: boolean) => {
    const wrap = document.createElement("span");
    wrap.className = `hk-chip${active ? " on" : ""}`;
    const main = document.createElement("button");
    main.className = "chip-main";
    if (active) {
      const [txt, cls] = (o.via && VIA_LABEL[o.via]) || ["Đang đăng ký…", "warn"];
      main.innerHTML = `<span class="dot ${cls}"></span>${kbdHtml(o.label)}`;
      main.title = `${txt}${o.note ? ` · ${o.note}` : ""}`;
      main.tabIndex = -1;
    } else {
      main.innerHTML = `<span class="plus">＋</span>${kbdHtml(o.label)}`;
      main.title = `${o.note ? `${o.note} — ` : ""}bấm để bật`;
      main.onclick = () => void toggleHotkey(o.spec, true);
    }
    wrap.append(main);
    // an active combo can be turned off (one must stay); a custom spare one can be deleted
    if ((active && on.length > 1) || (!active && o.custom)) {
      const x = document.createElement("button");
      x.className = "chip-x";
      x.textContent = "✕";
      x.title = active ? "Tắt phím này" : "Xóa phím này khỏi danh sách";
      x.onclick = async () => {
        if (active) return toggleHotkey(o.spec, false);
        const r = await bridge!.removeHotkey(o.spec);
        setText($("#hk-err"), r.ok ? "" : (r.error ?? ""));
        if (r.config) applyConfig(r.config);
      };
      wrap.append(x);
    }
    return wrap;
  };
  $("#hk-active").replaceChildren(...on.map((o) => chip(o, true)));
  const sugg = $("#hk-sugg");
  sugg.replaceChildren(...off.map((o) => chip(o, false)));
  sugg.hidden = !off.length;
}

function renderHotkeyStatus(s: HotkeyStatus): void {
  for (const el of [$("#hk-status"), $("#hk-status-2")]) {
    el.className = `hk-status ${s.ok && !s.warn ? "ok" : "bad"}`;
    setText(el, s.ok && !s.warn ? `● ${s.message}` : `▲ ${s.message}`);
  }
  $("#hk-mini").classList.toggle("bad", !s.ok || !!s.warn);
}

async function applyHotkeySpec(spec: string): Promise<boolean> {
  const r = await bridge!.setHotkey(spec);
  if (!r.ok) {
    setText($("#hk-err"), r.error ?? "Không hợp lệ");
    return false;
  }
  setText($("#hk-err"), "");
  if (r.config) applyConfig(r.config);
  return true;
}

async function populateDevices(): Promise<void> {
  const sel = $<HTMLSelectElement>("#device");
  try {
    const mics = await Recorder.listMics();
    sel.innerHTML = optionsHtml([
      { value: SYS_MIC, label: "Mặc định hệ thống" },
      ...mics.filter((m) => m.deviceId && m.deviceId !== "default").map((m, i) => ({ value: m.deviceId, label: m.label || `Micro ${i + 1}` })),
    ]);
    sel.value = mics.some((m) => m.deviceId === cfg().deviceId) ? cfg().deviceId : SYS_MIC;
  } catch {
    /* labels appear after mic permission */
  }
}

// ---------------------------------------------------------------- hotkey recorder
const CODE_NAMES: Record<string, string> = {
  ControlLeft: "Ctrl",
  ControlRight: "CtrlRight",
  ShiftLeft: "Shift",
  ShiftRight: "ShiftRight",
  AltLeft: "Alt",
  AltRight: "AltRight",
  MetaLeft: "Meta",
  MetaRight: "MetaRight",
};
const MOD_CODES = new Set(Object.keys(CODE_NAMES));
function codeToName(code: string): string {
  if (CODE_NAMES[code]) return CODE_NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return code; // F1…F24, Space, Enter, Numpad*, Arrow*, Semicolon…
}
const PRETTY: Record<string, string> = {
  CtrlRight: "Ctrl phải",
  AltRight: "Alt phải",
  ShiftRight: "Shift phải",
  MetaRight: "Win phải",
  Meta: "Win",
};

/**
 * Capture a key combo. Without `target` it is added as a dictation hotkey;
 * with one it replaces that secondary hotkey (quick menu / quick edit).
 */
function recordHotkey(target?: "menuHotkey" | "quickEditHotkey"): void {
  void bridge!.captureHotkey(true);
  const ov = document.createElement("sl-dialog");
  ov.className = "app-dialog";
  ov.setAttribute("label", target === "menuHotkey" ? "Phím mở menu chọn nhanh" : target === "quickEditHotkey" ? "Phím biên tập đoạn bôi đen" : "Nhấn tổ hợp phím mới");
  ov.innerHTML = `
      <p>Ví dụ giữ <kbd>Ctrl</kbd> + <kbd>Alt</kbd> rồi nhấn <kbd>D</kbd>, hoặc nhấn và thả một phím như <kbd>Ctrl phải</kbd> / <kbd>F8</kbd>.</p>
      <div class="rec-keys" id="rec-keys"><span class="muted">Đang chờ phím…</span></div>
      <div class="small hk-err" id="rec-err"></div>
      <sl-button slot="footer" variant="text" id="rec-cancel">Hủy (Esc)</sl-button>`;
  document.body.appendChild(ov);
  ov.setAttribute("open", "");
  // × button / click outside → same as Cancel
  ov.addEventListener("sl-request-close", (e) => {
    e.preventDefault();
    close();
  });
  const keysEl = ov.querySelector<HTMLElement>("#rec-keys")!;
  const errEl = ov.querySelector<HTMLElement>("#rec-err")!;
  const held = new Set<string>();
  let soloCandidate: string | null = null;
  let busy = false;

  const show = (tokens: string[]) => {
    keysEl.innerHTML = tokens.map((t) => `<kbd>${escapeHtml(PRETTY[t] ?? t)}</kbd>`).join(" + ");
  };
  const modsOf = (e: KeyboardEvent) =>
    [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Win"].filter(Boolean) as string[];

  const close = () => {
    window.removeEventListener("keydown", onDown, true);
    window.removeEventListener("keyup", onUp, true);
    ov.remove();
    void bridge!.captureHotkey(false);
  };
  const save = async (spec: string): Promise<{ ok: boolean; error?: string; config?: PublicConfig }> => {
    if (!target) return bridge!.setHotkey(spec);
    const p = await bridge!.setConfig({ [target]: spec } as Partial<AppConfig>);
    const error = target === "menuHotkey" ? p.menuHotkeyError : p.quickEditHotkeyError;
    return { ok: !error, error, config: p };
  };
  const submit = async (spec: string) => {
    busy = true;
    const r = await save(spec);
    busy = false;
    if (r.ok) {
      close();
      if (r.config) applyConfig(r.config);
      setText($("#hk-err"), "");
      showBanner("info", target ? `Đã đặt phím ${spec}.` : `Đã thêm và bật phím tắt ${spec}.`);
      setTimeout(clearBanner, 2500);
    } else {
      errEl.textContent = `${r.error ?? "Không hợp lệ"} — thử tổ hợp khác.`;
      void bridge!.captureHotkey(true); // setHotkey failure leaves capture on; be explicit
    }
  };

  function onDown(e: KeyboardEvent): void {
    e.preventDefault();
    e.stopPropagation();
    if (busy || e.repeat) return;
    if (e.code === "Escape" && held.size === 0) return close();
    held.add(e.code);
    if (MOD_CODES.has(e.code)) {
      soloCandidate = held.size === 1 ? e.code : null;
      show(modsOf(e).length ? modsOf(e) : [codeToName(e.code)]);
      return;
    }
    soloCandidate = null;
    const tokens = [...modsOf(e), codeToName(e.code)];
    show(tokens);
    errEl.textContent = "";
    void submit(tokens.join("+"));
  }
  function onUp(e: KeyboardEvent): void {
    e.preventDefault();
    e.stopPropagation();
    held.delete(e.code);
    if (busy || held.size > 0) return;
    if (soloCandidate && soloCandidate === e.code) {
      const name = codeToName(e.code);
      show([name]);
      void submit(name);
    }
    soloCandidate = null;
  }
  window.addEventListener("keydown", onDown, true);
  window.addEventListener("keyup", onUp, true);
  ov.querySelector<HTMLButtonElement>("#rec-cancel")!.onclick = close;
}

// ---------------------------------------------------------------- wiring
let promptDirty = false;
let keysCard: ReturnType<typeof initKeysCard> | null = null;
let mediaPage: ReturnType<typeof initMediaPage> | null = null;

function wire(): void {
  const set = (patch: Partial<AppConfig>) => bridge!.setConfig(patch).then(applyConfig);

  for (const b of $$("[data-nav]")) b.onclick = () => showPage(b.dataset.nav as PageId);

  // Generic settings binding: every [data-cfg] element saves on change.
  for (const el of $$("[data-cfg]")) {
    onChange(el, (e) => {
      if (e.target !== el) return; // a nested control's event (e.g. inside a radio group)
      const key = el.dataset.cfg as keyof AppConfig;
      let v = readInput(el);
      if (key === "model") v = String(v).trim() || "gemini-3.5-transcribe-live";
      void set({ [key]: v } as Partial<AppConfig>);
    });
  }
  // whole switch row is clickable, like a label
  for (const row of $$(".sw-row")) {
    row.addEventListener("click", (e) => {
      const sw = row.querySelector<HTMLElement & { disabled: boolean }>("sl-switch");
      if ((e.target as Element).closest?.(".tip")) return;
      if (sw && e.target !== sw && !sw.disabled) sw.click();
    });
  }
  onChange($("#device"), (e) => {
    const v = String((e.target as HTMLSelectElement).value);
    void set({ deviceId: v === SYS_MIC ? "" : v });
  });

  // Hotkey page.
  $("#hk-record").onclick = () => recordHotkey();
  for (const b of $$("[data-rec]")) b.onclick = () => recordHotkey(b.dataset.rec as "menuHotkey" | "quickEditHotkey");
  for (const b of $$("[data-off]")) b.onclick = () => void set({ [b.dataset.off!]: "" } as Partial<AppConfig>);
  $("#hk-apply").onclick = async () => {
    const input = $<HTMLInputElement>("#hk-text");
    if (await applyHotkeySpec(input.value)) input.value = "";
  };
  $<HTMLInputElement>("#hk-text").onkeydown = (e) => {
    if (e.key === "Enter") $("#hk-apply").click();
  };

  // Polish page.
  onChange($("#polish-model"), (e) => {
    const sel = e.target as HTMLSelectElement;
    const v = String(sel.value);
    if (!v) return;
    const custom = $<HTMLInputElement>("#polish-model-custom");
    if (v === "__custom") {
      custom.hidden = false;
      custom.focus();
    } else void setChain([...cfg().polishChain, v]);
    sel.value = "";
  });
  onChange($("#polish-model-custom"), (e) => {
    const el = e.target as HTMLInputElement;
    const v = String(el.value).trim();
    if (!v) return;
    void setChain([...cfg().polishChain, v]);
    el.value = "";
    el.hidden = true;
  });
  $("#polish-chain-reset").onclick = () => void setChain([...DEFAULT_CHAIN]);
  onHealthChange(() => renderChain());
  // "overloaded — skipped N s" counters tick down
  setInterval(() => {
    if (!$<HTMLElement>('[data-page="polish"]').hidden) renderChain();
  }, 2000);
  $("#polish-model-refresh").onclick = () => void loadModels(true);
  $("#pt-copy").onclick = () => {
    if (lastTest) void copy(lastTest.text, lastTest.html);
  };
  const promptEl = $<HTMLTextAreaElement>("#polish-prompt");
  onInput(promptEl, () => {
    promptDirty = true;
    setText($("#prompt-state"), "Chưa lưu…");
  });
  onChange($("#polish-style"), (e) => {
    const p = PROMPT_PRESETS.find((x) => x.id === (e.target as HTMLSelectElement).value);
    if (!p) return;
    promptDirty = false;
    promptEl.value = p.prompt;
    void set({ polishPrompt: p.id === "default" ? "" : p.prompt });
  });
  $("#prompt-reset").onclick = () => {
    promptEl.value = DEFAULT_POLISH_PROMPT;
    promptDirty = false;
    void set({ polishPrompt: "" });
  };
  $("#prompt-save").onclick = () => {
    const v = promptEl.value.trim();
    promptDirty = false;
    void set({ polishPrompt: v === DEFAULT_POLISH_PROMPT.trim() ? "" : v }).then(() =>
      setText($("#prompt-state"), "✓ Đã lưu"),
    );
  };
  $("#pt-run").onclick = async () => {
    const input = $<HTMLTextAreaElement>("#pt-in").value.trim();
    if (!input) return;
    const btn = $<HTMLButtonElement>("#pt-run");
    const out = $("#pt-out");
    btn.disabled = true;
    out.hidden = false;
    out.className = "pt-out";
    const outLang = findLang(cfg().polishLang);
    out.textContent = cfg().polishThinking ? "AI đang suy nghĩ…" : outLang ? `Đang biên tập và dịch sang ${outLang.label.split(" — ")[0]}…` : "Đang biên tập…";
    setText($("#pt-meta"), "");
    try {
      // Uses the prompt in the editor (saved or not) so it can be tuned before saving.
      const prompt = promptEl.value.trim() === DEFAULT_POLISH_PROMPT.trim() ? "" : promptEl.value;
      const r = await polishText(input, polishOpts({ prompt }));
      const shown = render(r.text, cfg().polishFormat, !!outLang?.rtl);
      out.dir = outLang?.rtl ? "rtl" : "auto";
      lastTest = shown;
      // html comes from our own renderer (all text escaped) → safe to show as-is
      if (shown.html) out.innerHTML = shown.html;
      else out.textContent = shown.text;
      out.classList.toggle("rich", !!shown.html);
      $("#pt-copy").hidden = false;
      setText(
        $("#pt-meta"),
        `${r.model} · ${(r.ms / 1000).toFixed(1)} s · ${r.promptTokens + r.outputTokens} token` +
          (r.thoughtTokens ? ` + ${r.thoughtTokens} token suy nghĩ` : "") +
          (outLang ? ` · dịch sang ${outLang.label.split(" — ")[0]}` : "") +
          (r.tried.length > 1 ? ` · đã gửi song song/dự phòng: ${r.tried.join(", ")}` : ""),
      );
    } catch (err) {
      out.className = "pt-out err";
      out.textContent = (err as Error).message;
    } finally {
      btn.disabled = false;
    }
  };

  // Logs.
  $("#log-open").onclick = () => void bridge!.openLogs();
  $("#log-copy").onclick = () => {
    void bridge!.copy(logLines.map((l) => l.line).join("\n"));
    showBanner("info", `Đã sao chép ${logLines.length} dòng log.`);
    setTimeout(clearBanner, 1500);
  };
  $("#log-clear").onclick = () => {
    logLines.length = 0;
    renderLog();
  };
  onChange($("#log-debug"), () => renderLog());
  bridge!.on("log:line", (l: LogLine) => appendLog(l));

  // Overlay placement.
  $("#overlay-preview").onclick = async () => {
    if (!(await bridge!.overlayPreview())) showBanner("warn", "Đang đọc — thử lại sau khi xong.");
  };
  $("#overlay-place").onclick = async () => {
    if (await bridge!.overlayPlace()) {
      showBanner("info", "Kéo thanh màu xanh tới vị trí mong muốn rồi bấm “Xong — lưu vị trí” trên thanh đó.");
      setTimeout(clearBanner, 6000);
    }
  };
  onInput($("#overlay-margin"), (e) => setText($("#overlay-margin-v"), `${(e.target as HTMLInputElement).value} px`));

  // Insights.
  $("#ins-refresh").onclick = () => void loadInsights();
  $("#ins-open").onclick = () => void bridge!.openMetrics();
  $("#ins-copy").onclick = async () => {
    const m = insights ?? (await loadInsights());
    if (!m) return;
    await bridge!.copy(m.report);
    showBanner("info", "Đã sao chép báo cáo — dán vào ChatGPT/Gemini/Claude để nhờ phân tích.");
    setTimeout(clearBanner, 3000);
  };
  $("#ins-clear").onclick = async () => {
    if (!confirm("Xóa toàn bộ nhật ký hiệu năng trên máy này?")) return;
    await bridge!.clearMetrics();
    $("#ins-ai-card").hidden = true;
    void loadInsights();
  };
  $("#ins-ai").onclick = async () => {
    const m = insights ?? (await loadInsights());
    if (!m) return;
    if (!apiKey) return showBanner("warn", "Cần API key (trang Cài đặt) để phân tích bằng AI.");
    const btn = $<HTMLButtonElement>("#ins-ai");
    const out = $("#ins-ai-out");
    btn.disabled = true;
    $("#ins-ai-card").hidden = false;
    out.className = "pt-out";
    out.textContent = "AI đang đọc số liệu…";
    setText($("#ins-ai-meta"), "");
    try {
      const r = await analyzeReport(m.report, apiKey);
      out.textContent = r.text; // plain text, never HTML
      setText($("#ins-ai-meta"), `· ${r.model} · ${(r.ms / 1000).toFixed(1)} s`);
    } catch (err) {
      out.className = "pt-out err";
      out.textContent = `Không phân tích được: ${(err as Error).message}`;
    } finally {
      btn.disabled = false;
    }
  };

  // Settings.
  keysCard = initKeysCard(bridge!, () => clearBanner());
  void keysCard.load();
  mediaPage = initMediaPage({
    bridge: bridge!,
    cfg,
    set,
    apiKey: () => apiKey,
    isDictating: () => !!lastSnap && lastSnap.state !== "IDLE",
    banner: showBanner,
    copy: (t) => copy(t),
    polish: async (text) => {
      const r = await runPolish(text, "media");
      if (r instanceof Error) {
        showBanner("warn", `Biên tập AI không thành công (${r.message}) — giữ bản gốc.`);
        return null;
      }
      return r?.text ?? null;
    },
  });

  // In-app test button: hold to talk (result shown here, never pasted).
  const mic = $("#mic");
  mic.onpointerdown = async (e) => {
    e.preventDefault();
    if (polishAbort) return;
    mic.setPointerCapture(e.pointerId);
    if (!(await ensureConsent())) return;
    void engine.start("app");
  };
  mic.onpointerup = () => engine.stop();
  mic.onpointercancel = () => engine.stop();

  $("#copy").onclick = () => void copy($("#t-text").textContent ?? "");
  $("#clear").onclick = () => {
    showTranscript("");
    $("#polish-note").hidden = true;
    if (lastSnap) lastSnap = { ...lastSnap, text: "" };
  };

  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || document.querySelector("sl-dialog.app-dialog")) return;
    if (polishAbort) polishAbort.abort();
    else engine.cancel();
  });

  // Global hotkey events from the main process.
  bridge!.on("engine:start", (d: { origin?: "hotkey" | "app"; pressedAt?: number }) => {
    log.debug("ui", "Nhận lệnh BẮT ĐẦU từ phím tắt", {
      engine: engine.current,
      ipcMs: d?.pressedAt ? Date.now() - d.pressedAt : undefined,
    });
    void engine.start(d?.origin ?? "hotkey", d?.pressedAt);
  });
  bridge!.on("engine:stop", () => {
    log.debug("ui", "Nhận lệnh DỪNG từ phím tắt", { engine: engine.current });
    engine.stop();
  });
  bridge!.on("engine:cancel", () => engine.cancel());
  bridge!.on("polish:skip", () => polishAbort?.abort());
  bridge!.on("quickedit:start", (d: { text?: string }) => void quickEdit(String(d?.text ?? "")));
  bridge!.on("hotkey:status", renderHotkeyStatus);
  bridge!.on("config:changed", async (p: PublicConfig) => {
    if (p.hasKey !== pub?.hasKey) apiKey = await bridge!.getApiKey();
    applyConfig(p);
  });
  navigator.mediaDevices.addEventListener("devicechange", () => void populateDevices());
}

// ---------------------------------------------------------------- consent (§1.2.10)
async function ensureConsent(): Promise<boolean> {
  if (cfg().consent) return true;
  return new Promise((resolve) => {
    const ov = document.createElement("sl-dialog");
    ov.className = "app-dialog";
    ov.setAttribute("label", "Xử lý âm thanh trên đám mây");
    ov.innerHTML = `
        <p>Khi bạn dùng phím tắt, FlowType gửi <b>giọng nói</b> tới Google Gemini Live để chuyển thành chữ. Cần Internet.</p>
        <ul>
          <li>Micro chỉ bật khi bạn giữ/bấm phím — không ghi âm nền.</li>
          <li>Chỉ đoạn có tiếng nói được gửi; không lưu âm thanh, lịch sử chỉ trong RAM.</li>
          <li>Nếu bật "Biên tập AI", văn bản được gửi tới model AI đã chọn (cùng API) để sửa câu / dịch.</li>
          <li>Không dùng cho mật khẩu/OTP/ngân hàng hay dữ liệu bệnh nhân khi chưa có thỏa thuận phù hợp với Google.</li>
        </ul>
        <sl-button slot="footer" variant="text" id="c-no">Để sau</sl-button>
        <sl-button slot="footer" variant="primary" id="c-yes">Đồng ý, bắt đầu</sl-button>`;
    document.body.appendChild(ov);
    ov.setAttribute("open", "");
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      ov.remove();
      resolve(ok);
    };
    ov.querySelector<HTMLElement>("#c-yes")!.onclick = async () => {
      applyConfig(await bridge!.setConfig({ consent: true }));
      finish(true);
    };
    ov.querySelector<HTMLElement>("#c-no")!.onclick = () => finish(false);
    ov.addEventListener("sl-request-close", (e) => {
      e.preventDefault();
      finish(false);
    });
  });
}

// ---------------------------------------------------------------- log panel
const LOG_VIEW_MAX = 400;
const logLines: LogLine[] = [];

function logRow(l: LogLine): HTMLDivElement {
  const div = document.createElement("div");
  div.className = `l-${l.level}`;
  div.textContent = l.line;
  return div;
}

function appendLog(l: LogLine): void {
  logLines.push(l);
  if (logLines.length > LOG_VIEW_MAX) logLines.shift();
  const view = $("#logview");
  if (l.level === "debug" && !$<HTMLInputElement>("#log-debug").checked) return;
  const atBottom = view.scrollTop + view.clientHeight >= view.scrollHeight - 24;
  view.appendChild(logRow(l));
  while (view.childElementCount > LOG_VIEW_MAX) view.firstElementChild!.remove();
  if (atBottom) view.scrollTop = view.scrollHeight;
}

function renderLog(): void {
  const showDebug = $<HTMLInputElement>("#log-debug").checked;
  const view = $("#logview");
  view.replaceChildren(...logLines.filter((l) => showDebug || l.level !== "debug").map(logRow));
  view.scrollTop = view.scrollHeight;
}

// ---------------------------------------------------------------- polish models
let modelOptions: ModelOption[] = POLISH_MODELS;
let modelsLive = false;
let lastTest: Rendered | null = null;

/** Grouped select: every AI Studio text model, Gemma 4 26B first; "Khác" = type an id. */
function renderModelSelect(): void {
  const sel = $<HTMLSelectElement>("#polish-model");
  const inChain = new Set(cfg().polishChain);
  // group order: first appearance (Gemma 4 26B is ranked first)
  const order = [...new Set(modelOptions.map((m) => m.group))];
  const items = order.flatMap((g) =>
    modelOptions
      .filter((m) => m.group === g && !inChain.has(m.id))
      .map((m) => ({ value: m.id, group: g, label: m.id === RECOMMENDED_MODEL && !/khuyên dùng/.test(m.label) ? `${m.label} (khuyên dùng)` : m.label })),
  );
  items.push({ value: "__custom", group: "Khác", label: "Tự nhập mã model…" });
  const html = optionsHtml(items);
  if (sel.dataset.sig !== html) {
    sel.innerHTML = html; // only when the list really changed (keeps an open dropdown stable)
    sel.dataset.sig = html;
  }
  sel.value = "";
  setText($("#polish-model-src"), modelsLive ? `· ${modelOptions.length} model từ AI Studio` : "· danh sách có sẵn");
}

/** Priority list with live health: ✓/✗ counts, typical time, "overloaded → skipped". */
function renderChain(): void {
  const ol = document.querySelector<HTMLElement>("#polish-chain");
  if (!ol || !pub) return;
  const chain = cfg().polishChain;
  const par = cfg().polishParallel;
  const now = Date.now();
  const rows = chain.map((id, i) => {
    const h = modelHealth(id);
    const label = modelOptions.find((m) => m.id === id)?.label ?? id;
    const med = h?.times.length ? [...h.times].sort((a, b) => a - b)[Math.floor(h.times.length / 2)] : 0;
    const state = h?.dead
      ? `⛔ không dùng được: ${h.dead}`
      : h && h.busyUntil > now
        ? `⏸ đang quá tải, tạm bỏ qua ${Math.ceil((h.busyUntil - now) / 1000)} s`
        : "";
    const stats = h && h.ok + h.fail ? `✓ ${h.ok} · ✗ ${h.fail}${med ? ` · ~${(med / 1000).toFixed(1)} s` : ""}` : "";
    return { id, i, label, state, stats };
  });
  const sig = JSON.stringify([rows, par]);
  if (ol.dataset.sig === sig) return;
  ol.dataset.sig = sig;
  ol.replaceChildren(
    ...rows.map(({ id, i, label, state, stats }) => {
      const li = document.createElement("li");
      if (i < par) li.className = "first";
      const name = document.createElement("div");
      name.className = "c-name";
      name.textContent = label;
      name.title = id;
      const meta = document.createElement("div");
      meta.className = `c-meta small ${state ? "warn-text" : "muted"}`;
      meta.textContent = [i < par ? "gửi ngay" : "dự phòng", stats, state].filter(Boolean).join(" · ");
      const body = document.createElement("div");
      body.className = "c-body";
      body.append(name, meta);
      const tools = document.createElement("div");
      tools.className = "c-tools";
      const mk = (txt: string, title: string, fn: () => void, off = false) => {
        const b = document.createElement("button");
        b.className = "c-btn";
        b.textContent = txt;
        b.title = title;
        b.disabled = off;
        b.onclick = fn;
        return b;
      };
      const move = (d: number) => {
        const next = [...chain];
        [next[i], next[i + d]] = [next[i + d], next[i]];
        void setChain(next);
      };
      tools.append(
        mk("↑", "Ưu tiên hơn", () => move(-1), i === 0),
        mk("↓", "Ưu tiên kém hơn", () => move(1), i === chain.length - 1),
        mk("✕", "Bỏ khỏi danh sách", () => void setChain(chain.filter((m) => m !== id)), chain.length === 1),
      );
      li.append(body, tools);
      return li;
    }),
  );
}

async function setChain(chain: string[]): Promise<void> {
  const list = [...new Set(chain.map((m) => m.trim()).filter(Boolean))].slice(0, 8);
  if (list.length && bridge) applyConfig(await bridge.setConfig({ polishChain: list }));
}

async function loadModels(manual = false): Promise<void> {
  if (!apiKey) return;
  const btn = $<HTMLButtonElement>("#polish-model-refresh");
  btn.disabled = true;
  try {
    const list = await listTextModels(apiKey);
    if (list.length) {
      modelOptions = list;
      modelsLive = true;
      renderModelSelect();
      renderChain();
      log.info("ui", "Đã tải danh sách model văn bản", { count: list.length });
    }
  } catch (err) {
    log.warn("ui", "Không tải được danh sách model", { message: (err as Error).message });
    if (manual) showBanner("warn", `Không tải được danh sách model: ${(err as Error).message}`);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- insights
let insights: MetricsResponse | null = null;

async function loadInsights(): Promise<MetricsResponse | null> {
  if (!bridge) return null;
  try {
    insights = await bridge.metricsSummary();
  } catch (err) {
    showBanner("err", `Không đọc được nhật ký hiệu năng: ${(err as Error).message}`);
    return null;
  }
  const s = insights.summary;
  const ms = (st: Stat | null) => (st ? `${st.p50} ms` : "–");
  const sub = (st: Stat | null) => (st ? `p90 ${st.p90} ms` : "chưa có dữ liệu");
  const pasted = s.outcomes.pasted ?? 0;
  const hot = Object.entries(s.outcomes)
    .filter(([k]) => k !== "shown" && k !== "cancelled")
    .reduce((a, [, v]) => a + v, 0);
  const errCount = Object.values(s.errors).reduce((a, b) => a + b, 0) + s.appErrors;
  // time saved vs typing at 40 words/min: typing time − (speaking + waiting)
  const speakMin = (s.speakMs ?? 0) / 60000;
  const waitMin = s.wait ? (s.wait.avg * s.wait.n) / 60000 : 0;
  const savedMin = s.words / 40 - speakMin - waitMin;
  const mins = (m: number) => (m >= 90 ? `${(m / 60).toFixed(1)} giờ` : m >= 1 ? `${Math.round(m)} phút` : `${Math.round(m * 60)} giây`);
  // [value, label, hint, advanced-only]
  const tiles: [string, string, string, boolean][] = [
    [String(s.dictations), "lần đọc", `${s.words.toLocaleString("vi-VN")} từ`, false],
    [speakMin ? mins(speakMin) : "–", "tổng thời gian nói", "", false],
    [s.wpm ? `${s.wpm}` : "–", "từ / phút khi nói", "gõ phím thường ~40", false],
    [s.wait ? `${(s.wait.p50 / 1000).toFixed(1)} s` : "–", "chờ: dừng nói → chữ hiện", s.wait ? `p90 ${(s.wait.p90 / 1000).toFixed(1)} s` : "", false],
    [hot ? `${Math.round((100 * pasted) / hot)}%` : "–", "tự dán thành công", `${s.outcomes.offered ?? 0} lần phải chọn tay`, false],
    [s.words && savedMin > 0 ? mins(savedMin) : "–", "tiết kiệm so với gõ", "ước tính", false],
    [ms(s.keyToMic), "bấm phím → micro thu", sub(s.keyToMic), true],
    [s.warmRate == null ? "–" : `${Math.round(s.warmRate * 100)}%`, "lần dùng micro ấm", s.keyToMicCold ? `micro lạnh: ${s.keyToMicCold.p50} ms` : "", true],
    [ms(s.connect), "kết nối Gemini", sub(s.connect), true],
    [ms(s.finalize), "dừng → có chữ (Gemini)", sub(s.finalize), true],
    [ms(s.paste), "dán vào ô", sub(s.paste), true],
  ];
  if (s.polish || s.polishRuns) tiles.push([s.polish ? `${(s.polish.p50 / 1000).toFixed(1)} s` : "–", "biên tập AI", `lỗi ${s.polishFailed}/${s.polishRuns}`, false]);
  tiles.push([String(errCount), "lỗi", s.appErrors ? `${s.appErrors} lỗi nội bộ` : "", !errCount]);
  $("#ins-stats").replaceChildren(
    ...tiles.map(([v, label, hint, adv]) => {
      const d = document.createElement("div");
      if (adv) d.dataset.adv = "";
      const b = document.createElement("b");
      b.textContent = v;
      const span = document.createElement("span");
      span.textContent = label;
      d.append(b, span);
      if (hint) {
        const sm = document.createElement("small");
        sm.className = "muted small";
        sm.textContent = hint;
        d.append(document.createElement("br"), sm);
      }
      return d;
    }),
  );
  renderRecent(s.recent ?? []);
  const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "?");
  setText($("#ins-range"), s.dictations ? `· ${fmtDate(s.since)} → ${fmtDate(s.until)} (tối đa 500 lần gần nhất)` : "· chưa có dữ liệu");

  $("#ins-sugg").replaceChildren(
    ...insights.suggestions.map((g) => {
      const li = document.createElement("li");
      li.className = `sugg-${g.level}`;
      const body = document.createElement("div");
      const t = document.createElement("b");
      t.textContent = g.title;
      const d = document.createElement("div");
      d.className = "muted small";
      d.textContent = g.detail;
      body.append(t, d);
      li.append(body);
      if (g.patch) {
        const btn = button("Áp dụng", { variant: "primary" });
        btn.onclick = async () => {
          applyConfig(await bridge!.setConfig(g.patch!));
          setDisabled(btn, true);
          btn.textContent = "✓ Đã áp dụng";
        };
        li.append(btn);
      }
      return li;
    }),
  );
  return insights;
}

const OUTCOME: Record<string, string> = {
  pasted: "✓ đã dán",
  shown: "hiện trong app",
  offered: "chọn tay",
  cancelled: "hủy",
  empty: "không có tiếng",
  error: "lỗi",
};

/** Per-dictation measurements, newest first. */
function renderRecent(rows: RecentDictation[]): void {
  const tbl = $("#ins-recent");
  if (!rows.length) {
    tbl.innerHTML = `<tbody><tr><td class="muted small">Chưa có dữ liệu — đọc vài câu rồi quay lại.</td></tr></tbody>`;
    return;
  }
  const n = (v: number | undefined | null, unit = "ms") => (v == null || !Number.isFinite(v) || v <= 0 ? "–" : unit === "s" ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)}`);
  const head = ["Giờ", "Từ", "Nói", "Phím→mic (ms)", "Kết nối (ms)", "Dừng→chữ (ms)", "AI", "Dán (ms)", "Kết quả"];
  const body = rows
    .map((r) => {
      const t = r.at ? new Date(r.at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) : "";
      const ai = r.polishMs == null ? "–" : r.polishMs < 0 ? "✗" : n(r.polishMs, "s");
      const out = r.error ? `<span class="bad" title="${escapeHtml(r.error)}">lỗi</span>` : escapeHtml(OUTCOME[r.outcome] ?? r.outcome ?? "");
      return `<tr><td>${t}</td><td class="num">${r.words}</td><td class="num">${n(r.capturedMs, "s")}</td><td class="num">${n(r.keyToMicMs)}${r.micWarm ? " 🔥" : ""}</td><td class="num">${n(r.connectMs)}</td><td class="num">${n(r.finalizeMs)}</td><td class="num">${ai}</td><td class="num">${n(r.pasteMs)}</td><td>${out}</td></tr>`;
    })
    .join("");
  tbl.innerHTML = `<thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body}</tbody>`;
}

// ---------------------------------------------------------------- helpers
function setText(el: HTMLElement, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
function sec(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}
const BANNER_VARIANT = { err: "danger", warn: "warning", info: "primary" } as const;
const BANNER_ICON = { err: "⛔", warn: "⚠", info: "ℹ" } as const;
function showBanner(kind: "err" | "warn" | "info", msg: string): void {
  const b = $("#banner");
  let a = b.querySelector<HTMLElement>("sl-alert");
  if (!a) {
    a = document.createElement("sl-alert");
    a.setAttribute("closable", "");
    a.addEventListener("sl-after-hide", () => a!.remove());
    b.append(a);
  }
  a.setAttribute("variant", BANNER_VARIANT[kind]);
  a.innerHTML = `<span slot="icon">${BANNER_ICON[kind]}</span>`;
  a.append(msg);
  a.setAttribute("open", "");
}
function clearBanner(): void {
  $("#banner").replaceChildren();
}
async function copy(text: string, html?: string): Promise<void> {
  if (!text.trim()) return;
  await bridge?.copy(text.trim(), html);
  showBanner("info", "Đã sao chép.");
  setTimeout(clearBanner, 1500);
}

let cueCtx: AudioContext | null = null;
function cue(freq: number): void {
  try {
    cueCtx ??= new AudioContext();
    const o = cueCtx.createOscillator();
    const g = cueCtx.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, cueCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.08, cueCtx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, cueCtx.currentTime + 0.09);
    o.connect(g).connect(cueCtx.destination);
    o.start();
    o.stop(cueCtx.currentTime + 0.1);
  } catch {
    /* audio cue is best-effort */
  }
}

// ---------------------------------------------------------------- smoke test
async function smoke(): Promise<void> {
  const result: Record<string, unknown> = { ok: false };
  try {
    const t0 = performance.now();
    await engine.prepare();
    result.audioPrepareMs = Math.round(performance.now() - t0);
    const probe = new Recorder();
    await probe.prepare();
    result.captureRate = probe.rate;
    result.hasKey = !!apiKey;
    if (apiKey) {
      // Opens a Live session and waits for setupComplete; sends NO audio (0 tokens).
      const live = new LiveTranscriber();
      const t1 = performance.now();
      await live.connect(
        { apiKey, model: cfg().model, advanced: false, transcribeMode: "SMART", vocab: [] },
        { onInterim() {}, onFinal() {}, onTurnComplete() {}, onUsage() {}, onGoAway() {}, onClosed() {} },
      );
      result.geminiSetupMs = Math.round(performance.now() - t1);
      result.model = cfg().model;
      live.close();
    }
    const wav = await bridge!.smokeAudio();
    if (wav && apiKey) {
      const pcm = new Int16Array(wav.pcm);
      // A: silence filter on (default). B: off → the server sees the pause and
      // finalizes by itself while the key is still held (the "already final" case).
      result.e2e = await smokeDictation(pcm, wav.rate, true);
      result.e2eServerFinalizedEarly = await smokeDictation(pcm, wav.rate, false);
      // C: Gemma rewrite of the transcript (no thinking).
      const text = (result.e2e as { text?: string }).text;
      if (text) {
        try {
          const r = await polishText(text, polishOpts({ thinking: false, prompt: "", format: "rich", lang: "keep" }));
          const out = render(r.text, "rich");
          result.polish = { ok: true, ms: r.ms, model: r.model, text: r.text, plain: out.text, html: out.html, attempts: r.attempts };
        } catch (err) {
          result.polish = { ok: false, error: (err as Error).message };
        }
        // D: AI edit + output language (the TTS sample is English → vi / zh / ar).
        const scripts: Record<string, RegExp> = { vi: /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệịỉọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i, "zh-Hans": /[一-鿿]/, ar: /[؀-ۿ]/ };
        const tr: Record<string, unknown> = { ok: true };
        for (const [code, re] of Object.entries(scripts)) {
          try {
            const r = await polishText(text, polishOpts({ thinking: false, prompt: "", format: "rich", lang: code }));
            const out = render(r.text, "rich", !!findLang(code)?.rtl);
            const good = re.test(r.text);
            tr[code] = { ok: good, ms: r.ms, text: r.text, rtlHtml: out.html?.slice(0, 40) };
            if (!good) tr.ok = false;
          } catch (err) {
            tr[code] = { ok: false, error: (err as Error).message };
            tr.ok = false;
          }
        }
        result.translate = tr;
      }
    }
    const mediaFile = new URLSearchParams(location.search).get("media");
    if (mediaFile) result.media = await smokeMedia(mediaFile);
    result.ok = [result.e2e, result.e2eServerFinalizedEarly, result.polish, result.translate, result.media].every((r) => !r || (r as { ok: boolean }).ok);
  } catch (err) {
    result.error = (err as Error).message;
  }
  bridge!.smokeResult(result);
}

/**
 * End-to-end dictation through the REAL engine path, with a speech file in
 * place of the microphone: silence gate → queue → Gemini → finals → finalize.
 * Mimics a user who keeps holding the key 2.5 s after speaking (the server
 * finalizes on its own VAD during that pause), then releases.
 */
/** Media pipeline through the real IPC (FFmpeg extract → read → chunk) with both engines. */
async function smokeMedia(file: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ok: false };
  try {
    const info = await bridge!.mediaOpen(file);
    out.durationSec = info.durationSec;
    out.video = !!info.video;
    const t0 = performance.now();
    const r = await bridge!.mediaPrepare(file, info.durationSec);
    out.prepareMs = Math.round(performance.now() - t0);
    out.samples = r.samples;
    const src: PcmSource = {
      samples: r.samples,
      read: async (o, n) => {
        const u8 = await bridge!.mediaRead(r.id, o, n);
        return new Int16Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
      },
      chunk: (s, d, i) => bridge!.mediaChunk(r.id, s, d, i),
    };
    const an = await analyze(src);
    out.segments = an.segments.length;
    const ac = new AbortController();
    const t1 = performance.now();
    const fileCues = await new FileJob(src, planPieces(an, r.samples / 16000, 15 * 60)).run(
      { models: [cfg().mediaModel, ...cfg().mediaFallback], speakers: true, apiKey },
      ac.signal,
    );
    out.file = { ms: Math.round(performance.now() - t1), cues: fileCues.length, first: fileCues[0]?.text };
    const t2 = performance.now();
    const liveCues = await new LiveFileJob(src, an.segments).run(
      { live: { apiKey, model: cfg().model, advanced: false, transcribeMode: "SMART", vocab: [] }, tpm: cfg().liveTpm, share: cfg().mediaShare / 100, workers: 2 },
      ac.signal,
    );
    out.live = { ms: Math.round(performance.now() - t2), cues: liveCues.length, first: liveCues[0]?.text };
    out.srtHead = toSrt(toSubtitleCues(fileCues, cfg().subMaxChars)).split(String.fromCharCode(10)).slice(0, 4).join(" | ");
    await bridge!.mediaRelease(r.id);
    out.ok = fileCues.length > 0 && liveCues.length > 0;
  } catch (err) {
    out.error = (err as Error).message;
  }
  return out;
}

async function smokeDictation(pcm: Int16Array, rate: number, silenceFilter: boolean): Promise<Record<string, unknown>> {
  setLogText(true); // synthetic test sentence → safe to log content
  const player = new PcmPlayer(pcm, rate);
  const states: string[] = [];
  let resolveResult!: (r: DictationResult) => void;
  const resultP = new Promise<DictationResult>((r) => (resolveResult = r));
  const e2e = new Engine(
    () => ({ ...engineConfig(), silenceFilter }),
    {
      onState: (s) => {
        if (states[states.length - 1] !== s.state) states.push(s.state);
      },
      onLevel: () => {},
      onResult: (r) => resolveResult(r),
    },
    player,
  );
  const t0 = performance.now();
  await e2e.start("app");
  await player.done;
  await new Promise((r) => setTimeout(r, 2500));
  const tRelease = performance.now();
  e2e.stop();
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 20000));
  const r = await Promise.race([resultP, timeout]);
  if (!r) return { ok: false, error: "kẹt — không có kết quả sau 20 s", states };
  return {
    ok: !r.error && !!r.text.trim(),
    text: r.text,
    uncertain: r.uncertain,
    error: r.error,
    settledBy: r.settledBy,
    audioSec: +(pcm.length / rate).toFixed(2),
    totalMs: Math.round(performance.now() - t0),
    releaseToResultMs: Math.round(performance.now() - tRelease),
    stats: r.stats,
    states,
  };
}

// ---------------------------------------------------------------- boot
async function boot(): Promise<void> {
  mount();
  installTips();
  let adv = false;
  try {
    adv = localStorage.getItem("flowtype.adv") === "1";
  } catch {
    /* ignore */
  }
  document.body.classList.toggle("adv-on", adv);
  void customElements.whenDefined("sl-switch").then(() => setAdvanced(adv));
  onChange($("#adv-toggle"), (e) => setAdvanced((e.target as HTMLElement & { checked: boolean }).checked));
  let start: PageId = "home";
  try {
    const saved = localStorage.getItem("flowtype.page");
    if (PAGES.some((p) => p.id === saved) && (adv || saved !== "logs")) start = saved as PageId;
  } catch {
    /* ignore */
  }
  showPage(start);
  if (!bridge) {
    showBanner("err", "Hãy chạy FlowType bằng ứng dụng desktop (npm start), không mở trong trình duyệt.");
    return;
  }
  installGlobalErrorLogging("ui");
  window.addEventListener("error", (ev) => !/ResizeObserver loop/.test(ev.message) && bridge.metricEvent({ kind: "app-error", message: ev.message }));
  window.addEventListener("unhandledrejection", (ev) =>
    bridge.metricEvent({ kind: "app-error", message: String((ev.reason as Error)?.message ?? ev.reason) }),
  );
  applyConfig(await bridge.getConfig());
  apiKey = await bridge.getApiKey();
  // key pool: quota state survives restarts (no secrets in it)
  keyPool.setState(await bridge.getKeyState(), (st) => void bridge.setKeyState(st));
  keyPool.setKeys(await bridge.listKeys());
  wire();
  if (start === "media") mediaPage?.onShow();
  for (const l of await bridge.getLogs()) logLines.push(l);
  renderLog();
  log.info("ui", "Cửa sổ chính sẵn sàng", {
    hasKey: !!apiKey,
    model: cfg().model,
    hotkeys: cfg().hotkeys,
    micWarm: cfg().micWarm,
    mode: cfg().mode,
    polish: cfg().polish,
    polishChain: cfg().polishChain.join(" → "),
    polishParallel: cfg().polishParallel,
  });
  void populateDevices();
  void loadModels();
  void engine.prepare(); // warm audio graph → instant start on hotkey
  if (new URLSearchParams(location.search).get("smoke") === "1") return void smoke();
  if (pub!.configRecovered) {
    showBanner("warn", `Một bản FlowType cũ đã ghi đè cài đặt — đã khôi phục ${pub!.configRecovered} cài đặt. Hãy xóa các file FlowType cũ (vd. trong thư mục release) để tránh lặp lại.`);
  }
  if (!pub!.hasKey) showPage("settings");
  if (!cfg().consent) void ensureConsent();
}

void boot();
