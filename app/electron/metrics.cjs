"use strict";
// Performance journal: ONE compact JSON line per dictation (plus app start /
// crash events) in %APPDATA%\FlowType\metrics\dictations-YYYY-MM.jsonl.
//
// Only what matters for tuning is stored — timings, outcome, settings in use,
// sizes. Never the transcript, never audio, never the API key or prompt.
// From these records we compute a summary, rule-based suggestions and a
// Markdown report that an AI (Gemini in-app, or any chatbot) can read to
// propose concrete optimizations.

const fs = require("node:fs");
const path = require("node:path");

const KEEP_DAYS = 90;
const SCHEMA = 1;

function fileFor(dir, d = new Date()) {
  return path.join(dir, `dictations-${d.toISOString().slice(0, 7)}.jsonl`);
}

function record(dir, rec) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(fileFor(dir), JSON.stringify({ v: SCHEMA, at: new Date().toISOString(), ...rec }) + "\n");
  } catch {
    /* metrics must never break the app */
  }
}

function prune(dir) {
  try {
    const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true });
    }
  } catch {
    /* nothing yet */
  }
}

function clear(dir) {
  try {
    for (const f of fs.readdirSync(dir)) if (f.endsWith(".jsonl")) fs.rmSync(path.join(dir, f), { force: true });
  } catch {
    /* nothing */
  }
}

/** Most recent `limit` records, oldest first. */
function load(dir, limit = 500) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^dictations-\d{4}-\d{2}\.jsonl$/.test(f)).sort().reverse();
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    let lines = [];
    try {
      lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean);
    } catch {
      continue;
    }
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      try {
        out.push(JSON.parse(lines[i]));
      } catch {
        /* skip a torn line */
      }
    }
    if (out.length >= limit) break;
  }
  return out.reverse();
}

// ---------------------------------------------------------------- summary
function stat(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p) => v[Math.min(v.length - 1, Math.round(p * (v.length - 1)))];
  return { n: v.length, p50: q(0.5), p90: q(0.9), max: v[v.length - 1], avg: Math.round(v.reduce((a, b) => a + b, 0) / v.length) };
}

