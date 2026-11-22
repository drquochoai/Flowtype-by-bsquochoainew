// FlowType — Electron main process.
// Responsibilities (MASTER_PLAN §3, §4.2): global hotkey (hold/toggle), tray,
// non-focus-stealing overlay, BYOK key vault (DPAPI via safeStorage), and the
// focus-guarded clipboard paste transaction (ADR-004).
// The audio/Gemini engine lives in the main window's renderer.
"use strict";

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  clipboard,
  ClipboardItem,
  screen,
  nativeImage,
  safeStorage,
  session,
  shell,
  dialog,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const HK = require("./hotkey.cjs");
const metrics = require("./metrics.cjs");
const FF = require("./ffmpeg.cjs");

// Startup timing: ms since the OS started this process (portable builds add
// their own extraction time BEFORE this process exists — see RUN.md).
const bootMs = () => Math.round(process.uptime() * 1000);
const BOOT = { modules: 0, ready: 0, windows: 0, shown: 0 };

const APP_NAME = "FlowType";
const APP_AUTHOR = "bsquochoainew";
const APP_TITLE = `${APP_NAME} by ${APP_AUTHOR}`;

// ---------- process setup ----------
app.setPath("userData", path.join(app.getPath("appData"), "FlowType"));
app.setAppUserModelId("app.flowtype.desktop");
// Engine runs in a window that is usually hidden in the tray: never throttle it.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");

const SMOKE = process.env.FLOWTYPE_SMOKE === "1";
const START_HIDDEN = process.argv.includes("--hidden");
const PRELOAD = path.join(__dirname, "preload.cjs");
const ASSETS = path.join(__dirname, "assets");

let uio = null;
let UK = null;
try {
  ({ uIOhook: uio, UiohookKey: UK } = require("uiohook-napi"));
} catch (err) {
  console.error("[flowtype] uiohook-napi unavailable:", err.message);
}

let win32 = null;
try {
  win32 = require("./win32.cjs");
  win32.load();
} catch (err) {
  console.error("[flowtype] Win32 bindings unavailable:", err.message);
  win32 = null;
}

BOOT.modules = bootMs(); // electron + native modules (uiohook, koffi) loaded

// ---------- logging ----------
// One file per day in %APPDATA%\FlowType\logs, plus an in-memory ring that the
// main window shows live. Renderer entries arrive via "log:write".
const logDir = () => path.join(app.getPath("userData"), "logs");
const LOG_RING_MAX = 600;
const logRing = [];
let lastDictId = 0;
let logStream = null;
let logStreamDay = "";

function logFile() {
  const day = new Date().toISOString().slice(0, 10);
  if (!logStream || logStreamDay !== day) {
    try {
      fs.mkdirSync(logDir(), { recursive: true });
      if (logStream) logStream.end();
      logStream = fs.createWriteStream(path.join(logDir(), `flowtype-${day}.log`), { flags: "a" });
      logStreamDay = day;
    } catch {
      logStream = null;
    }
  }
  return logStream;
}

function pruneLogs() {
  try {
    const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
    for (const f of fs.readdirSync(logDir())) {
      const p = path.join(logDir(), f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true });
    }
  } catch {
    /* no logs yet */
  }
}

function formatEntry(e) {
  const time = String(e.at || new Date().toISOString()).slice(11, 23);
  const id = e.id ? `#${e.id}` : "#-";
  const ms = e.src !== "main" && e.id ? `+${String(e.ms).padStart(5)}ms` : "         ";
  let data = "";
  if (e.data && Object.keys(e.data).length) {
    try {
      data = " " + JSON.stringify(e.data);
    } catch {
      data = " [data]";
    }
  }
  return `${time} ${id} ${ms} [${e.src}] ${String(e.level).toUpperCase().padEnd(5)} ${e.msg}${data}`;
}

function writeLog(entry) {
  if (entry.src !== "main" && entry.id) lastDictId = entry.id;
  const line = formatEntry(entry);
  logRing.push({ level: entry.level, line });
  if (logRing.length > LOG_RING_MAX) logRing.shift();
  const s = logFile();
  if (s) s.write(line + "\n");
  if (entry.src === "main") (entry.level === "error" ? console.error : console.log)(line);
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("log:line", { level: entry.level, line });
}

function mlog(level, msg, data) {
  writeLog({ at: new Date().toISOString(), id: lastDictId, ms: 0, level, src: "main", msg, data });
}

const metricsDir = () => path.join(app.getPath("userData"), "metrics");
function metric(rec) {
  if (cfg.metrics) metrics.record(metricsDir(), rec);
}

process.on("uncaughtException", (err) => {
  mlog("error", "uncaughtException", { message: err.message, stack: String(err.stack).split("\n").slice(0, 4).join(" | ") });
  metric({ kind: "app-error", src: "main", message: String(err.message).slice(0, 200) });
});
process.on("unhandledRejection", (r) => {
  mlog("error", "unhandledRejection", { message: (r && r.message) || String(r) });
  metric({ kind: "app-error", src: "main", message: String((r && r.message) || r).slice(0, 200) });
});

// ---------- config ----------
const DEFAULT_MODEL = "gemini-3.5-transcribe-live";
const OVERLAY_POSITIONS = ["bottom-center", "bottom-left", "bottom-right", "top-center", "top-left", "top-right", "custom"];
const DEFAULT_POLISH_CHAIN = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemma-4-26b-a4b-it", "gemini-3-flash-preview", "gemini-flash-lite-latest", "gemma-4-31b-it"];
const DEFAULT_CONFIG = {
  // Every enabled combo starts a dictation (user ticks several in the UI).
  hotkeys: ["Ctrl+Space"],
  // Combos the user recorded/typed (shown in the list next to the suggestions).
  hotkeysCustom: [],
  mode: "hold", // "hold" | "toggle"
  autoPaste: true,
  trailingSpace: true,
  silenceFilter: true,
  sound: true,
  restoreClipboard: true,
  autostart: false,
  model: DEFAULT_MODEL,
  advanced: false,
  transcribeMode: "SMART",
  vocab: "",
  deviceId: "",
  consent: false,
  logText: false, // write transcript content into the log (debug only)
  tailMs: 350, // keep capturing after release so the last syllable isn't cut
  // Optional rewrite of the final text with Gemma (same API key). Off by default:
  // it adds ~1–3 s (no thinking) or 15 s+ (thinking) before the text is inserted.
  polish: false,
  polishModel: "gemini-3.5-flash-lite", // = polishChain[0] (kept for older code/metrics)
  // Models tried in this order (src/engine/polish.ts DEFAULT_CHAIN — measured 2026-11-22).
  polishChain: [...DEFAULT_POLISH_CHAIN],
  // How many models get the text at the same time; the first good answer wins, the rest are cancelled.
  polishParallel: 2,
  polishThinking: false,
  polishPrompt: "", // "" = built-in default prompt
  // Layout of the AI-edited text: "rich" (HTML + plain fallback) | "markdown" | "plain".
  polishFormat: "rich",
  polishLang: "keep", // output language of AI editing: "keep" = as spoken, else a code (en, zh-Hans, ar…)
  quickLangs: ["en", "zh-Hans"], // languages offered by the overlay chips / quick menu / tray
  menuHotkey: "Shift+Alt+Space", // opens the output-mode quick menu ("" = off)
  // Warm mic: "off" | "smart" (kept open micWarmSec after a dictation) | "always".
  // Opening the mic costs 200–550 ms on many Windows laptops → lost first words.
  micWarm: "smart",
  micWarmSec: 120,
  // Floating status pill while dictating.
  overlayPos: "bottom-center",
  overlayMargin: 24, // px from the screen edge (presets)
  overlayX: 0.5, // "custom": centre of the pill as a fraction of the work area
  overlayY: 0.85,
  overlayStyle: "full", // "full" (live text) | "compact" (status only)
  // Local performance journal (no text/audio) for the Insights page.
  metrics: true,
  // Audio & video files → text / SRT.
  ffmpegPath: "", // "" = auto (app copy, then PATH)
  liveTpm: 20000, // token/min limit of the Live transcribe model (per project)
  mediaShare: 60, // % of liveTpm a file job may use — the rest stays free for dictation
  mediaWorkers: 2, // parallel Live sessions for option ①
  mediaModel: "gemini-3.5-flash-lite", // option ② primary model
  mediaFallback: ["gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash"],
  mediaChunkMin: 15,
  mediaSpeakers: true,
  translateModel: "gemma-4-26b-a4b-it",
  translateLang: "vi", // language code (src/engine/langs.ts)
  subMaxChars: 42,
};
const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG);

/** AI-edit model order: valid ids, no duplicates, 1–8 models; polishModel mirrors the first. */
function normalizePolishChain() {
  const ok = (m) => typeof m === "string" && /^[A-Za-z0-9._-]{2,80}$/.test(m.trim());
  cfg.polishChain = [...new Set(cfg.polishChain.filter(ok).map((m) => m.trim()))].slice(0, 8);
  if (!cfg.polishChain.length) cfg.polishChain = [...DEFAULT_POLISH_CHAIN];
  cfg.polishModel = cfg.polishChain[0];
  cfg.polishParallel = Math.round(clamp(cfg.polishParallel, 1, 3, DEFAULT_CONFIG.polishParallel));
}

/** Validate, canonicalize and de-duplicate hotkey specs. */
function sanitizeHotkeys(list, max = 8) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== "string") continue;
    const hk = HK.parse(raw, UK);
    if (hk.error || out.includes(hk.spec)) continue;
    out.push(hk.spec);
    if (out.length >= max) break;
  }
  return out;
}

const configFile = () => path.join(app.getPath("userData"), "config.json");
const keyFile = () => path.join(app.getPath("userData"), "gemini.key");

let cfg = { ...DEFAULT_CONFIG };
let configRecovered = 0; // settings taken back from config.full.json at start

