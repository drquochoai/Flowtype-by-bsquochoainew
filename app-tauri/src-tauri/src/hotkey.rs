// Hotkey specs (same format as app/electron/hotkey.cjs): "Ctrl+Shift+Space", "F9",
// "CtrlRight", "Ctrl+Alt+D"… = zero or more modifiers (Ctrl, Shift, Alt, Win) + ONE key
// named like uiohook's UiohookKey / the browser's KeyboardEvent.code.
//
// Detection is a low-level keyboard hook (WH_KEYBOARD_LL) on its own thread:
//  * combos with an ordinary key are SWALLOWED (the focused app never sees them),
//    like Electron's globalShortcut — and the hook always wins over other apps;
//  * single right-hand modifiers (Right Ctrl…) pass through, like the uiohook path;
//  * while a prompt is on the overlay, Esc and the digits 1…9 are swallowed too.
// The hook only decides "swallow or not" and posts an event; all logic runs in
// main.rs on a dispatcher thread (hook callbacks must return within ~300 ms).

use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub struct Mods {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub meta: bool,
}

#[derive(Clone, Debug)]
pub struct Hotkey {
    pub spec: String,
    pub label: String,
    pub vk: u32,
    pub mods: Mods,
    /// a single modifier key (Right Ctrl…): not swallowed, no modifier check
    pub solo: bool,
}

const KEYS: &[(&str, u32)] = &[
    ("Space", 0x20), ("Enter", 0x0D), ("Tab", 0x09), ("Backspace", 0x08), ("Delete", 0x2E), ("Insert", 0x2D),
    ("Home", 0x24), ("End", 0x23), ("PageUp", 0x21), ("PageDown", 0x22),
    ("ArrowUp", 0x26), ("ArrowDown", 0x28), ("ArrowLeft", 0x25), ("ArrowRight", 0x27),
    ("Semicolon", 0xBA), ("Equal", 0xBB), ("Comma", 0xBC), ("Minus", 0xBD), ("Period", 0xBE), ("Slash", 0xBF),
    ("Backquote", 0xC0), ("BracketLeft", 0xDB), ("Backslash", 0xDC), ("BracketRight", 0xDD), ("Quote", 0xDE),
    ("NumpadMultiply", 0x6A), ("NumpadAdd", 0x6B), ("NumpadSubtract", 0x6D), ("NumpadDecimal", 0x6E), ("NumpadDivide", 0x6F),
    ("CapsLock", 0x14), ("ScrollLock", 0x91), ("NumLock", 0x90), ("PrintScreen", 0x2C), ("Pause", 0x13), ("Escape", 0x1B),
    ("Ctrl", 0xA2), ("CtrlRight", 0xA3), ("Shift", 0xA0), ("ShiftRight", 0xA1), ("Alt", 0xA4), ("AltRight", 0xA5),
    ("Meta", 0x5B), ("MetaRight", 0x5C),
];
const SOLO: &[&str] = &["CtrlRight", "AltRight", "ShiftRight", "MetaRight"];
const LEFT_MODS: &[&str] = &["Ctrl", "Shift", "Alt", "Meta"];

fn vk_of(name: &str) -> Option<u32> {
    let b = name.as_bytes();
    if b.len() == 1 && (b[0].is_ascii_uppercase() || b[0].is_ascii_digit()) {
        return Some(b[0] as u32);
    }
    if let Some(n) = name.strip_prefix('F').and_then(|s| s.parse::<u32>().ok()) {
        if (1..=24).contains(&n) {
            return Some(0x70 + n - 1);
        }
    }
    if let Some(n) = name.strip_prefix("Numpad").and_then(|s| s.parse::<u32>().ok()) {
        if n <= 9 {
            return Some(0x60 + n);
        }
    }
    KEYS.iter().find(|(k, _)| *k == name).map(|(_, v)| *v)
}

