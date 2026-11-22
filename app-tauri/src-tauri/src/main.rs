// FlowType — Tauri shell (replaces app/electron/main.cjs).
//
// The renderer (shared with the Electron build) talks to us through ONE command
// `ipc(channel, args)` with the same channel names as the Electron preload, and
// receives events through ONE window event "ft" { channel, data }.
//
// Status (proof of concept): config, key vault (DPAPI), logs, global hotkey
// (toggle + hold via key-release), Esc cancel, overlay, paste into the focused
// app (clipboard + SendInput Ctrl+V), AI-edit failure prompt, tray.
// Not yet ported: custom hotkey recording, right-Ctrl style single-key hotkeys,
// overlay drag/positions, metrics journal, FFmpeg / media page.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Map, Value};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const APP_NAME: &str = "FlowType";
const APP_AUTHOR: &str = "bsquochoainew";
const DEFAULTS: &str = include_str!("../defaults.json");
const OVERLAY_W: f64 = 520.0;
const OVERLAY_H: f64 = 134.0;

static BOOT: OnceLock<Instant> = OnceLock::new();
fn boot_ms() -> u128 {
    BOOT.get().map(|t| t.elapsed().as_millis()).unwrap_or(0)
}

// ------------------------------------------------------------------ state
struct Core {
    dir: PathBuf,
    cfg: Value,
    keys: Vec<Value>, // [{ id, key, label, enabled }]
    engine: String,   // IDLE | RECORDING | FINALIZING
    polishing: bool,
    log_ring: Vec<Value>,
    last_dict: i64,
    target: isize, // foreground window when the hotkey was pressed
    hotkey: String,
    hotkey_status: Value,
    ask: Option<mpsc::Sender<String>>, // pending AI-edit failure prompt
    pending: Option<(String, Option<String>)>, // text offered on the overlay
    esc_on: bool,
}

type S = Mutex<Core>;

fn core(app: &AppHandle) -> std::sync::MutexGuard<'_, Core> {
    app.state::<S>().inner().lock().unwrap_or_else(|e| e.into_inner())
}

// ------------------------------------------------------------------ logging
fn write_log(app: &AppHandle, level: &str, src: &str, msg: &str, data: Option<&Value>, id: i64, ms: i64) {
    let now = chrono::Local::now();
    let d = match data {
        Some(v) if !v.is_null() => format!(" {}", v),
        _ => String::new(),
    };
    let idp = if id > 0 { format!("#{id}") } else { "#-".into() };
    let msp = if src != "main" && ms > 0 { format!("+{ms:>5}ms") } else { String::new() };
    let line = format!(
        "{} {:<3} {:>8} [{}] {:<5} {}{}",
        now.format("%H:%M:%S%.3f"),
        idp,
        msp,
        src,
        level.to_uppercase(),
        msg,
        d
    );
    let dir = {
        let mut c = core(app);
        if src != "main" && id > 0 {
            c.last_dict = id;
        }
        c.log_ring.push(json!({ "level": level, "line": line }));
        if c.log_ring.len() > 600 {
            c.log_ring.remove(0);
        }
        c.dir.join("logs")
    };
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(format!("flowtype-{}.log", now.format("%Y-%m-%d"))))
    {
        let _ = writeln!(f, "{line}");
    }
    to(app, "main", "log:line", json!({ "level": level, "line": line }));
}

fn mlog(app: &AppHandle, level: &str, msg: &str, data: Value) {
    let id = core(app).last_dict;
    write_log(app, level, "main", msg, Some(&data), id, 0);
}

/// Send `{channel, data}` to one window.
fn to(app: &AppHandle, label: &str, channel: &str, data: Value) {
    let _ = app.emit_to(label, "ft", json!({ "channel": channel, "data": data }));
}

// ------------------------------------------------------------------ config
fn defaults() -> Value {
    serde_json::from_str(DEFAULTS).expect("defaults.json")
}

fn load_config(dir: &PathBuf) -> Value {
    let mut cfg = defaults();
    if let Ok(text) = fs::read_to_string(dir.join("config.json")) {
        if let Ok(Value::Object(saved)) = serde_json::from_str::<Value>(&text) {
            merge(&mut cfg, &saved);
        }
    }
    cfg
}

