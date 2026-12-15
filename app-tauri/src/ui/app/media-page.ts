// "Âm thanh & Video → Chữ" page: pick/drop a file → FFmpeg → one of
//   ① Gửi dần (Gemini Live, paced to ≤ mediaShare % of the Live TPM)
//   ② Gửi cả file (Gemini Flash / Flash-Lite, timestamps + speakers)
//   ③ Video → SRT subtitles (+ translation)
// Results: readable text / SRT / VTT, copy or save next to the source file.

import type { AppConfig, FfmpegInfo, FlowtypeBridge, MediaInfo } from "../bridge";
import { analyze, planPieces, FileJob, LiveFileJob, RATE, LIVE_TOK_PER_SEC, type Analysis, type PcmSource } from "../engine/media";
import { toSubtitleCues, toSrt, toVtt, toText, translateCues, wrapLines, clock, type Cue } from "../engine/subtitles";
import { LANGS, findLang } from "../engine/langs";
import { onChange, onInput, setDisabled, tip } from "./ui";
import { keyPool, QuotaError } from "../engine/keypool";
import { log } from "../engine/log";

export interface MediaCtx {
  bridge: FlowtypeBridge;
  cfg(): AppConfig;
  set(patch: Partial<AppConfig>): Promise<unknown>;
  apiKey(): string;
  isDictating(): boolean;
  banner(kind: "err" | "warn" | "info", msg: string): void;
  copy(text: string): Promise<void>;
  polish(text: string): Promise<string | null>;
}

type Tab = "live" | "file" | "srt";

const FILE_MODELS: { id: string; label: string }[] = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite — khuyên dùng (500 yêu cầu/ngày/key)" },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite (500/ngày)" },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
  { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash — chính xác hơn (20/ngày)" },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (20/ngày)" },
  { id: "gemini-flash-latest", label: "gemini-flash-latest" },
  { id: "gemini-flash-lite-latest", label: "gemini-flash-lite-latest" },
];

