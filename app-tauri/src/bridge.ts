// window.flowtype for Tauri: the same contract as app/electron/preload.cjs
// (see app/src/bridge.d.ts), implemented over ONE Rust command `ipc(channel, args)`
// and ONE window event "ft" { channel, data }. The UI code is not changed.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { FlowtypeBridge } from "../../app/src/bridge";

const call = <T = any>(channel: string, ...args: unknown[]): Promise<T> => invoke<T>("ipc", { channel, args });
const send = (channel: string, ...args: unknown[]): void => {
  call(channel, ...args).catch((e) => console.warn(`[bridge] ${channel}:`, e));
};

const listeners = new Map<string, Set<(data: any) => void>>();
void getCurrentWebviewWindow().listen<{ channel: string; data: unknown }>("ft", (e) => {
  listeners.get(e.payload.channel)?.forEach((cb) => cb(e.payload.data));
});

const bridge: FlowtypeBridge = {
  getConfig: () => call("config:get"),
  setConfig: (patch) => call("config:set", patch),
  getApiKey: () => call("key:get"),
  setApiKey: (key) => call("key:set", key),
  getHotkeyStatus: () => call("hotkey:status"),
  setHotkey: (spec) => call("hotkey:set", spec),
  enableHotkey: (spec, on) => call("hotkey:enable", spec, !!on),
  removeHotkey: (spec) => call("hotkey:remove", spec),
  overlayPreview: () => call("overlay:preview"),
  overlayPlace: () => call("overlay:place"),
  overlayDrag: (phase) => send("overlay:drag", phase),
  metricsSummary: () => call("metrics:summary"),
  openMetrics: () => call("metrics:open"),
  clearMetrics: () => call("metrics:clear"),
  metricEvent: (ev) => send("metrics:event", ev),
  listKeys: () => call("keys:list"),
  setKeys: (list) => call("keys:set", list),
  getKeyState: () => call("keystate:get"),
  setKeyState: (state) => call("keystate:set", state),
  ffmpegStatus: () => call("ffmpeg:status"),
  ffmpegDownload: () => call("ffmpeg:download"),
  mediaPick: () => call("media:pick"),
  mediaOpen: (file) => call("media:open", file),
  mediaPrepare: (file, durationSec) => call("media:prepare", file, durationSec),
  mediaRead: async (id, offset, count) => new Uint8Array(await call<number[]>("media:read", id, offset, count)),
  mediaChunk: (id, startSec, durSec, index) => call("media:chunk", id, startSec, durSec, index),
  mediaRelease: (id) => call("media:release", id),
  mediaSave: (opts) => call("media:save", opts),
  pathForFile: () => "", // WebView2 does not expose dropped-file paths; the picker is used instead
  captureHotkey: (on) => call("hotkey:capture", !!on),
  polishState: (state) => send("polish:state", state),
  polishAsk: (message, text) => call("polish:ask", message, text),
  insert: (payload) => call("insert:text", payload),
  copy: (text, html) => call("clipboard:write", text, html ?? null),
  sendState: (state) => send("engine:state", state),
  sendLevel: (level) => send("engine:level", level),
  overlayAction: (action) => send("overlay:action", action),
  overlayHotzone: (rect) => send("overlay:hotzone", rect),
  smokeResult: (result) => send("smoke:result", result),
  smokeAudio: async () => null,
  log: (entry) => send("log:write", entry),
  getLogs: () => call("log:get"),
  openLogs: () => call("log:open"),
  on: (channel, cb) => {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  },
};

window.flowtype = bridge;
