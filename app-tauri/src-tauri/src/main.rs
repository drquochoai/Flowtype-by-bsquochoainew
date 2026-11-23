// FlowType — Tauri shell (port of app/electron/main.cjs).
//
// The renderer (shared with the Electron build) talks to us through ONE command
// `ipc(channel, args)` with the same channel names as the Electron preload, and
// receives events through ONE window event "ft" { channel, data }. Binary media
// reads use two extra commands (media_read / media_chunk) that return raw bytes.
//
// Hotkeys: low-level keyboard hook (hotkey.rs) — combos, single right-hand
// modifiers, Esc, digit answers, quick-menu key. Overlay: shown once and then
// "parked" off-screen instead of hidden (Windows swallows the first click on a
// non-activating window that was hidden and shown again).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ekeys;
mod hotkey;
mod media;
mod win;

use serde_json::{json, Map, Value};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

const APP_NAME: &str = "FlowType";
const APP_AUTHOR: &str = "bsquochoainew";
const APP_TITLE: &str = "FlowType by bsquochoainew";
/// longest clipboard text a quick edit accepts
const QUICK_MAX_CHARS: usize = 20_000;
const DEFAULTS: &str = include_str!("../defaults.json");
const LANGS: &str = include_str!("../langs.json");
const TRAY_PNG: &[u8] = include_bytes!("../../../app/electron/assets/tray.png");
const TRAY_REC_PNG: &[u8] = include_bytes!("../../../app/electron/assets/tray-rec.png");
const OVERLAY_W: f64 = 520.0;
const OVERLAY_H: f64 = 134.0;
const DEFAULT_MODEL: &str = "gemini-3.5-transcribe-live";
const OVERLAY_POSITIONS: &[&str] = &["bottom-center", "bottom-left", "bottom-right", "top-center", "top-left", "top-right", "custom"];

static BOOT: OnceLock<Instant> = OnceLock::new();
fn boot_ms() -> u128 {
    BOOT.get().map(|t| t.elapsed().as_millis()).unwrap_or(0)
}

// ------------------------------------------------------------------ state
struct Target {
    hwnd: isize,
    is_self: bool,
}

struct Core {
    dir: PathBuf,
    cfg: Value,
    keys: Vec<Value>, // [{ id, key, label, enabled }]
    log_ring: Vec<Value>,
    last_dict: i64,
    main_hwnd: isize,
    ov_hwnd: isize,
    // dictation
    engine: String, // IDLE | RECORDING | FINALIZING
    polishing: bool,
    holding: bool,
    active: Option<usize>,
    target: Option<Target>,
    dict_meta: Option<(String, &'static str)>,
    // hotkeys
    hook_ok: bool,
    hotkeys: Vec<hotkey::Hotkey>,
    capturing: bool,
    hotkey_status: Value,
    menu_error: String,
    quick_error: String,
    /// a quick edit (clipboard → AI edit → paste) is running
    quick_busy: Option<Instant>,
    // overlay
    ask: Option<mpsc::Sender<String>>,
    pending: Option<(String, Option<String>)>,
    last_text: String,
    last_html: Option<String>,
    overlay_on: bool,
    clickable: bool,
    last_state: Option<Value>,
    menu_open: bool,
    placing: bool,
    acting: bool,
    hide_gen: u64,
    drag_gen: u64,
    hot_gen: u64,
    hotzone: Option<(f64, f64, f64, f64)>,
    paste_tx: Option<mpsc::Sender<PasteJob>>,
}

type S = Mutex<Core>;

fn core(app: &AppHandle) -> std::sync::MutexGuard<'_, Core> {
    app.state::<S>().inner().lock().unwrap_or_else(|e| e.into_inner())
}

fn cfg_bool(app: &AppHandle, k: &str) -> bool {
    core(app).cfg[k].as_bool().unwrap_or(false)
}

fn langs() -> &'static Vec<Value> {
    static L: OnceLock<Vec<Value>> = OnceLock::new();
    L.get_or_init(|| serde_json::from_str(LANGS).unwrap_or_default())
}

// ------------------------------------------------------------------ logging
fn write_log(app: &AppHandle, level: &str, src: &str, msg: &str, data: Option<&Value>, id: i64, ms: i64) {
    let now = chrono::Local::now();
    let d = match data {
        Some(v) if !v.is_null() && v.as_object().map(|o| !o.is_empty()).unwrap_or(true) => format!(" {}", v),
        _ => String::new(),
    };
    let idp = if id > 0 { format!("#{id}") } else { "#-".into() };
    let msp = if src != "main" && id > 0 { format!("+{ms:>5}ms") } else { "         ".into() };
    let line = format!("{} {} {} [{}] {:<5} {}{}", now.format("%H:%M:%S%.3f"), idp, msp, src, level.to_uppercase(), msg, d);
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
    {
        // one write per line, one writer at a time (threads must not interleave lines)
        static FILE: Mutex<()> = Mutex::new(());
        let _g = FILE.lock().unwrap_or_else(|e| e.into_inner());
        let _ = fs::create_dir_all(&dir);
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("flowtype-{}.log", now.format("%Y-%m-%d")))) {
            let _ = f.write_all(format!("{line}
").as_bytes());
        }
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

fn prune_dir(dir: &PathBuf, days: u64) {
    let cutoff = Duration::from_secs(days * 24 * 3600);
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok()).map(|age| age > cutoff).unwrap_or(false);
            if old {
                let _ = fs::remove_file(e.path());
            }
        }
    }
}