/// Copy keys that exist in the defaults with the same JSON type.
fn merge(cfg: &mut Value, patch: &Map<String, Value>) {
    let d = defaults();
    let obj = cfg.as_object_mut().unwrap();
    for (k, v) in patch {
        if let Some(def) = d.get(k) {
            let same = std::mem::discriminant(def) == std::mem::discriminant(v)
                || (def.is_number() && v.is_number());
            if same {
                obj.insert(k.clone(), v.clone());
            }
        }
    }
    // polishModel mirrors the first model of the chain
    let chain: Vec<String> = obj
        .get("polishChain")
        .and_then(|c| c.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();
    let chain = if chain.is_empty() {
        d["polishChain"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect()
    } else {
        let mut seen = Vec::new();
        for m in chain {
            if !seen.contains(&m) {
                seen.push(m);
            }
        }
        seen.truncate(8);
        seen
    };
    obj.insert("polishModel".into(), json!(chain[0]));
    obj.insert("polishChain".into(), json!(chain));
    let par = obj.get("polishParallel").and_then(|v| v.as_f64()).unwrap_or(2.0).round().clamp(1.0, 3.0);
    obj.insert("polishParallel".into(), json!(par as i64));
}

fn save_config(c: &Core) {
    let _ = fs::create_dir_all(&c.dir);
    let _ = fs::write(c.dir.join("config.json"), serde_json::to_string_pretty(&c.cfg).unwrap());
}

fn hotkey_label(spec: &str) -> String {
    spec.split('+').map(|s| s.trim()).collect::<Vec<_>>().join(" + ")
}

fn public_config(c: &Core) -> Value {
    let enabled: Vec<&Value> = c.keys.iter().filter(|k| k["enabled"].as_bool().unwrap_or(true)).collect();
    let key_hint = match enabled.len() {
        0 => String::new(),
        1 => {
            let k = enabled[0]["key"].as_str().unwrap_or("");
            format!("…{}", &k[k.len().saturating_sub(4)..])
        }
        n => format!("{n} key đang bật"),
    };
    let label = hotkey_label(&c.hotkey);
    json!({
        "config": c.cfg,
        "hasKey": !enabled.is_empty(),
        "keyHint": key_hint,
        "hotkeyLabel": label,
        "hotkeyLabels": [label],
        "hotkeyOptions": [{ "spec": c.hotkey, "label": label, "note": "", "custom": false, "enabled": true, "via": "shortcut" }],
        "hotkeyStatus": c.hotkey_status,
        "menuHotkeyError": "Bản Tauri thử nghiệm: chưa có menu chọn nhanh bằng phím",
        "configRecovered": 0,
        "appName": APP_NAME,
        "appAuthor": APP_AUTHOR,
        "version": env!("CARGO_PKG_VERSION"),
        "packaged": !cfg!(debug_assertions),
        "native": { "hook": true, "win32": true },
        "logDir": c.dir.join("logs"),
        "metricsDir": c.dir.join("metrics"),
    })
}

// ------------------------------------------------------------------ key vault (DPAPI)
#[cfg(windows)]
mod dpapi {
    use windows_sys::Win32::Foundation::{LocalFree, HLOCAL};
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};

    fn run(data: &[u8], protect: bool) -> Option<Vec<u8>> {
        unsafe {
            let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
            let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
            let ok = if protect {
                CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out)
            } else {
                CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out)
            };
            if ok == 0 {
                return None;
            }
            let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            LocalFree(out.pbData as HLOCAL);
            Some(v)
        }
    }
    pub fn protect(d: &[u8]) -> Option<Vec<u8>> {
        run(d, true)
    }
    pub fn unprotect(d: &[u8]) -> Option<Vec<u8>> {
        run(d, false)
    }
}

fn key_id(k: &str) -> String {
    use sha2::{Digest, Sha256};
    let h = Sha256::digest(k.as_bytes());
    h.iter().take(6).map(|b| format!("{b:02x}")).collect()
}

fn normalize_keys(list: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for e in list.as_array().cloned().unwrap_or_default() {
        let key = e["key"].as_str().unwrap_or("").trim().to_string();
        let ok = key.len() >= 20 && key.len() <= 200 && key.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c));
        if !ok || out.iter().any(|o| o["key"] == key) {
            continue;
        }
        out.push(json!({
            "id": key_id(&key),
            "key": key,
            "label": e["label"].as_str().unwrap_or("").trim().chars().take(60).collect::<String>(),
            "enabled": e["enabled"].as_bool().unwrap_or(true),
        }));
    }
    out
}

