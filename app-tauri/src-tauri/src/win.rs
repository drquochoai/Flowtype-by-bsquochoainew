// Small Win32 helpers: focus guard, Ctrl+V, overlay window placement (physical px),
// full clipboard snapshot/restore, autostart (HKCU\…\Run).
#![allow(clippy::missing_safety_doc)]

use std::ffi::c_void;
use windows_sys::Win32::Foundation::{GlobalFree, HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard, SetClipboardData};
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, SetLayeredWindowAttributes, SetWindowLongPtrW,
    SetWindowPos, ShowWindow, GWL_EXSTYLE, LWA_ALPHA, SM_XVIRTUALSCREEN, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_SHOWNOACTIVATE,
    WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};

fn hwnd(h: isize) -> HWND {
    h as HWND
}

pub fn foreground() -> isize {
    unsafe { GetForegroundWindow() as isize }
}

pub fn pid_of(h: isize) -> u32 {
    let mut pid = 0u32;
    if h != 0 {
        unsafe { GetWindowThreadProcessId(hwnd(h), &mut pid) };
    }
    pid
}

fn key(vk: u16, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: crate::hotkey::OWN_INPUT } },
    }
}

/// Release stray modifiers (the hotkey may still be held), then Ctrl+V.
pub fn ctrl_v() -> u32 {
    ctrl_key(b'V')
}

/// Same for Ctrl+C (copy the selection of the focused app).
pub fn ctrl_c() -> u32 {
    ctrl_key(b'C')
}

/// Changes every time any app writes the clipboard.
pub fn clip_seq() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// Wait (max `max_ms`) until the user lets go of Ctrl/Shift/Alt/Win; true = released.
pub fn wait_mods_released(max_ms: u64) -> bool {
    let held = |vk: i32| unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 };
    let t0 = std::time::Instant::now();
    loop {
        if ![0x10, 0x11, 0x12, 0x5B, 0x5C].iter().any(|v| held(*v)) {
            return true;
        }
        if t0.elapsed().as_millis() as u64 >= max_ms {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
}

fn ctrl_key(c: u8) -> u32 {
    let v = c as u16;
    let seq = [
        key(VK_SHIFT, true),
        key(VK_MENU, true),
        key(VK_LWIN, true),
        key(VK_RWIN, true),
        key(VK_CONTROL, false),
        key(v, false),
        key(v, true),
        key(VK_CONTROL, true),
    ];
    unsafe { SendInput(seq.len() as u32, seq.as_ptr(), std::mem::size_of::<INPUT>() as i32) }
}

/// Overlay window style, done here and NOT through Tauri's set_ignore_cursor_events:
/// that re-applies tao's whole flag set (it believes the window is hidden → hides it,
/// and drops WS_EX_NOACTIVATE). Never takes focus; layered (alpha 255) so that
/// WS_EX_TRANSPARENT makes it click-through.
pub fn overlay_style(h: isize, click_through: bool) {
    unsafe {
        let ex = GetWindowLongPtrW(hwnd(h), GWL_EXSTYLE);
        let mut n = (ex | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED) as isize) & !(WS_EX_APPWINDOW as isize);
        if click_through {
            n |= WS_EX_TRANSPARENT as isize;
        } else {
            n &= !(WS_EX_TRANSPARENT as isize);
        }
        if n != ex {
            SetWindowLongPtrW(hwnd(h), GWL_EXSTYLE, n);
        }
        if ex & WS_EX_LAYERED as isize == 0 {
            SetLayeredWindowAttributes(hwnd(h), 0, 255, LWA_ALPHA);
        }
    }
}

pub fn cursor() -> (i32, i32) {
    let mut p = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut p) };
    (p.x, p.y)
}

#[derive(Clone, Copy, Debug)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

fn monitor_info(mon: *mut c_void) -> (Rect, f64) {
    unsafe {
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        GetMonitorInfoW(mon, &mut mi);
        let r = mi.rcWork;
        let (mut dx, mut dy) = (96u32, 96u32);
        GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy);
        (Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }, dx.max(48) as f64 / 96.0)
    }
}

/// Work area (physical px) + scale of the monitor under a point.
pub fn work_area_at(x: i32, y: i32) -> (Rect, f64) {
    unsafe { monitor_info(MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST)) }
}

/// Work area (physical px) of the monitor a window is on.
pub fn work_area_of(h: isize) -> (Rect, f64) {
    unsafe { monitor_info(MonitorFromWindow(hwnd(h), MONITOR_DEFAULTTONEAREST)) }
}

