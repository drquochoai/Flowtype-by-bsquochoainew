// Multi-key pool for AI Studio keys.
//
// Google applies rate limits PER PROJECT and PER MODEL (RPM, TPM, RPD). Each
// key here is assumed to belong to its own project. For every (key, model)
// pair we remember whether it is cooling down and why:
//
//   429 + quotaId "...PerDay..."      → exhausted until midnight Pacific (RPD reset)
//   429 + "...PerMinute..." / other   → cool down retryDelay (or 60 s), doubling on repeats
//   400 API_KEY_INVALID / 401 / 403   → the key is disabled (status "invalid") until re-checked
//   5xx / network                     → not the key's fault: no penalty, caller retries
//
// Requests rotate round-robin over the keys that are free for that model. When
// every key is exhausted for a model, `run()` moves to the next model of the
// chain; when everything is exhausted it either waits (minute cool-downs, if
// the caller allows) or throws QuotaError with the earliest retry time.
// State (no secrets — keys are identified by a hash) survives restarts.
//
// It also tracks Live-model token usage per key (sliding 60 s window) so file
// jobs can be limited to a share of the TPM and never starve dictation.

import { log } from "./log";

export interface PoolKey {
  id: string;
  key: string;
  label: string;
  enabled: boolean;
}

export interface Lease {
  id: string;
  key: string;
  label: string;
}

type Reason = "minute" | "day" | "other";
interface ModelState {
  until: number; // cool-down end (epoch ms); 0 = free
  reason?: Reason;
  strikes: number; // consecutive quota hits (backoff)
  day: string; // Pacific date of `count`
  count: number; // successful requests that Pacific day
  lastError?: string;
}
interface KeyState {
  invalid?: string; // reason the key was rejected
  checkedAt?: number;
  models: Record<string, ModelState>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

export class QuotaError extends Error {
  constructor(
    message: string,
    readonly retryAt: number,
  ) {
    super(message);
  }
}

export type FailKind = "minute" | "day" | "key" | "transient" | "fatal";

// ---------------------------------------------------------------- Pacific time
function pacificParts(t = Date.now()) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, secs: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) };
}
export const pacificDay = () => pacificParts().date;
/** Epoch ms of the next midnight in America/Los_Angeles (when RPD quotas reset). */
export function nextPacificMidnight(t = Date.now()): number {
  return t + (86400 - pacificParts(t).secs) * 1000 + 5000;
}

// ---------------------------------------------------------------- error classification
function parseDelay(s: unknown): number {
  const m = String(s ?? "").match(/([\d.]+)s/);
  return m ? Math.ceil(Number(m[1]) * 1000) : 0;
}

/** Decide what an API error means for the key that produced it. */
export function classify(status: number, body: any): { kind: FailKind; retryMs: number; detail: string } {
  const err = body?.error ?? {};
  const msg = String(err.message ?? body?.message ?? "");
  const details: any[] = Array.isArray(err.details) ? err.details : [];
  const reason = details.map((d) => d?.reason).find(Boolean) ?? "";
  if (status === 429 || err.status === "RESOURCE_EXHAUSTED") {
    const quotaIds = details.flatMap((d) => (d?.violations ?? []).map((v: any) => String(v?.quotaId ?? "")));
    const retry = details.map((d) => parseDelay(d?.retryDelay)).find((x) => x > 0) ?? 0;
    const perDay = quotaIds.some((q) => /PerDay/i.test(q)) || /per day|daily/i.test(msg);
    return perDay
      ? { kind: "day", retryMs: 0, detail: quotaIds.find((q) => /PerDay/i.test(q)) || "hết lượt trong ngày" }
      : { kind: "minute", retryMs: retry || 60000, detail: quotaIds[0] || "hết lượt/phút" };
  }
  if (status === 401 || status === 403 || reason === "API_KEY_INVALID" || /API key (not valid|expired)|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
    return { kind: "key", retryMs: 0, detail: msg.slice(0, 120) || `HTTP ${status}` };
  }
  if (status >= 500 || status === 0) return { kind: "transient", retryMs: 0, detail: msg.slice(0, 120) || `HTTP ${status}` };
  return { kind: "fatal", retryMs: 0, detail: msg.slice(0, 160) || `HTTP ${status}` };
}