fn load_keys(dir: &PathBuf) -> Vec<Value> {
    let Ok(buf) = fs::read(dir.join("keys.dat")) else { return vec![] };
    let Some(plain) = dpapi::unprotect(&buf) else { return vec![] };
    serde_json::from_slice::<Value>(&plain).map(|v| normalize_keys(&v)).unwrap_or_default()
}

fn save_keys(c: &Core) {
    let _ = fs::create_dir_all(&c.dir);
    let path = c.dir.join("keys.dat");
    if c.keys.is_empty() {
        let _ = fs::remove_file(path);
        return;
    }
    let list: Vec<Value> = c.keys.iter().map(|k| json!({ "key": k["key"], "label": k["label"], "enabled": k["enabled"] })).collect();
    if let Some(enc) = dpapi::protect(serde_json::to_string(&list).unwrap().as_bytes()) {
        let _ = fs::write(path, enc);
    }
}

/// First run: take VITE_GEMINI_API_KEY from a .env next to the exe / in the dev folders.
fn import_env(c: &mut Core) -> Option<String> {
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let mut cands: Vec<PathBuf> = vec![];
    if let Some(d) = exe_dir {
        cands.push(d.join(".env"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        cands.push(cwd.join(".env"));
        cands.push(cwd.join("..").join("app").join(".env"));
        cands.push(cwd.join("..").join("..").join("app").join(".env"));
    }
    for f in cands {
        let Ok(text) = fs::read_to_string(&f) else { continue };
        for line in text.lines() {
            let line = line.trim();
            if let Some(v) = line.strip_prefix("VITE_GEMINI_API_KEY=").or_else(|| line.strip_prefix("GEMINI_API_KEY=")) {
                let key = v.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
                if key.is_empty() {
                    continue;
                }
                if !c.keys.iter().any(|k| k["key"] == key) {
                    let mut all: Vec<Value> = c.keys.clone();
                    all.push(json!({ "key": key, "label": "Từ .env", "enabled": true }));
                    c.keys = normalize_keys(&json!(all));
                    save_keys(c);
                }
                return Some(f.display().to_string());
            }
        }
    }
    None
}

// ------------------------------------------------------------------ Win32: focus + paste
#[cfg(windows)]
mod win {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow, SetWindowLongPtrW, GetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW};

    pub fn foreground() -> isize {
        unsafe { GetForegroundWindow() as isize }
    }
    pub fn pid_of(h: isize) -> u32 {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(h as _, &mut pid) };
        pid
    }
    pub fn focus(h: isize) -> bool {
        unsafe { SetForegroundWindow(h as _) != 0 }
    }
    fn key(vk: u16, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 } },
        }
    }
    /// Release stray modifiers (the hotkey may still be held), then Ctrl+V.
    pub fn ctrl_v() -> u32 {
        let v = b'V' as u16;
        let seq = [
            key(VK_SHIFT, true), key(VK_MENU, true), key(VK_LWIN, true),
            key(VK_CONTROL, false), key(v, false), key(v, true), key(VK_CONTROL, true),
        ];
        unsafe { SendInput(seq.len() as u32, seq.as_ptr(), std::mem::size_of::<INPUT>() as i32) }
    }
    /// Overlay must never take focus from the app the user is typing in.
    pub fn no_activate(h: isize) {
        unsafe {
            let ex = GetWindowLongPtrW(h as _, GWL_EXSTYLE);
            SetWindowLongPtrW(h as _, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize);
        }
    }
}

fn write_clip(text: &str, html: Option<&str>) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    match html {
        Some(h) if !h.is_empty() => cb.set_html(h, Some(text)).map_err(|e| e.to_string()),
        _ => cb.set_text(text).map_err(|e| e.to_string()),
    }
}

