// Floating status pill shown while dictating. The window is non-focusable,
// so it never steals the caret from the app the user is typing in.
// Its position (top/bottom, left/centre/right or a dragged custom spot) and
// style (full / compact) come from the user's settings via `layout`.

// same UI kit as the main window (buttons only — keeps the overlay light)
import "@shoelace-style/shoelace/dist/themes/dark.css";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "./overlay.css";
document.documentElement.classList.add("sl-theme-dark");
import type { OverlayLayout, OverlayState } from "../bridge";
import { findLang } from "../engine/langs";

const bridge = window.flowtype!;

document.body.innerHTML = `
  <div class="pill" id="pill">
    <div class="state"><span class="dot" id="dot"></span></div>
    <div class="body">
      <div class="msg" id="msg"></div>
      <div class="text" id="text"></div>
      <div class="modes" id="modes" hidden></div>
      <div class="actions" id="actions" hidden>
        <sl-button size="small" variant="primary" data-a="paste"><kbd slot="prefix">1</kbd>Dán vào ô hiện tại</sl-button>
        <sl-button size="small" data-a="copy"><kbd slot="prefix">2</kbd>Sao chép</sl-button>
        <sl-button size="small" variant="text" data-a="dismiss" title="Đóng (Esc)"><kbd slot="prefix">Esc</kbd>✕</sl-button>
      </div>
      <div class="actions" id="pf-actions" hidden>
        <sl-button size="small" variant="primary" data-a="pf-retry"><kbd slot="prefix">1</kbd>↻ Thử lại</sl-button>
        <sl-button size="small" data-a="pf-raw"><kbd slot="prefix">2</kbd>Dùng bản gốc</sl-button>
        <sl-button size="small" variant="text" data-a="pf-dismiss" title="Không chèn — văn bản vẫn có trong Lịch sử"><kbd slot="prefix">3</kbd>✕</sl-button>
      </div>
      <div class="actions" id="place-actions" hidden>
        <sl-button size="small" variant="primary" data-a="place-done">Xong — lưu vị trí</sl-button>
        <sl-button size="small" data-a="place-cancel">Hủy</sl-button>
      </div>
    </div>
    <div class="bars" id="bars"><i></i><i></i><i></i><i></i><i></i></div>
  </div>`;

const pill = document.getElementById("pill")!;
const msg = document.getElementById("msg")!;
const text = document.getElementById("text")!;
const actions = document.getElementById("actions")!;
const placeActions = document.getElementById("place-actions")!;
const pfActions = document.getElementById("pf-actions")!;
const modes = document.getElementById("modes")!;
const bars = Array.from(document.querySelectorAll<HTMLElement>("#bars i"));

const set = (el: HTMLElement, v: string) => {
  if (el.textContent !== v) el.textContent = v;
};

/** Show the END of a long transcript (where the user is speaking). */
function tail(s: string, max = 120): string {
  if (s.length <= max) return s;
  const cut = s.slice(-max);
  const sp = cut.indexOf(" ");
  return "…" + (sp > 0 && sp < 20 ? cut.slice(sp + 1) : cut);
}

function applyLayout(l: OverlayLayout | undefined, kind: OverlayState["kind"]): void {
  const v = l?.v ?? "bottom";
  const h = l?.h ?? "center";
  document.body.className = `v-${v} h-${h}`;
  // Compact only while dictating; prompts that need reading/clicking stay full.
  pill.classList.toggle("compact", !!l?.compact && ["listening", "finalizing", "polishing"].includes(kind));
}

// ---- output-mode chips: Gốc · AI · → English · → 中文 … (click = apply + save)
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function modeChip(id: string): { label: string; title: string } {
  if (id === "raw") return { label: "Gốc", title: "Chữ gốc — không biên tập AI" };
  if (id === "keep") return { label: "✨ AI", title: "Biên tập AI, giữ nguyên ngôn ngữ đã nói" };
  const l = findLang(id);
  return { label: `→ ${l?.short ?? id}`, title: `Biên tập AI rồi dịch sang ${l?.label ?? id}` };
}
let current: OverlayState | null = null;
function renderModes(s: OverlayState): void {
  const show = !!s.out && ["listening", "finalizing", "menu"].includes(s.kind);
  modes.hidden = !show;
  pill.classList.toggle("has-modes", show);
  if (!show || !s.out) return reportHotzone();
  const compact = pill.classList.contains("compact");
  // compact pill: only the active chip; clicking it moves to the next mode
  const ids = compact ? [s.out.mode] : s.out.modes.includes(s.out.mode) ? s.out.modes : [...s.out.modes, s.out.mode];
  const html =
    ids
      .map((id) => {
        const c = modeChip(id);
        const num = s.kind === "menu" ? `<b class="num">${ids.indexOf(id) + 1}</b>` : "";
        return `<span role="button" class="chip${id === s.out!.mode ? " on" : ""}" data-mode="${esc(id)}" aria-label="${esc(c.title)}">${num}${esc(c.label)}</span>`;
      })
      .join("") + (s.kind === "menu" ? `<span role="button" class="chip close" data-a="menu-close" aria-label="Đóng">✕</span>` : "");
  if (modes.innerHTML !== html) modes.innerHTML = html;
  reportHotzone();
}
modes.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>(".chip");
  if (!b || !current?.out) return;
  if (b.dataset.a === "menu-close") return bridge.overlayAction("menu-close");
  let id = b.dataset.mode!;
  if (pill.classList.contains("compact") && current.kind !== "menu") {
    const list = current.out.modes;
    id = list[(list.indexOf(id) + 1) % list.length];
  }
  current = { ...current, out: { ...current.out, mode: id } }; // instant feedback
  renderModes(current);
  bridge.overlayAction(`mode:${id}`);
});
// The pill is click-through while dictating; tell the main process where the
// chips are so it takes the mouse only over them.
let lastZone = "";
function reportHotzone(): void {
  requestAnimationFrame(() => {
    const r = modes.hidden ? null : modes.getBoundingClientRect();
    const zone = r && r.width ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null;
    const key = JSON.stringify(zone);
    if (key === lastZone) return;
    lastZone = key;
    bridge.overlayHotzone(zone);
  });
}

