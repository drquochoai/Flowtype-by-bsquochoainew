// Structured step-by-step log for every dictation.
// Each entry carries the dictation id (#n) and ms since that dictation began,
// is printed to DevTools, and is shipped to the main process which appends it
// to %APPDATA%\FlowType\logs\flowtype-YYYY-MM-DD.log and shows it in the UI.
//
// Privacy (MASTER_PLAN ADR-003): transcript text is NOT logged unless the user
// turns on "log text"; by default only lengths/word counts are written.
// The API key is never logged.

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogSrc = "engine" | "live" | "audio" | "ui" | "main" | "polish";

export interface LogEntry {
  at: string;
  id: number;
  ms: number;
  level: LogLevel;
  src: LogSrc;
  msg: string;
  data?: Record<string, unknown>;
}

let dictId = 0;
let dictStart = 0;
let logText = false;

export function setLogText(on: boolean): void {
  logText = on;
}

/** Text for the log: content only when the user opted in, else its size. */
export function redact(text: string | undefined | null): string {
  const t = text ?? "";
  if (logText) return JSON.stringify(t);
  return `<${t.length} ký tự>`;
}

/** Mark the start of a new dictation; following entries are relative to it. */
export function beginDictation(): number {
  dictId++;
  dictStart = performance.now();
  return dictId;
}

export function formatEntry(e: LogEntry): string {
  const time = e.at.slice(11, 23);
  const id = e.id ? `#${e.id}` : "#-";
  const ms = e.id ? `+${String(e.ms).padStart(5)}ms` : "         ";
  const data = e.data && Object.keys(e.data).length ? " " + safeJson(e.data) : "";
  return `${time} ${id} ${ms} [${e.src}] ${e.level.toUpperCase().padEnd(5)} ${e.msg}${data}`;
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, val) => (val instanceof Error ? { name: val.name, message: val.message } : val));
  } catch {
    return String(v);
  }
}

function emit(level: LogLevel, src: LogSrc, msg: string, data?: Record<string, unknown>): void {
  const e: LogEntry = {
    at: new Date().toISOString(),
    id: dictId,
    ms: dictStart ? Math.round(performance.now() - dictStart) : 0,
    level,
    src,
    msg,
    data,
  };
  const line = formatEntry(e);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
  try {
    window.flowtype?.log(e);
  } catch {
    /* logging must never break the engine */
  }
}

export const log = {
  debug: (src: LogSrc, msg: string, data?: Record<string, unknown>) => emit("debug", src, msg, data),
  info: (src: LogSrc, msg: string, data?: Record<string, unknown>) => emit("info", src, msg, data),
  warn: (src: LogSrc, msg: string, data?: Record<string, unknown>) => emit("warn", src, msg, data),
  error: (src: LogSrc, msg: string, data?: Record<string, unknown>) => emit("error", src, msg, data),
};

/** Capture anything that escapes try/catch so it shows up in the log file. */
export function installGlobalErrorLogging(src: LogSrc): void {
  window.addEventListener("error", (ev) =>
    // Chromium layout notice (harmless, frequent with web components) — not an app error
    /ResizeObserver loop/.test(ev.message) ? undefined :
    log.error(src, "Lỗi không bắt được", { message: ev.message, file: ev.filename, line: ev.lineno }),
  );
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev.reason as { message?: string; stack?: string } | undefined;
    log.error(src, "Promise bị reject không xử lý", { message: r?.message ?? String(ev.reason), stack: r?.stack?.split("\n").slice(0, 4).join(" | ") });
  });
}
