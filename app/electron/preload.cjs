// Narrow, explicit bridge between renderers and the main process.
// Renderers never get Node access; they can only call these functions.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const LISTEN = new Set([
  "engine:start",
  "engine:stop",
  "engine:cancel",
  "hotkey:status",
  "polish:skip",
  "config:changed",
  "overlay:state",
  "overlay:level",
  "log:line",
  "ffmpeg:progress",
  "media:progress",
]);

contextBridge.exposeInMainWorld("flowtype", {
  getConfig: () => ipcRenderer.invoke("config:get"),
  setConfig: (patch) => ipcRenderer.invoke("config:set", patch),
  getApiKey: () => ipcRenderer.invoke("key:get"),
  setApiKey: (key) => ipcRenderer.invoke("key:set", key),
  getHotkeyStatus: () => ipcRenderer.invoke("hotkey:status"),
  setHotkey: (spec) => ipcRenderer.invoke("hotkey:set", spec),
  enableHotkey: (spec, on) => ipcRenderer.invoke("hotkey:enable", spec, !!on),
  removeHotkey: (spec) => ipcRenderer.invoke("hotkey:remove", spec),
  overlayPreview: () => ipcRenderer.invoke("overlay:preview"),
  overlayPlace: () => ipcRenderer.invoke("overlay:place"),
  overlayDrag: (phase) => ipcRenderer.send("overlay:drag", phase),
  metricsSummary: () => ipcRenderer.invoke("metrics:summary"),
  openMetrics: () => ipcRenderer.invoke("metrics:open"),
  clearMetrics: () => ipcRenderer.invoke("metrics:clear"),
  metricEvent: (ev) => ipcRenderer.send("metrics:event", ev),
  listKeys: () => ipcRenderer.invoke("keys:list"),
  setKeys: (list) => ipcRenderer.invoke("keys:set", list),
  getKeyState: () => ipcRenderer.invoke("keystate:get"),
  setKeyState: (state) => ipcRenderer.invoke("keystate:set", state),
  ffmpegStatus: () => ipcRenderer.invoke("ffmpeg:status"),
  ffmpegDownload: () => ipcRenderer.invoke("ffmpeg:download"),
  mediaPick: () => ipcRenderer.invoke("media:pick"),
  mediaOpen: (file) => ipcRenderer.invoke("media:open", file),
  mediaPrepare: (file, durationSec) => ipcRenderer.invoke("media:prepare", file, durationSec),
  mediaRead: (id, offset, count) => ipcRenderer.invoke("media:read", id, offset, count),
  mediaChunk: (id, startSec, durSec, index) => ipcRenderer.invoke("media:chunk", id, startSec, durSec, index),
  mediaRelease: (id) => ipcRenderer.invoke("media:release", id),
  mediaSave: (opts) => ipcRenderer.invoke("media:save", opts),
  pathForFile: (file) => webUtils.getPathForFile(file),
  captureHotkey: (on) => ipcRenderer.invoke("hotkey:capture", !!on),
  polishState: (state) => ipcRenderer.send("polish:state", state),
  polishAsk: (message, text) => ipcRenderer.invoke("polish:ask", message, text),
  insert: (payload) => ipcRenderer.invoke("insert:text", payload),
  copy: (text, html) => ipcRenderer.invoke("clipboard:write", text, html),
  sendState: (state) => ipcRenderer.send("engine:state", state),
  sendLevel: (level) => ipcRenderer.send("engine:level", level),
  overlayAction: (action) => ipcRenderer.send("overlay:action", action),
  overlayHotzone: (rect) => ipcRenderer.send("overlay:hotzone", rect),
  smokeResult: (result) => ipcRenderer.send("smoke:result", result),
  smokeAudio: () => ipcRenderer.invoke("smoke:audio"),
  log: (entry) => ipcRenderer.send("log:write", entry),
  getLogs: () => ipcRenderer.invoke("log:get"),
  openLogs: () => ipcRenderer.invoke("log:open"),
  on: (channel, cb) => {
    if (!LISTEN.has(channel)) return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
