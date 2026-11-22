// Dictation engine — exactly ONE dictation at a time (MASTER_PLAN §6 FSM).
//
//   IDLE ──start──▶ RECORDING ──stop──▶ FINALIZING ──final/timeout──▶ IDLE
//                      │  ▲                  │
//                      └──┴── cancel/fail ───┴──────────────────────▶ IDLE
//
// Guarantees:
//  * Release during connect never leaks a session (stop is remembered; every
//    async callback is fenced by `gen`).
//  * Mic and WebSocket start in PARALLEL; audio captured before the server is
//    ready is queued (bounded) and flushed, so the first words are never lost.
//  * 16 kHz PCM + silence gate: only speech (+short pre-roll/hangover) is sent.
//  * FINALIZING always ends: on the final, on turnComplete/finished, on a
//    deadline, or — whatever else happens — on a watchdog.
//  * Every step is written to the log (see log.ts) for debugging.

import { Recorder, type AudioSource, type PcmFrame, type WarmPolicy } from "./recorder";
import { SilenceGate } from "./vad";
import { LiveTranscriber, describeClose, type LiveConfig } from "./live";
import { joinText, countWords } from "./text";
import { log, redact, beginDictation } from "./log";
import { keyPool, classifyLive, type Lease } from "./keypool";

/** Live tokens per second of audio (docs: 32 tok/s). */
const LIVE_TOK_PER_SEC = 32;

export type EngineState = "IDLE" | "RECORDING" | "FINALIZING";
export type Origin = "hotkey" | "app";

export interface EngineConfig {
  live: LiveConfig;
  deviceId: string;
  silenceFilter: boolean;
  /** Keep capturing this long after the key is released (catches the last syllable). */
  tailMs: number;
}

export interface DictationStats {
  capturedMs: number;
  sentMs: number;
  tokens: number;
  finalizeMs: number; // release → final text ready
  connectMs: number;
  /** key press → first audio frame actually captured (the "lost first words" window) */
  keyToMicMs: number;
  /** getUserMedia time (0 when the mic was warm) */
  micOpenMs: number;
  micWarm: boolean;
  preRollMs: number;
}

export interface EngineSnapshot {
  state: EngineState;
  origin: Origin;
  text: string; // committed finals
  preview: string; // current interim (replaced, never appended)
  elapsedMs: number;
  /** true once real audio frames are flowing — only then is the user told to speak. */
  micLive: boolean;
  error?: string;
}

export interface DictationResult {
  origin: Origin;
  text: string;
  uncertain: boolean;
  cancelled: boolean;
  error?: string;
  settledBy?: string;
  stats: DictationStats;
}

export interface EngineEvents {
  onState(s: EngineSnapshot): void;
  onLevel(level: number): void;
  onResult(r: DictationResult): void;
  /** First audio frame captured: the right moment for the "start talking" cue. */
  onMicLive?(): void;
}

const MAX_QUEUE_MS = 15000; // audio buffered while connecting
const SAFE_STOP_MS = 9 * 60 * 1000 + 30 * 1000; // Live sessions cap at 10 min
const QUIET_AFTER_FINAL_MS = 220;
// How long to wait for the server after audioStreamEnd depends on what is
// still pending at release (observed: the server finalizes on its own VAD
// during pauses, and after audioStreamEnd sends NOTHING if nothing is pending):
const FINAL_DEADLINE_MS = 3500; // an interim is waiting to be finalized
const PENDING_VOICE_MS = 1200; // voice was sent after the last final, no interim yet
const NOTHING_PENDING_MS = 150; // everything already finalized → finish now
const VOICE_AFTER_FINAL_MIN_MS = 200; // less than this is breath/noise, not words
const WATCHDOG_MS = 12000; // absolute cap on FINALIZING, no matter what

export class Engine {
  private live: LiveTranscriber | null = null;
  private liveLease: Lease | null = null;
  private gate: SilenceGate | null = null;

