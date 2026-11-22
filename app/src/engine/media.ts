// Audio / video files → transcript cues. Two engines:
//
//  ① LiveFileJob — "Gửi dần": utterances (found by a local VAD) are streamed to
//     the Live transcribe model faster than real time, paced by a per-key token
//     budget so file jobs use at most `share` (default 60 %) of the Live TPM and
//     dictation always keeps headroom. Pauses while the user is dictating.
//  ② FileJob — "Gửi cả file": the audio is cut into ~15-minute pieces at long
//     silences, encoded to Ogg/Opus by FFmpeg, and each piece is sent whole to
//     a Flash / Flash-Lite model that returns JSON cues with timestamps and
//     speakers. Keys and models rotate through the key pool on quota errors.
//
// Both are resumable: finished pieces are kept; run() again continues.

import { LiveTranscriber, type LiveConfig } from "./live";
import { keyPool, classifyLive, apiFetch, sleep, QuotaError, ApiError, type Lease } from "./keypool";
import { normalizeSpeaker, type Cue } from "./subtitles";
import { log } from "./log";

export const RATE = 16000;
export const LIVE_TOK_PER_SEC = 32;
export const FILE_TOK_PER_SEC = 32;
const FRAME = RATE / 50; // 20 ms

export interface PcmSource {
  samples: number;
  read(offset: number, count: number): Promise<Int16Array>;
  chunk(startSec: number, durSec: number, index: number): Promise<{ mime: string; data: Uint8Array }>;
}

export interface Segment {
  s: number; // seconds
  e: number;
}

export interface Analysis {
  rms: Float32Array; // per 20 ms frame
  threshold: number;
  segments: Segment[];
  speechSec: number;
}

