// Gemini Live transcription client (one WebSocket session per dictation).
// Protocol (ai.google.dev/gemini-api/docs/live-api/live-transcribe):
//   setup:  responseModalities [TEXT] + inputAudioTranscription {}
//   send:   sendRealtimeInput({ audio: { data, mimeType: "audio/pcm;rate=16000" } })
//   end:    sendRealtimeInput({ audioStreamEnd: true })  -> server finalizes now
//   recv:   serverContent.interimInputTranscription.text  (preview, replaces)
//           serverContent.inputTranscription.{text,finished} (final segment)
// The AI Studio Developer API rejects languageCodes/mode/customVocabulary,
// so those are only sent when "advanced" (Vertex) is explicitly enabled.

import { GoogleGenAI, Modality } from "@google/genai";
import type { Session } from "@google/genai";
import { log, redact } from "./log";

export interface LiveConfig {
  apiKey: string;
  model: string;
  advanced: boolean;
  transcribeMode: "SMART" | "VERBATIM";
  vocab: string[];
  /** file jobs: no per-message / per-utterance log lines */
  quiet?: boolean;
}

export interface LiveHandlers {
  onInterim(text: string): void;
  /** text may be "" when the server only signals `finished`. */
  onFinal(text: string, finished: boolean): void;
  onTurnComplete(): void;
  onUsage(totalTokens: number, raw: unknown): void;
  onGoAway(): void;
  onClosed(code: number, reason: string): void;
}

let cachedClient: { key: string; ai: GoogleGenAI } | null = null;
function client(apiKey: string): GoogleGenAI {
  if (!cachedClient || cachedClient.key !== apiKey) {
    cachedClient = { key: apiKey, ai: new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta" } }) };
  }
  return cachedClient.ai;
}

function toBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x2000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000) as unknown as number[]);
  }
  return btoa(bin);
}

/** Compact, privacy-safe description of a server message for the log. */
function summarize(msg: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const sc = msg.serverContent;
  if (sc) {
    if (sc.interimInputTranscription) out.interim = redact(sc.interimInputTranscription.text);
    if (sc.inputTranscription) {
      out.final = redact(sc.inputTranscription.text);
      if ("finished" in sc.inputTranscription) out.finished = sc.inputTranscription.finished;
    }
    if (sc.turnComplete) out.turnComplete = true;
    if (sc.generationComplete) out.generationComplete = true;
    if (sc.interrupted) out.interrupted = true;
    if (sc.modelTurn) {
      // The model "answering" would be wasted output tokens — make it visible.
      const parts = sc.modelTurn.parts ?? [];
      out.modelTurn = { parts: parts.length, text: redact(parts.map((p: any) => p.text ?? "").join("")) };
    }
    if (sc.outputTranscription) out.outputTranscription = redact(sc.outputTranscription.text);
    const known = new Set([
      "interimInputTranscription",
      "inputTranscription",
      "turnComplete",
      "generationComplete",
      "interrupted",
      "modelTurn",
      "outputTranscription",
    ]);
    const other = Object.keys(sc).filter((k) => !known.has(k));
    if (other.length) out.otherServerContent = other;
  }
  if (msg.usageMetadata) out.usage = msg.usageMetadata;
  if (msg.goAway) out.goAway = msg.goAway;
  const top = Object.keys(msg).filter((k) => msg[k] !== undefined && !["serverContent", "usageMetadata", "goAway", "setupComplete"].includes(k));
  if (top.length) out.otherFields = top;
  return out;
}

export class LiveTranscriber {
  private session: Session | null = null;
  private closedByUs = false;
  private open = false;
  private sentChunks = 0;
  private sendErrors = 0;
  private quiet = false;