// ------------------------------------------------------------------ metrics (one JSON line per dictation; no text)
fn metric(app: &AppHandle, rec: Value) {
    let (on, dir) = {
        let c = core(app);
        (c.cfg["metrics"].as_bool().unwrap_or(true), c.dir.join("metrics"))
    };
    if !on {
        return;
    }
    let _ = fs::create_dir_all(&dir);
    let now = chrono::Utc::now();
    let mut o = Map::new();
    o.insert("v".into(), json!(1));
    o.insert("at".into(), json!(now.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()));
    if let Some(r) = rec.as_object() {
        for (k, v) in r {
            if !v.is_null() {
                o.insert(k.clone(), v.clone());
            }
        }
    }
    static FILE: Mutex<()> = Mutex::new(());
    let _g = FILE.lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("dictations-{}.jsonl", now.format("%Y-%m")))) {
        let _ = f.write_all(format!("{}
", Value::Object(o)).as_bytes());
    }
}

fn metrics_load(dir: &PathBuf, limit: usize) -> Vec<Value> {
    let mut files: Vec<String> = fs::read_dir(dir)
        .map(|rd| rd.flatten().filter_map(|e| e.file_name().to_str().map(String::from)).filter(|f| f.starts_with("dictations-") && f.ends_with(".jsonl")).collect())
        .unwrap_or_default();
    files.sort();
    files.reverse();
    let mut out = vec![];
    for f in files {
        let text = fs::read_to_string(dir.join(&f)).unwrap_or_default();
        for line in text.lines().rev() {
            if out.len() >= limit {
                break;
            }
            if let Ok(v) = serde_json::from_str::<Value>(line) {
                out.push(v);
            }
        }
        if out.len() >= limit {
            break;
        }
    }
    out.reverse();
    out
}

// ------------------------------------------------------------------ config
fn defaults() -> Value {
    serde_json::from_str(DEFAULTS).expect("defaults.json")
}

fn same_type(def: &Value, v: &Value) -> bool {
    std::mem::discriminant(def) == std::mem::discriminant(v)
}

/// Copy keys that exist in the defaults with the same JSON type.
fn merge_typed(cfg: &mut Value, patch: &Map<String, Value>) {
    let d = defaults();
    let obj = cfg.as_object_mut().unwrap();
    for (k, v) in patch {
        if let Some(def) = d.get(k) {
            if same_type(def, v) {
                obj.insert(k.clone(), v.clone());
            }
        }
    }
}

fn sanitize_hotkeys(list: &Value, max: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for raw in list.as_array().cloned().unwrap_or_default() {
        let Some(s) = raw.as_str() else { continue };
        if let Ok(hk) = hotkey::parse(s) {
            if !out.contains(&hk.spec) {
                out.push(hk.spec);
            }
        }
        if out.len() >= max {
            break;
        }
    }
    out
}

fn lang_code_ok(s: &str) -> bool {
    if s == "keep" {
        return true;
    }
    let p: Vec<&str> = s.split('-').collect();
    let a = p[0];
    (2..=3).contains(&a.len())
        && a.chars().all(|c| c.is_ascii_lowercase())
        && (p.len() == 1 || (p.len() == 2 && (2..=4).contains(&p[1].len()) && p[1].chars().all(|c| c.is_ascii_alphabetic())))
}

fn clampf(o: &Map<String, Value>, k: &str, lo: f64, hi: f64, d: &Value, round: bool) -> Value {
    let v = o.get(k).and_then(|v| v.as_f64()).filter(|v| v.is_finite()).map(|v| v.clamp(lo, hi)).unwrap_or_else(|| d[k].as_f64().unwrap_or(lo));
    if round { json!(v.round() as i64) } else { json!(v) }
}

/// Every rule of setConfig()/loadConfig() in main.cjs.
fn sanitize(cfg: &mut Value, prev_hotkeys: Option<Vec<String>>, polish_model_only: bool) {
    let d = defaults();
    let o = cfg.as_object_mut().unwrap();
    let mut hk = sanitize_hotkeys(&o["hotkeys"], 8);
    if hk.is_empty() {
        hk = prev_hotkeys.filter(|p| !p.is_empty()).unwrap_or_else(|| vec!["Ctrl+Space".into()]);
    }
    o.insert("hotkeys".into(), json!(hk));
    let custom = sanitize_hotkeys(&o["hotkeysCustom"], 12);
    o.insert("hotkeysCustom".into(), json!(custom));
    if !matches!(o["mode"].as_str(), Some("hold" | "toggle")) {
        o.insert("mode".into(), json!("hold"));
    }
    let t = clampf(o, "tailMs", 0.0, 1500.0, &d, true);
    o.insert("tailMs".into(), t);
    // AI-edit chain
    let mut chain: Vec<String> = o["polishChain"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(|s| s.trim().to_string())).collect();
    if polish_model_only {
        if let Some(m) = o["polishModel"].as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            chain.insert(0, m);
        }
    }
    let ok = |m: &String| (2..=80).contains(&m.len()) && m.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    let mut seen: Vec<String> = vec![];
    for m in chain.into_iter().filter(ok) {
        if !seen.contains(&m) {
            seen.push(m);
        }
    }
    seen.truncate(8);
    if seen.is_empty() {
        seen = d["polishChain"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
    }
    o.insert("polishModel".into(), json!(seen[0]));
    o.insert("polishChain".into(), json!(seen));
    let p = clampf(o, "polishParallel", 1.0, 3.0, &d, true);
    o.insert("polishParallel".into(), p);
    let prompt: String = o["polishPrompt"].as_str().unwrap_or("").chars().take(8000).collect();
    o.insert("polishPrompt".into(), json!(prompt));
    if !matches!(o["polishFormat"].as_str(), Some("rich" | "markdown" | "plain")) {
        o.insert("polishFormat".into(), json!("rich"));
    }
    // languages
    let codes: Vec<&str> = langs().iter().filter_map(|l| l["code"].as_str()).collect();
    let mut q: Vec<String> = vec![];
    for c in o["quickLangs"].as_array().cloned().unwrap_or_default() {
        if let Some(s) = c.as_str() {
            if codes.contains(&s) && !q.iter().any(|x| x == s) {
                q.push(s.into());
            }
        }
    }
    q.truncate(6);
    o.insert("quickLangs".into(), json!(q));
    if !lang_code_ok(o["polishLang"].as_str().unwrap_or("")) {
        o.insert("polishLang".into(), json!("keep"));
    }
    let tl = o["translateLang"].as_str().unwrap_or("").to_string();
    if !lang_code_ok(&tl) || tl == "keep" {
        let low = tl.to_lowercase();
        let code = if low.contains("english") || low.contains("anh") {
            "en"
        } else if low.contains("中文") || low.contains("trung") {
            "zh-Hans"
        } else if low.contains("日本") || low.contains("nhật") {
            "ja"
        } else if low.contains("한국") || low.contains("hàn") {
            "ko"
        } else if low.contains("fran") || low.contains("pháp") {
            "fr"
        } else {
            "vi"
        };
        o.insert("translateLang".into(), json!(code));
    }
    // media
    for (k, lo, hi) in [("liveTpm", 1000.0, 10000000.0), ("mediaShare", 10.0, 90.0), ("mediaWorkers", 1.0, 4.0), ("mediaChunkMin", 2.0, 40.0), ("subMaxChars", 20.0, 80.0), ("micWarmSec", 10.0, 3600.0), ("overlayMargin", 0.0, 600.0)] {
        let v = clampf(o, k, lo, hi, &d, true);
        o.insert(k.into(), v);
    }
    let fb: Vec<String> = o["mediaFallback"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).take(8).collect();
    o.insert("mediaFallback".into(), json!(fb));
    for k in ["mediaModel", "translateModel"] {
        let v = o[k].as_str().unwrap_or("").trim().to_string();
        o.insert(k.into(), if v.is_empty() { d[k].clone() } else { json!(v) });
    }
    if !matches!(o["micWarm"].as_str(), Some("off" | "smart" | "always")) {
        o.insert("micWarm".into(), d["micWarm"].clone());
    }
    if !OVERLAY_POSITIONS.contains(&o["overlayPos"].as_str().unwrap_or("")) {
        o.insert("overlayPos".into(), d["overlayPos"].clone());
    }
    if !matches!(o["overlayStyle"].as_str(), Some("full" | "compact")) {
        o.insert("overlayStyle".into(), json!("full"));
    }
    for k in ["overlayX", "overlayY"] {
        let v = clampf(o, k, 0.0, 1.0, &d, false);
        o.insert(k.into(), v);
    }
    for k in ["menuHotkey", "quickEditHotkey"] {
        let v = o.get(k).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        o.insert(k.into(), json!(v));
    }
}

fn load_config(dir: &PathBuf) -> Value {
    let mut cfg = defaults();
    if let Ok(text) = fs::read_to_string(dir.join("config.json")) {
        if let Ok(Value::Object(saved)) = serde_json::from_str::<Value>(&text) {
            merge_typed(&mut cfg, &saved);
            if let Some(h) = saved.get("hotkey").and_then(|v| v.as_str()) {
                if !saved.contains_key("hotkeys") {
                    cfg["hotkeys"] = json!([hotkey::migrate(h)]);
                }
            }
        }
    }
    sanitize(&mut cfg, None, false);
    for k in ["menuHotkey", "quickEditHotkey"] {
        let mh = cfg[k].as_str().unwrap_or("").to_string();
        if !mh.is_empty() {
            cfg[k] = json!(hotkey::parse(&mh).map(|h| h.spec).unwrap_or(mh));
        }
    }
    cfg
}

fn save_config(c: &Core) {
    let _ = fs::create_dir_all(&c.dir);
    let _ = fs::write(c.dir.join("config.json"), serde_json::to_string_pretty(&c.cfg).unwrap());
}

fn hotkey_labels(c: &Core) -> Vec<String> {
    if c.hotkeys.is_empty() {
        c.cfg["hotkeys"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect()
    } else {
        c.hotkeys.iter().map(|h| h.label.clone()).collect()
    }
}

fn hotkey_options(c: &Core) -> Vec<Value> {
    let enabled: Vec<String> = c.cfg["hotkeys"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
    let custom: Vec<String> = c.cfg["hotkeysCustom"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
    let mut out: Vec<Value> = vec![];
    let mut add = |spec: &str, note: &str, is_custom: bool| {
        let Ok(hk) = hotkey::parse(spec) else { return };
        if out.iter().any(|o| o["spec"] == hk.spec) {
            return;
        }
        let live = c.hotkeys.iter().find(|h| h.spec == hk.spec);
        let via = match live {
            Some(h) if c.hook_ok => json!(if h.solo { "hook" } else { "shortcut" }),
            Some(_) => json!("none"),
            None => Value::Null,
        };
        out.push(json!({ "spec": hk.spec, "label": hk.label, "note": note, "custom": is_custom, "enabled": enabled.contains(&hk.spec), "via": via }));
    };
    for (s, n) in hotkey::SUGGESTIONS {
        add(s, n, false);
    }
    for s in custom.iter().chain(enabled.iter()) {
        add(s, "Bạn tự thêm", true);
    }
    out
}

fn enabled_keys(c: &Core) -> Vec<&Value> {
    c.keys.iter().filter(|k| k["enabled"].as_bool().unwrap_or(true)).collect()
}

fn public_config(c: &Core) -> Value {
    let enabled = enabled_keys(c);
    let key_hint = match enabled.len() {
        0 => String::new(),
        1 => {
            let k = enabled[0]["key"].as_str().unwrap_or("");
            format!("…{}", &k[k.len().saturating_sub(4)..])
        }
        n => format!("{n} key đang bật"),
    };
    let labels = hotkey_labels(c);
    json!({
        "config": c.cfg,
        "hasKey": !enabled.is_empty(),
        "keyHint": key_hint,
        "hotkeyLabel": labels.join(" / "),
        "hotkeyLabels": labels,
        "hotkeyOptions": hotkey_options(c),
        "hotkeyStatus": c.hotkey_status,
        "menuHotkeyError": c.menu_error,
        "quickEditHotkeyError": c.quick_error,
        "configRecovered": 0,
        "appName": APP_NAME,
        "appAuthor": APP_AUTHOR,
        "version": env!("CARGO_PKG_VERSION"),
        "packaged": !cfg!(debug_assertions),
        "native": { "hook": c.hook_ok, "win32": true },
        "logDir": c.dir.join("logs"),
        "metricsDir": c.dir.join("metrics"),
    })
}

fn emit_config(app: &AppHandle) -> Value {
    let pub_ = public_config(&core(app));
    to(app, "main", "config:changed", pub_.clone());
    pub_
}

/// setConfig() of main.cjs: validate, save, apply side effects, notify the UI.
fn set_config(app: &AppHandle, patch: &Value) -> Value {
    let Some(p) = patch.as_object() else { return public_config(&core(app)) };
    let before = {
        let mut c = core(app);
        let before = c.cfg.clone();
        merge_typed(&mut c.cfg, p);
        let prev: Vec<String> = before["hotkeys"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
        let model_only = p.contains_key("polishModel") && !p.contains_key("polishChain");
        sanitize(&mut c.cfg, Some(prev), model_only);
        for k in ["menuHotkey", "quickEditHotkey"] {
            let mh = c.cfg[k].as_str().unwrap_or("").to_string();
            if !mh.is_empty() {
                c.cfg[k] = match hotkey::parse(&mh) {
                    Ok(h) => json!(h.spec),
                    Err(_) => before[k].clone(), // keep the working one
                };
            }
        }
        save_config(&c);
        before
    };
    let now = core(app).cfg.clone();
    let changed = |k: &str| before[k] != now[k];
    if changed("hotkeys") || changed("mode") {
        apply_hotkeys(app);
    }
    if changed("menuHotkey") || changed("hotkeys") || changed("quickEditHotkey") {
        apply_menu_hotkey(app);
    }
    if changed("polish") || changed("polishLang") || changed("quickLangs") {
        let st = {
            let c = core(app);
            if c.overlay_on { c.last_state.clone() } else { None }
        };
        if let Some(st) = st {
            overlay_send(app, st); // chips show the new choice at once
        }
    }
    if changed("autostart") && !cfg!(debug_assertions) {
        let on = now["autostart"].as_bool().unwrap_or(false);
        let ok = win::set_autostart(on);
        mlog(app, if ok { "info" } else { "warn" }, "Khởi động cùng Windows", json!({ "on": on, "ok": ok }));
    }
    update_tray(app);
    emit_config(app)
}

// ------------------------------------------------------------------ key vault (DPAPI)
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
        if out.len() >= 500 {
            break;
        }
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

/// Add keys that are not in the vault yet; returns how many were new.
fn add_keys(c: &mut Core, extra: Vec<Value>) -> usize {
    let before = c.keys.len();
    let mut all = c.keys.clone();
    all.extend(extra);
    c.keys = normalize_keys(&json!(all));
    let n = c.keys.len() - before;
    if n > 0 {
        save_keys(c);
    }
    n
}

/// Every start: take VITE_GEMINI_API_KEY from a .env next to the exe / in the dev folders.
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
        let mut key = None;
        let mut model = None;
        for line in text.lines() {
            let Some((k, v)) = line.trim().split_once('=') else { continue };
            let v = v.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
            match k.trim() {
                "VITE_GEMINI_API_KEY" | "GEMINI_API_KEY" if !v.is_empty() => key = Some(v),
                "VITE_GEMINI_MODEL" | "GEMINI_MODEL" if !v.is_empty() => model = Some(v),
                _ => {}
            }
        }
        let Some(key) = key else { continue };
        add_keys(c, vec![json!({ "key": key, "label": "Từ .env", "enabled": true })]);
        if let Some(m) = model {
            if c.cfg["model"] == DEFAULT_MODEL {
                c.cfg["model"] = json!(m);
            }
        }
        return Some(f.display().to_string());
    }
    None
}

/// Once: copy the keys of the Electron build (%APPDATA%\FlowType\keys.dat).
fn import_electron_keys(c: &mut Core) -> Value {
    let marker = c.dir.join("electron-keys.imported");
    if marker.exists() {
        return Value::Null;
    }
    let Some(appdata) = std::env::var_os("APPDATA") else { return Value::Null };
    let edir = PathBuf::from(appdata).join("FlowType");
    let r = match ekeys::read(&edir) {
        Ok(list) => {
            let total = list.len();
            let added = add_keys(c, list);
            json!({ "found": total, "added": added })
        }
        Err(e) => json!({ "error": e }),
    };
    let _ = fs::write(&marker, r.to_string());
    r
}

// ------------------------------------------------------------------ clipboard + paste transaction (ADR-004)
fn write_clip(text: &str, html: Option<&str>) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    match html {
        Some(h) if !h.is_empty() => cb.set_html(h, Some(text)).map_err(|e| e.to_string()),
        _ => cb.set_text(text).map_err(|e| e.to_string()),
    }
}

fn read_clip() -> String {
    arboard::Clipboard::new().ok().and_then(|mut c| c.get_text().ok()).unwrap_or_default()
}

fn norm_clip(s: &str) -> String {
    s.replace("\r\n", "\n").trim_end_matches('\0').to_string()
}

/// Write and VERIFY (clipboard monitors such as RustDesk/Ditto open the clipboard right after every change).
fn write_clip_verified(app: &AppHandle, text: &str, html: Option<&str>) -> bool {
    let want = norm_clip(text);
    let _ = write_clip(text, html);
    let mut rewrites = 0;
    let mut back = String::new();
    for (i, wait) in [0u64, 25, 50, 100, 150, 250, 400].iter().enumerate() {
        if *wait > 0 {
            std::thread::sleep(Duration::from_millis(*wait));
        }
        back = read_clip();
        if norm_clip(&back) == want {
            if i > 0 {
                mlog(app, "info", "Clipboard: xác nhận sau khi chờ (app khác đang giữ clipboard)", json!({ "tries": i + 1, "rewrites": rewrites }));
            }
            return true;
        }
        if !back.is_empty() && rewrites < 2 {
            rewrites += 1;
            let _ = write_clip(text, html);
        }
    }
    mlog(app, "error", "Clipboard: không xác nhận được văn bản vừa ghi", json!({ "wantChars": want.len(), "backChars": back.len(), "empty": back.is_empty(), "rewrites": rewrites }));
    false
}

struct PasteJob {
    text: String,
    html: Option<String>,
    restore: bool,
    reply: mpsc::Sender<bool>,
}

/// One paste at a time: snapshot → write → Ctrl+V → (800 ms) restore if still ours.
fn paste_worker(app: AppHandle, rx: mpsc::Receiver<PasteJob>) {
    for job in rx {
        let (restore, owner) = {
            let c = core(&app);
            (job.restore && c.cfg["restoreClipboard"].as_bool().unwrap_or(true), c.main_hwnd)
        };
        let saved = if restore { win::clip_snapshot(owner) } else { None };
        mlog(&app, "info", "Dán: đã lưu clipboard cũ", match &saved {
            Some(s) => json!({ "formats": s.items.len(), "bytes": s.bytes }),
            None => json!({ "restore": restore }),
        });
        if !write_clip_verified(&app, &job.text, job.html.as_deref()) {
            mlog(&app, "error", "Dán thất bại", json!({ "message": "Clipboard bị app khác giữ — không ghi được văn bản" }));
            let _ = job.reply.send(false);
            continue;
        }
        let sent = win::ctrl_v();
        mlog(&app, "info", "Dán: đã gửi Ctrl+V", json!({ "chars": job.text.chars().count(), "html": job.html.as_ref().map(|h| h.len()).unwrap_or(0), "sent": sent, "foreground": win::foreground() }));
        let _ = job.reply.send(sent > 0);
        if let Some(s) = saved {
            std::thread::sleep(Duration::from_millis(800));
            if norm_clip(&read_clip()) == norm_clip(&job.text) {
                win::clip_restore(owner, &s);
                mlog(&app, "info", "Dán: đã khôi phục clipboard cũ", json!({ "formats": s.items.len() }));
            } else {
                mlog(&app, "warn", "Dán: clipboard đã đổi trong lúc chờ → KHÔNG khôi phục", json!({}));
            }
        }
    }
}

/// Blocking: true once Ctrl+V was sent with OUR text verified on the clipboard.
fn paste(app: &AppHandle, text: &str, html: Option<&str>) -> bool {
    paste_opt(app, text, html, true)
}

fn paste_opt(app: &AppHandle, text: &str, html: Option<&str>, restore: bool) -> bool {
    let tx = core(app).paste_tx.clone();
    let Some(tx) = tx else { return false };
    let (rtx, rrx) = mpsc::channel();
    if tx.send(PasteJob { text: text.into(), html: html.map(String::from), restore, reply: rtx }).is_err() {
        return false;
    }
    rrx.recv_timeout(Duration::from_secs(10)).unwrap_or(false)
}

// ------------------------------------------------------------------ overlay
struct Bounds {
    r: win::Rect,
    layout: Value,
}

fn overlay_layout(app: &AppHandle) -> Bounds {
    let (pos, margin, ox, oy, compact) = {
        let c = core(app);
        (
            c.cfg["overlayPos"].as_str().unwrap_or("bottom-center").to_string(),
            c.cfg["overlayMargin"].as_f64().unwrap_or(24.0),
            c.cfg["overlayX"].as_f64().unwrap_or(0.5),
            c.cfg["overlayY"].as_f64().unwrap_or(0.85),
            c.cfg["overlayStyle"] == "compact",
        )
    };
    let (cx, cy) = win::cursor();
    let (wa, s) = win::work_area_at(cx, cy);
    let (w, h, m) = ((OVERLAY_W * s).round() as i32, (OVERLAY_H * s).round() as i32, (margin * s).round() as i32);
    let (mut x, mut y, v, hz);
    if pos == "custom" {
        x = wa.x + (ox * wa.w as f64) as i32 - w / 2;
        y = wa.y + (oy * wa.h as f64) as i32 - h / 2;
        v = if oy < 0.5 { "top" } else { "bottom" };
        hz = "center";
    } else {
        let (pv, ph) = pos.split_once('-').unwrap_or(("bottom", "center"));
        v = if pv == "top" { "top" } else { "bottom" };
        hz = match ph {
            "left" => "left",
            "right" => "right",
            _ => "center",
        };
        y = if v == "top" { wa.y + m } else { wa.y + wa.h - h - m };
        x = match hz {
            "left" => wa.x + m,
            "right" => wa.x + wa.w - w - m,
            _ => wa.x + (wa.w - w) / 2,
        };
    }
    x = x.clamp(wa.x, (wa.x + wa.w - w).max(wa.x));
    y = y.clamp(wa.y, (wa.y + wa.h - h).max(wa.y));
    Bounds { r: win::Rect { x, y, w, h }, layout: json!({ "v": v, "h": hz, "compact": compact }) }
}

fn overlay_appear(app: &AppHandle, r: win::Rect) {
    let h = core(app).ov_hwnd;
    if h == 0 {
        return;
    }
    win::place(h, r);
    core(app).overlay_on = true;
}

fn overlay_park(app: &AppHandle) {
    let h = {
        let mut c = core(app);
        c.overlay_on = false;
        c.ov_hwnd
    };
    if h != 0 {
        let s = win::window_scale(h);
        let (w, hh) = ((OVERLAY_W * s).round() as i32, (OVERLAY_H * s).round() as i32);
        win::place(h, win::Rect { x: win::virtual_left() - w - 400, y: 0, w, h: hh });
    }
    to(app, "overlay", "overlay:state", json!({ "kind": "hidden" }));
}

fn show_overlay(app: &AppHandle) {
    let on = {
        let mut c = core(app);
        c.hide_gen += 1; // cancel a pending hide
        c.overlay_on
    };
    if !on {
        let b = overlay_layout(app);
        overlay_appear(app, b.r);
    }
}

fn set_clickable(app: &AppHandle, on: bool) {
    let h = {
        let mut c = core(app);
        c.clickable = on;
        c.ov_hwnd
    };
    if h != 0 {
        win::overlay_style(h, !on);
    }
}

fn set_esc(on: bool) {
    hotkey::cfg().esc = on;
}

fn set_choices(n: usize) {
    hotkey::cfg().choices = n.min(9);
}

fn hide_overlay(app: &AppHandle, delay_ms: u64) {
    let gen = {
        let mut c = core(app);
        c.hide_gen += 1;
        c.hide_gen
    };
    let app2 = app.clone();
    let job = move || {
        let idle = {
            let mut c = core(&app2);
            if c.hide_gen != gen {
                return;
            }
            c.pending = None;
            c.placing = false;
            c.menu_open = false;
            c.last_state = None;
            c.drag_gen += 1;
            // the hot zone is kept: the overlay page only re-reports it when it changes
            c.engine == "IDLE" && !c.polishing && c.ask.is_none()
        };
        set_clickable(&app2, false);
        set_choices(0);
        if idle {
            set_esc(false);
        }
        overlay_park(&app2);
    };
    if delay_ms == 0 {
        job();
    } else {
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(delay_ms));
            job();
        });
    }
}