/** Language settings: codes from src/engine/langs.ts (v0.4 stored names like "Tiếng Việt"). */
function normalizeLangs() {
  const LANG_CODE = /^(keep|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/;
  const codes = new Set(require("./langs.json").map((l) => l.code));
  cfg.quickLangs = [...new Set(cfg.quickLangs.filter((c) => codes.has(c)))].slice(0, 6);
  if (!LANG_CODE.test(String(cfg.polishLang))) cfg.polishLang = "keep";
  if (!LANG_CODE.test(String(cfg.translateLang)) || cfg.translateLang === "keep") {
    // v0.4 stored the language name
    const low = String(cfg.translateLang).toLowerCase();
    cfg.translateLang = /english|anh/.test(low) ? "en" : /中文|trung/.test(low) ? "zh-Hans" : /日本|nhật/.test(low) ? "ja" : /한국|hàn/.test(low) ? "ko" : /fran|pháp/.test(low) ? "fr" : "vi";
  }
}

// Mirror of the full config that older FlowType builds don't know about. An old
// build (e.g. a leftover release\FlowType-0.2.x-portable.exe) rewrites
// config.json with only ITS keys, wiping every newer setting; on the next start
// the missing keys are taken back from this mirror.
const configMirrorFile = () => path.join(app.getPath("userData"), "config.full.json");

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configFile(), "utf8"));
    try {
      const mirror = JSON.parse(fs.readFileSync(configMirrorFile(), "utf8"));
      const lost = CONFIG_KEYS.filter((k) => !(k in raw) && k in mirror);
      if (lost.length) {
        for (const k of lost) raw[k] = mirror[k];
        if (typeof raw.hotkey === "string" && Array.isArray(mirror.hotkeys)) delete raw.hotkey; // old build's single hotkey
        mlog("warn", "Cấu hình bị một bản FlowType cũ ghi đè → khôi phục các cài đặt bị mất", { restored: lost.length, keys: lost.slice(0, 40) });
        configRecovered = lost.length;
      }
    } catch {
      /* no mirror yet */
    }
    for (const k of CONFIG_KEYS) {
      if (!(k in raw)) continue;
      if (Array.isArray(DEFAULT_CONFIG[k]) ? Array.isArray(raw[k]) : typeof raw[k] === typeof DEFAULT_CONFIG[k]) cfg[k] = raw[k];
    }
    // ≤ 0.5: a single polishModel (default Gemma 26B, which answers 503 most of the time).
    // Keep a model the user picked on purpose at the front of the new chain.
    if (!Array.isArray(raw.polishChain)) {
      const own = typeof raw.polishModel === "string" ? raw.polishModel.trim() : "";
      cfg.polishChain = [...DEFAULT_POLISH_CHAIN];
      if (own && own !== "gemma-4-26b-a4b-it" && !DEFAULT_POLISH_CHAIN.includes(own)) cfg.polishChain.unshift(own);
    }
    // v0.3 had a single "hotkey" string.
    if (typeof raw.hotkey === "string" && !Array.isArray(raw.hotkeys)) cfg.hotkeys = [HK.migrate(raw.hotkey)];
  } catch {
    /* first run */
  }
  cfg.hotkeys = sanitizeHotkeys(cfg.hotkeys);
  if (!cfg.hotkeys.length) cfg.hotkeys = [...DEFAULT_CONFIG.hotkeys];
  cfg.hotkeysCustom = sanitizeHotkeys(cfg.hotkeysCustom, 12);
  normalizeLangs();
  normalizePolishChain();
}
function saveConfig() {
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2));
    fs.writeFileSync(configMirrorFile(), JSON.stringify(cfg, null, 2));
  } catch (err) {
    console.error("[flowtype] save config failed:", err.message);
  }
}

// ---------- key vault: MANY AI Studio keys (Windows DPAPI through safeStorage) ----------
// keys.dat = DPAPI-encrypted JSON [{ key, label, enabled }]. The renderer's key
// pool (src/engine/keypool.ts) rotates through them; per-key quota state (no
// secrets, keyed by a short hash) lives in keystate.json.
const keysFile = () => path.join(app.getPath("userData"), "keys.dat");
const keyStateFile = () => path.join(app.getPath("userData"), "keystate.json");
const crypto = require("node:crypto");
const keyId = (k) => crypto.createHash("sha256").update(k).digest("hex").slice(0, 12);
let memKeys = []; // [{ id, key, label, enabled }]

function normalizeKeys(list) {
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    const key = String((e && e.key) || "").trim();
    // classic "AIza…" keys and the newer dotted format ("AQ.…")
    if (!/^[A-Za-z0-9_.\-]{20,200}$/.test(key) || out.some((o) => o.key === key)) continue;
    out.push({ id: keyId(key), key, label: String((e && e.label) || "").trim().slice(0, 60), enabled: e.enabled !== false });
    if (out.length >= 500) break;
  }
  return out;
}

async function decrypt(buf) {
  try {
    const r = await safeStorage.decryptStringAsync(buf);
    return { text: r.result, reencrypt: r.shouldReEncrypt };
  } catch {
    return { text: safeStorage.decryptString(buf), reencrypt: true }; // legacy sync format
  }
}

/** Decrypt the stored keys into memory once at startup (migrates the v0.3 single key). */
async function loadKey() {
  try {
    const { text, reencrypt } = await decrypt(fs.readFileSync(keysFile()));
    memKeys = normalizeKeys(JSON.parse(text));
    if (reencrypt) await saveKeys();
    return;
  } catch {
    /* no keys.dat yet */
  }
  try {
    const { text } = await decrypt(fs.readFileSync(keyFile()));
    memKeys = normalizeKeys([{ key: text, label: "Key chính" }]);
    await saveKeys();
    // only drop the old file once the key really lives in keys.dat
    if (memKeys.length && fs.existsSync(keysFile())) fs.rmSync(keyFile(), { force: true });
  } catch {
    /* no legacy key either */
  }
}

async function saveKeys() {
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    if (!memKeys.length) return fs.rmSync(keysFile(), { force: true });
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const data = JSON.stringify(memKeys.map(({ key, label, enabled }) => ({ key, label, enabled })));
      fs.writeFileSync(keysFile(), await safeStorage.encryptStringAsync(data));
    }
  } catch (err) {
    console.error("[flowtype] key save failed:", err.message);
  }
}

/** First enabled key (onboarding checks, single-key callers). */
function readKey() {
  const k = memKeys.find((e) => e.enabled);
  return k ? k.key : "";
}

/** Replace the whole list (Settings → keys manager). */
async function setKeys(list) {
  memKeys = normalizeKeys(list);
  await saveKeys();
}

/** v0.3 compatibility: "save key" puts it first. */
async function writeKey(key) {
  const k = String(key || "").trim();
  if (!k) return;
  await setKeys([{ key: k, label: "Key chính" }, ...memKeys.filter((e) => e.key !== k)]);
}

function keyHint() {
  const n = memKeys.filter((e) => e.enabled).length;
  if (!n) return "";
  return n === 1 ? `…${readKey().slice(-4)}` : `${n} key đang bật`;
}

/** Import VITE_GEMINI_API_KEY from a .env (dev folder or next to the exe) into the vault. */
async function importEnv() {
  const candidates = [
    path.join(path.dirname(process.execPath), ".env"),
    path.join(process.cwd(), ".env"),
    path.join(app.getAppPath(), ".env"),
  ];
  for (const file of candidates) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const env = {};
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    const key = env.VITE_GEMINI_API_KEY || env.GEMINI_API_KEY;
    if (!key) continue;
    if (!memKeys.some((e) => e.key === key.trim())) await setKeys([...memKeys, { key, label: "Từ .env" }]);
    const model = env.VITE_GEMINI_MODEL || env.GEMINI_MODEL;
    if (model && cfg.model === DEFAULT_MODEL) cfg.model = model;
    return file;
  }
  return null;
}

// ---------- windows ----------
let mainWin = null;
let overlay = null;
let overlayReady = false;
let tray = null;
let quitting = false;

function loadPage(win, page, query) {
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) {
    const u = new URL(page, dev);
    for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, v);
    return win.loadURL(u.toString());
  }
  return win.loadFile(path.join(__dirname, "..", "dist", page), { query });
}

function harden(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    const dev = process.env.VITE_DEV_SERVER_URL;
    if (!(dev && url.startsWith(dev)) && !url.startsWith("file://")) e.preventDefault();
  });
}

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 480,
    minHeight: 520,
    show: false,
    title: APP_TITLE,
    backgroundColor: "#0b0f14",
    icon: path.join(ASSETS, "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
      spellcheck: false,
    },
  });
  mainWin.removeMenu();
  harden(mainWin.webContents);
  // FLOWTYPE_SMOKE_MEDIA=<audio/video file>: the smoke also runs the media pipeline on it.
  const smokeQuery = SMOKE ? { smoke: "1", ...(process.env.FLOWTYPE_SMOKE_MEDIA ? { media: process.env.FLOWTYPE_SMOKE_MEDIA } : {}) } : undefined;
  void loadPage(mainWin, "index.html", smokeQuery);
  mainWin.once("ready-to-show", () => {
    if (!START_HIDDEN && !SMOKE) mainWin.show();
    BOOT.shown = bootMs();
    mlog("info", "Khởi động xong (ms tính từ lúc mở tiến trình)", { ...BOOT, portable: !!process.env.PORTABLE_EXECUTABLE_FILE });
  });
  mainWin.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    mainWin.hide();
  });
}

