// Types for the preload bridge (electron/preload.cjs).

export interface AppConfig {
  /** every enabled combo starts a dictation */
  hotkeys: string[];
  /** combos the user added (listed next to the suggestions) */
  hotkeysCustom: string[];
  mode: "hold" | "toggle";
  autoPaste: boolean;
  trailingSpace: boolean;
  silenceFilter: boolean;
  sound: boolean;
  restoreClipboard: boolean;
  autostart: boolean;
  model: string;
  advanced: boolean;
  transcribeMode: "SMART" | "VERBATIM";
  vocab: string;
  deviceId: string;
  consent: boolean;
  logText: boolean;
  /** ms of audio still captured after the hotkey is released. */
  tailMs: number;
  polish: boolean;
  polishModel: string;
  /** AI-edit models in priority order (polishModel = first) */
  polishChain: string[];
  /** models sent the text at the same time (1–3); first good answer wins */
  polishParallel: number;
  polishThinking: boolean;
  /** "" = built-in default prompt. */
  polishPrompt: string;
  /** layout of the AI-edited text */
  polishFormat: "rich" | "markdown" | "plain";
  /** AI-edit output language: "keep" or a code from src/engine/langs.ts */
  polishLang: string;
  /** languages offered by the overlay chips / quick menu / tray */
  quickLangs: string[];
  /** opens the output-mode quick menu; "" = off */
  menuHotkey: string;
  /** AI-edits the clipboard text and pastes it; "" = off. Only the Tauri build has it. */
  quickEditHotkey?: string;
  micWarm: "off" | "smart" | "always";
  micWarmSec: number;
  overlayPos: "bottom-center" | "bottom-left" | "bottom-right" | "top-center" | "top-left" | "top-right" | "custom";
  overlayMargin: number;
  overlayX: number;
  overlayY: number;
  overlayStyle: "full" | "compact";
  metrics: boolean;
  ffmpegPath: string;
  liveTpm: number;
  mediaShare: number;
  mediaWorkers: number;
  mediaModel: string;
  mediaFallback: string[];
  mediaChunkMin: number;
  mediaSpeakers: boolean;
  translateModel: string;
  translateLang: string;
  subMaxChars: number;
}

export interface HotkeyOption {
  spec: string;
  label: string;
  note: string;
  custom: boolean;
  enabled: boolean;
  /** how an enabled combo is detected; null when disabled */
  via: "shortcut" | "hook" | "contested" | "none" | null;
}

export interface OverlayLayout {
  v: "top" | "bottom";
  h: "left" | "center" | "right";
  compact: boolean;
}

export interface Suggestion {
  level: "good" | "info" | "warn";
  title: string;
  detail: string;
  patch?: Partial<AppConfig>;
}

export interface Stat {
  n: number;
  p50: number;
  p90: number;
  max: number;
  avg: number;
}

export interface MetricsSummary {
  dictations: number;
  since: string | null;
  until: string | null;
  outcomes: Record<string, number>;
  words: number;
  keyToMic: Stat | null;
  keyToMicWarm: Stat | null;
  keyToMicCold: Stat | null;
  micOpenCold: Stat | null;
  warmRate: number | null;
  connect: Stat | null;
  finalize: Stat | null;
  paste: Stat | null;
  polish: Stat | null;
  polishFailed: number;
  polishRuns: number;
  errors: Record<string, number>;
  appErrors: number;
  /** total recorded speech (ms) */
  speakMs: number;
  /** words per minute of recorded speech */
  wpm: number | null;
  /** release → text inserted (finalize + AI edit + paste) */
  wait: Stat | null;
  /** newest first */
  recent: RecentDictation[];
}

export interface RecentDictation {
  at: string;
  outcome: string;
  words: number;
  capturedMs?: number;
  keyToMicMs?: number;
  micWarm: boolean;
  connectMs?: number;
  finalizeMs?: number;
  /** null = AI edit off, -1 = failed */
  polishMs: number | null;
  pasteMs?: number;
  error: string | null;
}

export interface MetricsResponse {
  summary: MetricsSummary;
  suggestions: Suggestion[];
  report: string;
  dir: string;
  enabled: boolean;
}

export interface LogLine {
  level: "debug" | "info" | "warn" | "error";
  line: string;
}

export interface HotkeyStatus {
  ok: boolean;
  /** works, but with a caveat (e.g. another app also receives the key) */
  warn?: boolean;
  message: string;
}

export interface PublicConfig {
  config: AppConfig;
  hasKey: boolean;
  keyHint: string;
  /** all enabled combos joined with " / " */
  hotkeyLabel: string;
  hotkeyLabels: string[];
  hotkeyOptions: HotkeyOption[];
  hotkeyStatus: HotkeyStatus;
  /** why the quick-menu hotkey could not be registered ("" = fine) */
  menuHotkeyError: string;
  /** why the quick-edit hotkey could not be registered ("" = fine; Tauri only) */
  quickEditHotkeyError?: string;
  /** number of settings restored at start after an old FlowType build overwrote config.json */
  configRecovered: number;
  appName: string;
  appAuthor: string;
  version: string;
  packaged: boolean;
  native: { hook: boolean; win32: boolean };
  logDir: string;
  metricsDir: string;
}