/// Clipboard → target window → Ctrl+V → restore the previous text after a moment.
fn paste(app: &AppHandle, text: &str, html: Option<&str>) -> &'static str {
    let target = core(app).target;
    let old = arboard::Clipboard::new().ok().and_then(|mut c| c.get_text().ok());
    let mut ok = false;
    for _ in 0..3 {
        if write_clip(text, html).is_ok() {
            std::thread::sleep(Duration::from_millis(40));
            if arboard::Clipboard::new().ok().and_then(|mut c| c.get_text().ok()).as_deref() == Some(text) {
                ok = true;
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    if !ok {
        mlog(app, "warn", "Dán: không ghi được clipboard (app khác đang giữ)", json!({}));
        return "copied";
    }
    if target != 0 && win::foreground() != target {
        win::focus(target);
        std::thread::sleep(Duration::from_millis(60));
    }
    let sent = win::ctrl_v();
    mlog(app, "info", "Dán: đã gửi Ctrl+V", json!({ "chars": text.chars().count(), "html": html.map(|h| h.len()).unwrap_or(0), "sent": sent }));
    if core(app).cfg["restoreClipboard"].as_bool().unwrap_or(true) {
        if let Some(prev) = old {
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(800));
                if let Ok(mut c) = arboard::Clipboard::new() {
                    let _ = c.set_text(prev);
                }
            });
        }
    }
    "pasted"
}

// ------------------------------------------------------------------ overlay
fn overlay(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("overlay")
}

fn overlay_layout(app: &AppHandle) -> Value {
    let c = core(app);
    let pos = c.cfg["overlayPos"].as_str().unwrap_or("bottom-center").to_string();
    let v = if pos.starts_with("top") { "top" } else { "bottom" };
    let h = if pos.ends_with("left") { "left" } else if pos.ends_with("right") { "right" } else { "center" };
    json!({ "v": v, "h": h, "compact": c.cfg["overlayStyle"] == "compact" })
}

fn place_overlay(app: &AppHandle) {
    let Some(w) = overlay(app) else { return };
    let Ok(Some(mon)) = w.primary_monitor() else { return };
    let scale = mon.scale_factor();
    let size = mon.size().to_logical::<f64>(scale);
    let origin = mon.position().to_logical::<f64>(scale);
    let (pos, margin) = {
        let c = core(app);
        (c.cfg["overlayPos"].as_str().unwrap_or("bottom-center").to_string(), c.cfg["overlayMargin"].as_f64().unwrap_or(24.0))
    };
    let taskbar = 48.0;
    let x = if pos.ends_with("left") {
        origin.x + margin
    } else if pos.ends_with("right") {
        origin.x + size.width - OVERLAY_W - margin
    } else {
        origin.x + (size.width - OVERLAY_W) / 2.0
    };
    let y = if pos.starts_with("top") { origin.y + margin } else { origin.y + size.height - OVERLAY_H - margin - taskbar };
    let _ = w.set_position(tauri::LogicalPosition::new(x, y));
}

fn overlay_send(app: &AppHandle, mut state: Value) {
    let kind = state["kind"].as_str().unwrap_or("").to_string();
    if let Some(o) = state.as_object_mut() {
        o.insert("layout".into(), overlay_layout(app));
        let (polish, lang) = {
            let c = core(app);
            (c.cfg["polish"].as_bool().unwrap_or(false), c.cfg["polishLang"].as_str().unwrap_or("keep").to_string())
        };
        let mut modes = vec!["raw".to_string(), "keep".to_string()];
        if let Some(q) = core(app).cfg["quickLangs"].as_array() {
            modes.extend(q.iter().filter_map(|x| x.as_str().map(String::from)));
        }
        o.insert("out".into(), json!({ "mode": if polish { lang } else { "raw".into() }, "modes": modes }));
    }
    let Some(w) = overlay(app) else { return };
    // clickable only when the pill asks something
    let clickable = matches!(kind.as_str(), "action" | "polishfail" | "menu");
    let _ = w.set_ignore_cursor_events(!clickable);
    if kind != "hidden" && !w.is_visible().unwrap_or(false) {
        place_overlay(app);
        let _ = w.show();
    }
    to(app, "overlay", "overlay:state", state);
}

fn hide_overlay(app: &AppHandle, after_ms: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(after_ms));
        let busy = {
            let c = core(&app);
            c.engine != "IDLE" || c.polishing || c.ask.is_some() || c.pending.is_some()
        };
        if busy {
            return;
        }
        to(&app, "overlay", "overlay:state", json!({ "kind": "hidden" }));
        if let Some(w) = overlay(&app) {
            let _ = w.hide();
        }
    });
}

// ------------------------------------------------------------------ hotkeys
fn shortcut_from(spec: &str) -> Option<Shortcut> {
    // Electron-style "Ctrl+Space" → plugin format "Control+Space"
    let s = spec
        .split('+')
        .map(|p| match p.trim() {
            "Ctrl" => "Control".to_string(),
            "Win" | "Meta" | "Super" => "Super".to_string(),
            other => other.to_string(),
        })
        .collect::<Vec<_>>()
        .join("+");
    s.parse::<Shortcut>().ok()
}