// ---------------------------------------------------------------- VAD
/** One pass over the whole file: frame energies → speech segments (≤ 15 s each). */
export async function analyze(src: PcmSource, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<Analysis> {
  const frames = Math.floor(src.samples / FRAME);
  const rms = new Float32Array(frames);
  const BLOCK = FRAME * 1500; // 30 s
  for (let off = 0, f = 0; off < frames * FRAME; off += BLOCK) {
    if (signal?.aborted) throw new Error("Đã dừng");
    const pcm = await src.read(off, Math.min(BLOCK, frames * FRAME - off));
    for (let i = 0; i + FRAME <= pcm.length; i += FRAME, f++) {
      let sq = 0;
      for (let j = i; j < i + FRAME; j++) sq += (pcm[j] / 32768) ** 2;
      rms[f] = Math.sqrt(sq / FRAME);
    }
    onProgress?.(Math.min(1, (off + BLOCK) / (frames * FRAME)));
  }
  const sorted = Float32Array.from(rms).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const threshold = Math.max(0.006, floor * 3.5);
  const segments = findSegments(rms, threshold);
  const speechSec = segments.reduce((a, s) => a + (s.e - s.s), 0);
  return { rms, threshold, segments, speechSec };
}

export function findSegments(rms: Float32Array, th: number, maxSec = 15): Segment[] {
  const total = rms.length / 50;
  const raw: [number, number][] = [];
  let start = -1;
  let last = -1;
  for (let i = 0; i < rms.length; i++) {
    if (rms[i] >= th) {
      if (start < 0) start = i;
      last = i;
    } else if (start >= 0 && i - last > 28) {
      // > 560 ms of silence closes the utterance
      raw.push([start, last + 1]);
      start = -1;
    }
  }
  if (start >= 0) raw.push([start, last + 1]);
  const out: Segment[] = [];
  const maxF = maxSec * 50;
  const pushSplit = (a: number, b: number) => {
    // long run → cut at the quietest frame in its middle part
    while (b - a > maxF) {
      const lo = a + Math.floor(maxF * 0.5);
      const hi = a + maxF;
      let cut = hi;
      let min = Infinity;
      for (let i = lo; i < hi; i++) {
        const m = (rms[i - 1] ?? rms[i]) + rms[i] + (rms[i + 1] ?? rms[i]);
        if (m < min) {
          min = m;
          cut = i;
        }
      }
      out.push({ s: a / 50, e: cut / 50 });
      a = cut;
    }
    out.push({ s: a / 50, e: b / 50 });
  };
  for (const [a, b] of raw) {
    if (b - a < 8) continue; // < 160 ms: a click, not speech
    pushSplit(a, b);
  }
  // 200 ms padding (no overlap)
  return out.map((s, i) => ({
    s: Math.max(i ? out[i - 1].e : 0, s.s - 0.2),
    e: Math.min(i < out.length - 1 ? out[i + 1].s : total, s.e + 0.2),
  }));
}

// ---------------------------------------------------------------- shared
export interface JobProgress {
  doneSec: number; // audio processed
  totalSec: number;
  note?: string; // e.g. "đang chờ hạn mức", "tạm dừng vì bạn đang đọc"
}

export interface JobEvents {
  onCue?(cue: Cue, index: number): void;
  onProgress?(p: JobProgress): void;
}

// ---------------------------------------------------------------- ① Live (paced)
export interface LiveJobOptions extends JobEvents {
  live: LiveConfig; // model + legacy apiKey; quiet is forced
  tpm: number; // Live model TPM per key (20 000)
  share: number; // 0..1 of TPM a file job may use per key
  workers: number; // parallel Live sessions
  /** true while the user dictates → the job pauses between utterances */
  isBusy?: () => boolean;
  speedCap?: number; // max × real time per session (default 8)
}

interface LiveWorker {
  live: LiveTranscriber | null;
  lease: Lease | null;
  openedAt: number;
  dead: boolean;
  text: string;
  turn: (() => void) | null;
}

export class LiveFileJob {
  readonly cues: (Cue | null)[];
  private next = 0;
  private failedSegs = 0;
  tokens = 0;

  constructor(
    private src: PcmSource,
    private segs: Segment[],
  ) {
    this.cues = segs.map(() => null);
  }

  get doneCount(): number {
    return this.cues.filter((c) => c !== null).length;
  }

  private doneSec(): number {
    return this.segs.reduce((a, s, i) => a + (this.cues[i] ? s.e - s.s : 0), 0);
  }

  async run(o: LiveJobOptions, signal: AbortSignal): Promise<Cue[]> {
    this.next = 0;
    this.failedSegs = 0;
    const total = this.segs.reduce((a, s) => a + (s.e - s.s), 0);
    const report = (note?: string) => o.onProgress?.({ doneSec: this.doneSec(), totalSec: total, note });
    report();
    const n = Math.max(1, Math.min(4, o.workers));
    log.info("ui", "① Bắt đầu phiên âm file qua Live", { segments: this.segs.length, audioSec: Math.round(total), workers: n, share: o.share });
    await Promise.all(Array.from({ length: n }, () => this.worker(o, signal, report)));
    if (signal.aborted) throw new Error("Đã dừng");
    if (this.failedSegs) log.warn("ui", "Một số đoạn không phiên âm được", { failed: this.failedSegs });
    return this.cues.filter((c): c is Cue => !!c && !!c.text);
  }

  private takeNext(): number {
    while (this.next < this.segs.length && this.cues[this.next]) this.next++;
    return this.next < this.segs.length ? this.next++ : -1;
  }

  private async open(w: LiveWorker, o: LiveJobOptions, signal: AbortSignal, report: (n?: string) => void): Promise<void> {
    const tried = new Set<string>();
    for (;;) {
      if (signal.aborted) throw new Error("Đã dừng");
      const lease = keyPool.count ? keyPool.acquireLive(o.live.model, tried) : null;
      if (keyPool.count && !lease) {
        const at = keyPool.nextRetryAt([o.live.model]);
        if (at === Infinity || at - Date.now() > 15 * 60000) throw new QuotaError(keyPool.exhaustedMessage([o.live.model]), at);
        report("tất cả key đang hết lượt — chờ…");
        await sleep(Math.max(2000, at - Date.now()), signal);
        tried.clear();
        continue;
      }
      const live = new LiveTranscriber();
      w.dead = false;
      try {
        await live.connect({ ...o.live, apiKey: lease?.key ?? o.live.apiKey, quiet: true }, {
          onInterim: () => {},
          onFinal: (t) => {
            if (t) w.text += t;
          },
          onTurnComplete: () => w.turn?.(),
          onUsage: () => {},
          onGoAway: () => (w.openedAt = 0), // reconnect before the next utterance
          onClosed: () => {
            w.dead = true;
            w.turn?.();
          },
        });
        w.live = live;
        w.lease = lease;
        w.openedAt = Date.now();
        return;
      } catch (err) {
        if (!lease) throw err;
        const kind = classifyLive((err as Error).message);
        if (kind === "transient") {
          await sleep(1500, signal);
          continue;
        }
        tried.add(lease.id);
        keyPool.fail(lease, o.live.model, kind, 0, (err as Error).message.slice(0, 120));
      }
    }
  }

  private close(w: LiveWorker): void {
    w.live?.close();
    w.live = null;
  }

  private async worker(o: LiveJobOptions, signal: AbortSignal, report: (n?: string) => void): Promise<void> {
    const w: LiveWorker = { live: null, lease: null, openedAt: 0, dead: true, text: "", turn: null };
    const step = RATE / 10; // 100 ms
    const tokPerStep = LIVE_TOK_PER_SEC / 10;
    const minGap = 100 / Math.max(1, o.speedCap ?? 8);
    const budgetId = () => w.lease?.id || "legacy";
    try {
      for (let idx = this.takeNext(); idx >= 0 && !signal.aborted; idx = this.takeNext()) {
        const seg = this.segs[idx];
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          while (o.isBusy?.()) {
            report("tạm dừng — bạn đang đọc chính tả");
            await sleep(400, signal);
          }
          // sessions: ≤ 8 min each (server limit ~10 min) or after goAway
          if (!w.live || w.dead || Date.now() - w.openedAt > 8 * 60000) {
            this.close(w);
            await this.open(w, o, signal, report);
          }
          const a = Math.round(seg.s * RATE);
          const b = Math.min(this.src.samples, Math.round(seg.e * RATE));
          const pcm = await this.src.read(a, b - a);
          w.text = "";
          for (let i = 0; i < pcm.length && !w.dead; i += step) {
            for (;;) {
              const wait = keyPool.liveWaitMs(budgetId(), tokPerStep, o.tpm, o.share);
              if (!wait) break;
              if (wait > 1500) report("đang chờ hạn mức/phút (nhường cho đọc chính tả)");
              await sleep(Math.min(wait, 2000), signal);
            }
            const t0 = performance.now();
            w.live!.sendPcm(pcm.subarray(i, Math.min(pcm.length, i + step)), RATE);
            keyPool.recordLive(budgetId(), (Math.min(step, pcm.length - i) / RATE) * LIVE_TOK_PER_SEC, true);
            const spent = performance.now() - t0;
            if (spent < minGap) await sleep(minGap - spent, signal);
          }
          if (w.dead) continue;
          const done = new Promise<void>((res) => {
            w.turn = res;
            setTimeout(res, 5000);
          });
          w.live!.endStream();
          await done;
          await sleep(80, signal); // late final fragments
          w.turn = null;
          if (w.dead) continue;
          this.tokens += ((b - a) / RATE) * LIVE_TOK_PER_SEC;
          const cue: Cue = { start: seg.s, end: seg.e, text: w.text.replace(/\s+/g, " ").trim() };
          this.cues[idx] = cue;
          if (w.lease) keyPool.success(w.lease, o.live.model);
          if (cue.text) o.onCue?.(cue, idx);
          ok = true;
          report();
        }
        if (!ok) {
          this.failedSegs++;
          log.warn("ui", "Đoạn phiên âm thất bại sau 3 lần", { at: Math.round(seg.s) });
        }
      }
    } finally {
      this.close(w);
    }
  }
}