  private gen = 0;
  private state: EngineState = "IDLE";
  private origin: Origin = "app";
  private text = "";
  private preview = "";
  private error: string | undefined;

  private micReady = false;
  private stopRequested = false;
  private connected = false;
  private streamEnded = false;
  private endSent = false;
  private queue: PcmFrame[] = [];
  private queuedMs = 0;
  private speechSent = false;
  private serverSpoke = false;
  private finalsAfterEnd = 0;
  private finishedSeen = false;
  private turnDone = false;
  private wasSpeaking = false;
  private interimCount = 0;
  private finalCount = 0;
  private voicedMsSinceFinal = 0; // voice audio the server hasn't finalized yet
  private deadlineExtended = false;
  private capturing = false; // frames accepted (RECORDING + post-release tail + flush)
  private micLive = false;
  private tailOpen = false;
  private speakingAtRelease = false;
  private tailMs = 0;
  private pressedAt = 0; // Date.now() of the hotkey press (from the main process)
  private lastVoiceAt = -Infinity;

  private t0 = 0;
  private tRelease = 0;
  private stats: DictationStats = blankStats();
  private ticker: number | undefined;
  private lastLevelAt = 0;

  private settle: ((ok: boolean, by: string) => void) | null = null;
  private quietTimer: number | undefined;
  private hardTimer: number | undefined;
  private watchdog: number | undefined;

  constructor(
    private getConfig: () => EngineConfig,
    private ev: EngineEvents,
    private rec: AudioSource = new Recorder(),
  ) {}

  get current(): EngineState {
    return this.state;
  }

  /** Warm up audio graph so the first dictation starts instantly. */
  prepare(): Promise<void> {
    return this.rec.prepare();
  }

  /** Warm-mic policy (see recorder.ts). */
  setMicWarm(policy: WarmPolicy): void {
    this.rec.setWarm?.(policy);
  }

  // ------------------------------------------------------------------ start
  async start(origin: Origin, pressedAt?: number): Promise<void> {
    if (this.state !== "IDLE") {
      log.warn("engine", "Bỏ qua lệnh bắt đầu: đang có phiên khác", { state: this.state });
      return;
    }
    const gen = ++this.gen;
    const id = beginDictation();
    const cfg = this.getConfig();
    this.resetRun(origin);
    this.pressedAt = pressedAt ?? Date.now();
    this.tailMs = Math.max(0, Math.min(1500, cfg.tailMs));
    this.state = "RECORDING";
    log.info("engine", `▶ Bắt đầu lần đọc #${id}`, {
      origin,
      model: cfg.live.model,
      silenceFilter: cfg.silenceFilter,
      tailMs: this.tailMs,
      advanced: cfg.live.advanced,
      hasKey: !!cfg.live.apiKey || keyPool.count > 0,
      keys: keyPool.count,
      msSinceKeyPress: Date.now() - this.pressedAt,
    });
    this.emit();

    if (!cfg.live.apiKey && !keyPool.count) return this.fail(gen, "Chưa có API key. Mở Cài đặt để thêm.");

    // 1) Connect in parallel with mic start (least-loaded key; another key on quota errors).
    const tConn = performance.now();
    this.connectWithPool(gen, cfg.live)
      .then((live) => {
        if (gen !== this.gen) {
          log.info("live", "Kết nối xong nhưng lần đọc đã kết thúc — đóng ngay");
          return live.close();
        }
        this.connected = true;
        this.stats.connectMs = Math.round(performance.now() - tConn);
        log.info("live", "Đã kết nối", {
          connectMs: this.stats.connectMs,
          flushFrames: this.queue.length,
          flushMs: Math.round(this.queuedMs),
        });
        this.flushQueue();
        if (this.streamEnded) this.sendEnd();
      })
      .catch((err: Error) => {
        if (gen !== this.gen) {
          // We closed it ourselves because the dictation already ended — not an error.
          log.debug("live", "Kết nối của lần đọc đã kết thúc bị đóng (bình thường)");
          return;
        }
        log.error("live", "Kết nối thất bại", { message: err.message });
        this.fail(gen, err.message);
      });

    // 2) Mic. The gate exists BEFORE the first frame (frames can arrive before
    // rec.start() resolves), so the very first audio is gated + pre-rolled too.
    this.gate = cfg.silenceFilter ? new SilenceGate(64) : null;
    this.capturing = true;
    try {
      const info = await this.rec.start((f) => this.onFrame(gen, f), cfg.deviceId || undefined);
      if (info && gen === this.gen) {
        this.stats.micWarm = info.warm;
        this.stats.micOpenMs = info.openMs;
        this.stats.preRollMs = info.preRollMs;
      }
    } catch (err) {
      log.error("audio", "Không mở được micro", { name: (err as Error).name, message: (err as Error).message });
      return this.fail(gen, micError(err));
    }
    if (gen !== this.gen) {
      log.info("audio", "Micro mở xong nhưng lần đọc đã kết thúc — tắt ngay");
      await this.rec.stop();
      return;
    }
    this.micReady = true;
    this.ticker = window.setInterval(() => this.tick(gen), 250);
    if (this.stopRequested) {
      log.info("engine", "Phím đã được nhả trong lúc mở micro → chốt ngay");
      this.runFinish();
    }
  }