fn apply_hotkeys(app: &AppHandle) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let spec = {
        let c = core(app);
        c.cfg["hotkeys"].as_array().and_then(|a| a.first()).and_then(|v| v.as_str()).unwrap_or("Ctrl+Space").to_string()
    };
    let status = match shortcut_from(&spec) {
        Some(sc) => match gs.register(sc) {
            Ok(_) => json!({ "ok": true, "message": format!("Sẵn sàng: {}", hotkey_label(&spec)) }),
            Err(e) => json!({ "ok": false, "message": format!("{} đang bị ứng dụng khác giữ ({e})", hotkey_label(&spec)) }),
        },
        None => json!({ "ok": false, "message": format!("Bản Tauri thử nghiệm chưa hỗ trợ phím {}", hotkey_label(&spec)) }),
    };
    mlog(app, if status["ok"].as_bool().unwrap_or(false) { "info" } else { "warn" }, "Đăng ký phím tắt", json!({ "hotkey": spec, "status": status }));
    let mut c = core(app);
    c.hotkey = spec;
    c.hotkey_status = status.clone();
    c.esc_on = false;
    drop(c);
    to(app, "main", "hotkey:status", status);
}

fn set_esc(app: &AppHandle, on: bool) {
    let mut c = core(app);
    if c.esc_on == on {
        return;
    }
    c.esc_on = on;
    drop(c);
    let esc: Shortcut = "Escape".parse().unwrap();
    let gs = app.global_shortcut();
    let _ = if on { gs.register(esc) } else { gs.unregister(esc) };
}

fn on_shortcut(app: &AppHandle, sc: &Shortcut, state: ShortcutState) {
    let is_esc = sc.to_string().to_lowercase().contains("escape");
    let (engine, mode, polishing, asking) = {
        let c = core(app);
        (c.engine.clone(), c.cfg["mode"].as_str().unwrap_or("hold").to_string(), c.polishing, c.ask.is_some())
    };
    if is_esc {
        if state != ShortcutState::Pressed {
            return;
        }
        if asking {
            settle_ask(app, "raw");
        } else if polishing {
            to(app, "main", "polish:skip", Value::Null);
        } else if engine != "IDLE" {
            to(app, "main", "engine:cancel", Value::Null);
        } else if core(app).pending.take().is_some() {
            hide_overlay(app, 0);
        }
        return;
    }
    let now = chrono::Utc::now().timestamp_millis();
    match state {
        ShortcutState::Pressed => {
            if polishing {
                return;
            }
            if engine == "IDLE" {
                let fg = win::foreground();
                let own = win::pid_of(fg) == std::process::id();
                {
                    let mut c = core(app);
                    c.target = if own { 0 } else { fg };
                    c.pending = None;
                }
                if asking {
                    settle_ask(app, "dismiss");
                }
                mlog(app, "info", "Phím tắt: bấm", json!({ "mode": mode, "engineState": engine, "target": fg, "isSelf": own }));
                set_esc(app, true);
                to(app, "main", "engine:start", json!({ "origin": "hotkey", "pressedAt": now }));
            } else if mode == "toggle" && engine == "RECORDING" {
                to(app, "main", "engine:stop", Value::Null);
            }
        }
        ShortcutState::Released => {
            if mode == "hold" && engine == "RECORDING" {
                to(app, "main", "engine:stop", Value::Null);
            }
        }
    }
}

// ------------------------------------------------------------------ AI-edit failure prompt
fn settle_ask(app: &AppHandle, choice: &str) {
    let tx = core(app).ask.take();
    if let Some(tx) = tx {
        mlog(app, "info", "Biên tập AI lỗi → người dùng chọn", json!({ "choice": choice }));
        let _ = tx.send(choice.to_string());
    }
}

// ------------------------------------------------------------------ the one command
fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or(Value::Null)
}