// ---------------------------------------------------------------- ② whole pieces → Flash
export interface Piece {
  s: number;
  e: number;
}

/** Cut the file into ~targetSec pieces at the longest silence within ±45 s of each target. */
export function planPieces(an: Analysis, totalSec: number, targetSec: number): Piece[] {
  const out: Piece[] = [];
  const rms = an.rms;
  let pos = 0;
  while (totalSec - pos > targetSec * 1.25) {
    const lo = Math.floor((pos + targetSec - 45) * 50);
    const hi = Math.min(rms.length - 1, Math.floor((pos + targetSec + 45) * 50));
    let best = Math.floor((pos + targetSec) * 50);
    let bestLen = -1;
    for (let i = lo; i <= hi; ) {
      if (rms[i] < an.threshold) {
        let j = i;
        while (j <= hi && rms[j] < an.threshold) j++;
        if (j - i > bestLen) {
          bestLen = j - i;
          best = Math.floor((i + j) / 2);
        }
        i = j;
      } else i++;
    }
    const cut = best / 50;
    out.push({ s: pos, e: cut });
    pos = cut;
  }
  out.push({ s: pos, e: totalSec });
  return out;
}

export interface FileJobOptions extends JobEvents {
  models: string[]; // primary + fallbacks
  speakers: boolean;
  concurrency?: number;
  language?: string; // hint; "" = auto
  apiKey?: string; // legacy single key
}

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const INLINE_MAX = 14 * 1024 * 1024; // request limit is 20 MB incl. base64 overhead

function b64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(bin);
}