  // ------------------------------------------------------------------- stop
  /** User released the hotkey / pressed stop. Safe to call at any moment. */
  stop(): void {
    if (this.state !== "RECORDING") {
      log.debug("engine", "Lệnh dừng bị bỏ qua", { state: this.state });
      return;
    }
    if (!this.micReady) {
      log.info("engine", "Nhả phím khi micro chưa sẵn sàng → ghi nhớ, sẽ chốt khi micro chạy");
      this.stopRequested = true;
      return;
    }
    this.runFinish();
  }

  /** Esc / ×: nothing is kept or inserted. */
  cancel(): void {
    if (this.state === "IDLE") return;
    log.info("engine", "✕ Hủy theo yêu cầu người dùng", { state: this.state });
    const origin = this.origin;
    this.gen++;
    this.teardown();
    this.text = "";
    this.preview = "";
    this.state = "IDLE";
    this.emit();
    this.ev.onResult({ origin, text: "", uncertain: false, cancelled: true, stats: this.stats });
  }

  // ---------------------------------------------------------------- internals
  private resetRun(origin: Origin): void {
    this.origin = origin;
    this.text = "";
    this.preview = "";
    this.error = undefined;
    this.micReady = false;
    this.stopRequested = false;
    this.connected = false;
    this.streamEnded = false;
    this.endSent = false;
    this.queue = [];
    this.queuedMs = 0;
    this.speechSent = false;
    this.serverSpoke = false;
    this.finalsAfterEnd = 0;
    this.finishedSeen = false;
    this.turnDone = false;
    this.wasSpeaking = false;
    this.interimCount = 0;
    this.finalCount = 0;
    this.voicedMsSinceFinal = 0;
    this.deadlineExtended = false;
    this.capturing = false;
    this.micLive = false;
    this.tailOpen = false;
    this.speakingAtRelease = false;
    this.lastVoiceAt = -Infinity;
    this.stats = blankStats();
    this.t0 = performance.now();
    this.tRelease = 0;
    this.settle = null;
  }