fn canonical_key(name: &str) -> String {
    let low = name.to_lowercase();
    let alias = match low.as_str() {
        "esc" => Some("Escape"),
        "return" => Some("Enter"),
        "space" | "spacebar" => Some("Space"),
        "del" => Some("Delete"),
        "ins" => Some("Insert"),
        "rightctrl" | "ctrlright" | "rctrl" | "controlright" => Some("CtrlRight"),
        "rightalt" | "altright" | "ralt" | "altgr" => Some("AltRight"),
        "rightshift" | "shiftright" | "rshift" => Some("ShiftRight"),
        "rightwin" | "metaright" => Some("MetaRight"),
        "win" | "metaleft" => Some("Meta"),
        "controlleft" => Some("Ctrl"),
        "shiftleft" => Some("Shift"),
        "altleft" => Some("Alt"),
        "up" => Some("ArrowUp"),
        "down" => Some("ArrowDown"),
        "left" => Some("ArrowLeft"),
        "right" => Some("ArrowRight"),
        _ => None,
    };
    if let Some(a) = alias {
        return a.into();
    }
    if name.len() == 1 {
        return name.to_uppercase();
    }
    if let Some(n) = low.strip_prefix('f').filter(|s| s.parse::<u32>().is_ok()) {
        return format!("F{n}");
    }
    if let Some((k, _)) = KEYS.iter().find(|(k, _)| k.to_lowercase() == low) {
        return (*k).into();
    }
    if let Some(n) = low.strip_prefix("numpad").filter(|s| s.len() == 1) {
        return format!("Numpad{n}");
    }
    name.into()
}

fn key_label(name: &str) -> String {
    match name {
        "CtrlRight" => "Ctrl phải",
        "AltRight" => "Alt phải",
        "ShiftRight" => "Shift phải",
        "MetaRight" => "Win phải",
        "ArrowUp" => "↑",
        "ArrowDown" => "↓",
        "ArrowLeft" => "←",
        "ArrowRight" => "→",
        "Semicolon" => ";",
        "Equal" => "=",
        "Comma" => ",",
        "Minus" => "-",
        "Period" => ".",
        "Slash" => "/",
        "Backquote" => "`",
        "BracketLeft" => "[",
        "Backslash" => "\\",
        "BracketRight" => "]",
        "Quote" => "'",
        "PageUp" => "Page Up",
        "PageDown" => "Page Down",
        "PrintScreen" => "PrtSc",
        "ScrollLock" => "Scroll Lock",
        other => other,
    }
    .into()
}

fn is_typing(name: &str) -> bool {
    let b = name.as_bytes();
    (b.len() == 1 && (b[0].is_ascii_uppercase() || b[0].is_ascii_digit()))
        || name.starts_with("Arrow")
        || name.starts_with("Numpad")
        || matches!(
            name,
            "Space" | "Enter" | "Tab" | "Backspace" | "Delete" | "Semicolon" | "Equal" | "Comma" | "Minus" | "Period" | "Slash"
                | "Backquote" | "BracketLeft" | "Backslash" | "BracketRight" | "Quote" | "Home" | "End" | "PageUp" | "PageDown"
                | "CapsLock" | "Insert"
        )
}

pub fn migrate(spec: &str) -> String {
    if spec == "RightCtrl" { "CtrlRight".into() } else { spec.into() }
}

pub fn parse(raw: &str) -> Result<Hotkey, String> {
    let spec = migrate(raw.trim());
    let mut parts: Vec<&str> = spec.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
    let Some(last) = parts.pop() else { return Err("Chưa có phím nào.".into()) };
    let key = canonical_key(last);
    let mut mods = Mods::default();
    for p in &parts {
        match p.to_lowercase().as_str() {
            "ctrl" | "control" => mods.ctrl = true,
            "shift" => mods.shift = true,
            "alt" => mods.alt = true,
            "win" | "meta" | "super" | "cmd" => mods.meta = true,
            _ => return Err(format!("Không hiểu phím bổ trợ \"{p}\".")),
        }
    }
    let Some(vk) = vk_of(&key) else { return Err(format!("Không hỗ trợ phím \"{key}\".")) };
    if key == "Escape" {
        return Err("Esc dùng để hủy — hãy chọn phím khác.".into());
    }
    let strong = mods.ctrl || mods.alt || mods.meta;
    let is_mod = SOLO.contains(&key.as_str()) || LEFT_MODS.contains(&key.as_str());
    if is_mod && !parts.is_empty() {
        return Err("Phím bổ trợ dùng một mình, không ghép với phím khác.".into());
    }
    if LEFT_MODS.contains(&key.as_str()) {
        let k = if key == "Meta" { "Win" } else { key.as_str() };
        return Err(format!("{k} trái dùng quá thường xuyên — hãy dùng phím bên phải (vd. Ctrl phải) hoặc một tổ hợp."));
    }
    if is_typing(&key) && !strong {
        return Err("Phím này dùng để gõ chữ — cần ghép thêm Ctrl, Alt hoặc Win.".into());
    }
    let mut names: Vec<&str> = vec![];
    if mods.ctrl { names.push("Ctrl") }
    if mods.shift { names.push("Shift") }
    if mods.alt { names.push("Alt") }
    if mods.meta { names.push("Win") }
    let canonical = names.iter().map(|s| s.to_string()).chain([key.clone()]).collect::<Vec<_>>().join("+");
    let label = names.iter().map(|s| s.to_string()).chain([key_label(&key)]).collect::<Vec<_>>().join(" + ");
    Ok(Hotkey { spec: canonical, label, vk, mods, solo: is_mod })
}

