// Client-side silence gate (token saver).
// Gemini bills audio by duration, so long silences while the key is held are
// pure waste. We forward speech plus a short pre-roll (so word onsets aren't
// clipped) and a hangover tail (so the server's own VAD still sees a pause and
// finalizes the segment), and drop the rest of the silence.

import type { PcmFrame } from "./recorder";

export class SilenceGate {
  private floor = 0.004; // adaptive noise floor (RMS)
  private speaking = false;
  private hang = 0;
  private preRoll: PcmFrame[] = [];
  private readonly preRollFrames: number;
  private readonly hangFrames: number;

  get isSpeaking(): boolean {
    return this.speaking;
  }

  get noiseFloor(): number {
    return this.floor;
  }

  /** RMS above which a frame counts as voice (adapts to the room's noise). */
  get onThreshold(): number {
    return Math.max(0.012, this.floor * 3.2);
  }

  constructor(frameMs: number, preRollMs = 320, hangoverMs = 900) {
    this.preRollFrames = Math.max(1, Math.round(preRollMs / frameMs));
    this.hangFrames = Math.max(1, Math.round(hangoverMs / frameMs));
  }

  /** Returns the frames that should be sent for this input frame (0..n). */
  push(frame: PcmFrame): PcmFrame[] {
    const on = this.onThreshold;
    const off = on * 0.6;

    if (this.speaking) {
      if (frame.rms >= off) this.hang = this.hangFrames;
      else if (--this.hang <= 0) {
        this.speaking = false;
        this.preRoll = [frame];
        return [];
      }
      return [frame];
    }

    if (frame.rms >= on) {
      this.speaking = true;
      this.hang = this.hangFrames;
      const out = [...this.preRoll, frame];
      this.preRoll = [];
      return out;
    }

    // Silence: learn the noise floor slowly, keep a short pre-roll ring.
    this.floor = this.floor * 0.95 + frame.rms * 0.05;
    this.preRoll.push(frame);
    if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
    return [];
  }
}