  /**
   * Open the Live session. With a key pool: the key with the least Live usage
   * in the last minute; if the server refuses for quota / a bad key, that key
   * is marked in the pool and the next one is tried (up to 4 keys).
   */
  private async connectWithPool(gen: number, base: LiveConfig): Promise<LiveTranscriber> {
    const tried = new Set<string>();
    for (let attempt = 0; ; attempt++) {
      const lease = keyPool.count ? keyPool.acquireLive(base.model, tried) : null;
      if (keyPool.count && !lease) throw new Error(keyPool.exhaustedMessage([base.model]));
      const live = new LiveTranscriber();
      this.live = live;
      this.liveLease = lease;
      // A refused attempt also "closes" — only a set-up session may end the dictation.
      let ready = false;
      const h = this.liveHandlers(gen);
      const handlers = { ...h, onClosed: (code: number, reason: string) => (ready || !lease ? h.onClosed(code, reason) : undefined) };
      try {
        await live.connect(lease ? { ...base, apiKey: lease.key } : base, handlers);
        ready = true;
        if (lease) keyPool.success(lease, base.model);
        return live;
      } catch (err) {
        if (!lease || gen !== this.gen) throw err;
        tried.add(lease.id);
        const kind = classifyLive((err as Error).message);
        if (kind === "transient" || attempt >= 3) throw err;
        keyPool.fail(lease, base.model, kind, 0, (err as Error).message.slice(0, 120));
        log.warn("live", "Key bị từ chối/hết lượt khi kết nối → thử key khác", { key: lease.label, kind });
      }
    }
  }

  private recordLiveTokens(samples: number): void {
    keyPool.recordLive(this.liveLease?.id || "legacy", (samples / this.rec.rate) * LIVE_TOK_PER_SEC, false);
  }

  private liveHandlers(gen: number) {
    return {
      onInterim: (t: string) => {
        if (gen !== this.gen) return;
        this.serverSpoke = this.serverSpoke || t.length > 0;
        this.interimCount++;
        if (this.endSent && this.settle && t && !this.deadlineExtended) {
          // Server is still transcribing the tail → give it the full deadline.
          this.deadlineExtended = true;
          this.armDeadline(FINAL_DEADLINE_MS, "server còn đang phiên âm phần cuối");
        }
        if (t === this.preview) return;
        this.preview = t;
        this.emit();
        this.kick();
      },
      onFinal: (t: string, finished: boolean) => {
        if (gen !== this.gen) return;
        this.finalCount++;
        if (t) {
          this.serverSpoke = true;
          this.text = joinText(this.text, t);
        }
        this.preview = "";
        this.voicedMsSinceFinal = 0;
        if (this.endSent) {
          this.finalsAfterEnd++;
          if (finished) this.finishedSeen = true;
        }
        log.info("engine", "Nhận bản chính thức (final)", {
          segment: redact(t),
          finished,
          afterRelease: this.endSent,
          totalWords: countWords(this.text),
        });
        this.emit();
        this.kick();
      },
      onTurnComplete: () => {
        if (gen !== this.gen) return;
        if (this.endSent) this.turnDone = true;
        this.kick();
      },
      onUsage: (tokens: number) => {
        if (gen !== this.gen) return;
        this.stats.tokens += tokens;
      },
      onGoAway: () => {
        log.warn("live", "Server báo goAway (sắp ngắt phiên) → chốt sớm");
        if (gen === this.gen && this.state === "RECORDING") this.stop();
      },
      onClosed: (code: number, reason: string) => {
        if (gen !== this.gen) return;
        if (this.state === "FINALIZING" && this.settle) return this.settle(false, `server đóng kết nối (${code})`);
        if (this.state !== "IDLE") this.fail(gen, describeClose(code, reason));
      },
    };
  }