fn output_mode(cfg: &Value) -> String {
    if cfg["polish"].as_bool().unwrap_or(false) {
        cfg["polishLang"].as_str().unwrap_or("keep").to_string()
    } else {
        "raw".into()
    }
}

fn lang_ok(code: &str) -> bool {
    langs().iter().any(|l| l["code"] == code)
}

fn output_modes(cfg: &Value) -> Vec<String> {
    let mut v: Vec<String> = vec!["raw".into(), "keep".into()];
    let mut l: Vec<String> = cfg["quickLangs"].as_array().cloned().unwrap_or_default().iter().filter_map(|x| x.as_str().map(String::from)).collect();
    let pl = cfg["polishLang"].as_str().unwrap_or("keep").to_string();
    if cfg["polish"].as_bool().unwrap_or(false) && lang_ok(&pl) && !l.contains(&pl) {
        l.push(pl);
    }
    v.extend(l);
    v
}

fn output_mode_label(id: &str) -> String {
    match id {
        "raw" => "Chữ gốc (không biên tập AI)".into(),
        "keep" => "Biên tập AI, giữ ngôn ngữ đã nói".into(),
        _ => {
            let l = langs().iter().find(|l| l["code"] == id).and_then(|l| l["label"].as_str()).unwrap_or(id).to_string();
            format!("Biên tập AI → dịch sang {l}")
        }
    }
}

fn set_output_mode(app: &AppHandle, id: &str, via: &str) {
    if id != "raw" && id != "keep" && !lang_ok(id) {
        return;
    }
    if id == output_mode(&core(app).cfg) {
        return;
    }
    let patch = if id == "raw" { json!({ "polish": false }) } else { json!({ "polish": true, "polishLang": id }) };
    set_config(app, &patch);
    mlog(app, "info", "Đổi chế độ đầu ra", json!({ "mode": id, "via": via }));
}

fn overlay_send(app: &AppHandle, state: Value) {
    let kind = state["kind"].as_str().unwrap_or("").to_string();
    let (was_clickable, modes, mode) = {
        let mut c = core(app);
        c.last_state = Some(state.clone());
        if kind != "menu" {
            c.menu_open = false;
        }
        (c.clickable, output_modes(&c.cfg), output_mode(&c.cfg))
    };
    // only prompts take the whole pill; otherwise clicks pass through (chips use the hot zone)
    let clickable = matches!(kind.as_str(), "action" | "placing" | "menu" | "polishfail");
    if clickable != was_clickable {
        set_clickable(app, clickable);
    }
    let n = match kind.as_str() {
        "action" => 2,
        "polishfail" => 3,
        "menu" => modes.len(),
        _ => 0,
    };
    set_choices(n);
    if n > 0 {
        set_esc(true); // Esc closes the prompt
    }
    let mut st = state;
    if let Some(o) = st.as_object_mut() {
        o.insert("layout".into(), overlay_layout(app).layout);
        o.insert("out".into(), json!({ "mode": mode, "modes": modes }));
    }
    to(app, "overlay", "overlay:state", st);
}