pub const SUGGESTIONS: &[(&str, &str)] = &[
    ("Ctrl+Space", "Phổ biến, dễ bấm"),
    ("CtrlRight", "Giữ một phím, không đụng phím tắt khác"),
    ("AltRight", "Một phím, tay phải"),
    ("Ctrl+Shift+Space", "Khi Ctrl+Space bị bộ gõ chiếm"),
    ("F9", "Một phím chức năng"),
    ("Ctrl+Alt+D", "Tổ hợp ít trùng"),
];

// ------------------------------------------------------------------ the hook
#[derive(Debug, Clone)]
pub enum Ev {
    /// index into the hotkey list
    Press(usize),
    Release(usize),
    /// a modifier required by hotkey `usize` went up while its key is still down
    ModUp(usize),
    /// another key went down while a single-modifier hotkey is held (Right Ctrl + C…)
    Other,
    Esc,
    /// digit 1…9 while a prompt is shown (0-based)
    Choice(usize),
    Menu,
    /// "quick edit": AI-edit the text on the clipboard
    Quick,
}

#[derive(Default)]
pub struct HookCfg {
    pub hotkeys: Vec<Hotkey>,
    pub menu: Option<Hotkey>,
    pub quick: Option<Hotkey>,
    pub capturing: bool,
    pub esc: bool,
    pub choices: usize,
}

struct Live {
    down: Vec<bool>,     // per hotkey: main key held
    swallowed: Vec<u32>, // vks whose key-down we ate → eat the key-up too
}

static CFG: OnceLock<Mutex<HookCfg>> = OnceLock::new();
static LIVE: OnceLock<Mutex<Live>> = OnceLock::new();
static TX: OnceLock<Mutex<Sender<Ev>>> = OnceLock::new();
/// dwExtraInfo of the keys FlowType itself injects (Ctrl+V, mask key) — the hook ignores them.
pub const OWN_INPUT: usize = 0x4654_0001;