  private onFrame(gen: number, f: PcmFrame): void {
    // Accept frames during RECORDING *and* the post-release tail/flush — frames
    // already in flight when the key goes up are speech, not to be dropped.
    if (gen !== this.gen || !this.capturing) return;
    const ms = (f.pcm.length / this.rec.rate) * 1000;
    this.stats.capturedMs += ms;

    if (!this.micLive) {
      this.micLive = true;
      this.stats.keyToMicMs = Math.max(0, Date.now() - this.pressedAt);
      log.info("audio", "Khung âm thanh đầu tiên — micro thật sự đang thu", {
        msSinceKeyPress: this.stats.keyToMicMs,
        msSinceStart: Math.round(performance.now() - this.t0),
      });
      this.ev.onMicLive?.();
      this.emit();
    }

    const now = performance.now();
    if (now - this.lastLevelAt > 50) {
      this.lastLevelAt = now;
      this.ev.onLevel(Math.min(1, f.rms * 4));
    }

    if (f.rms >= (this.gate ? this.gate.onThreshold : 0.012)) {
      this.voicedMsSinceFinal += ms;
      this.lastVoiceAt = now;
    }
    // In the tail after release, if the user was still talking, send everything
    // (no gating) so a trailing soft syllable is never cut.
    const out = this.tailOpen && this.speakingAtRelease ? [f] : this.gate ? this.gate.push(f) : [f];
    if (this.gate && this.gate.isSpeaking !== this.wasSpeaking) {
      this.wasSpeaking = this.gate.isSpeaking;
      log.debug("audio", this.wasSpeaking ? "Phát hiện tiếng nói → bắt đầu gửi" : "Im lặng → ngừng gửi", {
        rms: +f.rms.toFixed(4),
        noiseFloor: +this.gate.noiseFloor.toFixed(4),
      });
    }
    for (const fr of out) this.send(gen, fr);
  }

  private send(gen: number, f: PcmFrame): void {
    const ms = (f.pcm.length / this.rec.rate) * 1000;
    this.speechSent = true;
    this.stats.sentMs += ms;
    if (this.connected && this.live) {
      this.live.sendPcm(f.pcm, this.rec.rate);
      this.recordLiveTokens(f.pcm.length);
      return;
    }
    this.queue.push(f);
    this.queuedMs += ms;
    if (this.queuedMs > MAX_QUEUE_MS) this.fail(gen, "Mạng quá chậm — đã dừng an toàn, không gửi tiếp.");
  }

  private flushQueue(): void {
    if (!this.live) return;
    for (const f of this.queue) {
      this.live.sendPcm(f.pcm, this.rec.rate);
      this.recordLiveTokens(f.pcm.length);
    }
    this.queue = [];
    this.queuedMs = 0;
  }

  private sendEnd(): void {
    if (this.endSent || !this.live) return;
    this.endSent = true;
    // Arm the deadline BEFORE touching the socket, so nothing can skip it.
    let deadline: number;
    let why: string;
    if (this.preview) {
      deadline = FINAL_DEADLINE_MS;
      why = "còn bản tạm chưa được chốt";
    } else if (this.voicedMsSinceFinal >= VOICE_AFTER_FINAL_MIN_MS) {
      deadline = PENDING_VOICE_MS;
      why = "có tiếng nói sau lần chốt cuối, chờ server phiên âm";
    } else {
      deadline = NOTHING_PENDING_MS;
      why = "server đã chốt hết, không còn gì chờ";
    }
    this.armDeadline(deadline, why);
    this.live.endStream();
    log.info("engine", "Chờ server chốt bản cuối", {
      deadlineMs: deadline,
      why,
      pendingInterim: redact(this.preview),
      voicedMsSinceFinal: Math.round(this.voicedMsSinceFinal),
    });
    this.kick();
  }

  /** (Re)start the finalize deadline. On expiry, a result with no pending interim is still clean. */
  private armDeadline(ms: number, why: string): void {
    window.clearTimeout(this.hardTimer);
    this.hardTimer = window.setTimeout(() => this.settle?.(!this.preview, `${why} — hết ${ms} ms`), ms);
  }

  private tick(gen: number): void {
    if (gen !== this.gen) return;
    const elapsed = performance.now() - this.t0;
    if (this.state === "RECORDING" && elapsed >= SAFE_STOP_MS) {
      log.warn("engine", "Gần giới hạn 10 phút của Gemini Live → chốt an toàn");
      this.stop();
    }
    this.emit();
  }

