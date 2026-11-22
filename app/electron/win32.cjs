// Minimal Win32 bindings via koffi (prebuilt N-API, no compiler needed).
// Used for the focus guard in MASTER_PLAN ADR-004: snapshot the foreground
// window at hotkey-down, and refuse to paste if it changed before the final.
"use strict";

let api = null;

function load() {
  if (api || process.platform !== "win32") return api;
  const koffi = require("koffi");
  const user32 = koffi.load("user32.dll");
  api = {
    GetForegroundWindow: user32.func("intptr_t __stdcall GetForegroundWindow()"),
    GetWindowThreadProcessId: user32.func(
      "uint32_t __stdcall GetWindowThreadProcessId(intptr_t hWnd, _Out_ uint32_t *pid)",
    ),
  };
  return api;
}

/** Current foreground window handle as a string ("" if unavailable). */
function foreground() {
  const a = load();
  if (!a) return "";
  return String(a.GetForegroundWindow());
}

function pidOf(hwnd) {
  const a = load();
  if (!a || !hwnd) return 0;
  const out = [0];
  a.GetWindowThreadProcessId(Number(hwnd), out);
  return out[0] >>> 0;
}

/** TargetSnapshot: which window was focused when the user started talking. */
function snapshot() {
  const hwnd = foreground();
  const pid = pidOf(hwnd);
  return { hwnd, pid, isSelf: pid === process.pid, at: Date.now() };
}

module.exports = { load, foreground, pidOf, snapshot };
