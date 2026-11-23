// window.flowtype for Tauri: the same contract as electron/preload.cjs (branch electron)
// (see src/ui/bridge.d.ts), implemented over ONE Rust command `ipc(channel, args)`
// and ONE window event "ft" { channel, data }. The UI code is not changed.
// Extras: binary media reads (media_read / media_chunk), file drag & drop
// (WebView2 hides dropped-file paths → Tauri's native drop event gives them),
// and the Insights math (metrics.ts) on records loaded by Rust.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { FlowtypeBridge, MetricsResponse } from "./ui/bridge";
import { summarize, suggestions, report } from "./metrics";

const call = <T = any>(channel: string, ...args: unknown[]): Promise<T> => invoke<T>("ipc", { channel, args });
const send = (channel: string, ...args: unknown[]): void => {
  call(channel, ...args).catch((e) => console.warn(`[bridge] ${channel}:`, e));
};

const me = getCurrentWebviewWindow();
const listeners = new Map<string, Set<(data: any) => void>>();
void me.listen<{ channel: string; data: unknown }>("ft", (e) => {
  listeners.get(e.payload.channel)?.forEach((cb) => cb(e.payload.data));
});

// ---- drag & drop: native drop event → synthetic DOM drop with File objects we can map back to paths
const dropPaths = new WeakMap<File, string>();
if (me.label === "main") {
  let over: Element | null = null;
  const at = (p: { x: number; y: number }) => document.elementFromPoint(p.x / devicePixelRatio, p.y / devicePixelRatio);
  void me.onDragDropEvent((e) => {
    const p = e.payload;
    if (p.type === "over" || p.type === "enter") {
      const el = at(p.position);
      if (el !== over) {
        over?.dispatchEvent(new DragEvent("dragleave", { bubbles: true }));
        over = el;
      }
      el?.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true }));
    } else if (p.type === "leave") {
      over?.dispatchEvent(new DragEvent("dragleave", { bubbles: true }));
      over = null;
    } else if (p.type === "drop") {
      over = null;
      const el = at(p.position);
      if (!el || !p.paths.length) return;
      const dt = new DataTransfer();
      for (const path of p.paths) {
        const f = new File([], path.split(/[\\/]/).pop() || "file");
        dropPaths.set(f, path);
        dt.items.add(f);
      }
      // items.add() copies the File: map the copies too
      Array.from(dt.files).forEach((f, i) => dropPaths.set(f, p.paths[i]));
      el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    }
  });
}

const sniffMime = (u8: Uint8Array) => (u8[0] === 0x66 && u8[1] === 0x4c && u8[2] === 0x61 && u8[3] === 0x43 ? "audio/flac" : "audio/ogg");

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
  metricsSummary: async (): Promise<MetricsResponse> => {
    const r = await call<{ records: unknown[]; cfg: any; dir: string; enabled: boolean; version: string }>("metrics:load");
    const summary = summarize(r.records) as MetricsResponse["summary"];
    const sugg = suggestions(summary, r.cfg);
    const text = report(summary, r.cfg, sugg, { appName: "FlowType by bsquochoainew", version: r.version, platform: "Tauri 2 + WebView2" });
    return { summary, suggestions: sugg, report: text, dir: r.dir, enabled: r.enabled };
  },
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
  mediaRead: async (id, offset, count) => new Uint8Array(await invoke<ArrayBuffer>("media_read", { id, offset, count })),
  mediaChunk: async (id, startSec, durSec, index) => {
    const data = new Uint8Array(await invoke<ArrayBuffer>("media_chunk", { id, start: startSec, dur: durSec, index }));
    return { mime: sniffMime(data), data };
  },
  mediaRelease: (id) => call("media:release", id),
  mediaSave: (opts) => call("media:save", opts),
  pathForFile: (file) => dropPaths.get(file) ?? "",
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