  private runFinish(): void {
    const gen = this.gen;
    this.finish().catch((err: Error) => {
      log.error("engine", "Lỗi trong lúc chốt", { message: err?.message, stack: err?.stack?.split("\n").slice(0, 3).join(" | ") });
      this.fail(gen, `Lỗi nội bộ khi chốt: ${err?.message ?? err}`);
    });
  }

  private async finish(): Promise<void> {
    if (this.state !== "RECORDING") return;
    const gen = this.gen;
    this.state = "FINALIZING";
    this.tRelease = performance.now();
    log.info("engine", "■ Nhả phím → đang hoàn tất", {
      capturedMs: Math.round(this.stats.capturedMs),
      sentMs: Math.round(this.stats.sentMs),
      connected: this.connected,
      speechSent: this.speechSent,
      textSoFar: redact(this.text),
      interim: redact(this.preview),
    });
    this.emit();
    window.clearInterval(this.ticker);

    // Absolute guarantee: FINALIZING can never last longer than this.
    window.clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => {
      if (gen !== this.gen || this.state !== "FINALIZING") return;
      log.error("engine", `WATCHDOG: kẹt ở FINALIZING quá ${WATCHDOG_MS} ms → buộc kết thúc`, {
        connected: this.connected,
        endSent: this.endSent,
        hasSettle: !!this.settle,
      });
      this.complete(gen, false, "watchdog");
    }, WATCHDOG_MS);

    // Tail: people release the key while the last syllable is still coming out.
    // If the gate says we're still in speech (or there is no gate), keep the mic
    // open a little longer and send that audio unfiltered. If the user had been
    // silent (gate closed ⇒ ≥900 ms of quiet), there is nothing to catch — skip it.
    const sentAtRelease = this.stats.sentMs;
    this.speakingAtRelease = this.gate
      ? this.gate.isSpeaking
      : performance.now() - this.lastVoiceAt < 900; // same hangover as the gate
    if (this.tailMs > 0 && this.speakingAtRelease) {
      this.tailOpen = true;
      log.info("audio", "Đang nói lúc nhả phím → thu thêm phần đuôi", { tailMs: this.tailMs });
      await new Promise((r) => window.setTimeout(r, this.tailMs));
      if (gen !== this.gen) return;
    } else {
      log.debug("audio", "Không thu phần đuôi", { tailMs: this.tailMs, speakingAtRelease: this.speakingAtRelease });
    }

    // Flush: deliver the partial worklet frame + frames still in flight, THEN stop.
    await this.rec.stop({ flush: true });
    this.capturing = false;
    this.tailOpen = false;
    if (gen !== this.gen) return;
    this.ev.onLevel(0);
    log.info("audio", "Âm thanh sau khi nhả phím đã được gửi", {
      sentAfterReleaseMs: Math.round(this.stats.sentMs - sentAtRelease),
      totalSentMs: Math.round(this.stats.sentMs),
      releaseToMicOffMs: Math.round(performance.now() - this.tRelease),
    });

    if (!this.speechSent) {
      log.info("engine", "Không có đoạn tiếng nói nào được gửi → kết thúc, không chèn");
      return this.complete(gen, true, "không có tiếng nói");
    }

