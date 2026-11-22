// AudioWorkletProcessor (audio render thread).
// The AudioContext runs at 16 kHz, so Chromium already resampled the mic.
// Here we only convert Float32 -> PCM16 and compute RMS per ~64 ms frame,
// keeping all per-sample work off the UI thread.
//
// "flush" message: post the partially filled frame NOW (instead of dropping
// it) and then a {flushed:true} marker. Port messages are ordered, so once the
// marker arrives every captured sample has been delivered.
class PcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // ~64 ms per frame at whatever rate the context actually runs.
    this.size = Math.max(256, Math.round(sampleRate * 0.064));
    this.buf = new Int16Array(this.size);
    this.n = 0;
    this.sq = 0;
    this.port.onmessage = (ev) => {
      if (ev.data === "flush") {
        if (this.n > 0) this.post(this.n);
        this.port.postMessage({ flushed: true });
      }
    };
  }

  post(count) {
    const pcm = count === this.size ? this.buf : this.buf.slice(0, count);
    const rms = Math.sqrt(this.sq / count);
    this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
    this.buf = new Int16Array(this.size);
    this.n = 0;
    this.sq = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      let s = ch[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      this.sq += s * s;
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.size) this.post(this.size);
    }
    return true;
  }
}

registerProcessor("pcm-processor", PcmProcessor);