#[tauri::command]
async fn ipc(app: AppHandle, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let a0 = arg(&args, 0);
    match channel.as_str() {
        "config:get" => Ok(public_config(&core(&app))),
        "config:set" => {
            let before_hk = core(&app).cfg["hotkeys"].clone();
            let pub_ = {
                let mut c = core(&app);
                if let Some(p) = a0.as_object() {
                    merge(&mut c.cfg, p);
                }
                save_config(&c);
                public_config(&c)
            };
            if core(&app).cfg["hotkeys"] != before_hk {
                apply_hotkeys(&app);
            }
            to(&app, "main", "config:changed", pub_.clone());
            Ok(pub_)
        }
        "key:get" => Ok(json!(core(&app).keys.iter().find(|k| k["enabled"].as_bool().unwrap_or(true)).map(|k| k["key"].clone()).unwrap_or(json!("")))),
        "key:set" => {
            let mut c = core(&app);
            let k = a0.as_str().unwrap_or("").trim().to_string();
            if !k.is_empty() {
                let mut all = vec![json!({ "key": k, "label": "Key chính", "enabled": true })];
                all.extend(c.keys.iter().filter(|e| e["key"] != k).cloned());
                c.keys = normalize_keys(&json!(all));
                save_keys(&c);
            }
            Ok(public_config(&c))
        }
        "keys:list" => Ok(json!(core(&app).keys)),
        "keys:set" => {
            let pub_ = {
                let mut c = core(&app);
                c.keys = normalize_keys(&a0);
                save_keys(&c);
                public_config(&c)
            };
            to(&app, "main", "config:changed", pub_);
            Ok(json!(core(&app).keys))
        }
        "keystate:get" => {
            let dir = core(&app).dir.clone();
            Ok(fs::read_to_string(dir.join("keystate.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({})))
        }
        "keystate:set" => {
            let dir = core(&app).dir.clone();
            let _ = fs::write(dir.join("keystate.json"), a0.to_string());
            Ok(json!(true))
        }
        "hotkey:status" | "hotkey:capture" => Ok(core(&app).hotkey_status.clone()),
        "hotkey:set" | "hotkey:enable" | "hotkey:remove" => {
            Ok(json!({ "ok": false, "error": "Bản Tauri thử nghiệm: chưa đổi được phím tắt — sửa \"hotkeys\" trong config.json" }))
        }
        "overlay:preview" => {
            overlay_send(&app, json!({ "kind": "listening", "text": "Xem thử thanh nổi — FlowType bản Tauri", "micLive": true }));
            hide_overlay(&app, 2500);
            Ok(json!(true))
        }
        "overlay:place" => Ok(json!(false)),
        "overlay:drag" | "overlay:hotzone" | "metrics:event" | "smoke:result" => Ok(Value::Null),
        "metrics:summary" => {
            let dir = core(&app).dir.join("metrics");
            Ok(json!({
                "summary": { "dictations": 0, "since": null, "until": null, "outcomes": {}, "words": 0,
                  "keyToMic": null, "keyToMicWarm": null, "keyToMicCold": null, "micOpenCold": null, "warmRate": null,
                  "connect": null, "finalize": null, "paste": null, "polish": null, "polishFailed": 0, "polishRuns": 0,
                  "errors": {}, "appErrors": 0 },
                "suggestions": [{ "level": "info", "title": "Bản Tauri thử nghiệm", "detail": "Nhật ký hiệu năng chưa được chuyển sang bản này." }],
                "report": "", "dir": dir, "enabled": false
            }))
        }
        "metrics:open" | "log:open" => {
            let dir = core(&app).dir.join(if channel == "log:open" { "logs" } else { "metrics" });
            let _ = fs::create_dir_all(&dir);
            let _ = std::process::Command::new("explorer").arg(&dir).spawn();
            Ok(json!(dir))
        }
        "metrics:clear" => Ok(json!(true)),
        "ffmpeg:status" | "ffmpeg:download" => Ok(json!({ "ok": false, "error": "Bản Tauri thử nghiệm chưa hỗ trợ Âm thanh & Video" })),
        c if c.starts_with("media:") => Err("Bản Tauri thử nghiệm chưa hỗ trợ Âm thanh & Video".into()),
        "log:write" => {
            let e = a0;
            let Some(msg) = e["msg"].as_str() else { return Ok(Value::Null) };
            let level = match e["level"].as_str() { Some(l @ ("debug" | "info" | "warn" | "error")) => l, _ => "info" };
            let src = match e["src"].as_str() { Some(s @ ("engine" | "live" | "audio" | "ui" | "polish")) => s, _ => "ui" };
            let msg: String = msg.chars().take(500).collect();
            write_log(&app, level, src, &msg, e.get("data"), e["id"].as_i64().unwrap_or(0), e["ms"].as_f64().unwrap_or(0.0) as i64);
            Ok(Value::Null)
        }
        "log:get" => Ok(json!(core(&app).log_ring)),
        "engine:state" => {
            let s = a0;
            let state = s["state"].as_str().unwrap_or("IDLE").to_string();
            let prev = std::mem::replace(&mut core(&app).engine, state.clone());
            if prev != state {
                mlog(&app, "debug", &format!("Engine: {prev} → {state}"), json!({ "origin": s["origin"] }));
            }
            if state == "IDLE" {
                let keep = { let c = core(&app); c.polishing || c.ask.is_some() || c.pending.is_some() };
                if !keep {
                    set_esc(&app, false);
                }
            }
            if s["origin"] != "hotkey" {
                return Ok(Value::Null);
            }
            match state.as_str() {
                "RECORDING" => overlay_send(&app, json!({ "kind": "listening", "text": s["text"], "preview": s["preview"], "micLive": s["micLive"].as_bool().unwrap_or(false) })),
                "FINALIZING" => overlay_send(&app, json!({ "kind": "finalizing", "text": s["text"], "preview": s["preview"] })),
                _ => {}
            }
            Ok(Value::Null)
        }
        "engine:level" => {
            to(&app, "overlay", "overlay:level", a0);
            Ok(Value::Null)
        }
        "polish:state" => {
            let s = a0;
            let active = s["active"].as_bool().unwrap_or(false);
            core(&app).polishing = active;
            if s["origin"] == "hotkey" {
                if active {
                    set_esc(&app, true);
                    overlay_send(&app, json!({ "kind": "polishing", "text": s["text"], "thinking": s["thinking"], "message": s["status"] }));
                }
            }
            Ok(Value::Null)
        }
        "polish:ask" => {
            let (tx, rx) = mpsc::channel::<String>();
            core(&app).ask = Some(tx);
            set_esc(&app, true);
            let msg: String = a0.as_str().unwrap_or("").chars().take(300).collect();
            overlay_send(&app, json!({ "kind": "polishfail", "message": msg, "text": arg(&args, 1) }));
            let choice = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(60)).unwrap_or_else(|_| "dismiss".into()))
                .await
                .unwrap_or_else(|_| "dismiss".into());
            core(&app).ask = None;
            hide_overlay(&app, 0);
            Ok(json!(choice))
        }
        "overlay:action" => {
            let act = a0.as_str().unwrap_or("").to_string();
            match act.as_str() {
                "pf-retry" => settle_ask(&app, "retry"),
                "pf-raw" => settle_ask(&app, "raw"),
                "pf-dismiss" => settle_ask(&app, "dismiss"),
                "paste" | "copy" => {
                    let p = core(&app).pending.take();
                    if let Some((text, html)) = p {
                        let app2 = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            if act == "paste" {
                                paste(&app2, &text, html.as_deref());
                            } else {
                                let _ = write_clip(&text, html.as_deref());
                            }
                        })
                        .await
                        .ok();
                    }
                    hide_overlay(&app, 0);
                }
                "dismiss" => {
                    core(&app).pending = None;
                    hide_overlay(&app, 0);
                }
                m if m.starts_with("mode:") => {
                    let id = &m[5..];
                    let patch = if id == "raw" { json!({ "polish": false }) } else { json!({ "polish": true, "polishLang": id }) };
                    let pub_ = {
                        let mut c = core(&app);
                        merge(&mut c.cfg, patch.as_object().unwrap());
                        save_config(&c);
                        public_config(&c)
                    };
                    to(&app, "main", "config:changed", pub_);
                }
                _ => {}
            }
            Ok(Value::Null)
        }
        "clipboard:write" => {
            let text = a0.as_str().unwrap_or("").to_string();
            let html = arg(&args, 1).as_str().map(String::from);
            write_clip(&text, html.as_deref())?;
            Ok(json!(true))
        }
        "insert:text" => {
            let p = a0;
            let origin = p["origin"].as_str().unwrap_or("");
            if origin != "hotkey" {
                return Ok(json!({ "status": "shown" }));
            }
            if p["cancelled"].as_bool().unwrap_or(false) {
                overlay_send(&app, json!({ "kind": "cancelled" }));
                hide_overlay(&app, 600);
                return Ok(json!({ "status": "cancelled" }));
            }
            let text = p["text"].as_str().unwrap_or("").to_string();
            let html = p["html"].as_str().filter(|h| !h.is_empty()).map(String::from);
            if text.trim().is_empty() {
                if let Some(e) = p["error"].as_str() {
                    overlay_send(&app, json!({ "kind": "error", "message": e }));
                    hide_overlay(&app, 4500);
                    return Ok(json!({ "status": "error" }));
                }
                overlay_send(&app, json!({ "kind": "empty" }));
                hide_overlay(&app, 900);
                return Ok(json!({ "status": "empty" }));
            }
            let auto = core(&app).cfg["autoPaste"].as_bool().unwrap_or(true);
            let reason = if let Some(e) = p["error"].as_str() {
                Some(format!("Lỗi: {e} — văn bản đã nhận được:"))
            } else if p["uncertain"].as_bool().unwrap_or(false) {
                Some("Mạng chậm, chưa chắc là bản cuối — kiểm tra trước khi dán:".into())
            } else if !auto {
                Some("Văn bản sẵn sàng:".into())
            } else if core(&app).target == 0 {
                hide_overlay(&app, 0);
                return Ok(json!({ "status": "self" }));
            } else {
                None
            };
            if let Some(why) = reason {
                core(&app).pending = Some((text.clone(), html));
                set_esc(&app, true);
                overlay_send(&app, json!({ "kind": "action", "message": why, "text": text }));
                mlog(&app, "info", "Không tự dán → hiện lựa chọn trên thanh nổi", json!({ "chars": text.chars().count() }));
                return Ok(json!({ "status": "offered" }));
            }
            let app2 = app.clone();
            let status = tauri::async_runtime::spawn_blocking(move || paste(&app2, &text, html.as_deref())).await.unwrap_or("error");
            hide_overlay(&app, 0);
            set_esc(&app, false);
            Ok(json!({ "status": status }))
        }
        other => {
            mlog(&app, "debug", "Kênh IPC chưa hỗ trợ trong bản Tauri", json!({ "channel": other }));
            Ok(Value::Null)
        }
    }
}

