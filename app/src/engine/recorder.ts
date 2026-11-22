// Mic capture at 16 kHz mono PCM16.
// - The AudioContext + worklet are prepared ONCE, so starting a dictation only
//   costs getUserMedia (no context/module setup).
// - getUserMedia itself is the slow part on Windows (200–550 ms measured on a
//   Realtek SoundWire array: the audio endpoint + AEC/NS effects start up).
//   Speech in that window is simply never captured → the first words are lost.
//   Fix: an optional WARM mic. After a dictation (mode "smart", for N seconds)
//   or permanently (mode "always") the stream stays open and its frames go into
//   a tiny in-RAM ring buffer (PRE_ROLL_MS) that is overwritten continuously and
//   NEVER sent anywhere. A new dictation then starts in ~0 ms and also gets the
//   last PRE_ROLL_MS of audio, so a word spoken while pressing the key is kept.
// - Mode "off": the mic is opened only on an explicit user action and released
//   immediately after (MASTER_PLAN §1.2.4: no background recording).

import workletCode from "./pcm-processor.js?raw";
import { log } from "./log";

export interface PcmFrame {
  pcm: Int16Array;
  rms: number;
}

export interface StartInfo {
  /** stream was already open → no getUserMedia wait */
  warm: boolean;
  /** time spent opening the mic (0 when warm) */
  openMs: number;
  /** audio from before the key press delivered from the ring buffer */
  preRollMs: number;
}

export type WarmMode = "off" | "smart" | "always";
export interface WarmPolicy {
  mode: WarmMode;
  /** "smart": keep the mic open this long after the last dictation */
  holdMs: number;
  deviceId: string;
  /** "always" may only open the mic once the user consented */
  allowed: boolean;
}

/** Anything that produces PCM16 frames: the mic, or a test file player. */
export interface AudioSource {
  readonly rate: number;
  prepare(): Promise<void>;
  start(onFrame: (f: PcmFrame) => void, deviceId?: string): Promise<StartInfo | void>;
  /** flush: deliver every captured sample before stopping (normal end); omit to discard (cancel). */
  stop(opts?: { flush?: boolean }): Promise<void>;
  setWarm?(policy: WarmPolicy): void;
}

const TARGET_RATE = 16000;
const PRE_ROLL_MS = 250;