/** "01:02.5", "1:02:03", "62.5", "00:01:02,500" → seconds */
export function parseStamp(v: unknown): number {
  if (typeof v === "number") return v;
  const s = String(v ?? "").trim().replace(",", ".");
  if (!s) return NaN;
  const parts = s.split(":").map(Number);
  if (parts.some((x) => !Number.isFinite(x))) return NaN;
  return parts.reduce((a, x) => a * 60 + x, 0);
}

function prompt(speakers: boolean, language: string): string {
  return [
    `Phiên âm NGUYÊN VĂN đoạn âm thanh này bằng đúng ngôn ngữ người nói${language ? ` (thường là ${language})` : ""}. Không dịch, không tóm tắt, không thêm lời bình.`,
    "Chia thành các câu/đoạn ngắn (mỗi mục tối đa 2 câu, khoảng 2–12 giây).",
    'Mỗi mục có "start" và "end" dạng MM:SS.s tính từ đầu ĐOẠN ÂM THANH NÀY, theo đúng thứ tự thời gian.',
    speakers
      ? 'Ghi "speaker" là "Speaker 1", "Speaker 2"… nhất quán cho cùng một giọng; nếu chỉ có một người nói thì luôn là "Speaker 1".'
      : 'Để "speaker" là chuỗi rỗng.',
    "Bỏ qua đoạn chỉ có nhạc, tiếng ồn hoặc im lặng. Thêm dấu câu và viết hoa đúng chính tả.",
  ].join("\n");
}

const SCHEMA = {
  type: "ARRAY",
  items: {
    type: "OBJECT",
    properties: { start: { type: "STRING" }, end: { type: "STRING" }, speaker: { type: "STRING" }, text: { type: "STRING" } },
    required: ["start", "end", "text"],
  },
};

class TooLong extends Error {}

export class FileJob {
  readonly results: (Cue[] | null)[];
  tokens = { prompt: 0, output: 0 };
  modelsUsed = new Set<string>();
  private noThinking = new Set<string>();

  constructor(
    private src: PcmSource,
    readonly pieces: Piece[],
  ) {
    this.results = pieces.map(() => null);
  }

  get doneCount(): number {
    return this.results.filter(Boolean).length;
  }