/** Same, for a Live WebSocket close/connect failure message. */
export function classifyLive(message: string): FailKind {
  if (/quota|exhaust|429|rate limit|too many/i.test(message)) return /day|daily/i.test(message) ? "day" : "minute";
  if (/api key|permission|unauth|1008/i.test(message)) return "key";
  return "transient";
}

const fmtTime = (t: number) => new Date(t).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- pool
export interface KeyStatusView {
  id: string;
  label: string;
  hint: string;
  enabled: boolean;
  invalid?: string;
  today: number;
  /** models currently cooling down on this key */
  cooling: { model: string; until: number; reason: Reason; error?: string }[];
}

class KeyPool {
  private keys: PoolKey[] = [];
  private state: Record<string, KeyState> = {};
  private rr = new Map<string, number>(); // round-robin cursor per model
  private listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private persist: ((s: unknown) => void) | null = null;
  // Live token usage per key: [time, tokens, kind]
  private liveUse = new Map<string, { t: number; tok: number; job: boolean }[]>();

  setKeys(keys: PoolKey[]): void {
    this.keys = keys;
    this.changed(false);
  }

  setState(state: unknown, persist: (s: unknown) => void): void {
    this.state = state && typeof state === "object" ? (state as Record<string, KeyState>) : {};
    this.persist = persist;
    this.changed(false);
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private changed(save = true): void {
    for (const cb of this.listeners) cb();
    if (!save || !this.persist) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.persist?.(this.state), 800);
  }

  get count(): number {
    return this.keys.filter((k) => k.enabled).length;
  }

  private ks(id: string): KeyState {
    return (this.state[id] ??= { models: {} });
  }
  private ms(id: string, model: string): ModelState {
    const k = this.ks(id);
    const m = (k.models[model] ??= { until: 0, strikes: 0, day: pacificDay(), count: 0 });
    const today = pacificDay();
    if (m.day !== today) {
      m.day = today;
      m.count = 0;
      if (m.reason === "day") m.until = 0;
    }
    return m;
  }

  private usable(k: PoolKey, model: string, now = Date.now()): boolean {
    return k.enabled && !this.state[k.id]?.invalid && this.ms(k.id, model).until <= now;
  }

  available(model: string): PoolKey[] {
    const now = Date.now();
    return this.keys.filter((k) => this.usable(k, model, now));
  }

  /** Next key for `model` (round-robin), or null when all are exhausted/cooling. */
  acquire(model: string, exclude: Set<string> = new Set()): Lease | null {
    const free = this.available(model).filter((k) => !exclude.has(k.id));
    if (!free.length) return null;
    const i = (this.rr.get(model) ?? 0) % free.length;
    this.rr.set(model, i + 1);
    const k = free[i];
    return { id: k.id, key: k.key, label: k.label || `…${k.key.slice(-4)}` };
  }

  /** Any enabled valid key regardless of model cooling (model list, key checks). */
  any(): Lease | null {
    const k = this.keys.find((x) => x.enabled && !this.state[x.id]?.invalid) ?? this.keys.find((x) => x.enabled);
    return k ? { id: k.id, key: k.key, label: k.label } : null;
  }

  success(lease: Lease, model: string): void {
    const m = this.ms(lease.id, model);
    m.count++;
    m.strikes = 0;
    m.lastError = undefined;
    if (m.until && m.until <= Date.now()) m.until = 0;
    this.changed();
  }