    const { ok, by } = await new Promise<{ ok: boolean; by: string }>((resolve) => {
      this.settle = (v, reason) => {
        this.settle = null;
        resolve({ ok: v, by: reason });
      };
      this.streamEnded = true;
      if (this.connected) this.sendEnd();
      else log.info("engine", "Chưa kết nối xong — audioStreamEnd sẽ gửi ngay khi kết nối");
    });
    this.complete(gen, ok, by);
  }

  /** Re-evaluate whether the final has arrived (called on every server event). */
  private kick(): void {
    if (!this.settle || !this.endSent) return;
    window.clearTimeout(this.quietTimer);
    if (this.turnDone && !this.preview) return this.settle(true, "turnComplete/generationComplete");
    if (this.finishedSeen && !this.preview) return this.settle(true, "final finished=true");
    if (this.preview) return; // still an unfinalized interim → keep waiting
    if (this.finalsAfterEnd > 0 || (!this.serverSpoke && this.text)) {
      this.quietTimer = window.setTimeout(() => this.settle?.(true, `final + ${QUIET_AFTER_FINAL_MS} ms yên lặng`), QUIET_AFTER_FINAL_MS);
    }
  }

  private complete(gen: number, ok: boolean, by: string): void {
    if (gen !== this.gen) return;
    let text = this.text;
    const uncertain = !ok && !!this.preview;
    if (uncertain) text = joinText(text, this.preview); // shown for review, never auto-pasted
    this.stats.finalizeMs = this.tRelease ? Math.round(performance.now() - this.tRelease) : 0;
    const origin = this.origin;
    (ok ? log.info : log.warn)("engine", `✔ Kết thúc lần đọc (${by})`, {
      ok,
      uncertain,
      text: redact(text),
      words: countWords(text),
      interims: this.interimCount,
      finals: this.finalCount,
      finalizeMs: this.stats.finalizeMs,
      connectMs: this.stats.connectMs,
      keyToMicMs: this.stats.keyToMicMs,
      micWarm: this.stats.micWarm,
      capturedMs: Math.round(this.stats.capturedMs),
      sentMs: Math.round(this.stats.sentMs),
      tokens: this.stats.tokens,
    });
    this.gen++; // fence any late server events
    this.teardown();
    this.text = text;
    this.preview = "";
    this.state = "IDLE";
    this.emit();
    this.ev.onResult({ origin, text, uncertain, cancelled: false, settledBy: by, stats: { ...this.stats } });
  }

  private fail(gen: number, message: string): void {
    if (gen !== this.gen || this.state === "IDLE") return;
    log.error("engine", "✖ Lần đọc thất bại", { message, state: this.state, textSoFar: redact(this.text) });
    const origin = this.origin;
    const partial = this.text;
    this.gen++;
    this.teardown();
    this.error = message;
    this.preview = "";
    this.state = "IDLE";
    this.emit();
    this.ev.onResult({ origin, text: partial, uncertain: true, cancelled: false, error: message, stats: { ...this.stats } });
  }

  private teardown(): void {
    window.clearInterval(this.ticker);
    window.clearTimeout(this.quietTimer);
    window.clearTimeout(this.hardTimer);
    window.clearTimeout(this.watchdog);
    this.settle = null;
    this.live?.close();
    this.live = null;
    this.queue = [];
    this.micReady = false;
    this.capturing = false;
    this.tailOpen = false;
    void this.rec.stop();
    this.ev.onLevel(0);
  }

  private emit(): void {
    this.ev.onState({
      state: this.state,
      origin: this.origin,
      text: this.text,
      preview: this.preview,
      elapsedMs: this.t0 ? performance.now() - this.t0 : 0,
      micLive: this.micLive,
      error: this.error,
    });
  }
}

function blankStats(): DictationStats {
  return { capturedMs: 0, sentMs: 0, tokens: 0, finalizeMs: 0, connectMs: 0, keyToMicMs: 0, micOpenMs: 0, micWarm: false, preRollMs: 0 };
}

function micError(err: unknown): string {
  const e = err as { name?: string; message?: string };
  switch (e?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Micro bị chặn. Bật Settings → Privacy → Microphone → cho phép ứng dụng desktop.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "Không tìm thấy micro đã chọn. Chọn lại micro trong Cài đặt.";
    case "NotReadableError":
      return "Micro đang bị ứng dụng khác chiếm.";
    default:
      return e?.message || "Lỗi micro không xác định.";
  }
}