pub fn cfg() -> std::sync::MutexGuard<'static, HookCfg> {
    CFG.get_or_init(|| Mutex::new(HookCfg::default())).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn set_hotkeys(list: Vec<Hotkey>) {
    let n = list.len();
    cfg().hotkeys = list;
    if let Some(l) = LIVE.get() {
        let mut l = l.lock().unwrap_or_else(|e| e.into_inner());
        l.down = vec![false; n];
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage, KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL,
        WM_KEYDOWN, WM_SYSKEYDOWN,
    };

    fn held(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }
    fn mods_now() -> Mods {
        Mods { ctrl: held(0x11), shift: held(0x10), alt: held(0x12), meta: held(0x5B) || held(0x5C) }
    }
    fn is_modifier(vk: u32) -> bool {
        matches!(vk, 0x10 | 0x11 | 0x12 | 0x5B | 0x5C | 0xA0..=0xA5)
    }
    fn mod_matches(m: &Mods, vk: u32) -> bool {
        match vk {
            0xA2 | 0xA3 | 0x11 => m.ctrl,
            0xA0 | 0xA1 | 0x10 => m.shift,
            0xA4 | 0xA5 | 0x12 => m.alt,
            0x5B | 0x5C => m.meta,
            _ => false,
        }
    }
    /// Alt/Win released right after a swallowed key would open the menu bar / Start:
    /// tap an unassigned key (vkE8, like AutoHotkey) so Windows sees a "combo".
    fn mask_key() {
        let k = |up: bool| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: 0xE8, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: OWN_INPUT } },
        };
        let seq = [k(false), k(true)];
        unsafe { SendInput(2, seq.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    }
    fn send(ev: Ev) {
        if let Some(tx) = TX.get() {
            let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send(ev);
        }
    }

    /// true = swallow the event
    fn handle(vk: u32, down: bool) -> bool {
        let c = match CFG.get().map(|m| m.try_lock()) {
            Some(Ok(c)) => c,
            _ => return false, // config being updated: let the key through
        };
        let mut l = LIVE.get().unwrap().lock().unwrap_or_else(|e| e.into_inner());
        if l.down.len() != c.hotkeys.len() {
            l.down = vec![false; c.hotkeys.len()];
        }
        if !down {
            if let Some(i) = l.swallowed.iter().position(|v| *v == vk) {
                l.swallowed.remove(i);
                for (i, hk) in c.hotkeys.iter().enumerate() {
                    if hk.vk == vk && l.down[i] {
                        l.down[i] = false;
                        send(Ev::Release(i));
                    }
                }
                return true;
            }
        }
        if c.capturing {
            for d in l.down.iter_mut() {
                *d = false;
            }
            return false;
        }
        let m = mods_now();
        let strong = m.ctrl || m.alt || m.meta;
        if down {
            if vk == 0x1B && c.esc && !strong {
                l.swallowed.push(vk);
                send(Ev::Esc);
                return true;
            }
            if c.choices > 0 && !strong {
                let n = if (0x31..=0x39).contains(&vk) { Some(vk - 0x31) } else if (0x61..=0x69).contains(&vk) { Some(vk - 0x61) } else { None };
                if let Some(n) = n.filter(|n| (*n as usize) < c.choices) {
                    l.swallowed.push(vk);
                    send(Ev::Choice(n as usize));
                    return true;
                }
            }
            let mut matched = false;
            let mut swallow = false;
            for (i, hk) in c.hotkeys.iter().enumerate() {
                if hk.vk != vk {
                    continue;
                }
                if l.down[i] {
                    matched = true; // auto-repeat
                    continue;
                }
                if !hk.solo && hk.mods != m {
                    continue;
                }
                matched = true;
                l.down[i] = true;
                send(Ev::Press(i));
                if !hk.solo {
                    swallow = true;
                }
            }
            if let Some(menu) = &c.menu {
                if menu.vk == vk && menu.mods == m && !matched {
                    matched = true;
                    swallow = true;
                    send(Ev::Menu);
                }
            }
            if let Some(q) = &c.quick {
                if q.vk == vk && q.mods == m && !matched {
                    matched = true;
                    swallow = true;
                    send(Ev::Quick);
                }
            }
            if swallow {
                if !l.swallowed.contains(&vk) {
                    l.swallowed.push(vk);
                }
                if (m.alt || m.meta) && !m.ctrl {
                    mask_key();
                }
                return true;
            }
            if matched {
                return false;
            }
            if !is_modifier(vk) && c.hotkeys.iter().enumerate().any(|(i, hk)| hk.solo && l.down[i]) {
                send(Ev::Other);
            }
            false
        } else {
            for (i, hk) in c.hotkeys.iter().enumerate() {
                if hk.vk == vk && l.down[i] {
                    l.down[i] = false;
                    send(Ev::Release(i));
                } else if l.down[i] && !hk.solo && is_modifier(vk) && mod_matches(&hk.mods, vk) {
                    send(Ev::ModUp(i)); // let go of Ctrl before Space → still means "done"
                }
            }
            false
        }
    }

    unsafe extern "system" fn proc(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if code >= 0 {
            let k = &*(lp as *const KBDLLHOOKSTRUCT);
            if k.dwExtraInfo != OWN_INPUT {
                let down = wp as u32 == WM_KEYDOWN || wp as u32 == WM_SYSKEYDOWN;
                if handle(k.vkCode, down) {
                    return 1;
                }
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wp, lp)
    }

    pub fn start(tx: Sender<Ev>) -> bool {
        let _ = TX.set(Mutex::new(tx));
        let _ = LIVE.set(Mutex::new(Live { down: vec![], swallowed: vec![] }));
        let _ = CFG.get_or_init(|| Mutex::new(HookCfg::default()));
        let (ok_tx, ok_rx) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("ft-keyhook".into())
            .spawn(move || unsafe {
                let h = SetWindowsHookExW(WH_KEYBOARD_LL, Some(proc), GetModuleHandleW(std::ptr::null()), 0);
                let _ = ok_tx.send(!h.is_null());
                if h.is_null() {
                    return;
                }
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            })
            .ok();
        ok_rx.recv().unwrap_or(false)
    }
}

pub use imp::start;