function showMain() {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

const OVERLAY_W = 520;
const OVERLAY_H = 134;
let overlayHideTimer = null;

function createOverlay() {
  overlay = new BrowserWindow({
    width: OVERLAY_W,
    height: OVERLAY_H,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false, // never steal focus from the app the user is typing in
    alwaysOnTop: true,
    show: false,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.setIgnoreMouseEvents(true, { forward: true });
  harden(overlay.webContents);
  overlay.webContents.once("did-finish-load", () => (overlayReady = true));
  void loadPage(overlay, "overlay.html");
}

/**
 * Where the pill goes (user setting, so it never covers the field being typed
 * in). The window is always OVERLAY_W×OVERLAY_H; `v`/`h` tell the overlay page
 * which edge/side of that window the pill hugs.
 */
function overlayLayout() {
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const m = cfg.overlayMargin;
  const pos = cfg.overlayPos;
  let x;
  let y;
  let v;
  let h;
  if (pos === "custom") {
    x = wa.x + cfg.overlayX * wa.width - OVERLAY_W / 2;
    y = wa.y + cfg.overlayY * wa.height - OVERLAY_H / 2;
    v = cfg.overlayY < 0.5 ? "top" : "bottom";
    h = "center";
  } else {
    [v, h] = pos.split("-");
    y = v === "top" ? wa.y + m : wa.y + wa.height - OVERLAY_H - m;
    x = h === "left" ? wa.x + m : h === "right" ? wa.x + wa.width - OVERLAY_W - m : wa.x + (wa.width - OVERLAY_W) / 2;
  }
  x = Math.round(Math.min(Math.max(x, wa.x), wa.x + wa.width - OVERLAY_W));
  y = Math.round(Math.min(Math.max(y, wa.y), wa.y + wa.height - OVERLAY_H));
  return { bounds: { x, y, width: OVERLAY_W, height: OVERLAY_H }, layout: { v, h, compact: cfg.overlayStyle === "compact" } };
}

// The overlay window is shown ONCE and never hidden again: "hiding" parks it
// off-screen with its content blanked. Windows bug: once a non-focusable
// window has been hidden and re-shown, the first mouse-down on it is swallowed
// — so drag-to-place and every button on the pill stopped working after the
// first dictation (verified with real SendInput clicks in the smoke test).
let overlayOn = false; // logically visible
function overlayAppear(bounds) {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.setBounds(bounds);
  if (!overlay.isVisible()) overlay.showInactive();
  overlayOn = true;
}
function overlayPark() {
  overlayOn = false;
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  overlay.setBounds({ x: left - OVERLAY_W - 400, y: 0, width: OVERLAY_W, height: OVERLAY_H });
  overlay.webContents.send("overlay:state", { kind: "hidden" });
}

function showOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  clearTimeout(overlayHideTimer);
  if (!overlayOn) overlayAppear(overlayLayout().bounds);
}

function hideOverlay(delay = 0) {
  clearTimeout(overlayHideTimer);
  overlayHideTimer = setTimeout(() => {
    pendingText = null;
    placing = false;
    menuOpen = false;
    lastOverlayState = null;
    stopOverlayDrag();
    if (overlay && !overlay.isDestroyed()) {
      setOverlayClickable(false);
      setOverlayHotzone(null);
      unbindChoiceKeys();
      if (engineState === "IDLE" && !polishing && !polishAsk) unregisterEsc();
      overlayPark();
    }
  }, delay);
}

function overlaySend(state) {
  lastOverlayState = state;
  if (state.kind !== "menu") menuOpen = false;
  // only prompts take the whole pill; otherwise clicks pass through (chips use hover)
  const clickable = ["action", "placing", "menu", "polishfail"].includes(state.kind);
  if (clickable !== overlayClickable) setOverlayClickable(clickable);
  const keys = choiceKeysFor(state);
  if (keys.length) {
    bindChoiceKeys(keys);
    registerEsc(); // Esc closes the prompt
  } else unbindChoiceKeys();
  if (overlay && !overlay.isDestroyed()) {
    overlay.webContents.send("overlay:state", { ...state, layout: overlayLayout().layout, out: { mode: outputMode(), modes: outputModes() } });
  }
}

// Drag-to-place mode: the pill becomes clickable, the user drags it where it
// should appear, "Xong" stores the position as fractions of the work area.
let placing = false;
let dragTimer = null;
function stopOverlayDrag() {
  clearInterval(dragTimer);
  dragTimer = null;
}
function startOverlayPlacing() {
  if (engineState !== "IDLE" || !overlay) return false;
  placing = true;
  pendingText = null;
  overlayAppear(overlayLayout().bounds);
  setOverlayClickable(true);
  overlaySend({ kind: "placing" });
  hideOverlay(120000); // safety: never stay clickable forever
  return true;
}
function finishOverlayPlacing(save) {
  if (!placing) return;
  placing = false;
  stopOverlayDrag();
  if (save && overlay && !overlay.isDestroyed()) {
    const b = overlay.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const fx = (b.x + b.width / 2 - wa.x) / wa.width;
    const fy = (b.y + b.height / 2 - wa.y) / wa.height;
    setConfig({ overlayPos: "custom", overlayX: +fx.toFixed(4), overlayY: +fy.toFixed(4) });
    mlog("info", "Đã lưu vị trí thanh nổi tùy chỉnh", { x: +fx.toFixed(3), y: +fy.toFixed(3) });
  }
  hideOverlay(0);
}

// ---------- output mode (quick switch) ----------
// One choice drives both "AI edit on/off" and "translate to…":
//   "raw"  → no AI edit (text exactly as spoken)
//   "keep" → AI edit, same language as spoken
//   <code> → AI edit + translate into that language (electron/langs.json)
// Switchable from the overlay chips while dictating, the quick-menu hotkey and
// the tray. Applied at once (the running dictation is edited after its final
// text, so it already uses the new choice) and saved.
const LANGS = require("./langs.json");
const LANG_CODES = new Set(LANGS.map((l) => l.code));
const outputMode = () => (cfg.polish ? cfg.polishLang : "raw");
function outputModes() {
  const langs = [...cfg.quickLangs];
  if (cfg.polish && LANG_CODES.has(cfg.polishLang) && !langs.includes(cfg.polishLang)) langs.push(cfg.polishLang);
  return ["raw", "keep", ...langs];
}
function outputModeLabel(id) {
  if (id === "raw") return "Chữ gốc (không biên tập AI)";
  if (id === "keep") return "Biên tập AI, giữ ngôn ngữ đã nói";
  const l = LANGS.find((x) => x.code === id);
  return `Biên tập AI → dịch sang ${l ? l.label : id}`;
}
function setOutputMode(id, via) {
  if (id !== "raw" && id !== "keep" && !LANG_CODES.has(id)) return;
  if (id === outputMode()) return;
  setConfig(id === "raw" ? { polish: false } : { polish: true, polishLang: id });
  mlog("info", "Đổi chế độ đầu ra", { mode: id, via });
}

let lastOverlayState = null;
let overlayClickable = false; // whole pill takes the mouse (action / placing / menu)
function setOverlayClickable(on) {
  overlayClickable = on;
  if (overlay && !overlay.isDestroyed()) overlay.setIgnoreMouseEvents(!on, { forward: true });
}

// While dictating the pill is click-through, except over the mode chips.
// Windows does not forward mouse moves to a click-through non-focusable window,
// so the main process watches the cursor and takes the mouse only over them.
let hotzone = null; // chips rect in overlay-window DIP, or null
let hotTimer = null;
let hotInside = false;
function setOverlayHotzone(rect) {
  hotzone = rect && Number.isFinite(rect.x) && rect.w > 0 && rect.h > 0 ? rect : null;
  clearInterval(hotTimer);
  hotTimer = null;
  hotInside = false;
  if (!hotzone) return;
  hotTimer = setInterval(() => {
    if (!overlay || overlay.isDestroyed() || !overlayOn || !hotzone) return;
    if (overlayClickable) return; // whole pill already takes the mouse
    const c = screen.getCursorScreenPoint();
    const b = overlay.getBounds();
    const pad = 3;
    const inside = c.x >= b.x + hotzone.x - pad && c.x <= b.x + hotzone.x + hotzone.w + pad && c.y >= b.y + hotzone.y - pad && c.y <= b.y + hotzone.y + hotzone.h + pad;
    if (inside !== hotInside) {
      hotInside = inside;
      overlay.setIgnoreMouseEvents(!inside, { forward: true });
    }
  }, 50);
}

/** Quick menu (hotkey): the overlay lists the output modes; a click applies + saves. */
let menuOpen = false;
function toggleOutputMenu() {
  if (capturingHotkey || !overlay || placing) return;
  if (engineState !== "IDLE") return; // while dictating the chips are already on the pill
  if (menuOpen) return closeOutputMenu();
  menuOpen = true;
  pendingText = null;
  overlayAppear(overlayLayout().bounds);
  setOverlayClickable(true);
  overlaySend({ kind: "menu" });
  hideOverlay(10000);
  mlog("info", "Mở menu chế độ đầu ra (phím tắt)");
}
function closeOutputMenu(delay = 0) {
  if (!menuOpen) return;
  menuOpen = false;
  hideOverlay(delay);
}

let menuAccel = null;
let menuHotkeyError = "";
function applyMenuHotkey() {
  if (menuAccel) globalShortcut.unregister(menuAccel);
  menuAccel = null;
  menuHotkeyError = "";
  if (!cfg.menuHotkey) return;
  const hk = HK.parse(cfg.menuHotkey, UK);
  if (hk.error || !hk.accel) menuHotkeyError = hk.error || "Phím mở menu phải là tổ hợp có phím thường (vd. Alt+Shift+Space)";
  else if (cfg.hotkeys.includes(hk.spec)) menuHotkeyError = "Trùng với phím đọc chính tả";
  else if (globalShortcut.register(hk.accel, toggleOutputMenu)) menuAccel = hk.accel;
  else menuHotkeyError = "Tổ hợp này đang bị ứng dụng khác giữ — chọn tổ hợp khác";
  mlog(menuHotkeyError ? "warn" : "info", "Phím mở menu chế độ đầu ra", { hotkey: cfg.menuHotkey, error: menuHotkeyError || undefined });
}

// ---------- hotkeys ----------
// The user ticks one or MORE combos (cfg.hotkeys, see hotkey.cjs); any of them
// starts a dictation. Detection, per combo:
//  * accelerator keys → globalShortcut (the key is swallowed, the focused app
//    never sees it) + the low-level hook for the release;
//  * single modifiers (Right Ctrl…) or combos another app already owns →
//    the hook alone ("hook": works, but the key also reaches other apps).
// `active` is the combo that started the current dictation: only ITS release
// ends a hold-to-talk dictation.
let hotkeys = []; // parsed enabled combos: parse() + { via: "shortcut"|"hook"|"none", contested, down }
let active = null;
let capturingHotkey = false; // UI is recording a new combo → ignore the hotkeys
let registeredAccels = [];
let hotkeyStatus = { ok: false, message: "Chưa đăng ký" };
let escRegistered = false;
let holding = false; // hold mode: a hotkey is currently held
let latch = null; // toggle mode: ignore key auto-repeat of this combo until it goes up
let engineState = "IDLE";
let polishing = false; // renderer is rewriting the text with Gemma
let target = null; // TargetSnapshot captured at hotkey-down
let dictMeta = null; // { hotkey, via, pressedAt } of the running dictation (metrics)

const hotkeyLabels = () => (hotkeys.length ? hotkeys.map((h) => h.label) : cfg.hotkeys);
const hotkeyText = () => hotkeyLabels().join(" / ");

function unregisterHotkeys() {
  for (const a of registeredAccels) globalShortcut.unregister(a);
  registeredAccels = [];
}

function applyHotkeys() {
  unregisterHotkeys();
  const list = [];
  for (const spec of cfg.hotkeys) {
    const hk = HK.parse(spec, UK);
    if (hk.error) {
      mlog("warn", "Phím tắt đã lưu không hợp lệ → bỏ qua", { hotkey: spec, error: hk.error });
      continue;
    }
    list.push({ ...hk, via: "none", contested: false, down: false });
  }
  if (!list.length) {
    cfg.hotkeys = [...DEFAULT_CONFIG.hotkeys];
    list.push({ ...HK.parse(cfg.hotkeys[0], UK), via: "none", contested: false, down: false });
  }
  hotkeys = list;
  active = null;
  latch = null;
  if (capturingHotkey) {
    hotkeyStatus = { ok: true, message: "Đang ghi phím tắt mới…" };
  } else {
    for (const hk of list) {
      if (hk.accel && globalShortcut.register(hk.accel, () => onHotkeyPress(hk))) {
        hk.via = "shortcut";
        registeredAccels.push(hk.accel);
      } else if (uio) {
        hk.via = "hook";
        hk.contested = !!hk.accel; // an accelerator we could not register → owned by another app
      }
    }
    const working = list.filter((h) => h.via !== "none");
    const contested = list.filter((h) => h.contested);
    const failed = list.filter((h) => h.via === "none");
    if (!working.length) {
      hotkeyStatus = { ok: false, message: `Không đăng ký được ${hotkeyText()} và không có bộ bắt phím toàn cục.` };
    } else if (contested.length || failed.length) {
      const parts = [];
      // US-WIN-02: be honest — it works, but the other app gets the key too.
      if (contested.length) {
        parts.push(`${contested.map((h) => h.label).join(", ")} đang bị ứng dụng khác (bộ gõ/IME…) giữ — vẫn dùng được nhưng ứng dụng kia cũng nhận phím`);
      }
      if (failed.length) parts.push(`không đăng ký được ${failed.map((h) => h.label).join(", ")}`);
      hotkeyStatus = { ok: true, warn: true, message: `Sẵn sàng: ${working.map((h) => h.label).join(" · ")} — ${parts.join("; ")}.` };
    } else {
      hotkeyStatus = { ok: true, message: `Sẵn sàng: ${working.map((h) => h.label).join(" · ")}` };
    }
  }
  mlog(hotkeyStatus.ok && !hotkeyStatus.warn ? "info" : "warn", "Đăng ký phím tắt", {
    hotkeys: list.map((h) => `${h.spec} (${h.via}${h.contested ? ", bị chiếm" : ""})`),
    mode: cfg.mode,
    ...hotkeyStatus,
  });
  if (mainWin) mainWin.webContents.send("hotkey:status", hotkeyStatus);
}

function startHook() {
  if (!uio) return;
  uio.on("keydown", (e) => {
    if (capturingHotkey || !hotkeys.length) return;
    let matched = false;
    for (const hk of hotkeys) {
      if (e.keycode !== hk.key) continue;
      matched = true;
      if (hk.down) continue; // auto-repeat
      if (hk.via === "hook" && !hk.soloModifier && !HK.modsMatch(hk, e)) continue;
      hk.down = true;
      if (hk.via === "hook") onHotkeyPress(hk);
    }
    if (matched) return;
    // Right Ctrl + C etc. is an ordinary shortcut, not a dictation → drop it.
    if (active && active.soloModifier && active.down && holding && cfg.mode === "hold" && engineState === "RECORDING") {
      mlog("info", "Có phím khác được nhấn cùng phím tắt một-phím → coi là phím tắt thường, hủy lần đọc");
      holding = false;
      sendEngine("engine:cancel");
    }
  });
  uio.on("keyup", (e) => {
    for (const hk of hotkeys) {
      if (e.keycode !== hk.key) continue;
      hk.down = false;
      if (latch === hk) latch = null;
      if (hk === active) onHotkeyRelease();
    }
    if (holding && active && !active.soloModifier && active.modKeys.includes(e.keycode)) {
      onHotkeyRelease(); // let go of Ctrl before Space → still means "done"
    }
  });
  try {
    uio.start();
  } catch (err) {
    console.error("[flowtype] hook start failed:", err.message);
    uio = null;
  }
}

function sendEngine(channel, data) {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, data);
}

function onHotkeyPress(hk) {
  if (capturingHotkey) return;
  if (polishAsk) settlePolishAsk("dismiss", "new dictation"); // text stays in History
  if (placing) finishOverlayPlacing(false);
  if (polishing) {
    mlog("warn", "Phím tắt bị bỏ qua: đang biên tập bằng Gemma (Esc để dùng bản gốc)");
    return;
  }
  if (cfg.mode === "toggle" || !uio) {
    if (uio && latch === hk) return; // auto-repeat of the same press
    latch = hk;
    mlog("info", "Phím tắt: bấm (toggle)", { hotkey: hk.spec, engineState });
    if (engineState === "IDLE") {
      active = hk;
      beginDictation(hk);
    } else if (engineState === "RECORDING") sendEngine("engine:stop");
    else mlog("warn", "Bỏ qua: đang hoàn tất lần đọc trước", { engineState });
    return;
  }
  if (holding) return; // key auto-repeat
  if (engineState !== "IDLE") {
    mlog("warn", "Phím tắt bị bỏ qua: lần đọc trước chưa xong", { engineState });
    return;
  }
  mlog("info", "Phím tắt: nhấn giữ", { hotkey: hk.spec, via: hk.via, down: hk.down });
  holding = true;
  active = hk;
  beginDictation(hk);
  // Tap faster than the event round-trip: the key is already up → stop at once.
  if (!hk.down) {
    mlog("info", "Phím đã nhả trước khi xử lý xong lệnh nhấn → dừng ngay");
    onHotkeyRelease();
  }
}

function onHotkeyRelease() {
  if (cfg.mode !== "hold" || !holding) return;
  holding = false;
  mlog("info", "Phím tắt: nhả → gửi lệnh dừng cho engine");
  sendEngine("engine:stop");
}

function beginDictation(hk) {
  const pressedAt = Date.now();
  if (!cfg.consent || !readKey()) {
    holding = false;
    mlog("warn", "Chưa thể bắt đầu", { consent: cfg.consent, hasKey: !!readKey() });
    showMain(); // onboarding: consent / key needed first
    return;
  }
  target = win32 ? win32.snapshot() : null;
  mlog("info", "Chụp cửa sổ đích (TargetSnapshot)", target || { win32: false });
  dictMeta = { hotkey: hk ? hk.spec : null, via: hk ? hk.via : null, pressedAt };
  engineState = "RECORDING";
  registerEsc();
  sendEngine("engine:start", { origin: "hotkey", pressedAt });
}

function registerEsc() {
  if (escRegistered) return;
  escRegistered = globalShortcut.register("Escape", () => {
    if (polishAsk) return settlePolishAsk("raw", "esc");
    if (pendingText || menuOpen) {
      mlog("info", "Esc → đóng lựa chọn trên thanh nổi");
      if (menuOpen) return closeOutputMenu(0);
      return hideOverlay(0);
    }
    if (polishing) {
      mlog("info", "Esc → bỏ qua biên tập Gemma, dùng bản gốc");
      sendEngine("polish:skip");
      return;
    }
    mlog("info", "Esc → hủy");
    sendEngine("engine:cancel");
  });
}
function unregisterEsc() {
  if (!escRegistered) return;
  globalShortcut.unregister("Escape");
  escRegistered = false;
}

// ---------- number keys for overlay prompts ----------
// While the overlay asks something, 1/2/3… (top row and numpad) answer it.
// They are registered as global shortcuts ONLY while the prompt is shown, so
// the digit is swallowed instead of being typed into the user's field, and
// the user's caret/focus never moves (no mouse needed).
let choiceAccels = [];
function bindChoiceKeys(handlers) {
  unbindChoiceKeys();
  handlers.forEach((fn, i) => {
    if (!fn || i > 8) return;
    for (const acc of [String(i + 1), `num${i + 1}`]) {
      try {
        if (globalShortcut.register(acc, fn)) choiceAccels.push(acc);
      } catch {
        /* accelerator not supported */
      }
    }
  });
}
function unbindChoiceKeys() {
  for (const a of choiceAccels) globalShortcut.unregister(a);
  choiceAccels = [];
}
/** Keys for the prompt now on the overlay (called from overlaySend). */
function choiceKeysFor(state) {
  if (state.kind === "action") return [() => onOverlayAction("paste", "key"), () => onOverlayAction("copy", "key")];
  if (state.kind === "polishfail") return [() => settlePolishAsk("retry", "key"), () => settlePolishAsk("raw", "key"), () => settlePolishAsk("dismiss", "key")];
  if (state.kind === "menu") return outputModes().map((id) => () => onOverlayAction(`mode:${id}`, "key"));
  return [];
}

// ---------- AI edit failed → ask the user on the overlay ----------
// The renderer awaits the answer: "retry" | "raw" (insert the transcript as
// spoken) | "dismiss" (insert nothing; the text stays in History).
let polishAsk = null; // { resolve, timer }
function askPolishFailure(message, text) {
  settlePolishAsk("dismiss"); // only one question at a time
  return new Promise((resolve) => {
    polishAsk = { resolve, timer: setTimeout(() => settlePolishAsk("dismiss", "timeout"), 60000) };
    registerEsc(); // Esc = use the original
    showOverlay();
    overlaySend({ kind: "polishfail", message, text });
  });
}
function settlePolishAsk(choice, why) {
  if (!polishAsk) return;
  const { resolve, timer } = polishAsk;
  polishAsk = null;
  clearTimeout(timer);
  mlog("info", "Biên tập AI lỗi → người dùng chọn", { choice, why });
  if (choice === "dismiss") hideOverlay(0);
  if (engineState === "IDLE" && !polishing) unregisterEsc();
  resolve(choice);
}

// ---------- paste transaction (ADR-004) ----------
let pendingText = null;
let pendingHtml = null; // rich version of pendingText (AI formatting), if any

/** Put text (and optionally HTML) on the clipboard as ONE item: apps that
 *  understand HTML (Word, Outlook, Gmail, Docs…) get bold/lists/headings, the
 *  others get the clean plain text. */
async function writeClip(text, html) {
  if (html) await clipboard.write([new ClipboardItem({ "text/html": html, "text/plain": text })]);
  else await clipboard.writeText(text);
}
/**
 * Write and VERIFY. Clipboard monitors (RustDesk, Ditto, Windows clipboard
 * history, remote-desktop sync…) open the clipboard right after every change;
 * a read in that instant fails or returns stale data. So: read back with
 * growing waits (≈1 s in total), rewrite only if someone else replaced it.
 */
const normClip = (s) => String(s || "").replace(/\r\n/g, "\n").replace(/\0+$/, "");
async function writeClipVerified(text, html) {
  const want = normClip(text);
  await writeClip(text, html);
  let back = "";
  let rewrites = 0;
  const waits = [0, 25, 50, 100, 150, 250, 400];
  for (let i = 0; i < waits.length; i++) {
    if (waits[i]) await sleep(waits[i]);
    try {
      back = await clipboard.readText();
    } catch {
      back = "";
    }
    if (normClip(back) === want) {
      if (i) mlog("info", "Clipboard: xác nhận sau khi chờ (app khác đang giữ clipboard)", { tries: i + 1, rewrites });
      return { ok: true };
    }
    // non-empty and different → our write was lost/overwritten: write again (max 2×)
    if (back && rewrites < 2) {
      rewrites++;
      await writeClip(text, html);
    }
  }
  const owner = await clipboardOwnerHint();
  mlog("error", "Clipboard: không xác nhận được văn bản vừa ghi", { wantChars: want.length, backChars: back.length, empty: !back, rewrites, owner });
  return { ok: false, owner };
}
/** Name a known clipboard-sync app from the formats it leaves behind (for the message). */
async function clipboardOwnerHint() {
  try {
    const types = (await clipboard.read()).flatMap((i) => i.types).join(" ");
    if (/rustdesk/i.test(types)) return "RustDesk";
    if (/ditto/i.test(types)) return "Ditto";
  } catch {
    /* ignore */
  }
  return "";
}

let lastText = "";
let lastHtml = null;
let pasteChain = Promise.resolve();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const countWords = (t) => (t.trim() ? t.trim().split(/\s+/).length : 0);

// Electron 45 clipboard API is async and ClipboardItem-based.
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;

/**
 * Copy every format currently on the clipboard into memory. Items returned by
 * clipboard.read() are lazy (they read the live clipboard), so each payload is
 * fetched NOW, before we overwrite the clipboard.
 */
async function snapshotClipboard() {
  try {
    const items = await clipboard.read();
    const saved = [];
    const types = [];
    let bytes = 0;
    for (const item of items) {
      const rec = {};
      for (const type of item.types) {
        try {
          const v = await item.getType(type);
          const size = v && typeof v.size === "number" ? v.size : 0;
          if (bytes + size > MAX_SNAPSHOT_BYTES) continue; // bounded snapshot (ADR-004)
          bytes += size;
          rec[type] = v;
          types.push(type);
        } catch {
          /* format not readable — skip it */
        }
      }
      if (Object.keys(rec).length) saved.push(new ClipboardItem(rec));
    }
    return { items: saved, types, bytes };
  } catch (err) {
    mlog("warn", "Không đọc được clipboard để lưu lại", { message: err.message });
    return null;
  }
}

async function restoreClipboard(snap) {
  if (!snap.items.length) return clipboard.clear();
  await clipboard.write(snap.items);
}

/**
 * Paste transaction. Resolves true once Ctrl+V has been sent with OUR text
 * verified on the clipboard, false if it could not be done. Restoring the old
 * clipboard happens afterwards in the background (serialized).
 */
function paste(text, html = null) {
  let resolveSent;
  const sent = new Promise((r) => (resolveSent = r));
  pasteChain = pasteChain
    .then(async () => {
      let saved = null;
      try {
        saved = cfg.restoreClipboard ? await snapshotClipboard() : null;
        mlog("info", "Dán: đã lưu clipboard cũ", saved ? { types: saved.types, bytes: saved.bytes } : { restore: false });
        const w = await writeClipVerified(text, html);
        if (!w.ok) throw new Error(`Clipboard bị app khác giữ${w.owner ? ` (${w.owner})` : ""} — không ghi được văn bản`);
        uio.keyTap(UK.V, [UK.Ctrl]);
        mlog("info", "Dán: đã gửi Ctrl+V", { chars: text.length, html: html ? html.length : 0, foreground: win32 ? win32.foreground() : "?" });
        resolveSent(true);
      } catch (err) {
        mlog("error", "Dán thất bại", { message: err.message });
        resolveSent(false);
        return;
      }
      if (!saved) return;
      // Give the target app time to read the clipboard, then restore — but only
      // if the clipboard still holds OUR text (the user didn't copy meanwhile).
      await sleep(800);
      if ((await clipboard.readText()) === text) {
        await restoreClipboard(saved);
        mlog("info", "Dán: đã khôi phục clipboard cũ", { types: saved.types });
      } else {
        mlog("warn", "Dán: clipboard đã đổi trong lúc chờ → KHÔNG khôi phục");
      }
    })
    .catch((err) => mlog("error", "Khôi phục clipboard lỗi", { message: err.message }));
  return sent;
}

function offer(text, message, html = null) {
  mlog("info", "Không tự dán → hiện lựa chọn trên thanh nổi", { reason: message, chars: text.length });
  pendingText = text;
  pendingHtml = html;
  showOverlay();
  overlaySend({ kind: "action", text, message });
  hideOverlay(15000); // pendingText is cleared when the overlay hides
  return { status: "offered", reason: message.replace(/^Lỗi: .*? — /, "Lỗi — ").replace(/:$/, "") };
}

async function handleResult(p) {
  const meta = dictMeta;
  dictMeta = null;
  const res = await decideResult(p);
  recordDictation(p, res, meta);
  mlog(res.status === "pasted" || res.status === "shown" ? "info" : "warn", `Kết quả chèn: ${res.status}`, {
    origin: p.origin,
    chars: String(p.text || "").length,
    uncertain: !!p.uncertain,
    error: p.error || undefined,
  });
  return res;
}

async function decideResult(p) {
  const t = target;
  target = null;
  if (p.origin !== "hotkey") return { status: "shown" };
  if (p.cancelled) {
    overlaySend({ kind: "cancelled" });
    hideOverlay(600);
    return { status: "cancelled" };
  }
  const text = String(p.text || "");
  if (!text.trim()) {
    if (p.error) {
      showOverlay();
      overlaySend({ kind: "error", message: p.error });
      hideOverlay(4500);
      return { status: "error" };
    }
    overlaySend({ kind: "empty" });
    hideOverlay(900);
    return { status: "empty" };
  }
  const html = typeof p.html === "string" && p.html.length < 4_000_000 ? p.html : null;
  lastText = text.trim();
  lastHtml = html;
  updateTray();
  if (p.error) return offer(text, `Lỗi: ${p.error} — văn bản đã nhận được:`, html);
  if (p.uncertain) return offer(text, "Mạng chậm, chưa chắc là bản cuối — kiểm tra trước khi dán:", html);
  if (!cfg.autoPaste) return offer(text, "Văn bản sẵn sàng:", html);
  if (!uio || !win32 || !t) return offer(text, "Không thể tự dán trên hệ thống này:", html);
  if (t.isSelf) {
    mlog("info", "Cửa sổ đích là chính FlowType → không dán, chỉ hiển thị");
    hideOverlay(0);
    return { status: "self" };
  }
  const fg = win32.foreground();
  mlog("info", "Kiểm tra cửa sổ đích trước khi dán", { target: t.hwnd, foreground: fg, same: fg === t.hwnd });
  if (fg !== t.hwnd) {
    return offer(text, "Bạn đã chuyển sang cửa sổ khác — không tự dán:", html);
  }
  const tPaste = Date.now();
  if (!(await paste(text, html))) {
    // Never lose the dictation: keep it on the overlay for Copy / retry.
    return offer(text, "Không dán tự động được — chọn cách xử lý:", html);
  }
  // The text appearing in the field IS the confirmation — no "done" toast.
  hideOverlay(0);
  return { status: "pasted", pasteMs: Date.now() - tPaste };
}

/** One compact metrics line per dictation (no text — see metrics.cjs). */
function recordDictation(p, res, meta) {
  const m = p.metrics && typeof p.metrics === "object" ? p.metrics : {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);
  const pol = m.polish && typeof m.polish === "object" ? m.polish : null;
  metric({
    kind: "dictation",
    origin: p.origin === "hotkey" ? "hotkey" : "app",
    outcome: res.status,
    reason: res.reason,
    hotkey: p.origin === "hotkey" && meta ? meta.hotkey : undefined,
    mode: cfg.mode,
    words: countWords(String(p.text || "")),
    chars: String(p.text || "").length,
    uncertain: !!p.uncertain,
    error: p.error ? String(p.error).slice(0, 120) : undefined,
    settledBy: typeof m.settledBy === "string" ? m.settledBy.slice(0, 80) : undefined,
    keyToMicMs: num(m.keyToMicMs),
    micOpenMs: num(m.micOpenMs),
    micWarm: !!m.micWarm,
    preRollMs: num(m.preRollMs),
    connectMs: num(m.connectMs),
    capturedMs: num(m.capturedMs),
    sentMs: num(m.sentMs),
    finalizeMs: num(m.finalizeMs),
    pasteMs: num(res.pasteMs),
    polish: pol
      ? { ok: !!pol.ok, ms: num(pol.ms), model: String(pol.model || "").slice(0, 60), thinking: !!pol.thinking, attempts: num(pol.attempts) }
      : undefined,
    tailMs: cfg.tailMs,
    silenceFilter: cfg.silenceFilter,
    micWarmMode: cfg.micWarm,
  });
}

// ---------- tray ----------
function updateTray() {
  if (!tray) return;
  const rec = engineState !== "IDLE";
  tray.setImage(path.join(ASSETS, rec ? "tray-rec.png" : "tray.png"));
  tray.setToolTip(rec ? `${APP_TITLE} — đang nghe` : `${APP_TITLE} — ${cfg.mode === "hold" ? "giữ" : "bấm"} ${hotkeyText()} để nói`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Mở ${APP_TITLE}`, click: showMain },
      {
        label: "Sao chép văn bản gần nhất",
        enabled: !!lastText,
        click: () => void writeClip(lastText, lastHtml),
      },
      { type: "separator" },
      {
        label: "Đầu ra" + (cfg.menuHotkey ? "  (" + cfg.menuHotkey + ")" : ""),
        submenu: outputModes().map((id) => ({
          label: outputModeLabel(id),
          type: "radio",
          checked: id === outputMode(),
          click: () => setOutputMode(id, "tray"),
        })),
      },
      {
        label: "Tự dán vào ô đang gõ",
        type: "checkbox",
        checked: !!cfg.autoPaste,
        click: (item) => setConfig({ autoPaste: item.checked }),
      },
      { type: "separator" },
      {
        label: "Khởi động cùng Windows",
        type: "checkbox",
        checked: !!cfg.autostart,
        enabled: app.isPackaged,
        click: (item) => setConfig({ autostart: item.checked }),
      },
      { type: "separator" },
      {
        label: "Thoát FlowType",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, "tray.png")));
  tray.on("click", showMain);
  updateTray();
}

// ---------- IPC ----------
/** Every combo the UI lists: suggestions + user-added + enabled, with live status. */
function hotkeyOptions() {
  const seen = new Map();
  const add = (spec, note, custom) => {
    const hk = HK.parse(spec, UK);
    if (hk.error || seen.has(hk.spec)) return;
    const live = hotkeys.find((h) => h.spec === hk.spec);
    seen.set(hk.spec, {
      spec: hk.spec,
      label: hk.label,
      note,
      custom,
      enabled: cfg.hotkeys.includes(hk.spec),
      via: live ? (live.contested ? "contested" : live.via) : null,
    });
  };
  for (const s of HK.SUGGESTIONS) add(s.spec, s.note, false);
  for (const spec of cfg.hotkeysCustom) add(spec, "Bạn tự thêm", true);
  for (const spec of cfg.hotkeys) add(spec, "Bạn tự thêm", true);
  return [...seen.values()];
}

function publicConfig() {
  return {
    config: cfg,
    hasKey: !!readKey(),
    keyHint: keyHint(),
    hotkeyLabel: hotkeyText(),
    hotkeyLabels: hotkeyLabels(),
    hotkeyOptions: hotkeyOptions(),
    hotkeyStatus,
    menuHotkeyError,
    configRecovered,
    appName: APP_NAME,
    appAuthor: APP_AUTHOR,
    version: app.getVersion(),
    packaged: app.isPackaged,
    native: { hook: !!uio, win32: !!win32 },
    logDir: logDir(),
    metricsDir: metricsDir(),
  };
}

const clamp = (v, lo, hi, dflt) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

function setConfig(patch) {
  const before = { ...cfg, hotkeys: [...cfg.hotkeys] };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!CONFIG_KEYS.includes(k)) continue;
    if (Array.isArray(DEFAULT_CONFIG[k]) ? !Array.isArray(v) : typeof v !== typeof DEFAULT_CONFIG[k]) continue;
    cfg[k] = v;
  }
  cfg.hotkeys = sanitizeHotkeys(cfg.hotkeys);
  if (!cfg.hotkeys.length) cfg.hotkeys = before.hotkeys;
  cfg.hotkeysCustom = sanitizeHotkeys(cfg.hotkeysCustom, 12);
  if (!["hold", "toggle"].includes(cfg.mode)) cfg.mode = "hold";
  cfg.tailMs = Math.max(0, Math.min(1500, Math.round(cfg.tailMs) || 0));
  if ("polishModel" in (patch || {}) && !("polishChain" in patch) && cfg.polishModel.trim()) {
    // old callers (metrics suggestion…) set one model → move it to the front
    cfg.polishChain = [cfg.polishModel.trim(), ...cfg.polishChain];
  }
  normalizePolishChain();
  cfg.polishPrompt = cfg.polishPrompt.slice(0, 8000);
  if (!["rich", "markdown", "plain"].includes(cfg.polishFormat)) cfg.polishFormat = "rich";
  normalizeLangs();
  cfg.liveTpm = Math.round(clamp(cfg.liveTpm, 1000, 10000000, DEFAULT_CONFIG.liveTpm));
  cfg.mediaShare = Math.round(clamp(cfg.mediaShare, 10, 90, DEFAULT_CONFIG.mediaShare));
  cfg.mediaWorkers = Math.round(clamp(cfg.mediaWorkers, 1, 4, DEFAULT_CONFIG.mediaWorkers));
  cfg.mediaChunkMin = Math.round(clamp(cfg.mediaChunkMin, 2, 40, DEFAULT_CONFIG.mediaChunkMin));
  cfg.subMaxChars = Math.round(clamp(cfg.subMaxChars, 20, 80, DEFAULT_CONFIG.subMaxChars));
  cfg.mediaFallback = cfg.mediaFallback.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim()).slice(0, 8);
  cfg.mediaModel = cfg.mediaModel.trim() || DEFAULT_CONFIG.mediaModel;
  cfg.translateModel = cfg.translateModel.trim() || DEFAULT_CONFIG.translateModel;
  if (!["off", "smart", "always"].includes(cfg.micWarm)) cfg.micWarm = DEFAULT_CONFIG.micWarm;
  cfg.micWarmSec = Math.round(clamp(cfg.micWarmSec, 10, 3600, DEFAULT_CONFIG.micWarmSec));
  if (!OVERLAY_POSITIONS.includes(cfg.overlayPos)) cfg.overlayPos = DEFAULT_CONFIG.overlayPos;
  if (!["full", "compact"].includes(cfg.overlayStyle)) cfg.overlayStyle = "full";
  cfg.overlayMargin = Math.round(clamp(cfg.overlayMargin, 0, 600, DEFAULT_CONFIG.overlayMargin));
  cfg.overlayX = clamp(cfg.overlayX, 0, 1, DEFAULT_CONFIG.overlayX);
  cfg.overlayY = clamp(cfg.overlayY, 0, 1, DEFAULT_CONFIG.overlayY);
  saveConfig();
  cfg.menuHotkey = cfg.menuHotkey.trim();
  if (cfg.menuHotkey) {
    const mh = HK.parse(cfg.menuHotkey, UK);
    if (mh.error) cfg.menuHotkey = before.menuHotkey; // keep the working one; the UI shows the old value again
    else cfg.menuHotkey = mh.spec;
  }
  if (before.hotkeys.join("|") !== cfg.hotkeys.join("|") || before.mode !== cfg.mode) applyHotkeys();
  if (before.menuHotkey !== cfg.menuHotkey || before.hotkeys.join("|") !== cfg.hotkeys.join("|")) applyMenuHotkey();
  if (lastOverlayState && overlay && overlayOn && (before.polish !== cfg.polish || before.polishLang !== cfg.polishLang || before.quickLangs.join() !== cfg.quickLangs.join())) {
    overlaySend(lastOverlayState); // chips show the new choice at once
  }
  if (before.autostart !== cfg.autostart && app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: cfg.autostart, args: ["--hidden"] });
  }
  updateTray();
  const pub = publicConfig();
  sendEngine("config:changed", pub);
  return pub;
}

function registerIpc() {
  // ---- key pool (many AI Studio keys) ----
  ipcMain.handle("keys:list", () => memKeys);
  ipcMain.handle("keys:set", async (_e, list) => {
    await setKeys(list);
    mlog("info", "Cập nhật danh sách API key", { count: memKeys.length, enabled: memKeys.filter((k) => k.enabled).length });
    const pub = publicConfig();
    sendEngine("config:changed", pub);
    return memKeys;
  });
  ipcMain.handle("keystate:get", () => {
    try {
      return JSON.parse(fs.readFileSync(keyStateFile(), "utf8"));
    } catch {
      return {};
    }
  });
  ipcMain.handle("keystate:set", (_e, state) => {
    try {
      fs.writeFileSync(keyStateFile(), JSON.stringify(state || {}));
    } catch {
      /* best effort */
    }
    return true;
  });

  // ---- FFmpeg ----
  const binDir = () => path.join(app.getPath("userData"), "bin");
  let ffmpegInfo = null;
  const ffmpegExe = async () => {
    if (!ffmpegInfo || !ffmpegInfo.ok) ffmpegInfo = await FF.locate(cfg.ffmpegPath, binDir());
    if (!ffmpegInfo.ok) throw new Error("Chưa có FFmpeg — bấm “Tải FFmpeg tự động” trên trang Âm thanh & Video.");
    return ffmpegInfo.path;
  };
  ipcMain.handle("ffmpeg:status", async () => {
    ffmpegInfo = await FF.locate(cfg.ffmpegPath, binDir());
    return ffmpegInfo;
  });
  let ffmpegDownloading = null;
  ipcMain.handle("ffmpeg:download", async () => {
    if (!ffmpegDownloading) {
      mlog("info", "Bắt đầu tải FFmpeg", { url: FF.DOWNLOAD_URL });
      ffmpegDownloading = FF.download(binDir(), (p) => sendEngine("ffmpeg:progress", p))
        .then(async (exe) => {
          ffmpegInfo = await FF.locate("", binDir());
          mlog("info", "Đã cài FFmpeg", { exe, version: ffmpegInfo.version });
          return ffmpegInfo;
        })
        .catch((err) => {
          mlog("error", "Tải FFmpeg thất bại", { message: err.message });
          return { ok: false, error: err.message };
        })
        .finally(() => (ffmpegDownloading = null));
    }
    return ffmpegDownloading;
  });

  // ---- media files → 16 kHz PCM in a temp folder, read by the renderer in pieces ----
  const mediaRoot = () => path.join(app.getPath("temp"), "FlowType-media");
  const jobs = new Map(); // id → { dir, pcm, samples, source, abort }
  const releaseJob = (id) => {
    const j = jobs.get(id);
    if (!j) return;
    j.abort?.abort();
    jobs.delete(id);
    fs.rm(j.dir, { recursive: true, force: true }, () => {});
  };
  app.on("will-quit", () => fs.rmSync(mediaRoot(), { recursive: true, force: true }));

  ipcMain.handle("media:pick", async () => {
    const r = await dialog.showOpenDialog(mainWin, {
      title: "Chọn file âm thanh hoặc video",
      properties: ["openFile"],
      filters: [
        { name: "Âm thanh & video", extensions: ["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "wma", "amr", "webm", "mp4", "mkv", "mov", "avi", "m4v", "3gp", "ts", "mpg", "mpeg", "wmv", "flv"] },
        { name: "Tất cả", extensions: ["*"] },
      ],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("media:open", async (_e, file) => {
    const exe = await ffmpegExe();
    const st = fs.statSync(file);
    const info = await FF.probe(exe, file);
    mlog("info", "Mở file media", { name: path.basename(file), bytes: st.size, ...info });
    return { path: file, name: path.basename(file), dir: path.dirname(file), bytes: st.size, ...info };
  });
  ipcMain.handle("media:prepare", async (_e, file, durationSec) => {
    const exe = await ffmpegExe();
    for (const id of jobs.keys()) releaseJob(id); // one media job at a time
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const dir = path.join(mediaRoot(), id);
    fs.mkdirSync(dir, { recursive: true });
    const pcm = path.join(dir, "audio.pcm");
    const abort = new AbortController();
    jobs.set(id, { dir, pcm, samples: 0, source: file, abort });
    const t0 = Date.now();
    try {
      const samples = await FF.extractPcm(exe, file, pcm, durationSec, (p) => sendEngine("media:progress", { id, phase: "extract", p }), abort.signal);
      jobs.get(id).samples = samples;
      jobs.get(id).abort = null;
      mlog("info", "Đã tách âm thanh 16 kHz mono", { seconds: Math.round(samples / 16000), ms: Date.now() - t0 });
      return { id, samples };
    } catch (err) {
      releaseJob(id);
      throw err;
    }
  });
  ipcMain.handle("media:read", async (_e, id, offset, count) => {
    const j = jobs.get(id);
    if (!j) throw new Error("Phiên xử lý file đã đóng");
    const n = Math.max(0, Math.min(count, j.samples - offset));
    const buf = Buffer.alloc(n * 2);
    if (n) {
      const fd = await fs.promises.open(j.pcm, "r");
      try {
        await fd.read(buf, 0, n * 2, offset * 2);
      } finally {
        await fd.close();
      }
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });
  ipcMain.handle("media:chunk", async (_e, id, startSec, durSec, index) => {
    const j = jobs.get(id);
    if (!j) throw new Error("Phiên xử lý file đã đóng");
    const exe = await ffmpegExe();
    const r = await FF.encodeChunk(exe, j.pcm, startSec, durSec, path.join(j.dir, `part-${index}`));
    const data = fs.readFileSync(r.file);
    fs.rm(r.file, { force: true }, () => {});
    return { mime: r.mime, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  });
  ipcMain.handle("media:release", (_e, id) => releaseJob(id));
  ipcMain.handle("media:save", async (_e, opts) => {
    const { defaultPath, content, filters } = opts || {};
    const r = await dialog.showSaveDialog(mainWin, { defaultPath, filters });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, String(content ?? ""), "utf8");
    mlog("info", "Đã lưu kết quả", { file: path.basename(r.filePath) });
    return r.filePath;
  });
  ipcMain.handle("config:get", () => publicConfig());
  ipcMain.handle("config:set", (_e, patch) => setConfig(patch));
  ipcMain.handle("key:get", () => readKey());
  ipcMain.handle("key:set", async (_e, key) => {
    await writeKey(key);
    const pub = publicConfig();
    sendEngine("config:changed", pub);
    return pub;
  });
  ipcMain.handle("hotkey:status", () => hotkeyStatus);
  // Add (and enable) a user-defined combo. Returns {ok, error?, config?}.
  ipcMain.handle("hotkey:set", (_e, spec) => {
    const hk = HK.parse(spec, UK);
    if (hk.error) {
      mlog("info", "Phím tắt người dùng nhập không hợp lệ", { spec: String(spec).slice(0, 60), error: hk.error });
      return { ok: false, error: hk.error };
    }
    if (!cfg.hotkeys.includes(hk.spec) && cfg.hotkeys.length >= 8) return { ok: false, error: "Tối đa 8 phím tắt cùng lúc — bỏ tích bớt một phím." };
    capturingHotkey = false;
    const isSuggestion = HK.SUGGESTIONS.some((s) => HK.parse(s.spec, UK).spec === hk.spec);
    const custom = isSuggestion || cfg.hotkeysCustom.includes(hk.spec) ? cfg.hotkeysCustom : [...cfg.hotkeysCustom, hk.spec];
    const enabled = cfg.hotkeys.includes(hk.spec) ? cfg.hotkeys : [...cfg.hotkeys, hk.spec];
    const unchanged = enabled === cfg.hotkeys;
    setConfig({ hotkeys: enabled, hotkeysCustom: custom });
    if (unchanged) applyHotkeys(); // capture mode unregistered them → register again
    mlog("info", "Đã thêm phím tắt", { hotkey: hk.spec, accel: hk.accel, enabled: cfg.hotkeys });
    const pub = publicConfig();
    sendEngine("config:changed", pub);
    return { ok: true, config: pub };
  });
  // Tick / untick a combo in the list (at least one must stay enabled).
  ipcMain.handle("hotkey:enable", (_e, spec, on) => {
    const hk = HK.parse(spec, UK);
    if (hk.error) return { ok: false, error: hk.error };
    let next = cfg.hotkeys.filter((s) => s !== hk.spec);
    if (on) next = [...next, hk.spec];
    if (!next.length) return { ok: false, error: "Cần giữ ít nhất một phím tắt." };
    if (next.length > 8) return { ok: false, error: "Tối đa 8 phím tắt cùng lúc." };
    // keep the user's list order stable
    next = [...cfg.hotkeys.filter((s) => next.includes(s)), ...next.filter((s) => !cfg.hotkeys.includes(s))];
    return { ok: true, config: setConfig({ hotkeys: next }) };
  });
  ipcMain.handle("hotkey:remove", (_e, spec) => {
    const hk = HK.parse(spec, UK);
    const s = hk.error ? String(spec) : hk.spec;
    const next = cfg.hotkeys.filter((x) => x !== s);
    if (!next.length) return { ok: false, error: "Cần giữ ít nhất một phím tắt." };
    return { ok: true, config: setConfig({ hotkeys: next, hotkeysCustom: cfg.hotkeysCustom.filter((x) => x !== s) }) };
  });
  // While the UI records a new combo, the current hotkeys must not start a dictation.
  ipcMain.handle("hotkey:capture", (_e, on) => {
    capturingHotkey = !!on;
    if (on) {
      unregisterHotkeys();
      if (menuAccel) globalShortcut.unregister(menuAccel); // so it can be recorded too
      menuAccel = null;
      hotkeyStatus = { ok: true, message: "Đang ghi phím tắt mới…" };
    } else {
      applyHotkeys();
      applyMenuHotkey();
    }
    return hotkeyStatus;
  });

  // Overlay placement: preview / drag-to-place.
  ipcMain.handle("overlay:preview", () => {
    if (engineState !== "IDLE" || placing) return false;
    pendingText = null;
    overlayAppear(overlayLayout().bounds);
    overlaySend({ kind: "listening", text: "Xem thử — thanh trạng thái sẽ hiện ở đây trong lúc bạn nói…", micLive: true });
    hideOverlay(2600);
    return true;
  });
  ipcMain.handle("overlay:place", () => startOverlayPlacing());
  ipcMain.on("overlay:drag", (_e, phase) => {
    mlog("info", "Thanh nổi: kéo " + phase, { placing });
    if (!placing || !overlay) return;
    stopOverlayDrag();
    if (phase !== "start") return;
    const c0 = screen.getCursorScreenPoint();
    const b0 = overlay.getBounds();
    dragTimer = setInterval(() => {
      const c = screen.getCursorScreenPoint();
      // setBounds, not setPosition: at fractional DPI (125/175 %) Windows grows the
      // window a few px on every setPosition call, so the pill stretched and jumped.
      overlay.setBounds({ x: b0.x + c.x - c0.x, y: b0.y + c.y - c0.y, width: OVERLAY_W, height: OVERLAY_H });
    }, 16);
    setTimeout(stopOverlayDrag, 20000); // never chase the cursor forever
  });

  // Performance journal (Insights page).
  ipcMain.handle("metrics:summary", () => {
    const recs = metrics.load(metricsDir(), 500);
    const summary = metrics.summarize(recs);
    const sugg = metrics.suggestions(summary, cfg);
    const report = metrics.report(summary, cfg, sugg, { appName: APP_TITLE, version: app.getVersion(), electron: process.versions.electron });
    return { summary, suggestions: sugg, report, dir: metricsDir(), enabled: cfg.metrics };
  });
  ipcMain.handle("metrics:open", () => {
    fs.mkdirSync(metricsDir(), { recursive: true });
    return shell.openPath(metricsDir());
  });
  ipcMain.handle("metrics:clear", () => {
    metrics.clear(metricsDir());
    mlog("info", "Người dùng đã xóa dữ liệu hiệu năng");
    return true;
  });
  ipcMain.on("metrics:event", (_e, ev) => {
    if (ev && ev.kind === "app-error") metric({ kind: "app-error", src: "renderer", message: String(ev.message || "").slice(0, 200) });
    if (ev && ev.kind === "media-job") {
      // numbers + outcome only (no file names, no text)
      const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 10) / 10 : undefined);
      metric({
        kind: "media-job",
        engine: String(ev.engine || "").slice(0, 10),
        ok: !!ev.ok,
        audioSec: num(ev.audioSec),
        ms: num(ev.ms),
        cues: num(ev.cues),
        tokens: num(ev.tokens),
        keys: num(ev.keys),
        model: String(ev.model || "").slice(0, 60),
        error: ev.error ? String(ev.error).slice(0, 160) : undefined,
      });
    }
  });

  // Renderer is rewriting the text with Gemma: show it, keep Esc, block new presses.
  ipcMain.on("polish:state", (_e, s) => {
    const was = polishing;
    polishing = !!(s && s.active);
    // progress updates (which models are running) only refresh the overlay text
    if (was && polishing && s && s.origin === "hotkey") {
      return overlaySend({ kind: "polishing", text: String(s.text || ""), thinking: !!s.thinking, message: String(s.status || "").slice(0, 160) });
    }
    mlog("debug", polishing ? "Bắt đầu biên tập AI" : "Kết thúc biên tập AI", { origin: s && s.origin });
    if (s && s.origin === "hotkey") {
      if (polishing) {
        registerEsc();
        showOverlay();
        overlaySend({ kind: "polishing", text: String(s.text || ""), thinking: !!s.thinking, message: String(s.status || "").slice(0, 160) });
      } else if (engineState === "IDLE") {
        unregisterEsc();
      }
    }
  });
  ipcMain.handle("clipboard:write", async (_e, text, html) => {
    await writeClip(String(text || ""), typeof html === "string" && html ? html : null);
    return true;
  });
  ipcMain.handle("insert:text", (_e, payload) => handleResult(payload || {}));
  ipcMain.handle("polish:ask", (_e, message, text) => askPolishFailure(String(message || "").slice(0, 300), String(text || "")));

  ipcMain.on("log:write", (_e, entry) => {
    if (!entry || typeof entry.msg !== "string") return;
    writeLog({
      at: String(entry.at || new Date().toISOString()),
      id: Number(entry.id) || 0,
      ms: Number(entry.ms) || 0,
      level: ["debug", "info", "warn", "error"].includes(entry.level) ? entry.level : "info",
      src: ["engine", "live", "audio", "ui", "polish"].includes(entry.src) ? entry.src : "ui",
      msg: entry.msg.slice(0, 500),
      data: entry.data && typeof entry.data === "object" ? entry.data : undefined,
    });
  });
  ipcMain.handle("log:get", () => logRing.slice());
  ipcMain.handle("log:open", () => shell.openPath(logDir()));

  ipcMain.on("engine:state", (_e, s) => {
    if (s.state !== engineState) mlog("debug", `Engine: ${engineState} → ${s.state}`, { origin: s.origin });
    engineState = s.state;
    if (s.state === "IDLE") {
      unregisterEsc();
      holding = false;
      active = null;
    }
    updateTray();
    if (s.origin !== "hotkey") return;
    if (s.state === "RECORDING") {
      showOverlay();
      overlaySend({ kind: "listening", text: s.text, preview: s.preview, micLive: !!s.micLive });
    } else if (s.state === "FINALIZING") {
      overlaySend({ kind: "finalizing", text: s.text, preview: s.preview });
    }
  });
  ipcMain.on("engine:level", (_e, level) => {
    if (overlay && overlayOn) overlay.webContents.send("overlay:level", level);
  });
  ipcMain.on("overlay:hotzone", (_e, rect) => setOverlayHotzone(rect));
  ipcMain.on("overlay:action", (_e, action) => void onOverlayAction(action, "click"));
}

let overlayActing = false; // one paste/copy at a time (double clicks, key repeat)
async function onOverlayAction(action, via = "click") {
  {
    mlog("info", `Thanh nổi: người dùng chọn "${action}"`, { via, hasPending: !!pendingText });
    if (action === "place-done" || action === "place-cancel") return finishOverlayPlacing(action === "place-done");
    if (typeof action === "string" && action.startsWith("mode:")) {
      setOutputMode(action.slice(5), menuOpen ? "menu" : "overlay");
      if (menuOpen) {
        overlaySend({ kind: "menu", message: "✓ " + outputModeLabel(outputMode()) });
        closeOutputMenu(900);
      }
      return;
    }
    if (action === "menu-close") return closeOutputMenu(0);
    if (action === "pf-retry" || action === "pf-raw" || action === "pf-dismiss") return settlePolishAsk(action.slice(3), "click");
    const text = pendingText;
    const html = pendingHtml;
    if (!text) return hideOverlay(0);
    if (overlayActing) return;
    overlayActing = true;
    pendingText = null;
    pendingHtml = null;
    unbindChoiceKeys(); // the key that answered must not repeat
    try {
      if (action === "paste" && uio) {
        // The overlay never takes focus, so the foreground app is still the user's.
        overlaySend({ kind: "copied", message: "Đang dán…" });
        if (await paste(text, html)) {
          overlaySend({ kind: "copied", message: "✓ Đã dán" });
          hideOverlay(700);
        } else {
          offer(text, "Vẫn chưa dán được (clipboard đang bị app khác giữ) — thử lại hoặc Sao chép:", html);
        }
      } else if (action === "copy") {
        const w = await writeClipVerified(text, html);
        if (w.ok) {
          overlaySend({ kind: "copied" });
          hideOverlay(1200);
        } else offer(text, `Không ghi được vào clipboard${w.owner ? ` (${w.owner} đang giữ)` : ""} — thử lại:`, html);
      } else {
        hideOverlay(0);
      }
    } finally {
      overlayActing = false;
    }
  }
}

// ---------- smoke test (bounded, for CI / verification) ----------
function setupSmoke() {
  const out = process.env.FLOWTYPE_SMOKE_OUT;
  const finish = (res, code) => {
    const line = "SMOKE_RESULT " + JSON.stringify(res);
    console.log(line);
    if (out) fs.writeFileSync(out, line);
    quitting = true;
    app.exit(code);
  };
  const timer = setTimeout(() => finish({ ok: false, error: "timeout", log: logRing.map((l) => l.line) }, 1), 60000);
  // Optional speech fixture for the end-to-end test (16-bit PCM mono WAV).
  ipcMain.handle("smoke:audio", () => {
    const file = process.env.FLOWTYPE_SMOKE_WAV;
    if (!file) return null;
    const buf = fs.readFileSync(file);
    let off = 12;
    let rate = 16000;
    let data = null;
    while (off + 8 <= buf.length) {
      const id = buf.toString("ascii", off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (id === "fmt ") rate = buf.readUInt32LE(off + 12);
      if (id === "data") data = buf.subarray(off + 8, off + 8 + size);
      off += 8 + size + (size % 2);
    }
    if (!data) return null;
    const copy = new Uint8Array(data.length);
    copy.set(data);
    return { rate, pcm: copy.buffer };
  });
  ipcMain.on("smoke:result", async (_e, r) => {
    clearTimeout(timer);
    let snap = null;
    try {
      snap = win32 ? win32.snapshot() : null;
    } catch (err) {
      snap = String(err);
    }
    // Read-only check of the async clipboard API used by the paste transaction.
    let clip;
    try {
      const s = await snapshotClipboard();
      clip = s ? { ok: true, types: s.types, bytes: s.bytes, rebuiltItems: s.items.length } : { ok: false };
    } catch (err) {
      clip = { ok: false, error: err.message };
    }
    r.clipboardSnapshot = clip;
    if (!clip.ok) r.ok = false;
    // Overlay tests (FLOWTYPE_SMOKE_MOUSE=1 → real mouse via smoke.mjs; screenshots
    // with FLOWTYPE_SMOKE_SHOTS): drag-to-place, chips while listening, quick menu.
    if (process.env.FLOWTYPE_SMOKE_MOUSE && out) {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const mouse = async (cmd) => {
        fs.rmSync(`${out}.mouse.done`, { force: true });
        fs.writeFileSync(`${out}.mouse`, JSON.stringify(cmd));
        for (let i = 0; i < 120 && !fs.existsSync(`${out}.mouse.done`); i++) await wait(100);
        fs.rmSync(`${out}.mouse.done`, { force: true });
        await wait(400);
      };
      /** physical-px centre of an element inside the overlay */
      const at = async (sel) => {
        const rc = await overlay.webContents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        if (!rc) throw new Error(`no ${sel} on the overlay`);
        const bb = overlay.getBounds();
        const sc = screen.getDisplayMatching(bb).scaleFactor;
        return { x: Math.round((bb.x + rc.x) * sc), y: Math.round((bb.y + rc.y) * sc), sc };
      };
      const saved = { polish: cfg.polish, polishLang: cfg.polishLang, quickLangs: [...cfg.quickLangs], overlayPos: cfg.overlayPos, overlayX: cfg.overlayX, overlayY: cfg.overlayY };
      const t = (r.overlayTest = {});
      try {
        // 1) drag-to-place
        startOverlayPlacing();
        await wait(900);
        const before = overlay.getBounds();
        const p = await at(".state");
        await mouse({ op: "drag", x: p.x, y: p.y, dx: -160, dy: -120 });
        const after = overlay.getBounds();
        t.drag = { before, after, moved: after.x !== before.x || after.y !== before.y, sameSize: after.width === before.width && after.height === before.height };
        const xong = await at('[data-a="place-done"]');
        await mouse({ op: "click", x: xong.x, y: xong.y });
        t.xongWorked = !placing;
        finishOverlayPlacing(false);
        await wait(300);
        const shots = process.env.FLOWTYPE_SMOKE_SHOTS;
        const shot = async (name) => shots && fs.writeFileSync(path.join(shots, name), (await overlay.webContents.capturePage()).toPNG());
        if (shots) fs.mkdirSync(shots, { recursive: true });
        // 3) quick menu (hotkey) → click "Gốc"
        setConfig({ polish: true, polishLang: "keep", quickLangs: ["en", "zh-Hans"] });
        toggleOutputMenu();
        await wait(500);
        await shot("overlay-menu.png");
        const raw = await at('[data-mode="raw"]');
        await mouse({ op: "click", x: raw.x, y: raw.y });
        t.menuClick = { polish: cfg.polish, ok: cfg.polish === false };
        await shot("overlay-menu-picked.png");
        await wait(1200);
        t.menuClosed = !overlayOn;
        await wait(300);
        // 2) chips while "listening" (pill is click-through; only the chips take the mouse)
        setConfig({ polish: false, quickLangs: ["en", "zh-Hans"] });
        overlayAppear(overlayLayout().bounds);
        overlaySend({ kind: "listening", text: "Kiểm tra nút chọn chế độ đầu ra", micLive: true });
        await wait(500);
        await shot("overlay-listening.png");
        const chip = await at('[data-mode="en"]');
        await mouse({ op: "click", x: chip.x, y: chip.y });
        t.chipClick = { polish: cfg.polish, polishLang: cfg.polishLang, ok: cfg.polish === true && cfg.polishLang === "en" };
        await shot("overlay-listening-en.png");
        hideOverlay(0);
        await wait(300);
        // 4) AI edit failed → Thử lại / Dùng bản gốc / ✕ (real clicks)
        const pf = {};
        for (const [btn, want] of [["pf-retry", "retry"], ["pf-raw", "raw"], ["pf-dismiss", "dismiss"]]) {
          const answer = askPolishFailure("Máy chủ AI của Google đang lỗi/quá tải (HTTP 500, đã thử 6 lần)", "ừ thì hôm nay mình muốn báo cáo nhanh tiến độ dự án");
          await wait(500);
          if (btn === "pf-retry") await shot("overlay-polishfail.png");
          const at1 = await at(`[data-a="${btn}"]`);
          await mouse({ op: "click", x: at1.x, y: at1.y });
          pf[btn] = await Promise.race([answer, wait(2000).then(() => "no answer")]);
          if (pf[btn] !== want) settlePolishAsk("dismiss");
          hideOverlay(0);
          await wait(300);
        }
        t.polishFail = { ...pf, ok: pf["pf-retry"] === "retry" && pf["pf-raw"] === "raw" && pf["pf-dismiss"] === "dismiss" };

        // 5) "Dán vào ô hiện tại" prompt: key 1 / real click must paste into the
        //    focused field of ANOTHER window, the digit must not be typed, focus stays.
        const pad = new BrowserWindow({ width: 520, height: 220, x: 60, y: 60, show: false, title: "FlowType smoke target", webPreferences: { sandbox: true } });
        await pad.loadURL("data:text/html;charset=utf-8," + encodeURIComponent('<textarea id="t" style="width:95%;height:150px"></textarea>'));
        pad.show();
        pad.focus();
        await pad.webContents.executeJavaScript("document.getElementById('t').focus()");
        await wait(600);
        const val = () => pad.webContents.executeJavaScript("document.getElementById('t').value");
        const focused = () => pad.webContents.executeJavaScript("document.hasFocus() && document.activeElement.id === 't'");
        const VK = { 1: 0x31, 2: 0x32 };
        const tp = (t.pastePrompt = {});
        // a) key 1 → paste
        offer("Xin chào từ phím số 1", "Bạn đã đổi cửa sổ — chọn cách xử lý:");
        await wait(500);
        await shot("overlay-action.png");
        await mouse({ op: "key", vk: VK[1] });
        await wait(1200);
        tp.key1 = { value: await val(), focused: await focused() };
        tp.key1.ok = tp.key1.value === "Xin chào từ phím số 1" && tp.key1.focused;
        // b) real click on "Dán vào ô hiện tại"
        await pad.webContents.executeJavaScript("document.getElementById('t').value = ''");
        offer("Dán bằng chuột", "Bạn đã đổi cửa sổ — chọn cách xử lý:");
        await wait(500);
        const pb = await at('[data-a="paste"]');
        await mouse({ op: "click", x: pb.x, y: pb.y });
        await wait(1200);
        tp.click = { value: await val(), focused: await focused() };
        tp.click.ok = tp.click.value === "Dán bằng chuột" && tp.click.focused;
        // c) key 2 → copy (nothing typed into the field)
        await pad.webContents.executeJavaScript("document.getElementById('t').value = ''");
        offer("Sao chép bằng phím 2", "Bạn đã đổi cửa sổ — chọn cách xử lý:");
        await wait(500);
        await mouse({ op: "key", vk: VK[2] });
        await wait(800);
        tp.key2 = { clipboard: await clipboard.readText(), value: await val() };
        tp.key2.ok = tp.key2.clipboard === "Sao chép bằng phím 2" && tp.key2.value === "";
        // d) after the prompt is gone, digits type normally again
        await wait(1500);
        await mouse({ op: "key", vk: VK[1] });
        await wait(400);
        tp.digitsFree = (await val()) === "1";
        tp.ok = tp.key1.ok && tp.click.ok && tp.key2.ok && tp.digitsFree;
        pad.destroy();
        t.ok = t.drag.moved && t.drag.sameSize && t.xongWorked && t.chipClick.ok && t.menuClick.ok && t.menuClosed && t.polishFail.ok && t.pastePrompt.ok;
      } catch (err) {
        t.error = err.message;
        t.ok = false;
      }
      setConfig(saved);
      hideOverlay(0);
      if (!t.ok) r.ok = false;
    }
    // Optional UI screenshots of every page (dev aid): FLOWTYPE_SMOKE_SHOTS=<dir>.
    const shots = process.env.FLOWTYPE_SMOKE_SHOTS;
    if (shots && mainWin) {
      try {
        fs.mkdirSync(shots, { recursive: true });
        mainWin.setPosition(-3000, 0); // off-screen: never flashes on the user's desktop
        mainWin.showInactive();
        for (const [w, h] of [[960, 720], [560, 720]]) {
          mainWin.setSize(w, h);
          for (const page of ["home", "hotkey", "polish", "audio", "media", "insights", "settings"]) {
            await mainWin.webContents.executeJavaScript(`document.querySelector('[data-nav="${page}"]').click()`);
            await new Promise((res) => setTimeout(res, 250));
            const img = await mainWin.webContents.capturePage();
            fs.writeFileSync(path.join(shots, `${page}-${w}.png`), img.toPNG());
          }
        }
        // open dropdowns (the library's popup, not a native one) + the translation tab
        mainWin.setSize(960, 720);
        const shotJs = async (name, js, wait = 450) => {
          await mainWin.webContents.executeJavaScript(`{ ${js} }`);
          await new Promise((res) => setTimeout(res, wait));
          fs.writeFileSync(path.join(shots, `${name}.png`), (await mainWin.webContents.capturePage()).toPNG());
        };
        await shotJs("dropdown-lang", `document.querySelector('[data-nav="polish"]').click(); const s = document.querySelector('#polish-lang'); s.scrollIntoView({block:'center'}); s.show();`);
        await shotJs("dropdown-model", `document.querySelector('#polish-lang').hide(); const m = document.querySelector('#polish-model'); m.scrollIntoView({block:'center'}); m.show();`);
        await shotJs(
          "media-srt",
          `document.querySelector('#polish-model').hide(); document.querySelector('[data-nav="media"]').click(); document.querySelector('#mf-tabs').show('srt'); const t = document.querySelector('#sub-translate'); t.checked = true; t.dispatchEvent(new CustomEvent('sl-change', {bubbles:true}));`,
        );
        await shotJs("dropdown-translate", `const s = document.querySelector('[data-cfg="translateLang"]'); s.scrollIntoView({block:'center'}); s.show();`);
        await shotJs("hotkey-menu", `document.querySelector('[data-cfg="translateLang"]').hide(); document.querySelector('[data-nav="hotkey"]').click(); document.querySelector('#menu-hk').scrollIntoView({block:'center'});`);
        await shotJs("polish-quick", `document.querySelector('[data-nav="polish"]').click(); const q = document.querySelector('#quick-langs'); q.scrollIntoView({block:'center'}); q.show();`);
        mainWin.hide();
      } catch (err) {
        r.shotsError = err.message;
      }
    }
    finish(
      {
        ...r,
        main: { hook: !!uio, win32: snap, hotkeyStatus, overlayLoaded: overlayReady, hasKey: !!readKey() },
        log: logRing.map((l) => l.line),
      },
      r.ok ? 0 : 1,
    );
  });
}

// ---------- lifecycle ----------
if (!SMOKE && !app.requestSingleInstanceLock()) {
  // Another FlowType holds the lock; it is brought to the front instead. When
  // developing (npm start) that is often an OLD build left running (e.g.
  // release\FlowType-0.2.x-portable.exe) — say so instead of silently showing it.
  if (!app.isPackaged) {
    app.whenReady().then(() => {
      dialog.showMessageBoxSync({
        type: "warning",
        title: "FlowType đang chạy",
        message: "Đã có một FlowType khác đang chạy — bản bạn vừa build CHƯA được mở.",
        detail:
          "Cửa sổ bạn thấy là của bản đang chạy (có thể là bản cũ, ví dụ release\\FlowType-0.2.1-portable.exe).\n\nĐể chạy bản mới: chuột phải biểu tượng FlowType ở khay → Thoát FlowType, rồi chạy lại npm start.",
      });
      app.quit();
    });
  } else app.quit();
} else {
  app.on("second-instance", showMain);

  app.whenReady().then(async () => {
    BOOT.ready = bootMs();
    loadConfig();
    pruneLogs();
    await loadKey();
    const envFile = await importEnv();
    saveConfig();
    metrics.prune(metricsDir());
    if (!SMOKE) metric({ kind: "app-start", version: app.getVersion() });
    mlog("info", `${APP_TITLE} khởi động`, {
      version: app.getVersion(),
      electron: process.versions.electron,
      packaged: app.isPackaged,
      smoke: SMOKE,
      hook: !!uio,
      win32: !!win32,
      hasKey: !!readKey(),
      keyFrom: envFile ? `.env (${envFile})` : "két DPAPI",
      model: cfg.model,
      logDir: logDir(),
    });

    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) => {
      if (permission === "media") {
        const types = (details && details.mediaTypes) || [];
        return cb(types.every((t) => t === "audio"));
      }
      cb(false);
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media");

    registerIpc();
    if (SMOKE) setupSmoke();
    createMainWindow();
    createOverlay();
    createTray();
    startHook();
    applyHotkeys();
    applyMenuHotkey();
    BOOT.windows = bootMs();
  });

  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    try {
      if (uio) uio.stop();
    } catch {
      /* ignore */
    }
  });
  // Stay alive in the tray when windows are closed/hidden.
  app.on("window-all-closed", () => {});
}
