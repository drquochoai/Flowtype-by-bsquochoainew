// Test audio source: plays a PCM16 buffer in real time (64 ms frames), then
// keeps emitting silence until stopped — like a user who finished speaking but
// still holds the key. Lets the self-test exercise the exact production path
// (silence gate → queue → Gemini → finals → finalize) without a microphone.

import type { AudioSource, PcmFrame, StartInfo } from "./recorder";

export class PcmPlayer implements AudioSource {
  private timer: number | undefined;
  private pos = 0;
  private resolveDone!: () => void;
  /** Resolves once the whole buffer has been played. */
  readonly done = new Promise<void>((r) => (this.resolveDone = r));

  constructor(
    private pcm: Int16Array,
    readonly rate: number,
  ) {}

  async prepare(): Promise<void> {}

  async start(onFrame: (f: PcmFrame) => void): Promise<StartInfo> {
    const size = Math.round(this.rate * 0.064);
    this.timer = window.setInterval(() => {
      const frame = new Int16Array(size);
      const n = Math.max(0, Math.min(size, this.pcm.length - this.pos));
      if (n > 0) frame.set(this.pcm.subarray(this.pos, this.pos + n));
      this.pos += size;
      if (this.pos >= this.pcm.length) this.resolveDone();
      let sq = 0;
      for (let i = 0; i < size; i++) sq += (frame[i] / 32768) ** 2;
      onFrame({ pcm: frame, rms: Math.sqrt(sq / size) });
    }, 64);
    return { warm: false, openMs: 0, preRollMs: 0 };
  }

  async stop(_opts?: { flush?: boolean }): Promise<void> {
    window.clearInterval(this.timer);
  }
}