  /** Record a failure; returns how the caller should proceed. */
  fail(lease: Lease, model: string, kind: FailKind, retryMs = 0, detail = ""): FailKind {
    const now = Date.now();
    if (kind === "key") {
      this.ks(lease.id).invalid = detail || "Key bị từ chối";
      log.warn("ui", "Key bị từ chối → tạm loại khỏi vòng quay", { key: lease.label, detail });
    } else if (kind === "day") {
      const m = this.ms(lease.id, model);
      m.until = nextPacificMidnight(now);
      m.reason = "day";
      m.lastError = detail;
      log.warn("ui", "Key hết lượt trong ngày cho model → chuyển key", { key: lease.label, model, until: fmtTime(m.until) });
    } else if (kind === "minute") {
      const m = this.ms(lease.id, model);
      m.strikes++;
      const backoff = Math.min(15 * 60000, Math.max(retryMs || 60000, 60000 * 2 ** (m.strikes - 1)));
      m.until = now + backoff;
      m.reason = "minute";
      m.lastError = detail;
      log.warn("ui", "Key chạm giới hạn/phút → nghỉ rồi thử lại", { key: lease.label, model, seconds: Math.round(backoff / 1000) });
    } else {
      return kind;
    }
    this.changed();
    return kind;
  }

  /** Earliest moment some key frees up for any of `models` (Infinity = none, e.g. all invalid). */
  nextRetryAt(models: string[]): number {
    let best = Infinity;
    for (const k of this.keys) {
      if (!k.enabled || this.state[k.id]?.invalid) continue;
      for (const model of models) best = Math.min(best, this.ms(k.id, model).until);
    }
    return best;
  }

  exhaustedMessage(models: string[]): string {
    if (!this.count) return "Chưa có API key nào — thêm key ở trang Cài đặt.";
    const at = this.nextRetryAt(models);
    if (at === Infinity) return "Mọi API key đều bị từ chối — kiểm tra lại key ở trang Cài đặt.";
    return `Tất cả ${this.count} key đã hết hạn mức cho ${models.join(", ")} — có key dùng lại lúc ${fmtTime(at)}.`;
  }

  /**
   * Run `fn` with a key, rotating keys on quota/key errors and walking the
   * model chain. `fn` must throw ApiError for HTTP failures.
   * waitUpToMs: if everything is cooling but a key frees up within this time, wait for it.
   */
  async run<T>(
    models: string[],
    fn: (lease: Lease, model: string) => Promise<T>,
    opts: { signal?: AbortSignal; waitUpToMs?: number; onWait?: (until: number) => void } = {},
  ): Promise<T> {
    const chain = models.filter(Boolean);
    let lastErr: ApiError | null = null; // 5xx / model error: try the next model, rethrow if none works
    for (let round = 0; round < 50; round++) {
      for (const model of chain) {
        const tried = new Set<string>();
        let lease: Lease | null;
        modelLoop: while ((lease = this.acquire(model, tried))) {
          tried.add(lease.id);
          if (opts.signal?.aborted) throw new Error("Đã dừng");
          try {
            const r = await fn(lease, model);
            this.success(lease, model);
            return r;
          } catch (e) {
            if (!(e instanceof ApiError)) throw e;
            const c = classify(e.status, e.body);
            this.fail(lease, model, c.kind, c.retryMs, c.detail);
            if (c.kind === "transient" || c.kind === "fatal") {
              lastErr = e;
              break modelLoop;
            }
          }
        }
      }
      if (lastErr) throw lastErr;
      const at = this.nextRetryAt(chain);
      const wait = at - Date.now();
      if (at === Infinity || !opts.waitUpToMs || wait > opts.waitUpToMs) throw new QuotaError(this.exhaustedMessage(chain), at);
      opts.onWait?.(at);
      await sleep(Math.max(1000, wait), opts.signal);
    }
    throw new QuotaError(this.exhaustedMessage(chain), this.nextRetryAt(chain));
  }

  // ------------------------------------------------------------ Live TPM budget
  private window(id: string, now: number) {
    const list = (this.liveUse.get(id) ?? []).filter((e) => now - e.t < 60000);
    this.liveUse.set(id, list);
    return list;
  }