function render(s: OverlayState): void {
  current = s;
  // parked off-screen between uses (see overlayPark in main.cjs): show nothing
  document.body.style.visibility = s.kind === "hidden" ? "hidden" : "";
  if (s.kind === "hidden") return setLevel(0);
  pill.className = `pill ${s.kind}`;
  applyLayout(s.layout, s.kind);
  actions.hidden = s.kind !== "action";
  placeActions.hidden = s.kind !== "placing";
  pfActions.hidden = s.kind !== "polishfail";
  renderModes(s);
  const live = [s.text ?? "", s.preview ?? ""].filter(Boolean).join(" ");
  switch (s.kind) {
    case "listening":
      set(msg, live ? "" : s.micLive === false ? "Đang mở micro…" : "Đang nghe… hãy nói");
      pill.classList.toggle("warming", s.micLive === false);
      set(text, tail(live));
      break;
    case "finalizing":
      set(msg, "Đang hoàn tất…");
      set(text, tail(live));
      break;
    case "polishing":
      {
        const to = s.out && findLang(s.out.mode);
        const what = to ? `biên tập & dịch sang ${to.short}` : "biên tập";
        const status = s.message ? ` · ${s.message}` : "";
        set(msg, s.thinking ? `✨ AI đang suy nghĩ & ${what}…${status} (Esc: bản gốc)` : `✨ AI đang ${what}…${status} (Esc: bản gốc)`);
      }
      set(text, tail(s.text ?? ""));
      break;
    case "copied":
      set(msg, s.message ?? "✓ Đã sao chép — nhấn Ctrl+V để dán");
      set(text, "");
      break;
    case "empty":
      set(msg, "Không nghe thấy tiếng nói");
      set(text, "");
      break;
    case "cancelled":
      set(msg, "Đã hủy");
      set(text, "");
      break;
    case "error":
      set(msg, s.message ?? "Lỗi");
      set(text, "");
      break;
    case "action":
      set(msg, `${(s.message ?? "").replace(/[:\s]+$/, "")} — bấm phím 1 hoặc 2`);
      set(text, tail(s.text ?? "", 160));
      break;
    case "polishfail":
      set(msg, `⚠ Biên tập AI lỗi — ${s.message ?? ""} · phím 1 / 2 / 3`);
      set(text, tail(s.text ?? "", 90));
      break;
    case "menu":
      set(msg, s.message ?? "Chế độ đầu ra — bấm phím số hoặc click (áp dụng ngay, được lưu) · Esc đóng");
      set(text, "");
      break;
    case "placing":
      set(msg, "Kéo thanh này tới chỗ không che ô nhập liệu của bạn");
      set(text, "✥ Giữ chuột trái và kéo");
      break;
  }
  if (s.kind !== "listening") setLevel(0);
}

function setLevel(level: number): void {
  const shape = [0.55, 0.8, 1, 0.8, 0.55];
  bars.forEach((b, i) => {
    const h = 4 + Math.min(1, level * shape[i] * (0.85 + Math.random() * 0.3)) * 22;
    b.style.height = `${h.toFixed(1)}px`;
  });
}

bridge.on("overlay:state", render);
bridge.on("overlay:level", setLevel);
for (const box of [actions, placeActions, pfActions]) {
  box.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-a]")?.dataset.a as
      | "paste"
      | "copy"
      | "dismiss"
      | "place-done"
      | "place-cancel"
      | "pf-retry"
      | "pf-raw"
      | "pf-dismiss"
      | undefined;
    if (a) bridge.overlayAction(a);
  });
}

// Drag-to-place: the main process moves the window with the cursor.
pill.addEventListener("pointerdown", (e) => {
  if (!pill.classList.contains("placing") || (e.target as HTMLElement).closest("[data-a]")) return;
  pill.setPointerCapture(e.pointerId);
  pill.classList.add("dragging");
  bridge.overlayDrag("start");
});
const endDrag = () => {
  if (!pill.classList.contains("dragging")) return;
  pill.classList.remove("dragging");
  bridge.overlayDrag("end");
};
pill.addEventListener("pointerup", endDrag);
pill.addEventListener("pointercancel", endDrag);