// ------------------------------------------------------------------ app
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn main() {
    BOOT.get_or_init(Instant::now);
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, sc, ev| on_shortcut(app, sc, ev.state())).build())
        .invoke_handler(tauri::generate_handler![ipc])
        .setup(|app| {
            let handle = app.handle().clone();
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let mut c = Core {
                cfg: load_config(&dir),
                keys: load_keys(&dir),
                dir,
                engine: "IDLE".into(),
                polishing: false,
                log_ring: vec![],
                last_dict: 0,
                target: 0,
                hotkey: "Ctrl+Space".into(),
                hotkey_status: json!({ "ok": false, "message": "Đang đăng ký…" }),
                ask: None,
                pending: None,
                esc_on: false,
            };
            let env = import_env(&mut c);
            save_config(&c);
            app.manage(Mutex::new(c));
            mlog(&handle, "info", "FlowType (Tauri) khởi động", json!({
                "version": env!("CARGO_PKG_VERSION"),
                "keyFrom": env.unwrap_or_else(|| "két DPAPI".into()),
                "dataDir": core(&handle).dir,
            }));

            if let Some(o) = overlay(&handle) {
                if let Ok(h) = o.hwnd() {
                    win::no_activate(h.0 as isize);
                }
                let _ = o.set_ignore_cursor_events(true);
            }
            let hidden = std::env::args().any(|a| a == "--hidden");
            if let Some(m) = app.get_webview_window("main") {
                let h2 = handle.clone();
                m.on_window_event(move |ev| {
                    if let WindowEvent::CloseRequested { api, .. } = ev {
                        api.prevent_close(); // stay in the tray
                        if let Some(w) = h2.get_webview_window("main") {
                            let _ = w.hide();
                        }
                    }
                });
                if !hidden {
                    let _ = m.show();
                }
            }

            let open = MenuItem::with_id(app, "open", "Mở FlowType", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Thoát FlowType", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().expect("icon"))
                .tooltip("FlowType by bsquochoainew")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let tauri::tray::TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, button_state: tauri::tray::MouseButtonState::Up, .. } = ev {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            apply_hotkeys(&handle);
            mlog(&handle, "info", "Khởi động xong (ms tính từ lúc mở tiến trình)", json!({ "ready": boot_ms() }));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("FlowType failed to start");
}