const fmtBytes = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);
const fmtDur = (s: number) => {
  const m = Math.round(s / 60);
  return s < 90 ? `${Math.round(s)} giây` : m < 90 ? `${m} phút` : `${Math.floor(m / 60)} giờ ${m % 60} phút`;
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Select-or-type model field (library select + "Khác…" → text input). */
const modelPicker = (id: string, list: { id: string; label: string }[]) => `
  <sl-select id="${id}" hoist>
    ${list.map((m) => `<sl-option value="${m.id}">${esc(m.label)}</sl-option>`).join("")}
    <sl-divider></sl-divider><sl-option value="__custom">Khác — tự nhập mã model…</sl-option>
  </sl-select>
  <sl-input id="${id}-custom" spellcheck="false" placeholder="Nhập mã model rồi Enter" hidden></sl-input>`;

const TRANSLATE_MODELS = [
  { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B — 14 400 yêu cầu/ngày (khuyên dùng)" },
  { id: "gemma-4-31b-it", label: "Gemma 4 31B — chậm hơn, kỹ hơn" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite — nhanh, ổn định" },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite" },
];

export function mediaPageHtml(): string {
  return `
  <section class="page" data-page="media">
    <div class="card">
      <div class="drop" id="mf-drop">
        <div class="drop-icon">🎞</div>
        <div><b>Kéo thả file âm thanh hoặc video vào đây</b>${tip("Nhận mp3, m4a, aac, wav, flac, ogg, opus, wma, amr · mp4, mkv, mov, webm, avi… — dài bao nhiêu cũng được.<br>Cần FFmpeg để đọc file (ứng dụng tự tải nếu máy chưa có, ~100 MB, không đóng gói kèm để giữ app nhỏ).")}</div>
        <sl-button id="mf-pick" variant="primary">📂 Chọn file…</sl-button>
      </div>
      <div id="mf-info" class="mf-info" hidden></div>
      <div class="row ff-row">
        <span class="small" id="ff-status">FFmpeg: đang kiểm tra…</span>
        <sl-button id="ff-dl" size="small" hidden>⬇ Tải FFmpeg tự động (~100 MB)</sl-button>
        <sl-progress-bar id="ff-bar" value="0" hidden></sl-progress-bar>
      </div>
    </div>

    <div class="card">
      <sl-tab-group id="mf-tabs" class="mf-tabs">
        <sl-tab slot="nav" panel="file"><span class="tab-t"><b>📝 Ra văn bản</b><small>Có người nói, mốc giờ</small></span></sl-tab>
        <sl-tab slot="nav" panel="srt"><span class="tab-t"><b>🎬 Ra phụ đề</b><small>SRT, có thể dịch</small></span></sl-tab>
        <sl-tab slot="nav" panel="live" data-adv><span class="tab-t"><b>⚡ Gửi dần</b><small>Gemini Live</small></span></sl-tab>

        <sl-tab-panel name="live">
          <p class="pane-lead">Phiên âm bằng model đọc chính tả (Gemini Live)${tip("Dùng đúng model phiên âm của tính năng đọc chính tả. Ứng dụng tự tách các câu nói, gửi nhanh hơn thời gian thực (~5–8×) nhưng <b>chỉ dùng tối đa phần trăm hạn mức</b> bạn chọn (mỗi key: 20 000 token/phút) — phần còn lại để bạn <b>vẫn đọc chính tả bình thường</b>. Khi bạn đang đọc, việc xử lý file tự tạm dừng.<br>Không phân biệt người nói; mốc thời gian theo từng câu.")}</p>
          <div class="grid2">
            <div class="field">
              <label>Hạn mức tối đa cho file: <b id="mf-share-v"></b>${tip("Phần trăm hạn mức Gemini Live dành cho việc xử lý file. Phần còn lại dành cho đọc chính tả.")}</label>
              <sl-range min="10" max="90" step="5" data-cfg="mediaShare" data-type="number" id="mf-share"></sl-range>
            </div>
            <div class="field">
              <label>Số phiên song song${tip("Nhiều phiên = nhanh hơn nhưng cần nhiều key. 2 phiên là hợp lý với 1–2 key.")}</label>
              <sl-select data-cfg="mediaWorkers" data-type="number" hoist>
                <sl-option value="1">1 phiên</sl-option><sl-option value="2">2 phiên (khuyên dùng)</sl-option><sl-option value="3">3 phiên</sl-option><sl-option value="4">4 phiên (cần nhiều key)</sl-option>
              </sl-select>
            </div>
          </div>
        </sl-tab-panel>

        <sl-tab-panel name="file">
          <p class="pane-lead">Chuyển cả file thành văn bản${tip("Cắt file thành từng đoạn dài (tại chỗ im lặng), mỗi đoạn gửi trọn vẹn cho Gemini Flash / Flash-Lite. Nhanh nhất, có <b>mốc thời gian</b> và <b>phân biệt người nói</b>.<br>Không dùng hạn mức của đọc chính tả. Model chính hết lượt → tự chuyển key rồi chuyển model dự phòng.")}</p>
          <div class="grid2">
            <div class="field sw-field">
              <sl-switch data-cfg="mediaSpeakers">Phân biệt người nói</sl-switch>${tip("Ghi rõ Người 1, Người 2… trước mỗi câu. Hợp với cuộc họp, phỏng vấn.")}
            </div>
          </div>
          <div class="grid2" data-adv>
            <div class="field">
              <label>Model chính${tip("Flash-Lite: nhanh, 500 yêu cầu/ngày mỗi key (khuyên dùng). Flash: chính xác hơn nhưng chỉ 20 yêu cầu/ngày.")}</label>
              ${modelPicker("mf-model", FILE_MODELS)}
            </div>
            <div class="field">
              <label>Model dự phòng${tip("Dùng lần lượt khi model chính hết lượt hoặc lỗi. Cách nhau bằng dấu phẩy.")}</label>
              <sl-input id="mf-fallback" spellcheck="false"></sl-input>
            </div>
            <div class="field">
              <label>Độ dài mỗi đoạn (phút)${tip("File được cắt thành các đoạn dài khoảng này (tại chỗ im lặng). Đoạn ngắn = ít lỗi hơn nhưng tốn nhiều lượt yêu cầu hơn.")}</label>
              <sl-input type="number" min="2" max="40" data-cfg="mediaChunkMin" data-type="number" class="num-input"></sl-input>
            </div>
          </div>
        </sl-tab-panel>

        <sl-tab-panel name="srt">
          <p class="pane-lead">Tạo phụ đề cho video${tip("Tạo file <b>.srt</b> nhập thẳng vào Premiere, CapCut, DaVinci Resolve, VLC, YouTube… (tối đa 2 dòng, ≤ 7 giây mỗi câu). Có thể dịch phụ đề sang ngôn ngữ khác, giữ nguyên thời gian.")}</p>
          <div class="grid2" data-adv>
            <div class="field">
              <label>Cách phiên âm${tip("<dl><dt>Gửi cả file (khuyên dùng)</dt><dd>Mốc thời gian chuẩn, nhanh.</dd><dt>Gửi dần — Gemini Live</dt><dd>Dùng hạn mức đọc chính tả, chậm hơn.</dd></dl>")}</label>
              <sl-select id="sub-engine" value="file" hoist>
                <sl-option value="file">Gửi cả file (khuyên dùng)</sl-option>
                <sl-option value="live">Gửi dần — Gemini Live</sl-option>
              </sl-select>
            </div>
            <div class="field">
              <label>Số ký tự tối đa mỗi dòng${tip("Dòng phụ đề dài hơn sẽ được ngắt. 42 là chuẩn phổ biến cho video ngang.")}</label>
              <sl-input type="number" min="20" max="80" data-cfg="subMaxChars" data-type="number" class="num-input"></sl-input>
            </div>
          </div>
          <div class="sub-translate">
            <sl-switch id="sub-translate">Dịch phụ đề sang ngôn ngữ khác</sl-switch>
            <div class="grid2" id="sub-translate-opts" hidden>
              <div class="field">
                <label>Dịch sang</label>
                <sl-select data-cfg="translateLang" hoist>${LANGS.map((l) => `<sl-option value="${l.code}">${esc(l.label)}</sl-option>`).join("")}</sl-select>
              </div>
              <div class="field" data-adv>
                <label>Model dịch</label>
                ${modelPicker("mf-tmodel", TRANSLATE_MODELS)}
              </div>
              <div class="field sw-field">
                <sl-switch id="sub-bi">Song ngữ</sl-switch>${tip("Mỗi câu phụ đề có 2 dòng: dòng gốc + dòng dịch.")}
              </div>
            </div>
          </div>
        </sl-tab-panel>
      </sl-tab-group>

      <div class="muted small" id="mf-est"></div>
      <div class="row run-row">
        <sl-button id="mf-run" variant="primary" disabled>▶ Bắt đầu</sl-button>
        <sl-button id="mf-stop" hidden>■ Dừng</sl-button>
        <sl-progress-bar id="mf-bar" class="grow" value="0"></sl-progress-bar>
        <span class="small" id="mf-status"></span>
      </div>
    </div>

    <div class="card" id="mf-result" hidden>
      <div class="row log-tools">
        <sl-select id="mf-view" value="text" size="small" hoist>
          <sl-option value="text">Văn bản</sl-option>
          <sl-option value="srt">Phụ đề SRT</sl-option>
          <sl-option value="srt-src" disabled>Phụ đề SRT (bản gốc, chưa dịch)</sl-option>
        </sl-select>
        <sl-checkbox id="mf-ts" size="small">Mốc thời gian</sl-checkbox>
        <sl-checkbox id="mf-spk" size="small" checked>Người nói</sl-checkbox>
        <span class="grow"></span>
        <sl-button id="mf-copy" size="small">📋 Sao chép</sl-button>
        <sl-button id="mf-polish" size="small" title="Biên tập lại văn bản bằng model ở trang Biên tập AI">✨ Biên tập AI</sl-button>
        <sl-button size="small" data-save="txt" title="Lưu văn bản cạnh file gốc">💾 .txt</sl-button>
        <sl-button size="small" data-save="srt" title="Lưu phụ đề SubRip">.srt</sl-button>
        <sl-button size="small" data-save="md" data-adv>.md</sl-button>
        <sl-button size="small" data-save="vtt" data-adv>.vtt</sl-button>
      </div>
      <div id="mf-out" class="mf-out" tabindex="0"></div>
      <div class="muted small" id="mf-meta"></div>
    </div>
  </section>`;
}

export function initMediaPage(ctx: MediaCtx): { onShow(): void } {
  const { bridge } = ctx;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
  let ff: FfmpegInfo | null = null;
  let info: MediaInfo | null = null;
  let prepared: { path: string; id: string; samples: number; src: PcmSource; an?: Analysis } | null = null;
  let tab: Tab = "file";
  let running: AbortController | null = null;
  let liveJob: LiveFileJob | null = null;
  let fileJob: FileJob | null = null;
  let fileSig = ""; // settings the file job was planned with
  let cues: Cue[] = []; // transcript cues (absolute seconds)
  let subs: Cue[] | null = null; // subtitle cues (maybe translated)
  let subsSrc: Cue[] | null = null; // subtitle cues before translation
  let polished: string | null = null;
  let polishedKey = "";

  try {
    const t = localStorage.getItem("flowtype.mediaTab");
    if (t === "live" || t === "file" || t === "srt") tab = t;
  } catch {
    /* ignore */
  }

  // ---------------------------------------------------------- FFmpeg
  async function checkFfmpeg(): Promise<void> {
    ff = await bridge.ffmpegStatus();
    const st = q("#ff-status");
    if (ff.ok) {
      st.innerHTML = `FFmpeg <span class="ok">✓ ${esc(ff.version ?? "")}</span> <span class="muted">· ${ff.source === "app" ? "bản ứng dụng đã tải" : ff.source === "custom" ? "đường dẫn tự chọn" : "có sẵn trên máy"}</span>`;
      q("#ff-dl").hidden = true;
    } else {
      st.innerHTML = '<span class="warn">Chưa có FFmpeg</span> — cần để đọc mp3/mp4/… (không đóng gói kèm app để giữ dung lượng nhỏ).';
      q("#ff-dl").hidden = false;
    }
    updateRun();
  }
  q("#ff-dl").onclick = async () => {
    const btn = q("#ff-dl");
    setDisabled(btn, true);
    q("#ff-bar").hidden = false;
    const r = await bridge.ffmpegDownload();
    setDisabled(btn, false);
    q("#ff-bar").hidden = true;
    if (!r.ok) ctx.banner("err", `Tải FFmpeg thất bại: ${r.error ?? "?"}`);
    await checkFfmpeg();
  };
  bridge.on("ffmpeg:progress", (p: { phase: string; got: number; total: number }) => {
    const st = q("#ff-status");
    if (p.phase === "download") {
      st.textContent = `Đang tải FFmpeg… ${fmtBytes(p.got)}${p.total ? ` / ${fmtBytes(p.total)}` : ""}`;
      setBar("#ff-bar", p.total ? p.got / p.total : 0);
    } else st.textContent = "Đang giải nén FFmpeg…";
  });

  // ---------------------------------------------------------- file
  async function openFile(path: string): Promise<void> {
    if (running) return ctx.banner("warn", "Đang xử lý một file — bấm Dừng trước.");
    if (!ff?.ok) await checkFfmpeg();
    if (!ff?.ok) return ctx.banner("warn", "Cần FFmpeg để đọc file — bấm “Tải FFmpeg tự động”.");
    try {
      info = await bridge.mediaOpen(path);
    } catch (e) {
      info = null;
      ctx.banner("err", (e as Error).message);
      return updateRun();
    }
    if (prepared && prepared.path !== info.path) {
      void bridge.mediaRelease(prepared.id);
      prepared = null;
    }
    liveJob = fileJob = null;
    cues = [];
    subs = subsSrc = null;
    polished = null;
    q("#mf-result").hidden = true;
    const el = q("#mf-info");
    el.hidden = false;
    el.innerHTML = `<b>${info.video ? "🎬" : "🎵"} ${esc(info.name)}</b>
      <span class="muted small">${fmtDur(info.durationSec)} · ${fmtBytes(info.bytes)} · âm thanh: ${esc(info.audio)}${info.video ? ` · video: ${esc(info.video)}` : ""}</span>`;
    if (info.video && tab !== "srt") showTab("srt");
    setStatus("");
    updateRun();
  }
  q("#mf-pick").onclick = async () => {
    const p = await bridge.mediaPick();
    if (p) await openFile(p);
  };
  const drop = q("#mf-drop");
  // dropping a file anywhere else must not navigate the window away
  for (const ev of ["dragover", "drop"]) document.addEventListener(ev, (e) => e.preventDefault());
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const f = e.dataTransfer?.files?.[0];
    if (f) void openFile(bridge.pathForFile(f));
  });

  // ---------------------------------------------------------- tabs + estimate
  const tabs = q<HTMLElement & { show(name: string): void }>("#mf-tabs");
  function showTab(t: Tab, fromUser = false): void {
    if (t === "live" && !document.body.classList.contains("adv-on")) t = "file"; // "Gửi dần" is an advanced tab
    tab = t;
    try {
      localStorage.setItem("flowtype.mediaTab", t);
    } catch {
      /* ignore */
    }
    if (!fromUser) void customElements.whenDefined("sl-tab-group").then(() => requestAnimationFrame(() => tabs.show(t)));
    updateRun();
  }
  tabs.addEventListener("sl-tab-show", (e) => {
    const name = (e as CustomEvent<{ name: string }>).detail.name as Tab;
    if (name !== tab) showTab(name, true);
  });

  const engineFor = (): "live" | "file" => (tab === "srt" ? (q<HTMLSelectElement>("#sub-engine").value as "live" | "file") : tab);
  const translateOn = () => (q("#sub-translate") as HTMLElement & { checked: boolean }).checked;

  // select-or-type model fields (not generic data-cfg: they have a "Khác…" choice)
  function bindModelPicker(id: string, key: "mediaModel" | "translateModel"): () => void {
    const sel = q<HTMLSelectElement>(`#${id}`);
    const custom = q<HTMLInputElement>(`#${id}-custom`);
    const known = () => [...sel.querySelectorAll("sl-option")].some((o) => o.getAttribute("value") === ctx.cfg()[key]);
    const sync = () => {
      const isKnown = known();
      sel.value = isKnown ? ctx.cfg()[key] : "__custom";
      custom.hidden = isKnown;
      if (!isKnown && document.activeElement !== custom) custom.value = ctx.cfg()[key];
    };
    onChange(sel, () => {
      if (sel.value === "__custom") {
        custom.hidden = false;
        custom.focus();
      } else void ctx.set({ [key]: sel.value } as Partial<AppConfig>).then(updateRun);
    });
    onChange(custom, () => {
      const v = String(custom.value).trim();
      if (v) void ctx.set({ [key]: v } as Partial<AppConfig>).then(updateRun);
    });
    return sync;
  }
  const syncModel = bindModelPicker("mf-model", "mediaModel");
  const syncTModel = bindModelPicker("mf-tmodel", "translateModel");

  function estimateText(): string {
    if (!info) return "";
    const c = ctx.cfg();
    const dur = prepared?.an ? prepared.an.speechSec : info.durationSec;
    const keys = Math.max(1, keyPool.count);
    if (engineFor() === "live") {
      const tok = dur * LIVE_TOK_PER_SEC;
      const perMin = c.liveTpm * (c.mediaShare / 100) * Math.min(keys, c.mediaWorkers);
      const speedCap = 8 * c.mediaWorkers * 60 * LIVE_TOK_PER_SEC; // ≤ 8× real time per session
      const minutes = tok / Math.min(perMin, speedCap);
      return `Ước tính ①: ~${Math.round(tok).toLocaleString("vi-VN")} token${prepared?.an ? " (chỉ phần có tiếng nói)" : ""} · khoảng ${minutes < 1 ? "dưới 1" : Math.ceil(minutes)} phút với ${keyPool.count || 1} key · mỗi key chỉ dùng ≤ ${c.mediaShare}% TPM.`;
    }
    const reqs = Math.ceil(info.durationSec / (c.mediaChunkMin * 60));
    return `Ước tính ②: ${reqs} yêu cầu (${c.mediaChunkMin} phút/đoạn) · ~${Math.round(info.durationSec * 32).toLocaleString("vi-VN")} token âm thanh · ${c.mediaModel} (Flash-Lite: 500 yêu cầu/ngày mỗi key).`;
  }
  function updateRun(): void {
    setDisabled(q("#mf-run"), !info || !ff?.ok || !!running);
    q("#sub-translate-opts").hidden = !translateOn();
    q("#mf-est").textContent = estimateText();
    const resumable = (engineFor() === "live" ? liveJob?.doneCount : fileJob?.doneCount) ?? 0;
    q("#mf-run").textContent = running ? "Đang chạy…" : resumable && !cues.length ? "▶ Tiếp tục" : tab === "srt" ? "▶ Tạo phụ đề" : "▶ Phiên âm";
  }
  const shareInput = q<HTMLInputElement>("#mf-share");
  const showShare = () => (q("#mf-share-v").textContent = `${shareInput.value}%`);
  onInput(shareInput, showShare);
  const fb = q<HTMLInputElement>("#mf-fallback");
  onChange(fb, () => void ctx.set({ mediaFallback: String(fb.value).split(/[,\s]+/).filter(Boolean) }));
  for (const id of ["#sub-engine", "#sub-translate"]) onChange(q(id), updateRun);

  // ---------------------------------------------------------- progress
  function setBar(sel: string, p: number): void {
    (q(sel) as HTMLElement & { value: number }).value = Math.round(Math.max(0, Math.min(1, p)) * 100);
  }
  function setStatus(t: string): void {
    q("#mf-status").textContent = t;
  }
  bridge.on("media:progress", (p: { phase: string; p: number }) => {
    if (p.phase === "extract") {
      setBar("#mf-bar", p.p * 0.1);
      setStatus(`Đang tách âm thanh… ${Math.round(p.p * 100)}%`);
    }
  });

  // ---------------------------------------------------------- run
  async function ensurePrepared(signal: AbortSignal): Promise<NonNullable<typeof prepared>> {
    if (prepared && prepared.path === info!.path) return prepared;
    setStatus("Đang tách âm thanh…");
    const r = await bridge.mediaPrepare(info!.path, info!.durationSec);
    const id = r.id;
    const src: PcmSource = {
      samples: r.samples,
      read: async (o, n) => {
        const u8 = await bridge.mediaRead(id, o, n);
        return new Int16Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
      },
      chunk: (s, d, i) => bridge.mediaChunk(id, s, d, i),
    };
    prepared = { path: info!.path, id, samples: r.samples, src };
    setStatus("Đang tìm các câu nói…");
    prepared.an = await analyze(src, (p) => setBar("#mf-bar", 0.1 + p * 0.05), signal);
    log.info("ui", "Phân tích file xong", { segments: prepared.an.segments.length, speechSec: Math.round(prepared.an.speechSec), totalSec: Math.round(r.samples / RATE) });
    return prepared;
  }

  q("#mf-run").onclick = async () => {
    if (!info || running) return;
    if (!keyPool.count && !ctx.apiKey()) return ctx.banner("warn", "Cần ít nhất một API key (trang Cài đặt).");
    const ac = new AbortController();
    running = ac;
    q("#mf-stop").hidden = false;
    updateRun();
    const t0 = performance.now();
    const c = ctx.cfg();
    const eng = engineFor();
    let tokens = 0;
    let model = eng === "live" ? c.model : c.mediaModel;
    try {
      const p = await ensurePrepared(ac.signal);
      const totalSec = p.samples / RATE;
      const progress = (x: { doneSec: number; totalSec: number; note?: string }) => {
        const f = x.totalSec ? x.doneSec / x.totalSec : 0;
        setBar("#mf-bar", 0.15 + f * (tab === "srt" && translateOn() ? 0.65 : 0.85));
        setStatus(`${Math.round(f * 100)}% · ${clock(x.doneSec)} / ${clock(x.totalSec)}${x.note ? ` · ${x.note}` : ""}`);
      };
      const partial = new Map<number, Cue[]>();
      let painted = 0;
      const onCue = (cue: Cue, i: number) => {
        const arr = partial.get(i) ?? [];
        arr.push(cue);
        partial.set(i, arr);
        if (performance.now() - painted > 400) {
          painted = performance.now();
          cues = [...partial.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, v]) => v);
          paint(true);
        }
      };
      if (eng === "live") {
        if (!liveJob) liveJob = new LiveFileJob(p.src, p.an!.segments);
        const base = { apiKey: ctx.apiKey(), model: c.model, advanced: false, transcribeMode: c.transcribeMode, vocab: [] as string[] };
        cues = await liveJob.run(
          { live: base, tpm: c.liveTpm, share: c.mediaShare / 100, workers: c.mediaWorkers, isBusy: ctx.isDictating, onProgress: progress, onCue },
          ac.signal,
        );
        tokens = liveJob.tokens;
      } else {
        const sig = [c.mediaModel, c.mediaFallback.join(), c.mediaSpeakers, c.mediaChunkMin].join("|");
        if (!fileJob || fileSig !== sig) {
          fileJob = new FileJob(p.src, planPieces(p.an!, totalSec, c.mediaChunkMin * 60));
          fileSig = sig;
        }
        cues = await fileJob.run(
          { models: [c.mediaModel, ...c.mediaFallback.filter((m) => m !== c.mediaModel)], speakers: c.mediaSpeakers, concurrency: 2, apiKey: ctx.apiKey(), onProgress: progress, onCue },
          ac.signal,
        );
        tokens = fileJob.tokens.prompt + fileJob.tokens.output;
        model = [...fileJob.modelsUsed].join(", ") || model;
      }
      subs = subsSrc = toSubtitleCues(cues, c.subMaxChars);
      polished = null;
      const target = findLang(c.translateLang);
      if (tab === "srt" && translateOn() && target) {
        setStatus(`Đang dịch phụ đề sang ${target.label.split(" — ")[0]}…`);
        const bi = (q("#sub-bi") as HTMLElement & { checked: boolean }).checked;
        const tr = await translateCues(subsSrc, {
          lang: target.prompt,
          models: [c.translateModel, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"].filter((m, i, a) => a.indexOf(m) === i),
          bilingual: bi,
          signal: ac.signal,
          apiKey: ctx.apiKey(),
          onProgress: (d, n) => {
            setBar("#mf-bar", 0.8 + (d / n) * 0.2);
            setStatus(`Đang dịch… ${d}/${n} câu`);
          },
        });
        subs = tr.map((x) => (bi ? x : { ...x, text: wrapLines(x.text, c.subMaxChars) }));
      }
      setBar("#mf-bar", 1);
      const sec = Math.round((performance.now() - t0) / 1000);
      setStatus(`Xong · ${cues.length} câu · ${sec} giây`);
      q<HTMLSelectElement>("#mf-view").value = tab === "srt" ? "srt" : "text";
      paint(false);
      q("#mf-meta").textContent = `${eng === "live" ? "① Gemini Live" : "② " + model} · ${cues.length} câu · ${Math.round(totalSec / 60)} phút âm thanh · ~${Math.round(tokens).toLocaleString("vi-VN")} token · ${sec} giây`;
      bridge.metricEvent({ kind: "media-job", engine: tab === "srt" ? `srt-${eng}` : eng, ok: true, audioSec: totalSec, ms: performance.now() - t0, cues: cues.length, tokens, keys: keyPool.count, model });
    } catch (e) {
      const msg = (e as Error).message;
      if (ac.signal.aborted) {
        const done = (eng === "live" ? liveJob?.doneCount : fileJob?.doneCount) ?? 0;
        setStatus(done ? "Đã dừng — bấm “Tiếp tục” để làm nốt phần còn lại." : "Đã dừng.");
      } else {
        setStatus("Lỗi");
        ctx.banner(e instanceof QuotaError ? "warn" : "err", e instanceof QuotaError ? `${msg} Phần đã xong được giữ lại — bấm “Tiếp tục” sau.` : `Xử lý file thất bại: ${msg}`);
        log.error("ui", "Xử lý file thất bại", { message: msg });
      }
      bridge.metricEvent({ kind: "media-job", engine: eng, ok: false, audioSec: info.durationSec, ms: performance.now() - t0, cues: cues.length, tokens, keys: keyPool.count, model, error: msg });
      if (cues.length) paint(false);
    } finally {
      running = null;
      q("#mf-stop").hidden = true;
      updateRun();
    }
  };
  q("#mf-stop").onclick = () => running?.abort();

  // ---------------------------------------------------------- output
  const optTs = q<HTMLInputElement>("#mf-ts");
  const optSpk = q<HTMLInputElement>("#mf-spk");
  const view = q<HTMLSelectElement>("#mf-view");
  function currentText(kind = view.value): string {
    const c = ctx.cfg();
    if (kind === "srt") return toSrt(subs ?? toSubtitleCues(cues, c.subMaxChars));
    if (kind === "srt-src") return toSrt(subsSrc ?? toSubtitleCues(cues, c.subMaxChars));
    if (kind === "vtt") return toVtt(subs ?? toSubtitleCues(cues, c.subMaxChars));
    const key = `${optTs.checked}${optSpk.checked}`;
    if (polished && polishedKey === key) return polished;
    return toText(cues, { timestamps: optTs.checked, speakers: optSpk.checked });
  }
  function paint(partial: boolean): void {
    q("#mf-result").hidden = false;
    (q("#mf-view sl-option[value='srt-src']") as HTMLElement & { disabled: boolean }).disabled = !subsSrc || subs === subsSrc;
    const out = q("#mf-out");
    out.textContent = currentText();
    out.dir = view.value !== "text" && findLang(ctx.cfg().translateLang)?.rtl && subs !== subsSrc ? "rtl" : "auto";
    if (partial) out.scrollTop = out.scrollHeight;
  }
  for (const el of [view, optTs, optSpk]) onChange(el, () => paint(false));
  q("#mf-copy").onclick = () => void ctx.copy(currentText());
  q("#mf-polish").onclick = async () => {
    const text = toText(cues, { timestamps: false, speakers: optSpk.checked });
    if (!text) return;
    if (text.length > 12000) return ctx.banner("warn", "Văn bản quá dài để biên tập một lần (> 12 000 ký tự) — hãy sao chép từng phần sang trang Biên tập AI.");
    const btn = q("#mf-polish");
    setDisabled(btn, true);
    btn.textContent = "✨ Đang biên tập…";
    const r = await ctx.polish(text);
    setDisabled(btn, false);
    btn.textContent = "✨ Biên tập AI";
    if (r) {
      polished = r;
      polishedKey = `false${optSpk.checked}`;
      optTs.checked = false;
      view.value = "text";
      paint(false);
    }
  };
  const FILTERS: Record<string, { name: string; extensions: string[] }> = {
    txt: { name: "Văn bản", extensions: ["txt"] },
    md: { name: "Markdown", extensions: ["md"] },
    srt: { name: "Phụ đề SubRip", extensions: ["srt"] },
    vtt: { name: "Phụ đề WebVTT", extensions: ["vtt"] },
  };
  for (const b of document.querySelectorAll<HTMLElement>("[data-save]")) {
    b.onclick = async () => {
      if (!info || !cues.length) return;
      const ext = b.dataset.save!;
      const base = info.name.replace(/\.[^.]+$/, "");
      const translated = subs && subs !== subsSrc && (ext === "srt" || ext === "vtt");
      const suffix = translated ? `.${ctx.cfg().translateLang}` : ""; // video.vi.srt — players pick it up
      let content = ext === "srt" ? currentText("srt") : ext === "vtt" ? currentText("vtt") : currentText("text");
      if (ext === "md") content = `# ${base}\n\n${content.split("\n").join("\n\n")}\n`;
      const p = await bridge.mediaSave({ defaultPath: `${info.dir}\\${base}${suffix}.${ext}`, content, filters: [FILTERS[ext]] });
      if (p) setStatus(`Đã lưu ${p.split(/[\\/]/).pop()}`);
    };
  }

  showTab(tab);
  let checked = false;
  return {
    onShow() {
      const c = ctx.cfg();
      fb.value = c.mediaFallback.join(", ");
      syncModel();
      syncTModel();
      showShare();
      if (!checked) {
        checked = true;
        void checkFfmpeg();
      }
      updateRun();
    },
  };
}