/** Resolve after `ms` even if the promise never settles (never block teardown). */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((res) => {
    timer = setTimeout(() => {
      log.warn("audio", `${what} quá ${ms} ms — bỏ qua để không treo`);
      res(undefined);
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export class Recorder implements AudioSource {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private streamDevice = "";
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private preparing: Promise<void> | null = null;
  private opening: Promise<void> | null = null;
  private onFlushed: (() => void) | null = null;
  /** set while a dictation is capturing; null = warm/idle (frames go to the ring) */
  private onFrame: ((f: PcmFrame) => void) | null = null;
  private ring: PcmFrame[] = [];
  private ringMs = 0;
  private policy: WarmPolicy = { mode: "off", holdMs: 0, deviceId: "", allowed: false };
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private reopenTimer: ReturnType<typeof setTimeout> | undefined;

  /** Actual capture rate (16000 unless the platform refused it). */
  get rate(): number {
    return this.ctx?.sampleRate ?? TARGET_RATE;
  }

  /** true while the mic stream is open (capturing or warm). */
  get isOpen(): boolean {
    return !!this.stream;
  }

  /** Create the AudioContext and load the worklet ahead of time. */
  prepare(): Promise<void> {
    if (!this.preparing) {
      this.preparing = this.createContext(TARGET_RATE).catch(() => this.createContext());
    }
    return this.preparing;
  }

  private async createContext(rate?: number): Promise<void> {
    const ctx = rate
      ? new AudioContext({ sampleRate: rate, latencyHint: "interactive" })
      : new AudioContext({ latencyHint: "interactive" });
    const url = URL.createObjectURL(new Blob([workletCode], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    await ctx.suspend();
    this.ctx = ctx;
  }

  /** Apply the warm-mic policy (called on boot and on every config change). */
  setWarm(policy: WarmPolicy): void {
    const prev = this.policy;
    this.policy = { ...policy, deviceId: policy.deviceId || "" };
    if (this.onFrame) return; // a dictation owns the mic; applied on its stop()
    const wrongDevice = this.stream && this.streamDevice !== this.policy.deviceId;
    if (this.policy.mode === "off" || !this.policy.allowed || wrongDevice) {
      if (this.stream) this.closeStream(wrongDevice ? "đổi micro" : "tắt chế độ micro ấm");
    }
    if (this.policy.mode === "always" && this.policy.allowed && !this.stream) {
      void this.openWarm("chế độ luôn sẵn sàng");
    } else if (this.policy.mode === "smart" && this.stream) {
      this.scheduleRelease();
    }
    if (prev.mode !== this.policy.mode) log.info("audio", "Chế độ micro ấm", { mode: this.policy.mode, holdMs: this.policy.holdMs });
  }

  private async openWarm(why: string): Promise<void> {
    try {
      await this.openStream(this.policy.deviceId);
      log.info("audio", "Micro ấm đã mở (âm thanh chỉ nằm trong RAM, không gửi đi)", { why });
    } catch (err) {
      log.warn("audio", "Không mở được micro ấm", { message: (err as Error).message });
    }
  }

  private async openStream(deviceId: string): Promise<void> {
    if (this.opening) return this.opening;
    this.opening = (async () => {
      await this.prepare();
      const ctx = this.ctx!;
      // Resume the context IN PARALLEL with getUserMedia (saves ~30–40 ms).
      const resumed = within(ctx.resume(), 1500, "AudioContext.resume");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      this.stream = stream;
      this.streamDevice = deviceId;
      this.source = ctx.createMediaStreamSource(stream);
      this.node = new AudioWorkletNode(ctx, "pcm-processor");
      this.node.port.onmessage = (ev: MessageEvent<{ pcm?: ArrayBuffer; rms?: number; flushed?: boolean }>) => {
        if (ev.data.flushed) {
          this.onFlushed?.();
          return;
        }
        const f = { pcm: new Int16Array(ev.data.pcm!), rms: ev.data.rms ?? 0 };
        if (this.onFrame) this.onFrame(f);
        else this.pushRing(f);
      };
      this.sink = ctx.createGain();
      this.sink.gain.value = 0; // pull the graph without audible output
      this.source.connect(this.node);
      this.node.connect(this.sink);
      this.sink.connect(ctx.destination);
      const track = stream.getAudioTracks()[0];
      if (track) {
        track.onended = () => {
          log.warn("audio", "Micro bị ngắt (rút thiết bị / Windows thu hồi)");
          if (this.stream === stream) this.closeStream("track ended");
          if (this.policy.mode === "always" && this.policy.allowed) {
            clearTimeout(this.reopenTimer);
            this.reopenTimer = setTimeout(() => void this.openWarm("mở lại sau khi bị ngắt"), 3000);
          }
        };
      }
      await resumed;
    })();
    try {
      await this.opening;
    } catch (err) {
      this.closeStream("mở micro lỗi");
      throw err;
    } finally {
      this.opening = null;
    }
  }

  private pushRing(f: PcmFrame): void {
    const ms = (f.pcm.length / this.rate) * 1000;
    this.ring.push(f);
    this.ringMs += ms;
    while (this.ring.length > 1 && this.ringMs - (this.ring[0].pcm.length / this.rate) * 1000 >= PRE_ROLL_MS) {
      this.ringMs -= (this.ring.shift()!.pcm.length / this.rate) * 1000;
    }
  }

  private clearRing(): void {
    this.ring = [];
    this.ringMs = 0;
  }

  async start(onFrame: (f: PcmFrame) => void, deviceId?: string): Promise<StartInfo> {
    const t0 = performance.now();
    clearTimeout(this.releaseTimer);
    const want = deviceId || "";
    const track = this.stream?.getAudioTracks()[0];
    const warm =
      !!this.stream && !this.opening && this.streamDevice === want && track?.readyState === "live" && this.ctx?.state === "running";

    if (warm) {
      // Pre-roll first (synchronously, before live frames can interleave).
      const pre = this.ring;
      const preRollMs = Math.round(this.ringMs);
      this.clearRing();
      for (const f of pre) onFrame(f);
      this.onFrame = onFrame;
      log.info("audio", "Micro ấm → bắt đầu tức thì", { preRollMs, frames: pre.length, device: track?.label || "?" });
      return { warm: true, openMs: 0, preRollMs };
    }

    if (this.stream) this.closeStream("micro ấm không dùng được (đổi thiết bị/đã ngắt)");
    await this.prepare();
    log.info("audio", "Mở micro (lạnh)", { deviceId: want || "mặc định", contextRate: this.ctx!.sampleRate });
    this.onFrame = onFrame;
    try {
      await this.openStream(want);
      if (this.streamDevice !== want) {
        // joined a warm-open that was in flight for another device
        this.closeStream("đổi micro");
        this.onFrame = onFrame;
        await this.openStream(want);
      }
    } catch (err) {
      this.onFrame = null;
      throw err;
    }
    const openMs = Math.round(performance.now() - t0);
    const t = this.stream?.getAudioTracks()[0];
    log.info("audio", "Micro đã chạy", {
      ms: openMs,
      device: t?.label || "?",
      trackRate: t?.getSettings().sampleRate,
      contextState: this.ctx?.state,
    });
    return { warm: false, openMs, preRollMs: 0 };
  }

  /**
   * Stop capturing. With `flush`, the worklet first delivers its partially
   * filled frame and everything still queued, so no captured audio is dropped.
   * Depending on the warm policy the stream is then kept open (frames go back
   * to the RAM ring buffer) or closed.
   */
  async stop(opts: { flush?: boolean } = {}): Promise<void> {
    if (!this.onFrame && !this.stream) return;
    const t0 = performance.now();
    if (opts.flush && this.node && this.onFrame) {
      const flushed = new Promise<void>((res) => (this.onFlushed = res));
      this.node.port.postMessage("flush");
      await within(flushed, 150, "Xả bộ đệm worklet");
      this.onFlushed = null;
    }
    this.onFrame = null;
    this.clearRing();
    const keep = this.policy.mode !== "off" && this.policy.allowed && !!this.stream && this.streamDevice === this.policy.deviceId;
    if (keep) {
      if (this.policy.mode === "smart") this.scheduleRelease();
      log.info("audio", "Ngừng thu — giữ micro ấm", {
        ms: Math.round(performance.now() - t0),
        flushed: !!opts.flush,
        mode: this.policy.mode,
        holdSec: this.policy.mode === "smart" ? Math.round(this.policy.holdMs / 1000) : undefined,
      });
      return;
    }
    this.closeStream("kết thúc lần đọc", { ms: Math.round(performance.now() - t0), flushed: !!opts.flush });
  }

  private scheduleRelease(): void {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      if (!this.onFrame && this.stream) this.closeStream(`không dùng trong ${Math.round(this.policy.holdMs / 1000)} s`);
    }, Math.max(1000, this.policy.holdMs));
  }

  private closeStream(why: string, extra: Record<string, unknown> = {}): void {
    clearTimeout(this.releaseTimer);
    try {
      if (this.node) this.node.port.onmessage = null;
      this.source?.disconnect();
      this.node?.disconnect();
      this.sink?.disconnect();
      this.stream?.getTracks().forEach((t) => {
        t.onended = null;
        t.stop(); // mic indicator goes off
      });
      // Never await suspend(): in a hidden window its promise can stay pending
      // forever, which used to freeze the dictation in "Đang hoàn tất…".
      const ctx = this.ctx;
      if (ctx && ctx.state === "running") {
        ctx.suspend().catch((err: Error) => log.warn("audio", "AudioContext.suspend lỗi (bỏ qua)", { message: err.message }));
      }
      log.info("audio", "Đã tắt micro", { why, ...extra });
    } catch (err) {
      log.warn("audio", "Lỗi khi tắt micro (bỏ qua)", { message: (err as Error).message });
    } finally {
      this.source = null;
      this.node = null;
      this.sink = null;
      this.stream = null;
      this.streamDevice = "";
      this.onFrame = null;
      this.clearRing();
    }
  }

  static async listMics(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications");
  }
}
