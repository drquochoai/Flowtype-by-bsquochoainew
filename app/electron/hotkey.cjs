"use strict";
// Hotkey specs: "Ctrl+Shift+Space", "F9", "CtrlRight", "Ctrl+Alt+D" …
// Format: zero or more modifiers (Ctrl, Shift, Alt, Win) + ONE key named as in
// uiohook-napi's UiohookKey (A, 0, F9, Space, CtrlRight, NumpadAdd, Semicolon…).
//
// Each parsed hotkey carries:
//   accel — Electron accelerator for globalShortcut (swallows the key so it
//           doesn't also reach the focused app), or null for hook-only keys
//           (a single modifier such as Right Ctrl can't be a global shortcut);
//   key   — uiohook keycode of the main key (hold/release tracking);
//   mods  — required modifiers (exact match when detected through the hook).

const MOD_TOKENS = { Ctrl: "ctrl", Shift: "shift", Alt: "alt", Win: "meta" };
const MOD_ACCEL = { ctrl: "Control", shift: "Shift", alt: "Alt", meta: "Super" };
const MOD_ORDER = ["ctrl", "shift", "alt", "meta"];
const MOD_LABEL = { ctrl: "Ctrl", shift: "Shift", alt: "Alt", meta: "Win" };
// Keycodes (by UiohookKey name) that physically carry each modifier.
const MOD_KEYS = {
  ctrl: ["Ctrl", "CtrlRight"],
  shift: ["Shift", "ShiftRight"],
  alt: ["Alt", "AltRight"],
  meta: ["Meta", "MetaRight"],
};
// Allowed alone (right-hand modifiers are rarely used for shortcuts).
const SOLO_MODIFIERS = ["CtrlRight", "AltRight", "ShiftRight", "MetaRight"];
const LEFT_MODIFIERS = ["Ctrl", "Shift", "Alt", "Meta"];
// Keys that type text / move the caret: need Ctrl/Alt/Win, or every press would be eaten.
const TYPING =
  /^([A-Z0-9]|Space|Enter|Tab|Backspace|Delete|Semicolon|Equal|Comma|Minus|Period|Slash|Backquote|BracketLeft|Backslash|BracketRight|Quote|Arrow\w+|Numpad\w*|Home|End|PageUp|PageDown|CapsLock|Insert)$/;

const ACCEL_KEY = {
  Enter: "Enter", Space: "Space", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Semicolon: ";", Equal: "=", Comma: ",", Minus: "-", Period: ".", Slash: "/", Backquote: "`",
  BracketLeft: "[", Backslash: "\\", BracketRight: "]", Quote: "'",
  NumpadAdd: "numadd", NumpadSubtract: "numsub", NumpadMultiply: "nummult", NumpadDivide: "numdiv",
  NumpadDecimal: "numdec", CapsLock: "Capslock", ScrollLock: "Scrolllock", NumLock: "Numlock",
  PrintScreen: "PrintScreen",
};

const KEY_LABEL = {
  CtrlRight: "Ctrl phải", AltRight: "Alt phải", ShiftRight: "Shift phải", MetaRight: "Win phải",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Semicolon: ";", Equal: "=", Comma: ",", Minus: "-", Period: ".", Slash: "/", Backquote: "`",
  BracketLeft: "[", Backslash: "\\", BracketRight: "]", Quote: "'",
  PageUp: "Page Up", PageDown: "Page Down", PrintScreen: "PrtSc", ScrollLock: "Scroll Lock",
};

function accelKey(name) {
  if (/^([A-Z0-9]|F\d{1,2})$/.test(name)) return name;
  if (/^Numpad\d$/.test(name)) return "num" + name.slice(6);
  return ACCEL_KEY[name] || null;
}

const MOD_ALIASES = { ctrl: "Ctrl", control: "Ctrl", shift: "Shift", alt: "Alt", win: "Win", meta: "Win", super: "Win", cmd: "Win" };
const KEY_ALIASES = {
  esc: "Escape", return: "Enter", space: "Space", spacebar: "Space", del: "Delete", ins: "Insert",
  rightctrl: "CtrlRight", ctrlright: "CtrlRight", rctrl: "CtrlRight",
  rightalt: "AltRight", altright: "AltRight", ralt: "AltRight", altgr: "AltRight",
  rightshift: "ShiftRight", shiftright: "ShiftRight", rightwin: "MetaRight", win: "Meta",
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
};