function countBy(items, key) {
  const m = {};
  for (const it of items) {
    const k = key(it);
    if (k == null || k === "") continue;
    m[k] = (m[k] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
}

function summarize(recs) {
  const dict = recs.filter((r) => r.kind === "dictation");
  const real = dict.filter((r) => r.outcome !== "cancelled");
  const warm = real.filter((r) => r.micWarm);
  const cold = real.filter((r) => !r.micWarm);
  const pol = real.filter((r) => r.polish);
  const sumCap = real.reduce((a, r) => a + (r.capturedMs || 0), 0);
  const sumSent = real.reduce((a, r) => a + (r.sentMs || 0), 0);
  return {
    records: recs.length,
    dictations: dict.length,
    since: dict[0]?.at || null,
    until: dict[dict.length - 1]?.at || null,
    outcomes: countBy(dict, (r) => r.outcome),
    offerReasons: countBy(dict.filter((r) => r.outcome === "offered"), (r) => r.reason),
    origins: countBy(dict, (r) => r.origin),
    hotkeys: countBy(dict, (r) => r.hotkey),
    words: real.reduce((a, r) => a + (r.words || 0), 0),
    keyToMic: stat(real.map((r) => r.keyToMicMs)),
    keyToMicWarm: stat(warm.map((r) => r.keyToMicMs)),
    keyToMicCold: stat(cold.map((r) => r.keyToMicMs)),
    micOpenCold: stat(cold.map((r) => r.micOpenMs)),
    warmRate: real.length ? +(warm.length / real.length).toFixed(2) : null,
    connect: stat(real.map((r) => r.connectMs || undefined)),
    finalize: stat(real.map((r) => r.finalizeMs || undefined)),
    paste: stat(real.map((r) => r.pasteMs)),
    captured: stat(real.map((r) => r.capturedMs)),
    sentRatio: sumCap ? +(sumSent / sumCap).toFixed(2) : null,
    polish: stat(pol.filter((r) => r.polish.ok).map((r) => r.polish.ms)),
    polishFailed: pol.filter((r) => !r.polish.ok).length,
    polishRuns: pol.length,
    uncertain: real.filter((r) => r.uncertain).length,
    emptyShort: real.filter((r) => r.outcome === "empty" && (r.capturedMs || 0) < 800).length,
    settledBy: countBy(real, (r) => r.settledBy && String(r.settledBy).replace(/\d+ ms/g, "N ms")),
    errors: countBy(dict, (r) => r.error && String(r.error).slice(0, 90)),
    appErrors: recs.filter((r) => r.kind === "app-error").length,
    appStarts: recs.filter((r) => r.kind === "app-start").length,
  };
}

// ---------------------------------------------------------------- rules
/** Local, deterministic suggestions. `patch` = config change the UI can apply in one click. */
function suggestions(s, cfg) {
  const out = [];
  const add = (level, title, detail, patch) => out.push({ level, title, detail, patch });
  if (s.dictations < 5) {
    add("info", "Chưa đủ dữ liệu", "Cần ít nhất 5 lần đọc để phân tích đáng tin cậy.");
    return out;
  }
  const cold = s.keyToMicCold;
  if (cold && cold.p50 > 150 && cfg.micWarm === "off") {
    add(
      "warn",
      `Micro mở chậm (${cold.p50} ms trung vị) → mất chữ đầu`,
      "Bật “Micro ấm – thông minh”: micro giữ mở một lúc sau mỗi lần đọc, lần sau bắt đầu tức thì và có thêm 0,25 s đệm trước khi bấm phím.",
      { micWarm: "smart" },
    );
  }
  if (cfg.micWarm === "smart" && s.warmRate != null && s.warmRate < 0.4 && cold && cold.p50 > 150) {
    const next = Math.min(900, Math.max(300, (cfg.micWarmSec || 120) * 2));
    add(
      "info",
      `Chỉ ${Math.round(s.warmRate * 100)}% lần đọc dùng micro ấm`,
      `Bạn thường nghỉ lâu hơn ${cfg.micWarmSec} s giữa các lần đọc. Tăng thời gian giữ lên ${next} s, hoặc chọn “Luôn sẵn sàng”.`,
      { micWarmSec: next },
    );
  }
  if (s.connect && s.connect.p90 > 1500) {
    add(
      "warn",
      `Kết nối Gemini chậm (p90 ${s.connect.p90} ms)`,
      "Âm thanh vẫn được đệm nên không mất chữ, nhưng chữ hiện chậm. Kiểm tra mạng/VPN/proxy; mạng di động hoặc Wi-Fi yếu thường gây ra.",
    );
  }
  if (s.finalize && s.finalize.p90 > 2000) {
    const detail =
      cfg.tailMs > 350
        ? `Thời gian thu thêm sau khi buông phím đang là ${cfg.tailMs} ms — giảm về 350 ms giúp chèn nhanh hơn.`
        : "Server chốt chậm — thường do mạng. Nói xong hãy dừng ~0,3 s rồi mới buông phím.";
    add("warn", `Buông phím → có chữ chậm (p90 ${s.finalize.p90} ms)`, detail, cfg.tailMs > 350 ? { tailMs: 350 } : undefined);
  }
  if (s.polish && s.polish.p50 > 4000 && cfg.polishThinking) {
    add("warn", `Biên tập AI chậm (${(s.polish.p50 / 1000).toFixed(1)} s trung vị)`, "Tắt chế độ “suy nghĩ” của Gemma: nhanh hơn ~10 lần, chất lượng đủ cho văn bản đọc.", {
      polishThinking: false,
    });
  }
  if (s.polishRuns >= 5 && s.polishFailed / s.polishRuns > 0.2 && (cfg.polishModel !== "gemini-3.5-flash-lite" || (cfg.polishParallel || 1) < 2)) {
    add(
      "warn",
      `Biên tập AI lỗi ${Math.round((100 * s.polishFailed) / s.polishRuns)}% số lần`,
      "Máy chủ Gemma hay quá tải. Đưa Gemini 3.5 Flash-Lite lên đầu và chạy song song 2 model: model nào xong trước thì dùng.",
      { polishModel: "gemini-3.5-flash-lite", polishParallel: 2 },
    );
  }
  if (s.sentRatio != null && s.sentRatio > 0.9 && !cfg.silenceFilter) {
    add("info", "Đang gửi gần như toàn bộ âm thanh", "Bật “Lọc khoảng lặng” để tiết kiệm token và giảm nhiễu.", { silenceFilter: true });
  }
  const empty = (s.outcomes.empty || 0) / Math.max(1, s.dictations);
  if (empty > 0.25 && s.emptyShort > 3) {
    add(
      "info",
      `${Math.round(empty * 100)}% lần đọc không có tiếng nói`,
      "Có vẻ phím tắt hay bị bấm nhầm. Thử phím ít đụng hơn (Ctrl phải, F9) hoặc bỏ bớt phím tắt trùng với thói quen gõ.",
    );
  }
  const offered = s.outcomes.offered || 0;
  if (offered / Math.max(1, s.dictations) > 0.2) {
    const top = Object.keys(s.offerReasons)[0];
    add("info", `${offered} lần không tự dán được`, top ? `Lý do thường gặp: “${top}”.` : "Xem trang Nhật ký để biết lý do.");
  }
  const topErr = Object.entries(s.errors)[0];
  if (topErr) add("warn", `Lỗi lặp lại ${topErr[1]} lần`, topErr[0]);
  if (s.appErrors) add("warn", `${s.appErrors} lỗi nội bộ của ứng dụng`, "Mở trang Nhật ký, lọc dòng ERROR và gửi cho nhà phát triển.");
  if (!out.length) add("good", "Mọi chỉ số đều tốt", "Không phát hiện điểm nghẽn nào cần tối ưu.");
  return out;
}

// ---------------------------------------------------------------- report
function fmt(st, unit = "ms") {
  return st ? `p50 ${st.p50} ${unit} · p90 ${st.p90} ${unit} · max ${st.max} ${unit} (n=${st.n})` : "—";
}

function report(s, cfg, sugg, meta) {
  const safeCfg = {
    mode: cfg.mode,
    hotkeys: cfg.hotkeys,
    micWarm: cfg.micWarm,
    micWarmSec: cfg.micWarmSec,
    tailMs: cfg.tailMs,
    silenceFilter: cfg.silenceFilter,
    autoPaste: cfg.autoPaste,
    restoreClipboard: cfg.restoreClipboard,
    model: cfg.model,
    polish: cfg.polish,
    polishModel: cfg.polishModel,
    polishThinking: cfg.polishThinking,
    polishFormat: cfg.polishFormat,
    polishLang: cfg.polishLang,
    customPolishPrompt: !!cfg.polishPrompt,
    overlayPos: cfg.overlayPos,
    overlayStyle: cfg.overlayStyle,
  };
  const obj = (o) =>
    Object.keys(o).length
      ? Object.entries(o)
          .map(([k, v]) => `  - ${k}: ${v}`)
          .join("\n")
      : "  - (không có)";
  return `# Báo cáo hiệu năng ${meta.appName} ${meta.version}

Dữ liệu: ${s.dictations} lần đọc (${s.since ? s.since.slice(0, 16).replace("T", " ") : "?"} → ${s.until ? s.until.slice(0, 16).replace("T", " ") : "?"}), ${s.appStarts} lần mở ứng dụng.
Nền tảng: Windows, Electron ${meta.electron}, phiên âm bằng Gemini Live (WebSocket, PCM 16 kHz), chèn chữ bằng clipboard + Ctrl+V.
Không chứa nội dung văn bản, âm thanh hay API key.

## Cấu hình đang dùng
\`\`\`json
${JSON.stringify(safeCfg, null, 2)}
\`\`\`

## Độ trễ
- Bấm phím → micro thật sự thu (tất cả): ${fmt(s.keyToMic)}
  - khi micro ấm: ${fmt(s.keyToMicWarm)}
  - khi micro lạnh: ${fmt(s.keyToMicCold)} — riêng getUserMedia: ${fmt(s.micOpenCold)}
  - tỉ lệ lần đọc dùng micro ấm: ${s.warmRate == null ? "—" : Math.round(s.warmRate * 100) + "%"}
- Kết nối Gemini Live (setupComplete): ${fmt(s.connect)}
- Buông phím → có chữ cuối: ${fmt(s.finalize)}
- Dán (clipboard + Ctrl+V): ${fmt(s.paste)}
- Biên tập AI: ${fmt(s.polish)} — lỗi ${s.polishFailed}/${s.polishRuns}
- Thời lượng ghi mỗi lần: ${fmt(s.captured)}
- Tỉ lệ âm thanh thực gửi / đã ghi (lọc lặng): ${s.sentRatio ?? "—"}

## Kết quả
${obj(s.outcomes)}
- Lý do không tự dán:
${obj(s.offerReasons)}
- Lần đọc "chưa chắc là bản cuối": ${s.uncertain}
- Lần đọc rỗng ngắn (<0,8 s, có thể bấm nhầm): ${s.emptyShort}
- Cách server chốt bản cuối:
${obj(s.settledBy)}
- Phím tắt đã dùng:
${obj(s.hotkeys)}

## Lỗi
${obj(s.errors)}
- Lỗi nội bộ ứng dụng: ${s.appErrors}

## Gợi ý tự động (luật cục bộ)
${sugg.map((g) => `- [${g.level}] ${g.title}: ${g.detail}`).join("\n")}

---
Yêu cầu cho AI: dựa trên số liệu trên, hãy chỉ ra các điểm nghẽn quan trọng nhất về tốc độ và trải nghiệm, xếp theo mức tác động. Với mỗi điểm: bằng chứng (số liệu cụ thể ở trên), nguyên nhân khả dĩ, và hành động cụ thể (cài đặt nào đổi thành giá trị nào, hoặc thay đổi kỹ thuật trong ứng dụng). Không bịa số liệu không có trong báo cáo.
`;
}

module.exports = { record, prune, clear, load, summarize, suggestions, report };