pub fn virtual_left() -> i32 {
    unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) }
}

pub fn window_rect(h: isize) -> Rect {
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    unsafe { GetWindowRect(hwnd(h), &mut r) };
    Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }
}

pub fn window_scale(h: isize) -> f64 {
    let d = unsafe { GetDpiForWindow(hwnd(h)) };
    if d == 0 { 1.0 } else { d as f64 / 96.0 }
}

/// Move/resize without activating; topmost; shows the window if hidden.
pub fn place(h: isize, r: Rect) {
    let topmost = -1isize as HWND;
    unsafe { SetWindowPos(hwnd(h), topmost, r.x, r.y, r.w, r.h, SWP_NOACTIVATE | SWP_SHOWWINDOW) };
}

/// Move only (drag): asynchronous so the caller never waits for the UI thread.
pub fn move_to(h: isize, x: i32, y: i32) {
    let topmost = -1isize as HWND;
    unsafe { SetWindowPos(hwnd(h), topmost, x, y, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS) };
}

pub fn show_no_activate(h: isize) {
    unsafe { ShowWindow(hwnd(h), SW_SHOWNOACTIVATE) };
}

// ------------------------------------------------------------------ clipboard
fn open_clip(owner: isize) -> bool {
    for _ in 0..20 {
        if unsafe { OpenClipboard(hwnd(owner)) } != 0 {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    false
}

pub struct ClipSnap {
    pub items: Vec<(u32, Vec<u8>)>,
    pub bytes: usize,
}

/// Formats stored as GDI objects / owner-drawn / private handles can't be copied as bytes.
fn copyable(fmt: u32) -> bool {
    !matches!(fmt, 2 | 3 | 9 | 14 | 0x80 | 0x82 | 0x83 | 0x8E | 0x200..=0x3FF)
}

/// Copy every (memory-based) format on the clipboard, max 32 MB in total.
pub fn clip_snapshot(owner: isize) -> Option<ClipSnap> {
    const MAX: usize = 32 * 1024 * 1024;
    if !open_clip(owner) {
        return None;
    }
    let mut items = vec![];
    let mut total = 0usize;
    unsafe {
        let mut fmt = 0u32;
        loop {
            fmt = EnumClipboardFormats(fmt);
            if fmt == 0 {
                break;
            }
            if !copyable(fmt) {
                continue;
            }
            let h = GetClipboardData(fmt);
            if h.is_null() {
                continue;
            }
            let size = GlobalSize(h as _);
            if size == 0 || total + size > MAX {
                continue;
            }
            let p = GlobalLock(h as _);
            if p.is_null() {
                continue;
            }
            let bytes = std::slice::from_raw_parts(p as *const u8, size).to_vec();
            GlobalUnlock(h as _);
            total += size;
            items.push((fmt, bytes));
        }
        CloseClipboard();
    }
    Some(ClipSnap { items, bytes: total })
}

pub fn clip_restore(owner: isize, snap: &ClipSnap) -> bool {
    if !open_clip(owner) {
        return false;
    }
    unsafe {
        EmptyClipboard();
        for (fmt, data) in &snap.items {
            let h = GlobalAlloc(GMEM_MOVEABLE, data.len());
            if h.is_null() {
                continue;
            }
            let p = GlobalLock(h);
            if p.is_null() {
                GlobalFree(h);
                continue;
            }
            std::ptr::copy_nonoverlapping(data.as_ptr(), p as *mut u8, data.len());
            GlobalUnlock(h);
            if SetClipboardData(*fmt, h as _).is_null() {
                GlobalFree(h);
            }
        }
        CloseClipboard();
    }
    true
}

// ------------------------------------------------------------------ autostart
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
pub const RUN_NAME: &str = "FlowType by bsquochoainew (Tauri)";

pub fn set_autostart(on: bool) -> bool {
    let sub = wide(RUN_KEY);
    let name = wide(RUN_NAME);
    unsafe {
        if on {
            let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
            let val = wide(&format!("\"{exe}\" --hidden"));
            RegSetKeyValueW(HKEY_CURRENT_USER, sub.as_ptr(), name.as_ptr(), REG_SZ, val.as_ptr() as *const c_void, (val.len() * 2) as u32) == 0
        } else {
            let r = RegDeleteKeyValueW(HKEY_CURRENT_USER, sub.as_ptr(), name.as_ptr());
            r == 0 || r == 2 // ERROR_FILE_NOT_FOUND = already off
        }
    }
}