/** Case-insensitive key name → exact UiohookKey name. */
function canonicalKey(name, UK) {
  const low = name.toLowerCase();
  if (KEY_ALIASES[low]) return KEY_ALIASES[low];
  if (UK) {
    const hit = Object.keys(UK).find((k) => k.toLowerCase() === low);
    if (hit) return hit;
  }
  return name.length === 1 ? name.toUpperCase() : name;
}

/** Old config ids → specs. */
function migrate(spec) {
  return spec === "RightCtrl" ? "CtrlRight" : spec;
}

/**
 * @returns {{spec:string,label:string,accel:string|null,key:number,mods:object,soloModifier:boolean,modKeys:number[]} | {error:string}}
 */
function parse(rawSpec, UK) {
  const spec = migrate(String(rawSpec || "").trim());
  const parts = spec.split("+").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { error: "Chưa có phím nào." };
  const keyName = canonicalKey(parts.pop(), UK);
  const mods = { ctrl: false, shift: false, alt: false, meta: false };
  for (const p of parts) {
    const m = MOD_TOKENS[MOD_ALIASES[p.toLowerCase()] || p];
    if (!m) return { error: `Không hiểu phím bổ trợ "${p}".` };
    mods[m] = true;
  }
  // Without the native hook (UK null) only accelerator-capable keys can work.
  if (UK && !Object.prototype.hasOwnProperty.call(UK, keyName)) return { error: `Không hỗ trợ phím "${keyName}".` };
  if (!UK && !accelKey(keyName)) return { error: "Phím này cần bộ bắt phím toàn cục (không tải được)." };
  if (keyName === "Escape") return { error: "Esc dùng để hủy — hãy chọn phím khác." };
  const anyStrongMod = mods.ctrl || mods.alt || mods.meta;
  const isModKey = SOLO_MODIFIERS.includes(keyName) || LEFT_MODIFIERS.includes(keyName);
  if (isModKey && parts.length) return { error: "Phím bổ trợ dùng một mình, không ghép với phím khác." };
  if (LEFT_MODIFIERS.includes(keyName)) {
    return { error: `${keyName === "Meta" ? "Win" : keyName} trái dùng quá thường xuyên — hãy dùng phím bên phải (vd. Ctrl phải) hoặc một tổ hợp.` };
  }
  if (TYPING.test(keyName) && !anyStrongMod) {
    return { error: "Phím này dùng để gõ chữ — cần ghép thêm Ctrl, Alt hoặc Win." };
  }
  const modList = MOD_ORDER.filter((m) => mods[m]);
  const ak = isModKey ? null : accelKey(keyName);
  const accel = ak ? [...modList.map((m) => MOD_ACCEL[m]), ak].join("+") : null;
  const canonical = [...modList.map((m) => MOD_LABEL[m]), keyName].join("+");
  const label = [...modList.map((m) => MOD_LABEL[m]), KEY_LABEL[keyName] || keyName].join(" + ");
  const modKeys = UK ? modList.flatMap((m) => MOD_KEYS[m].map((n) => UK[n])) : [];
  return { spec: canonical, label, accel, key: UK ? UK[keyName] : -1, mods, soloModifier: isModKey, modKeys };
}

/** Exact modifier match for hook-detected presses. */
function modsMatch(hk, e) {
  return (
    !!e.ctrlKey === hk.mods.ctrl && !!e.shiftKey === hk.mods.shift && !!e.altKey === hk.mods.alt && !!e.metaKey === hk.mods.meta
  );
}

const SUGGESTIONS = [
  { spec: "Ctrl+Space", note: "Phổ biến, dễ bấm" },
  { spec: "CtrlRight", note: "Giữ một phím, không đụng phím tắt khác" },
  { spec: "AltRight", note: "Một phím, tay phải" },
  { spec: "Ctrl+Shift+Space", note: "Khi Ctrl+Space bị bộ gõ chiếm" },
  { spec: "F9", note: "Một phím chức năng" },
  { spec: "Ctrl+Alt+D", note: "Tổ hợp ít trùng" },
];

module.exports = { parse, modsMatch, migrate, SUGGESTIONS };