/// While dictating the pill is click-through, except over the mode chips: watch the cursor.
fn set_hotzone(app: &AppHandle, rect: &Value) {
    let r = (rect["x"].as_f64(), rect["y"].as_f64(), rect["w"].as_f64(), rect["h"].as_f64());
    let zone = match r {
        (Some(x), Some(y), Some(w), Some(h)) if w > 0.0 && h > 0.0 => Some((x, y, w, h)),
        _ => None,
    };
    let gen = {
        let mut c = core(app);
        c.hot_gen += 1;
        c.hotzone = zone;
        c.hot_gen
    };
    let Some((zx, zy, zw, zh)) = zone else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let mut inside = false;
        loop {
            std::thread::sleep(Duration::from_millis(50));
            let (on, clickable, h) = {
                let c = core(&app);
                if c.hot_gen != gen {
                    return;
                }
                (c.overlay_on, c.clickable, c.ov_hwnd)
            };
            if !on || clickable {
                if inside && !on {
                    win::overlay_style(h, true);
                }
                inside = false;
                continue;
            }
            let (cx, cy) = win::cursor();
            let b = win::window_rect(h);
            let s = win::window_scale(h);
            let pad = 3.0 * s;
            let (x0, y0) = (b.x as f64 + zx * s - pad, b.y as f64 + zy * s - pad);
            let now = (cx as f64) >= x0 && (cx as f64) <= x0 + zw * s + 2.0 * pad && (cy as f64) >= y0 && (cy as f64) <= y0 + zh * s + 2.0 * pad;
            if now != inside {
                inside = now;
                win::overlay_style(h, !now);
            }
        }
    });
}

fn start_placing(app: &AppHandle) -> bool {
    {
        let mut c = core(app);
        if c.engine != "IDLE" || c.ov_hwnd == 0 {
            return false;
        }
        c.placing = true;
        c.pending = None;
    }
    let b = overlay_layout(app);
    overlay_appear(app, b.r);
    set_clickable(app, true);
    overlay_send(app, json!({ "kind": "placing" }));
    hide_overlay(app, 120000); // safety: never stay clickable forever
    true
}

fn finish_placing(app: &AppHandle, save: bool) {
    let h = {
        let mut c = core(app);
        if !c.placing {
            return;
        }
        c.placing = false;
        c.drag_gen += 1;
        c.ov_hwnd
    };
    if save && h != 0 {
        let b = win::window_rect(h);
        let (wa, _) = win::work_area_of(h);
        let fx = ((b.x + b.w / 2 - wa.x) as f64 / wa.w.max(1) as f64).clamp(0.0, 1.0);
        let fy = ((b.y + b.h / 2 - wa.y) as f64 / wa.h.max(1) as f64).clamp(0.0, 1.0);
        let r4 = |v: f64| (v * 10000.0).round() / 10000.0;
        set_config(app, &json!({ "overlayPos": "custom", "overlayX": r4(fx), "overlayY": r4(fy) }));
        mlog(app, "info", "Đã lưu vị trí thanh nổi tùy chỉnh", json!({ "x": r4(fx), "y": r4(fy) }));
    }
    hide_overlay(app, 0);
}

fn overlay_drag(app: &AppHandle, phase: &str) {
    let (placing, gen, h) = {
        let mut c = core(app);
        c.drag_gen += 1;
        (c.placing, c.drag_gen, c.ov_hwnd)
    };
    mlog(app, "info", &format!("Thanh nổi: kéo {phase}"), json!({ "placing": placing }));
    if !placing || phase != "start" || h == 0 {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let c0 = win::cursor();
        let b0 = win::window_rect(h);
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_secs(20) {
            if core(&app).drag_gen != gen {
                return;
            }
            let c = win::cursor();
            win::move_to(h, b0.x + c.0 - c0.0, b0.y + c.1 - c0.1);
            std::thread::sleep(Duration::from_millis(16));
        }
    });
}

// ------------------------------------------------------------------ quick menu (output mode)
fn toggle_output_menu(app: &AppHandle) {
    let open = {
        let c = core(app);
        if c.capturing || c.placing || c.ov_hwnd == 0 || c.engine != "IDLE" {
            return;
        }
        c.menu_open
    };
    if open {
        return close_output_menu(app, 0);
    }
    {
        let mut c = core(app);
        c.menu_open = true;
        c.pending = None;
    }
    let b = overlay_layout(app);
    overlay_appear(app, b.r);
    set_clickable(app, true);
    overlay_send(app, json!({ "kind": "menu" }));
    core(app).menu_open = true;
    hide_overlay(app, 10000);
    mlog(app, "info", "Mở menu chế độ đầu ra (phím tắt)", json!({}));
}

fn close_output_menu(app: &AppHandle, delay: u64) {
    {
        let mut c = core(app);
        if !c.menu_open {
            return;
        }
        c.menu_open = false;
    }
    hide_overlay(app, delay);
}