  /** Connects and resolves only after the server's setupComplete. */
  async connect(cfg: LiveConfig, h: LiveHandlers, timeoutMs = 8000): Promise<void> {
    this.quiet = !!cfg.quiet;
    const inputAudioTranscription: Record<string, unknown> = {};
    if (cfg.advanced) {
      inputAudioTranscription.mode = cfg.transcribeMode;
      if (cfg.vocab.length) inputAudioTranscription.customVocabulary = cfg.vocab;
    }

    let resolveSetup!: () => void;
    let rejectSetup!: (e: Error) => void;
    const setup = new Promise<void>((res, rej) => {
      resolveSetup = res;
      rejectSetup = rej;
    });
    const timer = setTimeout(() => rejectSetup(new Error("Hết thời gian kết nối Gemini (mạng chậm?)")), timeoutMs);

    if (!this.quiet) log.info("live", "Mở WebSocket tới Gemini Live", { model: cfg.model, config: { responseModalities: ["TEXT"], inputAudioTranscription } });
    this.session = await client(cfg.apiKey).live.connect({
      model: cfg.model,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription,
      } as never,
      callbacks: {
        onopen: () => !this.quiet && log.info("live", "WebSocket đã mở, chờ setupComplete"),
        onmessage: (msg: any) => {
          if (msg.setupComplete) {
            this.open = true;
            if (!this.quiet) log.info("live", "← setupComplete (sẵn sàng nhận âm thanh)");
            resolveSetup();
          }
          if (!this.quiet) {
            const s = summarize(msg);
            if (Object.keys(s).length) log.debug("live", "← server", s);
          }

          const sc = msg.serverContent;
          if (sc) {
            const interim = sc.interimInputTranscription?.text;
            if (typeof interim === "string") h.onInterim(interim);
            const fin = sc.inputTranscription;
            if (fin && (typeof fin.text === "string" || fin.finished)) h.onFinal(fin.text ?? "", !!fin.finished);
            // The transcribe model ends a turn with generationComplete (observed),
            // general Live models with turnComplete — accept either.
            if (sc.turnComplete || sc.generationComplete) h.onTurnComplete();
          }
          if (msg.usageMetadata) h.onUsage(Number(msg.usageMetadata.totalTokenCount) || 0, msg.usageMetadata);
          if (msg.goAway) h.onGoAway();
        },
        onerror: (e: any) => {
          log.error("live", "WebSocket báo lỗi", { message: e?.message ?? String(e) });
          rejectSetup(new Error(e?.message || "Lỗi kết nối Gemini Live"));
        },
        onclose: (e: any) => {
          this.open = false;
          const code = Number(e?.code) || 0;
          const reason = String(e?.reason || "");
          if (!(this.quiet && this.closedByUs)) (this.closedByUs ? log.info : log.warn)("live", "WebSocket đóng", {
            code,
            reason,
            byUs: this.closedByUs,
            sentChunks: this.sentChunks,
            sendErrors: this.sendErrors,
          });
          rejectSetup(new Error(describeClose(code, reason)));
          if (!this.closedByUs) h.onClosed(code, reason);
        },
      },
    });

    try {
      await setup;
    } finally {
      clearTimeout(timer);
    }
  }

  get isOpen(): boolean {
    return this.open && !!this.session;
  }

  sendPcm(pcm: Int16Array, rate: number): boolean {
    if (!this.isOpen) return false;
    try {
      this.session!.sendRealtimeInput({ audio: { data: toBase64(pcm), mimeType: `audio/pcm;rate=${rate}` } });
      this.sentChunks++;
      return true;
    } catch (err) {
      if (this.sendErrors++ === 0) log.error("live", "Gửi âm thanh thất bại", { message: (err as Error).message });
      return false;
    }
  }

  endStream(): boolean {
    if (!this.isOpen) {
      log.warn("live", "Không gửi được audioStreamEnd: kết nối chưa mở/đã đóng");
      return false;
    }
    try {
      this.session!.sendRealtimeInput({ audioStreamEnd: true });
      if (!this.quiet) log.info("live", "→ audioStreamEnd (yêu cầu server chốt bản cuối)", { sentChunks: this.sentChunks });
      return true;
    } catch (err) {
      log.error("live", "Gửi audioStreamEnd thất bại", { message: (err as Error).message });
      return false;
    }
  }

  close(): void {
    if (!this.session) return;
    this.closedByUs = true;
    this.open = false;
    try {
      this.session.close();
    } catch {
      /* ignore */
    }
    this.session = null;
  }
}

export function describeClose(code: number, reason: string): string {
  const r = reason.trim();
  if (/api key|API_KEY|permission|unauth/i.test(r) || code === 1008) {
    return `API key không hợp lệ hoặc không có quyền (${r || code}).`;
  }
  if (/quota|exhaust|rate|429/i.test(r)) return `Hết hạn mức/quota Gemini: ${r}`;
  if (/not found|not supported|model/i.test(r)) return `Model/tham số không được hỗ trợ: ${r}`;
  if (code === 1006) return "Mất kết nối mạng tới Gemini (1006).";
  return r ? `Gemini đóng kết nối: ${r}` : `Gemini đóng kết nối (mã ${code}).`;
}