export interface OverlayState {
  kind: "listening" | "finalizing" | "polishing" | "empty" | "error" | "action" | "cancelled" | "copied" | "placing" | "menu" | "hidden" | "polishfail";
  /** output mode: current id + the ids offered ("raw" | "keep" | language code) */
  out?: { mode: string; modes: string[] };
  layout?: OverlayLayout;
  thinking?: boolean;
  text?: string;
  preview?: string;
  message?: string;
  words?: number;
  /** listening only: false while the mic is still opening (don't speak yet). */
  micLive?: boolean;
}

export interface StoredKey {
  id: string;
  key: string;
  label: string;
  enabled: boolean;
}

export interface FfmpegInfo {
  ok: boolean;
  path?: string;
  version?: string;
  source?: "custom" | "app" | "path";
  error?: string;
}

export interface MediaInfo {
  path: string;
  name: string;
  dir: string;
  bytes: number;
  durationSec: number;
  audio: string;
  video: string | null;
}

export interface FlowtypeBridge {
  getConfig(): Promise<PublicConfig>;
  setConfig(patch: Partial<AppConfig>): Promise<PublicConfig>;
  getApiKey(): Promise<string>;
  setApiKey(key: string): Promise<PublicConfig>;
  getHotkeyStatus(): Promise<HotkeyStatus>;
  setHotkey(spec: string): Promise<{ ok: boolean; error?: string; config?: PublicConfig }>;
  enableHotkey(spec: string, on: boolean): Promise<{ ok: boolean; error?: string; config?: PublicConfig }>;
  removeHotkey(spec: string): Promise<{ ok: boolean; error?: string; config?: PublicConfig }>;
  overlayPreview(): Promise<boolean>;
  overlayPlace(): Promise<boolean>;
  overlayDrag(phase: "start" | "end"): void;
  metricsSummary(): Promise<MetricsResponse>;
  openMetrics(): Promise<string>;
  clearMetrics(): Promise<boolean>;
  metricEvent(
    ev:
      | { kind: "app-error"; message: string }
      | { kind: "media-job"; engine: string; ok: boolean; audioSec: number; ms: number; cues: number; tokens: number; keys: number; model?: string; error?: string },
  ): void;
  listKeys(): Promise<StoredKey[]>;
  setKeys(list: { key: string; label: string; enabled: boolean }[]): Promise<StoredKey[]>;
  getKeyState(): Promise<unknown>;
  setKeyState(state: unknown): Promise<boolean>;
  ffmpegStatus(): Promise<FfmpegInfo>;
  ffmpegDownload(): Promise<FfmpegInfo>;
  mediaPick(): Promise<string | null>;
  mediaOpen(file: string): Promise<MediaInfo>;
  mediaPrepare(file: string, durationSec: number): Promise<{ id: string; samples: number }>;
  mediaRead(id: string, offset: number, count: number): Promise<Uint8Array>;
  mediaChunk(id: string, startSec: number, durSec: number, index: number): Promise<{ mime: string; data: Uint8Array }>;
  mediaRelease(id: string): Promise<void>;
  mediaSave(opts: { defaultPath: string; content: string; filters: { name: string; extensions: string[] }[] }): Promise<string | null>;
  pathForFile(file: File): string;
  captureHotkey(on: boolean): Promise<HotkeyStatus>;
  polishState(state: { active: boolean; origin: string; text?: string; thinking?: boolean; status?: string }): void;
  insert(payload: unknown): Promise<{ status: string }>;
  /** html: rich version put on the clipboard alongside the text */
  copy(text: string, html?: string): Promise<boolean>;
  sendState(state: unknown): void;
  sendLevel(level: number): void;
  overlayAction(action: "paste" | "copy" | "dismiss" | "place-done" | "place-cancel" | "menu-close" | "pf-retry" | "pf-raw" | "pf-dismiss" | `mode:${string}`): void;
  /** AI edit failed: ask the user on the overlay (Esc = "raw"; new dictation / 60 s = "dismiss"). */
  polishAsk(message: string, text: string): Promise<"retry" | "raw" | "dismiss">;
  /** chips area (window DIP) that takes the mouse while the pill is click-through; null = none */
  overlayHotzone(rect: { x: number; y: number; w: number; h: number } | null): void;
  smokeResult(result: unknown): void;
  smokeAudio(): Promise<{ rate: number; pcm: ArrayBuffer } | null>;
  log(entry: unknown): void;
  getLogs(): Promise<LogLine[]>;
  openLogs(): Promise<string>;
  on(channel: string, cb: (data: any) => void): () => void;
}

declare global {
  interface Window {
    flowtype?: FlowtypeBridge;
  }
}