  async run(o: FileJobOptions, signal: AbortSignal): Promise<Cue[]> {
    const total = this.pieces.reduce((a, p) => a + (p.e - p.s), 0);
    const report = (note?: string) =>
      o.onProgress?.({ doneSec: this.pieces.reduce((a, p, i) => a + (this.results[i] ? p.e - p.s : 0), 0), totalSec: total, note });
    report();
    log.info("ui", "② Bắt đầu phiên âm file bằng Flash", { pieces: this.pieces.length, audioSec: Math.round(total), models: o.models });
    let next = 0;
    const take = () => {
      while (next < this.pieces.length && this.results[next]) next++;
      return next < this.pieces.length ? next++ : -1;
    };
    let firstErr: unknown = null;
    const worker = async () => {
      for (let i = take(); i >= 0 && !signal.aborted && !firstErr; i = take()) {
        try {
          const cues = await this.piece(this.pieces[i], i, o, signal, report);
          this.results[i] = cues;
          cues.forEach((c) => o.onCue?.(c, i));
          report();
        } catch (e) {
          firstErr ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, o.concurrency ?? 2)) }, worker));
    if (signal.aborted) throw new Error("Đã dừng");
    if (firstErr) throw firstErr;
    return this.results.flat().filter((c): c is Cue => !!c);
  }

  /** One piece; split in halves if it is too big for an inline request or the answer is cut off. */
  private async piece(p: Piece, index: number, o: FileJobOptions, signal: AbortSignal, report: (n?: string) => void, depth = 0): Promise<Cue[]> {
    const audio = await this.src.chunk(p.s, p.e - p.s, index * 10 + depth);
    try {
      if (audio.data.length > INLINE_MAX) throw new TooLong("file quá lớn cho một yêu cầu");
      return await this.transcribe(p, audio, o, signal, report);
    } catch (e) {
      if (!(e instanceof TooLong) || depth >= 3 || p.e - p.s < 60) throw e;
      const mid = p.s + (p.e - p.s) / 2;
      log.warn("ui", "Đoạn quá dài cho một lần trả lời → chia đôi", { at: Math.round(p.s), sec: Math.round(p.e - p.s), why: e.message });
      const a = await this.piece({ s: p.s, e: mid }, index, o, signal, report, depth + 1);
      const b = await this.piece({ s: mid, e: p.e }, index, o, signal, report, depth + 1);
      return [...a, ...b];
    }
  }

  private async transcribe(p: Piece, audio: { mime: string; data: Uint8Array }, o: FileJobOptions, signal: AbortSignal, report: (n?: string) => void): Promise<Cue[]> {
    const dur = p.e - p.s;
    const data = b64(audio.data);
    const call = async (lease: Lease, model: string) => {
      const thinking = this.noThinking.has(model)
        ? {}
        : /^gemini-2\.5/.test(model)
          ? { thinkingConfig: { thinkingBudget: 0 } }
          : { thinkingConfig: { thinkingLevel: "MINIMAL" } };
      const body = JSON.stringify({
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: audio.mime, data } }, { text: prompt(o.speakers, o.language ?? "") }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 32768, responseMimeType: "application/json", responseSchema: SCHEMA, ...thinking },
      });
      let json: any;
      try {
        json = await apiFetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, lease, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 400 && /thinking/i.test(e.message) && !this.noThinking.has(model)) {
          this.noThinking.add(model);
          return call(lease, model);
        }
        throw e;
      }
      const cand = json?.candidates?.[0];
      const um = json?.usageMetadata ?? {};
      this.tokens.prompt += um.promptTokenCount ?? 0;
      this.tokens.output += um.candidatesTokenCount ?? 0;
      this.modelsUsed.add(model);
      const txt = (cand?.content?.parts ?? []).filter((x: any) => !x.thought).map((x: any) => x.text ?? "").join("");
      if (cand?.finishReason === "MAX_TOKENS") throw new TooLong("câu trả lời bị cắt (MAX_TOKENS)");
      let arr: any[];
      try {
        arr = JSON.parse(txt.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      } catch {
        if (dur > 90) throw new TooLong("JSON trả về bị lỗi");
        throw new Error(`Model trả về dữ liệu không đọc được (${cand?.finishReason ?? "?"})`);
      }
      return { arr: Array.isArray(arr) ? arr : [], model };
    };
    const runOnce = () =>
      keyPool.count
        ? keyPool.run(o.models, call, { signal, waitUpToMs: 5 * 60000, onWait: () => report("tất cả key đang hết lượt/phút — chờ…") })
        : (async () => {
            if (!o.apiKey) throw new Error("Chưa có API key");
            let last: unknown;
            for (const m of o.models) {
              try {
                return await call({ id: "", key: o.apiKey, label: "key" }, m);
              } catch (e) {
                last = e;
                if (!(e instanceof ApiError)) throw e;
              }
            }
            throw last;
          })();
    // transient server errors: 3 tries with backoff
    let res: { arr: any[]; model: string } | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await runOnce();
        break;
      } catch (e) {
        const transient = e instanceof ApiError && (e.status >= 500 || e.status === 0);
        if (!transient || attempt >= 2 || signal.aborted) throw e;
        await sleep(2000 * (attempt + 1), signal);
      }
    }
    return toCues(res!.arr, p.s, dur, o.speakers);
  }
}

/** Model JSON → absolute, ordered, sane cues. */
export function toCues(arr: any[], offset: number, dur: number, speakers: boolean): Cue[] {
  const raw = arr
    .map((r) => ({
      start: parseStamp(r?.start),
      end: parseStamp(r?.end),
      text: String(r?.text ?? "").replace(/\s+/g, " ").trim(),
      speaker: speakers ? normalizeSpeaker(r?.speaker) : undefined,
    }))
    .filter((c) => c.text && Number.isFinite(c.start));
  const out: Cue[] = [];
  let last = 0;
  raw.forEach((c, i) => {
    let s = Math.min(Math.max(c.start, last), dur);
    const nextStart = raw[i + 1]?.start;
    let e = Number.isFinite(c.end) && c.end > s ? c.end : Number.isFinite(nextStart) && nextStart! > s ? nextStart! : s + Math.max(1.5, c.text.length / 15);
    e = Math.min(e, dur + 0.5);
    if (e <= s) e = s + 0.8;
    out.push({ start: offset + s, end: offset + e, text: c.text, speaker: c.speaker });
    last = s;
  });
  return out;
}

/** Rough cost preview for the UI. */
export function estimate(an: Analysis, totalSec: number, tpm: number, share: number) {
  const liveTok = an.speechSec * LIVE_TOK_PER_SEC;
  const perKeyTpm = tpm * share;
  return {
    liveTokens: Math.round(liveTok),
    liveMinutesPerKey: liveTok / perKeyTpm, // wall minutes with one key
    fileTokens: Math.round(totalSec * FILE_TOK_PER_SEC),
  };
}