// ------------------------------------------------------------------ hotkeys
fn apply_hotkeys(app: &AppHandle) {
    let specs: Vec<String> = core(app).cfg["hotkeys"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
    let mut list = vec![];
    for s in &specs {
        match hotkey::parse(s) {
            Ok(h) => list.push(h),
            Err(e) => mlog(app, "warn", "Phím tắt đã lưu không hợp lệ → bỏ qua", json!({ "hotkey": s, "error": e })),
        }
    }
    if list.is_empty() {
        list.push(hotkey::parse("Ctrl+Space").unwrap());
        core(app).cfg["hotkeys"] = json!(["Ctrl+Space"]);
    }
    let (capturing, hook_ok, mode) = {
        let mut c = core(app);
        c.hotkeys = list.clone();
        c.active = None;
        c.holding = false;
        (c.capturing, c.hook_ok, c.cfg["mode"].as_str().unwrap_or("hold").to_string())
    };
    hotkey::set_hotkeys(list.clone());
    let labels: Vec<String> = list.iter().map(|h| h.label.clone()).collect();
    let status = if capturing {
        json!({ "ok": true, "message": "Đang ghi phím tắt mới…" })
    } else if !hook_ok {
        json!({ "ok": false, "message": format!("Không cài được bộ bắt phím toàn cục — {} chưa dùng được.", labels.join(" / ")) })
    } else {
        json!({ "ok": true, "message": format!("Sẵn sàng: {}", labels.join(" · ")) })
    };
    mlog(app, if status["ok"].as_bool().unwrap_or(false) { "info" } else { "warn" }, "Đăng ký phím tắt", json!({
        "hotkeys": list.iter().map(|h| format!("{} ({})", h.spec, if h.solo { "hook" } else { "shortcut" })).collect::<Vec<_>>(),
        "mode": mode, "ok": status["ok"], "message": status["message"],
    }));
    core(app).hotkey_status = status.clone();
    to(app, "main", "hotkey:status", status);
}

fn apply_menu_hotkey(app: &AppHandle) {
    let (spec, dict, capturing) = {
        let c = core(app);
        (c.cfg["menuHotkey"].as_str().unwrap_or("").to_string(), c.cfg["hotkeys"].clone(), c.capturing)
    };
    let mut err = String::new();
    let mut menu = None;
    if !spec.is_empty() {
        match hotkey::parse(&spec) {
            Err(e) => err = e,
            Ok(h) if h.solo => err = "Phím mở menu phải là tổ hợp có phím thường (vd. Alt+Shift+Space)".into(),
            Ok(h) if dict.as_array().map(|a| a.iter().any(|v| v == &json!(h.spec))).unwrap_or(false) => err = "Trùng với phím đọc chính tả".into(),
            Ok(h) => menu = Some(h),
        }
    }
    hotkey::cfg().menu = if capturing { None } else { menu.clone() };
    core(app).menu_error = err.clone();
    if !spec.is_empty() {
        mlog(app, if err.is_empty() { "info" } else { "warn" }, "Phím mở menu chế độ đầu ra", json!({ "hotkey": spec, "error": if err.is_empty() { Value::Null } else { json!(err) } }));
    }

    // "quick edit" hotkey: AI-edit what is on the clipboard
    let qspec = core(app).cfg["quickEditHotkey"].as_str().unwrap_or("").to_string();
    let mut qerr = String::new();
    let mut quick = None;
    if !qspec.is_empty() {
        match hotkey::parse(&qspec) {
            Err(e) => qerr = e,
            Ok(h) if h.solo => qerr = "Phím biên tập nhanh phải là tổ hợp có phím thường (vd. Ctrl+Alt+E)".into(),
            Ok(h) if dict.as_array().map(|a| a.iter().any(|v| v == &json!(h.spec))).unwrap_or(false) => qerr = "Trùng với phím đọc chính tả".into(),
            Ok(h) if menu.as_ref().map(|m| m.spec == h.spec).unwrap_or(false) => qerr = "Trùng với phím mở menu chọn nhanh".into(),
            Ok(h) => quick = Some(h),
        }
    }
    hotkey::cfg().quick = if capturing { None } else { quick };
    core(app).quick_error = qerr.clone();
    if !qspec.is_empty() {
        mlog(app, if qerr.is_empty() { "info" } else { "warn" }, "Phím biên tập nhanh clipboard", json!({ "hotkey": qspec, "error": if qerr.is_empty() { Value::Null } else { json!(qerr) } }));
    }
}

/// Quick edit: read the clipboard text and hand it to the UI for the AI edit; the
/// result comes back through insert:text (quick: true) and is pasted like a dictation.
fn on_quick(app: &AppHandle) {
    let (capturing, busy, engine, polishing, asking, placing) = {
        let c = core(app);
        (c.capturing, c.quick_busy.map(|t| t.elapsed() < Duration::from_secs(600)).unwrap_or(false), c.engine.clone(), c.polishing, c.ask.is_some(), c.placing)
    };
    if capturing {
        return;
    }
    if busy || polishing || engine != "IDLE" {
        mlog(app, "warn", "Biên tập nhanh bị bỏ qua: đang đọc chính tả / biên tập", json!({ "engineState": engine, "polishing": polishing, "quickBusy": busy }));
        return;
    }
    if asking {
        settle_ask(app, "dismiss", "quick edit");
    }
    if placing {
        finish_placing(app, false);
    }
    let consent = cfg_bool(app, "consent");
    if !consent || !has_key(app) {
        mlog(app, "warn", "Chưa thể biên tập nhanh", json!({ "consent": consent, "hasKey": has_key(app) }));
        show_main(app);
        return;
    }
    let fg = win::foreground();
    let is_self = win::pid_of(fg) == std::process::id();
    {
        let mut c = core(app);
        c.target = Some(Target { hwnd: fg, is_self });
        c.dict_meta = None;
        c.quick_busy = Some(Instant::now()); // also guards the Ctrl+C below against key repeat
    }
    // Copy the selection: let go of the hotkey's modifiers first (else the app sees
    // Ctrl+Alt+C), send Ctrl+C, and see whether the clipboard changes. No change =
    // nothing selected (or the app ignores Ctrl+C) → use what is already on the clipboard.
    let app2 = app.clone();
    std::thread::spawn(move || {
        let released = win::wait_mods_released(700);
        let before = win::clip_seq();
        let mut copied = false;
        if !is_self {
            win::ctrl_c();
            let t0 = Instant::now();
            while t0.elapsed() < Duration::from_millis(450) {
                std::thread::sleep(Duration::from_millis(20));
                if win::clip_seq() != before {
                    copied = true;
                    std::thread::sleep(Duration::from_millis(40)); // let the app finish writing all formats
                    break;
                }
            }
        }
        mlog(&app2, "info", "Biên tập nhanh: sao chép vùng bôi đen", json!({ "copied": copied, "modsReleased": released }));
        quick_start(&app2, fg, is_self, copied);
    });
}

fn quick_start(app: &AppHandle, fg: isize, is_self: bool, copied: bool) {
    let text = read_clip();
    let chars = text.trim().chars().count();
    let problem = if chars == 0 {
        Some("Chưa có chữ để biên tập — hãy bôi đen đoạn văn rồi bấm lại.".to_string())
    } else if chars > QUICK_MAX_CHARS {
        Some(format!("Đoạn văn quá dài ({chars} ký tự, tối đa {QUICK_MAX_CHARS}) — hãy chia nhỏ."))
    } else {
        None
    };
    if let Some(msg) = problem {
        mlog(app, "warn", "Biên tập nhanh: không có chữ dùng được", json!({ "chars": chars, "copied": copied }));
        {
            let mut c = core(app);
            c.quick_busy = None;
            c.target = None;
        }
        show_overlay(app);
        overlay_send(app, json!({ "kind": "error", "message": msg }));
        hide_overlay(app, 3500);
        return;
    }
    mlog(app, "info", "Biên tập nhanh: bắt đầu", json!({ "chars": chars, "hwnd": fg, "isSelf": is_self, "source": if copied { "selection" } else { "clipboard" } }));
    set_esc(true);
    to(app, "main", "quickedit:start", json!({ "text": text.trim() }));
}

fn has_key(app: &AppHandle) -> bool {
    !enabled_keys(&core(app)).is_empty()
}

fn begin_dictation(app: &AppHandle, i: usize) {
    let pressed = chrono::Utc::now().timestamp_millis();
    let consent = cfg_bool(app, "consent");
    if !consent || !has_key(app) {
        core(app).holding = false;
        mlog(app, "warn", "Chưa thể bắt đầu", json!({ "consent": consent, "hasKey": has_key(app) }));
        show_main(app); // onboarding: consent / key needed first
        return;
    }
    let fg = win::foreground();
    let is_self = win::pid_of(fg) == std::process::id();
    mlog(app, "info", "Chụp cửa sổ đích (TargetSnapshot)", json!({ "hwnd": fg, "pid": win::pid_of(fg), "isSelf": is_self }));
    {
        let mut c = core(app);
        c.target = Some(Target { hwnd: fg, is_self });
        let (spec, via) = c.hotkeys.get(i).map(|h| (h.spec.clone(), if h.solo { "hook" } else { "shortcut" })).unwrap_or_default();
        c.dict_meta = Some((spec, via));
        c.engine = "RECORDING".into();
    }
    set_esc(true);
    to(app, "main", "engine:start", json!({ "origin": "hotkey", "pressedAt": pressed }));
}

fn on_press(app: &AppHandle, i: usize) {
    let (capturing, asking, placing) = {
        let c = core(app);
        (c.capturing, c.ask.is_some(), c.placing)
    };
    if capturing {
        return;
    }
    if asking {
        settle_ask(app, "dismiss", "new dictation"); // text stays in History
    }
    if placing {
        finish_placing(app, false);
    }
    let (polishing, mode, engine, holding, spec, solo) = {
        let c = core(app);
        let h = c.hotkeys.get(i);
        (c.polishing, c.cfg["mode"].as_str().unwrap_or("hold").to_string(), c.engine.clone(), c.holding, h.map(|h| h.spec.clone()).unwrap_or_default(), h.map(|h| h.solo).unwrap_or(false))
    };
    if polishing {
        mlog(app, "warn", "Phím tắt bị bỏ qua: đang biên tập AI (Esc để dùng bản gốc)", json!({}));
        return;
    }
    if mode == "toggle" {
        mlog(app, "info", "Phím tắt: bấm (toggle)", json!({ "hotkey": spec, "engineState": engine }));
        if engine == "IDLE" {
            core(app).active = Some(i);
            begin_dictation(app, i);
        } else if engine == "RECORDING" {
            to(app, "main", "engine:stop", Value::Null);
        } else {
            mlog(app, "warn", "Bỏ qua: đang hoàn tất lần đọc trước", json!({ "engineState": engine }));
        }
        return;
    }
    if holding {
        return;
    }
    if engine != "IDLE" {
        mlog(app, "warn", "Phím tắt bị bỏ qua: lần đọc trước chưa xong", json!({ "engineState": engine }));
        return;
    }
    mlog(app, "info", "Phím tắt: nhấn giữ", json!({ "hotkey": spec, "via": if solo { "hook" } else { "shortcut" } }));
    {
        let mut c = core(app);
        c.holding = true;
        c.active = Some(i);
    }
    begin_dictation(app, i);
}

fn on_release(app: &AppHandle) {
    {
        let mut c = core(app);
        if c.cfg["mode"] != "hold" || !c.holding {
            return;
        }
        c.holding = false;
    }
    mlog(app, "info", "Phím tắt: nhả → gửi lệnh dừng cho engine", json!({}));
    to(app, "main", "engine:stop", Value::Null);
}

fn on_esc(app: &AppHandle) {
    let (asking, pending, menu, polishing) = {
        let c = core(app);
        (c.ask.is_some(), c.pending.is_some(), c.menu_open, c.polishing)
    };
    if asking {
        return settle_ask(app, "raw", "esc");
    }
    if pending || menu {
        mlog(app, "info", "Esc → đóng lựa chọn trên thanh nổi", json!({}));
        if menu {
            return close_output_menu(app, 0);
        }
        return hide_overlay(app, 0);
    }
    if polishing {
        mlog(app, "info", "Esc → bỏ qua biên tập AI, dùng bản gốc", json!({}));
        return to(app, "main", "polish:skip", Value::Null);
    }
    mlog(app, "info", "Esc → hủy", json!({}));
    to(app, "main", "engine:cancel", Value::Null);
}

fn on_choice(app: &AppHandle, n: usize) {
    let (kind, modes) = {
        let c = core(app);
        (c.last_state.as_ref().and_then(|s| s["kind"].as_str().map(String::from)).unwrap_or_default(), output_modes(&c.cfg))
    };
    let action = match kind.as_str() {
        "action" => ["paste", "copy"].get(n).map(|s| s.to_string()),
        "polishfail" => ["pf-retry", "pf-raw", "pf-dismiss"].get(n).map(|s| s.to_string()),
        "menu" => modes.get(n).map(|m| format!("mode:{m}")),
        _ => None,
    };
    if let Some(a) = action {
        on_overlay_action(app, &a, "key");
    }
}

fn on_hook(app: &AppHandle, ev: hotkey::Ev) {
    use hotkey::Ev;
    match ev {
        Ev::Press(i) => on_press(app, i),
        Ev::Release(i) | Ev::ModUp(i) => {
            if core(app).active == Some(i) {
                on_release(app);
            }
        }
        Ev::Other => {
            let cancel = {
                let mut c = core(app);
                let solo = c.active.and_then(|i| c.hotkeys.get(i)).map(|h| h.solo).unwrap_or(false);
                let yes = solo && c.holding && c.cfg["mode"] == "hold" && c.engine == "RECORDING";
                if yes {
                    c.holding = false;
                }
                yes
            };
            if cancel {
                mlog(app, "info", "Có phím khác được nhấn cùng phím tắt một-phím → coi là phím tắt thường, hủy lần đọc", json!({}));
                to(app, "main", "engine:cancel", Value::Null);
            }
        }
        Ev::Esc => on_esc(app),
        Ev::Choice(n) => on_choice(app, n),
        Ev::Menu => toggle_output_menu(app),
        Ev::Quick => on_quick(app),
    }
}

// ------------------------------------------------------------------ AI-edit failure prompt
fn settle_ask(app: &AppHandle, choice: &str, why: &str) {
    let tx = core(app).ask.take();
    let Some(tx) = tx else { return };
    mlog(app, "info", "Biên tập AI lỗi → người dùng chọn", json!({ "choice": choice, "why": why }));
    if choice == "dismiss" {
        hide_overlay(app, 0);
    }
    let idle = {
        let c = core(app);
        c.engine == "IDLE" && !c.polishing
    };
    if idle {
        set_esc(false);
    }
    let _ = tx.send(choice.to_string());
}

// ------------------------------------------------------------------ results
fn offer(app: &AppHandle, text: &str, message: &str, html: Option<String>) -> Value {
    mlog(app, "info", "Không tự dán → hiện lựa chọn trên thanh nổi", json!({ "reason": message, "chars": text.chars().count() }));
    core(app).pending = Some((text.to_string(), html));
    show_overlay(app);
    overlay_send(app, json!({ "kind": "action", "text": text, "message": message }));
    hide_overlay(app, 15000); // pending is cleared when the overlay hides
    let mut reason = message.to_string();
    if reason.starts_with("Lỗi: ") {
        if let Some(i) = reason.find(" — ") {
            reason = format!("Lỗi — {}", &reason[i + " — ".len()..]);
        }
    }
    json!({ "status": "offered", "reason": reason.trim_end_matches(':') })
}

fn decide_result(app: &AppHandle, p: &Value) -> Value {
    let target = core(app).target.take();
    if p["origin"] != "hotkey" {
        return json!({ "status": "shown" });
    }
    if p["cancelled"].as_bool().unwrap_or(false) {
        overlay_send(app, json!({ "kind": "cancelled" }));
        hide_overlay(app, 600);
        return json!({ "status": "cancelled" });
    }
    let text = p["text"].as_str().unwrap_or("").to_string();
    if text.trim().is_empty() {
        if let Some(e) = p["error"].as_str() {
            show_overlay(app);
            overlay_send(app, json!({ "kind": "error", "message": e }));
            hide_overlay(app, 4500);
            return json!({ "status": "error" });
        }
        overlay_send(app, json!({ "kind": "empty" }));
        hide_overlay(app, 900);
        return json!({ "status": "empty" });
    }
    let html = p["html"].as_str().filter(|h| !h.is_empty() && h.len() < 4_000_000).map(String::from);
    {
        let mut c = core(app);
        c.last_text = text.trim().to_string();
        c.last_html = html.clone();
    }
    update_tray(app);
    if let Some(e) = p["error"].as_str() {
        return offer(app, &text, &format!("Lỗi: {e} — văn bản đã nhận được:"), html);
    }
    if p["uncertain"].as_bool().unwrap_or(false) {
        return offer(app, &text, "Mạng chậm, chưa chắc là bản cuối — kiểm tra trước khi dán:", html);
    }
    if !cfg_bool(app, "autoPaste") {
        return offer(app, &text, "Văn bản sẵn sàng:", html);
    }
    let Some(t) = target.filter(|t| t.hwnd != 0) else {
        return offer(app, &text, "Không thể tự dán trên hệ thống này:", html);
    };
    if t.is_self {
        mlog(app, "info", "Cửa sổ đích là chính FlowType → không dán, chỉ hiển thị", json!({}));
        hide_overlay(app, 0);
        return json!({ "status": "self" });
    }
    let fg = win::foreground();
    mlog(app, "info", "Kiểm tra cửa sổ đích trước khi dán", json!({ "target": t.hwnd, "foreground": fg, "same": fg == t.hwnd }));
    if fg != t.hwnd {
        return offer(app, &text, "Bạn đã chuyển sang cửa sổ khác — không tự dán:", html);
    }
    let t0 = Instant::now();
    // quick edit: leave the edited text on the clipboard (Ctrl+V again if needed)
    let restore = !p["quick"].as_bool().unwrap_or(false);
    if !paste_opt(app, &text, html.as_deref(), restore) {
        return offer(app, &text, "Không dán tự động được — chọn cách xử lý:", html); // never lose the dictation
    }
    hide_overlay(app, 0);
    json!({ "status": "pasted", "pasteMs": t0.elapsed().as_millis() as u64 })
}

fn record_dictation(app: &AppHandle, p: &Value, res: &Value, meta: Option<(String, &'static str)>) {
    let m = &p["metrics"];
    let num = |v: &Value| v.as_f64().filter(|x| x.is_finite()).map(|x| json!(x.round() as i64)).unwrap_or(Value::Null);
    let text = p["text"].as_str().unwrap_or("");
    let pol = &m["polish"];
    let (mode, tail, silence, warm) = {
        let c = core(app);
        (c.cfg["mode"].clone(), c.cfg["tailMs"].clone(), c.cfg["silenceFilter"].clone(), c.cfg["micWarm"].clone())
    };
    let hotkey_origin = p["origin"] == "hotkey";
    metric(app, json!({
        "kind": "dictation",
        "origin": if hotkey_origin { "hotkey" } else { "app" },
        "outcome": res["status"],
        "reason": res["reason"],
        "hotkey": if hotkey_origin { meta.map(|m| json!(m.0)).unwrap_or(Value::Null) } else { Value::Null },
        "mode": mode,
        "words": text.split_whitespace().count(),
        "chars": text.chars().count(),
        "uncertain": p["uncertain"].as_bool().unwrap_or(false),
        "error": p["error"].as_str().map(|e| e.chars().take(120).collect::<String>()),
        "settledBy": m["settledBy"].as_str().map(|e| e.chars().take(80).collect::<String>()),
        "keyToMicMs": num(&m["keyToMicMs"]),
        "micOpenMs": num(&m["micOpenMs"]),
        "micWarm": m["micWarm"].as_bool().unwrap_or(false),
        "preRollMs": num(&m["preRollMs"]),
        "connectMs": num(&m["connectMs"]),
        "capturedMs": num(&m["capturedMs"]),
        "sentMs": num(&m["sentMs"]),
        "finalizeMs": num(&m["finalizeMs"]),
        "pasteMs": num(&res["pasteMs"]),
        "polish": if pol.is_object() { json!({ "ok": pol["ok"].as_bool().unwrap_or(false), "ms": num(&pol["ms"]), "model": pol["model"].as_str().unwrap_or("").chars().take(60).collect::<String>(), "thinking": pol["thinking"].as_bool().unwrap_or(false), "attempts": num(&pol["attempts"]) }) } else { Value::Null },
        "tailMs": tail,
        "silenceFilter": silence,
        "micWarmMode": warm,
    }));
}

fn handle_result(app: &AppHandle, p: &Value) -> Value {
    let quick = p["quick"].as_bool().unwrap_or(false);
    let meta = core(app).dict_meta.take();
    let res = decide_result(app, p);
    if quick {
        core(app).quick_busy = None;
        let idle = {
            let c = core(app);
            c.engine == "IDLE" && c.ask.is_none() && c.pending.is_none()
        };
        if idle {
            set_esc(false);
        }
        let pol = &p["metrics"]["polish"];
        let chars = p["text"].as_str().unwrap_or("").chars().count();
        metric(app, json!({
            "kind": "quickedit",
            "outcome": res["status"],
            "chars": chars,
            "pasteMs": res["pasteMs"],
            "polish": if pol.is_object() { json!({ "ok": pol["ok"].as_bool().unwrap_or(false), "ms": pol["ms"], "model": pol["model"].as_str().unwrap_or("").chars().take(60).collect::<String>(), "attempts": pol["attempts"] }) } else { Value::Null },
        }));
        mlog(app, "info", &format!("Biên tập nhanh: {}", res["status"].as_str().unwrap_or("")), json!({ "chars": chars }));
        return res;
    }
    record_dictation(app, p, &res, meta);
    let st = res["status"].as_str().unwrap_or("");
    mlog(app, if st == "pasted" || st == "shown" { "info" } else { "warn" }, &format!("Kết quả chèn: {st}"), json!({
        "origin": p["origin"], "chars": p["text"].as_str().unwrap_or("").chars().count(),
        "uncertain": p["uncertain"].as_bool().unwrap_or(false), "error": p["error"],
    }));
    res
}

fn on_overlay_action(app: &AppHandle, action: &str, via: &str) {
    let has_pending = core(app).pending.is_some();
    mlog(app, "info", &format!("Thanh nổi: người dùng chọn \"{action}\""), json!({ "via": via, "hasPending": has_pending }));
    if action == "place-done" || action == "place-cancel" {
        return finish_placing(app, action == "place-done");
    }
    if let Some(id) = action.strip_prefix("mode:") {
        let menu = core(app).menu_open;
        set_output_mode(app, id, if menu { "menu" } else { "overlay" });
        if menu {
            let label = output_mode_label(&output_mode(&core(app).cfg));
            overlay_send(app, json!({ "kind": "menu", "message": format!("✓ {label}") }));
            core(app).menu_open = true;
            close_output_menu(app, 900);
        }
        return;
    }
    if action == "menu-close" {
        return close_output_menu(app, 0);
    }
    if let Some(c) = action.strip_prefix("pf-") {
        return settle_ask(app, c, via);
    }
    let taken = {
        let mut c = core(app);
        if c.pending.is_none() {
            None
        } else if c.acting {
            return;
        } else {
            c.acting = true;
            c.pending.take()
        }
    };
    let Some((text, html)) = taken else { return hide_overlay(app, 0) };
    set_choices(0); // the key that answered must not repeat
    if action == "paste" {
        // the overlay never takes focus, so the foreground app is still the user's
        overlay_send(app, json!({ "kind": "copied", "message": "Đang dán…" }));
        if paste(app, &text, html.as_deref()) {
            overlay_send(app, json!({ "kind": "copied", "message": "✓ Đã dán" }));
            hide_overlay(app, 700);
        } else {
            offer(app, &text, "Vẫn chưa dán được (clipboard đang bị app khác giữ) — thử lại hoặc Sao chép:", html);
        }
    } else if action == "copy" {
        if write_clip_verified(app, &text, html.as_deref()) {
            overlay_send(app, json!({ "kind": "copied" }));
            hide_overlay(app, 1200);
        } else {
            offer(app, &text, "Không ghi được vào clipboard — thử lại:", html);
        }
    } else {
        hide_overlay(app, 0);
    }
    core(app).acting = false;
}

// ------------------------------------------------------------------ tray
fn update_tray(app: &AppHandle) {
    let Some(tray) = app.tray_by_id("tray") else { return };
    let (rec, mode, labels, cfg, has_last) = {
        let c = core(app);
        (c.engine != "IDLE", c.cfg["mode"].as_str().unwrap_or("hold").to_string(), hotkey_labels(&c).join(" / "), c.cfg.clone(), !c.last_text.is_empty())
    };
    let tip = if rec { format!("{APP_TITLE} — đang nghe") } else { format!("{APP_TITLE} — {} {labels} để nói", if mode == "hold" { "giữ" } else { "bấm" }) };
    let _ = tray.set_tooltip(Some(&tip));
    if let Ok(img) = Image::from_bytes(if rec { TRAY_REC_PNG } else { TRAY_PNG }) {
        let _ = tray.set_icon(Some(img));
    }
    let build = || -> tauri::Result<Menu<tauri::Wry>> {
        let cur = output_mode(&cfg);
        let mh = cfg["menuHotkey"].as_str().unwrap_or("");
        let out = Submenu::with_id(app, "out", if mh.is_empty() { "Đầu ra".to_string() } else { format!("Đầu ra  ({mh})") }, true)?;
        for id in output_modes(&cfg) {
            out.append(&CheckMenuItem::with_id(app, format!("mode:{id}"), output_mode_label(&id), true, id == cur, None::<&str>)?)?;
        }
        Menu::with_items(app, &[
            &MenuItem::with_id(app, "open", format!("Mở {APP_TITLE}"), true, None::<&str>)?,
            &MenuItem::with_id(app, "copy-last", "Sao chép văn bản gần nhất", has_last, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &out,
            &CheckMenuItem::with_id(app, "autopaste", "Tự dán vào ô đang gõ", true, cfg["autoPaste"].as_bool().unwrap_or(true), None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &CheckMenuItem::with_id(app, "autostart", "Khởi động cùng Windows", !cfg!(debug_assertions), cfg["autostart"].as_bool().unwrap_or(false), None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Thoát FlowType", true, None::<&str>)?,
        ])
    };
    if let Ok(menu) = build() {
        let _ = tray.set_menu(Some(menu));
    }
}

fn on_tray_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => show_main(app),
        "quit" => app.exit(0),
        "copy-last" => {
            let (t, h) = {
                let c = core(app);
                (c.last_text.clone(), c.last_html.clone())
            };
            if !t.is_empty() {
                let _ = write_clip(&t, h.as_deref());
            }
        }
        "autopaste" => {
            let v = !cfg_bool(app, "autoPaste");
            set_config(app, &json!({ "autoPaste": v }));
        }
        "autostart" => {
            let v = !cfg_bool(app, "autostart");
            set_config(app, &json!({ "autostart": v }));
        }
        m if m.starts_with("mode:") => {
            set_output_mode(app, &m[5..], "tray");
            update_tray(app);
        }
        _ => {}
    }
}

// ------------------------------------------------------------------ the one command
fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or(Value::Null)
}

fn ffmpeg_exe(app: &AppHandle) -> Result<PathBuf, String> {
    static CACHE: Mutex<Option<PathBuf>> = Mutex::new(None);
    if let Some(p) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).clone().filter(|p| p.is_file()) {
        return Ok(p);
    }
    let (custom, bin) = {
        let c = core(app);
        (c.cfg["ffmpegPath"].as_str().unwrap_or("").to_string(), c.dir.join("bin"))
    };
    let info = media::locate(&custom, &bin);
    match info["path"].as_str() {
        Some(p) if info["ok"] == true => {
            *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some(PathBuf::from(p));
            Ok(PathBuf::from(p))
        }
        _ => Err("Chưa có FFmpeg — bấm “Tải FFmpeg tự động” trên trang Âm thanh & Video.".into()),
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ipc(app: AppHandle, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let a0 = arg(&args, 0);
    match channel.as_str() {
        "config:get" => Ok(public_config(&core(&app))),
        "config:set" => {
            let app2 = app.clone();
            blocking(move || set_config(&app2, &a0)).await
        }
        "key:get" => Ok(json!(enabled_keys(&core(&app)).first().map(|k| k["key"].clone()).unwrap_or(json!("")))),
        "key:set" => {
            {
                let mut c = core(&app);
                let k = a0.as_str().unwrap_or("").trim().to_string();
                if !k.is_empty() {
                    let mut all = vec![json!({ "key": k, "label": "Key chính", "enabled": true })];
                    all.extend(c.keys.iter().filter(|e| e["key"] != k).cloned());
                    c.keys = normalize_keys(&json!(all));
                    save_keys(&c);
                }
            }
            Ok(emit_config(&app))
        }
        "keys:list" => Ok(json!(core(&app).keys)),
        "keys:set" => {
            let (n, en) = {
                let mut c = core(&app);
                c.keys = normalize_keys(&a0);
                save_keys(&c);
                (c.keys.len(), enabled_keys(&c).len())
            };
            mlog(&app, "info", "Cập nhật danh sách API key", json!({ "count": n, "enabled": en }));
            emit_config(&app);
            Ok(json!(core(&app).keys))
        }
        "keystate:get" => {
            let dir = core(&app).dir.clone();
            Ok(fs::read_to_string(dir.join("keystate.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({})))
        }
        "keystate:set" => {
            let dir = core(&app).dir.clone();
            let _ = fs::write(dir.join("keystate.json"), if a0.is_null() { "{}".into() } else { a0.to_string() });
            Ok(json!(true))
        }
        "hotkey:status" => Ok(core(&app).hotkey_status.clone()),
        "hotkey:set" => {
            let hk = match hotkey::parse(a0.as_str().unwrap_or("")) {
                Ok(h) => h,
                Err(e) => {
                    mlog(&app, "info", "Phím tắt người dùng nhập không hợp lệ", json!({ "spec": a0.as_str().unwrap_or("").chars().take(60).collect::<String>(), "error": e }));
                    return Ok(json!({ "ok": false, "error": e }));
                }
            };
            let (enabled, custom) = {
                let c = core(&app);
                let en: Vec<String> = c.cfg["hotkeys"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
                let cu: Vec<String> = c.cfg["hotkeysCustom"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
                (en, cu)
            };
            if !enabled.contains(&hk.spec) && enabled.len() >= 8 {
                return Ok(json!({ "ok": false, "error": "Tối đa 8 phím tắt cùng lúc — bỏ tích bớt một phím." }));
            }
            core(&app).capturing = false;
            hotkey::cfg().capturing = false;
            let sugg = hotkey::SUGGESTIONS.iter().any(|(s, _)| hotkey::parse(s).map(|h| h.spec == hk.spec).unwrap_or(false));
            let mut custom2 = custom.clone();
            if !sugg && !custom.contains(&hk.spec) {
                custom2.push(hk.spec.clone());
            }
            let mut en2 = enabled.clone();
            if !enabled.contains(&hk.spec) {
                en2.push(hk.spec.clone());
            }
            let app2 = app.clone();
            let unchanged = en2 == enabled;
            let spec = hk.spec.clone();
            let pub_ = blocking(move || {
                set_config(&app2, &json!({ "hotkeys": en2, "hotkeysCustom": custom2 }));
                if unchanged {
                    apply_hotkeys(&app2); // capture mode → register again
                }
                apply_menu_hotkey(&app2);
                mlog(&app2, "info", "Đã thêm phím tắt", json!({ "hotkey": spec }));
                emit_config(&app2)
            })
            .await?;
            Ok(json!({ "ok": true, "config": pub_ }))
        }
        "hotkey:enable" | "hotkey:remove" => {
            let raw = a0.as_str().unwrap_or("").to_string();
            let parsed = hotkey::parse(&raw);
            if channel == "hotkey:enable" {
                if let Err(e) = &parsed {
                    return Ok(json!({ "ok": false, "error": e }));
                }
            }
            let s = parsed.map(|h| h.spec).unwrap_or(raw);
            let on = arg(&args, 1).as_bool().unwrap_or(false) && channel == "hotkey:enable";
            let (cur, custom) = {
                let c = core(&app);
                let cur: Vec<String> = c.cfg["hotkeys"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
                let cu: Vec<String> = c.cfg["hotkeysCustom"].as_array().cloned().unwrap_or_default().iter().filter_map(|v| v.as_str().map(String::from)).collect();
                (cur, cu)
            };
            let mut next: Vec<String> = cur.iter().filter(|x| **x != s).cloned().collect();
            if on {
                next.push(s.clone());
            }
            if next.is_empty() {
                return Ok(json!({ "ok": false, "error": "Cần giữ ít nhất một phím tắt." }));
            }
            if next.len() > 8 {
                return Ok(json!({ "ok": false, "error": "Tối đa 8 phím tắt cùng lúc." }));
            }
            let patch = if channel == "hotkey:remove" {
                json!({ "hotkeys": next, "hotkeysCustom": custom.into_iter().filter(|x| *x != s).collect::<Vec<_>>() })
            } else {
                json!({ "hotkeys": next })
            };
            let app2 = app.clone();
            let pub_ = blocking(move || set_config(&app2, &patch)).await?;
            Ok(json!({ "ok": true, "config": pub_ }))
        }
        "hotkey:capture" => {
            let on = a0.as_bool().unwrap_or(false);
            core(&app).capturing = on;
            hotkey::cfg().capturing = on;
            let app2 = app.clone();
            blocking(move || {
                if on {
                    {
                        let mut h = hotkey::cfg();
                        h.menu = None; // so they can be recorded too
                        h.quick = None;
                    }
                    let st = json!({ "ok": true, "message": "Đang ghi phím tắt mới…" });
                    core(&app2).hotkey_status = st.clone();
                    st
                } else {
                    apply_hotkeys(&app2);
                    apply_menu_hotkey(&app2);
                    core(&app2).hotkey_status.clone()
                }
            })
            .await
        }
        "overlay:preview" => {
            let app2 = app.clone();
            blocking(move || {
                {
                    let mut c = core(&app2);
                    if c.engine != "IDLE" || c.placing {
                        return json!(false);
                    }
                    c.pending = None;
                }
                let b = overlay_layout(&app2);
                overlay_appear(&app2, b.r);
                overlay_send(&app2, json!({ "kind": "listening", "text": "Xem thử — thanh trạng thái sẽ hiện ở đây trong lúc bạn nói…", "micLive": true }));
                hide_overlay(&app2, 2600);
                json!(true)
            })
            .await
        }
        "overlay:place" => {
            let app2 = app.clone();
            blocking(move || json!(start_placing(&app2))).await
        }
        "overlay:drag" => {
            overlay_drag(&app, a0.as_str().unwrap_or(""));
            Ok(Value::Null)
        }
        "overlay:hotzone" => {
            set_hotzone(&app, &a0);
            Ok(Value::Null)
        }
        "smoke:result" => Ok(Value::Null),
        "metrics:load" => {
            let (dir, cfg) = {
                let c = core(&app);
                (c.dir.join("metrics"), c.cfg.clone())
            };
            let recs = metrics_load(&dir, 500);
            Ok(json!({ "records": recs, "cfg": cfg, "dir": dir, "enabled": cfg["metrics"], "version": env!("CARGO_PKG_VERSION") }))
        }
        "metrics:open" | "log:open" => {
            let dir = core(&app).dir.join(if channel == "log:open" { "logs" } else { "metrics" });
            let _ = fs::create_dir_all(&dir);
            let _ = std::process::Command::new("explorer").arg(&dir).spawn();
            Ok(json!(""))
        }
        "metrics:clear" => {
            let dir = core(&app).dir.join("metrics");
            if let Ok(rd) = fs::read_dir(&dir) {
                for e in rd.flatten() {
                    if e.file_name().to_string_lossy().ends_with(".jsonl") {
                        let _ = fs::remove_file(e.path());
                    }
                }
            }
            mlog(&app, "info", "Người dùng đã xóa dữ liệu hiệu năng", json!({}));
            Ok(json!(true))
        }
        "metrics:event" => {
            let ev = a0;
            let s = |v: &Value, n: usize| v.as_str().map(|s| s.chars().take(n).collect::<String>());
            let num = |v: &Value| v.as_f64().filter(|x| x.is_finite()).map(|x| json!((x * 10.0).round() / 10.0)).unwrap_or(Value::Null);
            match ev["kind"].as_str() {
                Some("app-error") => metric(&app, json!({ "kind": "app-error", "src": "renderer", "message": s(&ev["message"], 200) })),
                Some("media-job") => metric(&app, json!({
                    "kind": "media-job", "engine": s(&ev["engine"], 10), "ok": ev["ok"].as_bool().unwrap_or(false),
                    "audioSec": num(&ev["audioSec"]), "ms": num(&ev["ms"]), "cues": num(&ev["cues"]), "tokens": num(&ev["tokens"]),
                    "keys": num(&ev["keys"]), "model": s(&ev["model"], 60), "error": s(&ev["error"], 160),
                })),
                _ => {}
            }
            Ok(Value::Null)
        }
        // ---- FFmpeg + media
        "ffmpeg:status" => {
            let (custom, bin) = {
                let c = core(&app);
                (c.cfg["ffmpegPath"].as_str().unwrap_or("").to_string(), c.dir.join("bin"))
            };
            blocking(move || media::locate(&custom, &bin)).await
        }
        "ffmpeg:download" => {
            static BUSY: Mutex<()> = Mutex::new(());
            let bin = core(&app).dir.join("bin");
            let app2 = app.clone();
            blocking(move || {
                let _g = BUSY.lock().unwrap_or_else(|e| e.into_inner());
                if media::locate("", &bin)["source"] == "app" {
                    return media::locate("", &bin);
                }
                mlog(&app2, "info", "Bắt đầu tải FFmpeg", json!({ "url": media::DOWNLOAD_URL }));
                let a3 = app2.clone();
                match media::download(&bin, move |p| to(&a3, "main", "ffmpeg:progress", p)) {
                    Ok(exe) => {
                        let info = media::locate("", &bin);
                        mlog(&app2, "info", "Đã cài FFmpeg", json!({ "exe": exe, "version": info["version"] }));
                        info
                    }
                    Err(e) => {
                        mlog(&app2, "error", "Tải FFmpeg thất bại", json!({ "message": e }));
                        json!({ "ok": false, "error": e })
                    }
                }
            })
            .await
        }
        "media:pick" => {
            let w = app.get_webview_window("main");
            blocking(move || {
                let mut d = rfd::FileDialog::new()
                    .set_title("Chọn file âm thanh hoặc video")
                    .add_filter("Âm thanh & video", &["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "wma", "amr", "webm", "mp4", "mkv", "mov", "avi", "m4v", "3gp", "ts", "mpg", "mpeg", "wmv", "flv"])
                    .add_filter("Tất cả", &["*"]);
                if let Some(w) = &w {
                    d = d.set_parent(w);
                }
                d.pick_file().map(|p| json!(p)).unwrap_or(Value::Null)
            })
            .await
        }
        "media:open" => {
            let file = a0.as_str().unwrap_or("").to_string();
            let exe = ffmpeg_exe(&app)?;
            let app2 = app.clone();
            blocking(move || -> Result<Value, String> {
                let p = PathBuf::from(&file);
                let bytes = fs::metadata(&p).map_err(|e| e.to_string())?.len();
                let mut info = media::probe(&exe, &file)?;
                let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                mlog(&app2, "info", "Mở file media", json!({ "name": name, "bytes": bytes, "durationSec": info["durationSec"], "audio": info["audio"], "video": info["video"] }));
                let o = info.as_object_mut().unwrap();
                o.insert("path".into(), json!(file));
                o.insert("name".into(), json!(name));
                o.insert("dir".into(), json!(p.parent().map(|d| d.display().to_string()).unwrap_or_default()));
                o.insert("bytes".into(), json!(bytes));
                Ok(info)
            })
            .await?
        }
        "media:prepare" => {
            let file = a0.as_str().unwrap_or("").to_string();
            let dur = arg(&args, 1).as_f64().unwrap_or(0.0);
            let exe = ffmpeg_exe(&app)?;
            let app2 = app.clone();
            blocking(move || {
                let t0 = Instant::now();
                let a3 = app2.clone();
                let r = media::prepare(&exe, &file, dur, move |id, p| to(&a3, "main", "media:progress", json!({ "id": id, "phase": "extract", "p": p })))?;
                mlog(&app2, "info", "Đã tách âm thanh 16 kHz mono", json!({ "seconds": r["samples"].as_u64().unwrap_or(0) / 16000, "ms": t0.elapsed().as_millis() as u64 }));
                Ok::<Value, String>(r)
            })
            .await?
        }
        "media:release" => {
            media::release(a0.as_str().unwrap_or(""));
            Ok(Value::Null)
        }
        "media:save" => {
            let w = app.get_webview_window("main");
            let app2 = app.clone();
            blocking(move || -> Result<Value, String> {
                let def = PathBuf::from(a0["defaultPath"].as_str().unwrap_or(""));
                let mut d = rfd::FileDialog::new();
                if let Some(n) = def.file_name() {
                    d = d.set_file_name(n.to_string_lossy());
                }
                if let Some(dir) = def.parent().filter(|p| p.is_dir()) {
                    d = d.set_directory(dir);
                }
                for f in a0["filters"].as_array().cloned().unwrap_or_default() {
                    let ext: Vec<String> = f["extensions"].as_array().cloned().unwrap_or_default().iter().filter_map(|e| e.as_str().map(String::from)).collect();
                    d = d.add_filter(f["name"].as_str().unwrap_or(""), &ext);
                }
                if let Some(w) = &w {
                    d = d.set_parent(w);
                }
                let Some(path) = d.save_file() else { return Ok(Value::Null) };
                let content = match &a0["content"] {
                    Value::String(s) => s.clone(),
                    Value::Null => String::new(),
                    v => v.to_string(),
                };
                fs::write(&path, content).map_err(|e| e.to_string())?;
                mlog(&app2, "info", "Đã lưu kết quả", json!({ "file": path.file_name().map(|n| n.to_string_lossy().into_owned()) }));
                Ok(json!(path))
            })
            .await?
        }
        // ---- logs
        "log:write" => {
            let e = a0;
            let Some(msg) = e["msg"].as_str() else { return Ok(Value::Null) };
            let level = match e["level"].as_str() {
                Some(l @ ("debug" | "info" | "warn" | "error")) => l,
                _ => "info",
            };
            let src = match e["src"].as_str() {
                Some(s @ ("engine" | "live" | "audio" | "ui" | "polish")) => s,
                _ => "ui",
            };
            let msg: String = msg.chars().take(500).collect();
            let data = e.get("data").filter(|d| d.is_object());
            write_log(&app, level, src, &msg, data, e["id"].as_i64().unwrap_or(0), e["ms"].as_f64().unwrap_or(0.0) as i64);
            Ok(Value::Null)
        }
        "log:get" => Ok(json!(core(&app).log_ring)),
        // ---- dictation
        "engine:state" => {
            let s = a0;
            let state = s["state"].as_str().unwrap_or("IDLE").to_string();
            let prev = std::mem::replace(&mut core(&app).engine, state.clone());
            let app2 = app.clone();
            blocking(move || {
                if prev != state {
                    mlog(&app2, "debug", &format!("Engine: {prev} → {state}"), json!({ "origin": s["origin"] }));
                }
                if state == "IDLE" {
                    set_esc(false);
                    let mut c = core(&app2);
                    c.holding = false;
                    c.active = None;
                }
                if prev != state {
                    update_tray(&app2);
                }
                if s["origin"] != "hotkey" {
                    return;
                }
                match state.as_str() {
                    "RECORDING" => {
                        show_overlay(&app2);
                        overlay_send(&app2, json!({ "kind": "listening", "text": s["text"], "preview": s["preview"], "micLive": s["micLive"].as_bool().unwrap_or(false) }));
                    }
                    "FINALIZING" => overlay_send(&app2, json!({ "kind": "finalizing", "text": s["text"], "preview": s["preview"] })),
                    _ => {}
                }
            })
            .await?;
            Ok(Value::Null)
        }
        "engine:level" => {
            if core(&app).overlay_on {
                to(&app, "overlay", "overlay:level", a0);
            }
            Ok(Value::Null)
        }
        "polish:state" => {
            let s = a0;
            let app2 = app.clone();
            blocking(move || {
                let active = s["active"].as_bool().unwrap_or(false);
                let was = std::mem::replace(&mut core(&app2).polishing, active);
                let st = || json!({ "kind": "polishing", "text": s["text"].as_str().unwrap_or(""), "thinking": s["thinking"].as_bool().unwrap_or(false), "message": s["status"].as_str().unwrap_or("").chars().take(160).collect::<String>() });
                if was && active && s["origin"] == "hotkey" {
                    return overlay_send(&app2, st()); // progress update (which models are running)
                }
                mlog(&app2, "debug", if active { "Bắt đầu biên tập AI" } else { "Kết thúc biên tập AI" }, json!({ "origin": s["origin"] }));
                if s["origin"] == "hotkey" {
                    if active {
                        set_esc(true);
                        show_overlay(&app2);
                        overlay_send(&app2, st());
                    } else if core(&app2).engine == "IDLE" {
                        set_esc(false);
                    }
                }
            })
            .await?;
            Ok(Value::Null)
        }
        "polish:ask" => {
            let msg: String = a0.as_str().unwrap_or("").chars().take(300).collect();
            let text = arg(&args, 1);
            settle_ask(&app, "dismiss", "replaced"); // only one question at a time
            let (tx, rx) = mpsc::channel::<String>();
            core(&app).ask = Some(tx);
            let app2 = app.clone();
            blocking(move || {
                set_esc(true); // Esc = use the original
                show_overlay(&app2);
                overlay_send(&app2, json!({ "kind": "polishfail", "message": msg, "text": text }));
                match rx.recv_timeout(Duration::from_secs(60)) {
                    Ok(c) => json!(c),
                    Err(_) => {
                        settle_ask(&app2, "dismiss", "timeout");
                        json!("dismiss")
                    }
                }
            })
            .await
        }
        "overlay:action" => {
            let act = a0.as_str().unwrap_or("").to_string();
            let app2 = app.clone();
            blocking(move || on_overlay_action(&app2, &act, "click")).await?;
            Ok(Value::Null)
        }
        "clipboard:write" => {
            let text = a0.as_str().unwrap_or("").to_string();
            let html = arg(&args, 1).as_str().filter(|h| !h.is_empty()).map(String::from);
            write_clip(&text, html.as_deref())?;
            Ok(json!(true))
        }
        "insert:text" => {
            let app2 = app.clone();
            blocking(move || handle_result(&app2, &a0)).await
        }
        other => {
            mlog(&app, "debug", "Kênh IPC chưa hỗ trợ trong bản Tauri", json!({ "channel": other }));
            Ok(Value::Null)
        }
    }
}

/// Raw PCM bytes (s16le) of a prepared media file — binary, no JSON.
#[tauri::command]
async fn media_read(id: String, offset: u64, count: u64) -> Result<tauri::ipc::Response, String> {
    blocking(move || media::read(&id, offset, count)).await?.map(tauri::ipc::Response::new)
}

/// One encoded piece (Ogg/Opus or FLAC) — binary; the bridge reads the mime from the magic bytes.
#[tauri::command]
async fn media_chunk(app: AppHandle, id: String, start: f64, dur: f64, index: u64) -> Result<tauri::ipc::Response, String> {
    let exe = ffmpeg_exe(&app)?;
    blocking(move || media::chunk(&exe, &id, start, dur, index)).await?.map(tauri::ipc::Response::new)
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
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .invoke_handler(tauri::generate_handler![ipc, media_read, media_chunk])
        .setup(|app| {
            let handle = app.handle().clone();
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let main_hwnd = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize).unwrap_or(0);
            let ov_hwnd = app.get_webview_window("overlay").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize).unwrap_or(0);
            let mut c = Core {
                cfg: load_config(&dir),
                keys: load_keys(&dir),
                dir: dir.clone(),
                log_ring: vec![],
                last_dict: 0,
                main_hwnd,
                ov_hwnd,
                engine: "IDLE".into(),
                polishing: false,
                holding: false,
                active: None,
                target: None,
                dict_meta: None,
                hook_ok: false,
                hotkeys: vec![],
                capturing: false,
                hotkey_status: json!({ "ok": false, "message": "Chưa đăng ký" }),
                menu_error: String::new(),
                quick_error: String::new(),
                quick_busy: None,
                ask: None,
                pending: None,
                last_text: String::new(),
                last_html: None,
                overlay_on: false,
                clickable: false,
                last_state: None,
                menu_open: false,
                placing: false,
                acting: false,
                hide_gen: 0,
                drag_gen: 0,
                hot_gen: 0,
                hotzone: None,
                paste_tx: None,
            };
            let electron = import_electron_keys(&mut c);
            let env = import_env(&mut c);
            save_config(&c);
            let (ptx, prx) = mpsc::channel();
            c.paste_tx = Some(ptx);
            app.manage(Mutex::new(c));
            let h2 = handle.clone();
            std::thread::Builder::new().name("ft-paste".into()).spawn(move || paste_worker(h2, prx))?;
            prune_dir(&dir.join("logs"), 7);
            prune_dir(&dir.join("metrics"), 90);
            metric(&handle, json!({ "kind": "app-start", "version": env!("CARGO_PKG_VERSION") }));
            mlog(&handle, "info", &format!("{APP_TITLE} (Tauri) khởi động"), json!({
                "version": env!("CARGO_PKG_VERSION"),
                "packaged": !cfg!(debug_assertions),
                "hasKey": has_key(&handle),
                "keys": core(&handle).keys.len(),
                "keyFrom": env.unwrap_or_else(|| "két DPAPI".into()),
                "electronKeys": electron,
                "model": core(&handle).cfg["model"],
                "dataDir": dir,
            }));

            // overlay: non-activating, click-through, shown once and parked off-screen
            if ov_hwnd != 0 {
                win::overlay_style(ov_hwnd, true);
                overlay_park(&handle);
                win::show_no_activate(ov_hwnd);
            }
            let hidden = std::env::args().any(|a| a == "--hidden");
            if let Some(m) = app.get_webview_window("main") {
                let h3 = handle.clone();
                m.on_window_event(move |ev| {
                    if let WindowEvent::CloseRequested { api, .. } = ev {
                        api.prevent_close(); // stay in the tray
                        if let Some(w) = h3.get_webview_window("main") {
                            let _ = w.hide();
                        }
                    }
                });
                if !hidden {
                    let _ = m.show();
                }
            }

            TrayIconBuilder::with_id("tray")
                .icon(Image::from_bytes(TRAY_PNG).unwrap_or_else(|_| app.default_window_icon().cloned().expect("icon")))
                .tooltip(APP_TITLE)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| {
                    let id = ev.id().as_ref().to_string();
                    let app = app.clone();
                    std::thread::spawn(move || on_tray_menu(&app, &id));
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // keyboard hook + dispatcher
            let (tx, rx) = mpsc::channel();
            let ok = hotkey::start(tx);
            core(&handle).hook_ok = ok;
            let h4 = handle.clone();
            std::thread::Builder::new().name("ft-hotkeys".into()).spawn(move || {
                for ev in rx {
                    on_hook(&h4, ev);
                }
            })?;
            let h5 = handle.clone();
            std::thread::spawn(move || {
                apply_hotkeys(&h5);
                apply_menu_hotkey(&h5);
                update_tray(&h5);
                if cfg_bool(&h5, "autostart") && !cfg!(debug_assertions) {
                    win::set_autostart(true); // the exe may have moved (portable)
                }
                mlog(&h5, "info", "Khởi động xong (ms tính từ lúc mở tiến trình)", json!({ "ready": boot_ms(), "hook": ok }));
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("FlowType failed to start");
    app.run(|_app, ev| {
        if let tauri::RunEvent::Exit = ev {
            media::release_all();
            let _ = fs::remove_dir_all(media::root());
        }
    });
}