  /** Record Live tokens actually sent (dictation or file job). */
  recordLive(id: string, tokens: number, job: boolean): void {
    if (tokens > 0) this.window(id, Date.now()).push({ t: Date.now(), tok: tokens, job });
  }

  liveUsage(id: string): { total: number; job: number } {
    const w = this.window(id, Date.now());
    return { total: w.reduce((a, e) => a + e.tok, 0), job: w.filter((e) => e.job).reduce((a, e) => a + e.tok, 0) };
  }

  /**
   * ms a file job must wait before sending `tokens` more on key `id`, so that
   * job usage stays ≤ share×tpm AND total stays ≤ 95% of tpm (dictation first).
   */
  liveWaitMs(id: string, tokens: number, tpm: number, share: number): number {
    const now = Date.now();
    const w = this.window(id, now);
    const jobCap = tpm * share;
    const totalCap = tpm * 0.95;
    let job = 0;
    let total = 0;
    for (const e of w) {
      total += e.tok;
      if (e.job) job += e.tok;
    }
    if (job + tokens <= jobCap && total + tokens <= totalCap) return 0;
    // wait until enough old entries leave the window
    let freeJob = job + tokens - jobCap;
    let freeTot = total + tokens - totalCap;
    for (const e of w) {
      if (e.job) freeJob -= e.tok;
      freeTot -= e.tok;
      if (freeJob <= 0 && freeTot <= 0) return Math.max(50, e.t + 60000 - now);
    }
    return 1000;
  }

  /** Lightest-loaded key free for the Live model (dictation + file jobs). */
  acquireLive(model: string, exclude: Set<string> = new Set()): Lease | null {
    const free = this.available(model).filter((k) => !exclude.has(k.id));
    if (!free.length) return null;
    free.sort((a, b) => this.liveUsage(a.id).total - this.liveUsage(b.id).total);
    const k = free[0];
    return { id: k.id, key: k.key, label: k.label || `…${k.key.slice(-4)}` };
  }

  // ------------------------------------------------------------ UI
  reactivate(id: string): void {
    const s = this.ks(id);
    s.invalid = undefined;
    for (const m of Object.values(s.models)) {
      m.until = 0;
      m.strikes = 0;
    }
    this.changed();
  }

  markChecked(id: string, ok: boolean, detail = ""): void {
    const s = this.ks(id);
    s.checkedAt = Date.now();
    s.invalid = ok ? undefined : detail || "Key không hợp lệ";
    this.changed();
  }

  view(): KeyStatusView[] {
    const now = Date.now();
    return this.keys.map((k) => {
      const s = this.state[k.id];
      const models = Object.entries(s?.models ?? {});
      return {
        id: k.id,
        label: k.label,
        hint: `…${k.key.slice(-4)}`,
        enabled: k.enabled,
        invalid: s?.invalid,
        today: models.reduce((a, [m]) => a + this.ms(k.id, m).count, 0),
        cooling: models
          .filter(([, m]) => m.until > now)
          .map(([model, m]) => ({ model, until: m.until, reason: m.reason ?? "other", error: m.lastError })),
      };
    });
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    if (signal?.aborted) return rej(new Error("Đã dừng"));
    const t = setTimeout(res, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        rej(new Error("Đã dừng"));
      },
      { once: true },
    );
  });
}

/** fetch → JSON, throwing ApiError on HTTP errors (for KeyPool.run). */
export async function apiFetch(url: string, lease: Lease, init: RequestInit = {}): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), "x-goog-api-key": lease.key } });
  } catch (e) {
    if ((init.signal as AbortSignal | undefined)?.aborted) throw e;
    throw new ApiError(`Lỗi mạng: ${(e as Error).message}`, 0, null);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(json?.error?.message || `HTTP ${res.status}`, res.status, json);
  return json;
}

export const keyPool = new KeyPool();
