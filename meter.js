/* Runs beside the page: turns the microphone signal into one loudness value every 1/8 second.
   The sound itself never leaves this file; only the loudness number does.
   A-weighting (how our ears hear) = four high-pass and two low-pass first-order filters. */
const HIGH = [20.6, 20.6, 107.7, 737.9], LOW = [12194, 12194];

function section(fc, high) {
  const k = Math.tan(Math.PI * Math.min(fc, sampleRate * 0.45) / sampleRate);
  const b0 = high ? 1 / (1 + k) : k / (1 + k);
  return { b0, b1: high ? -b0 : b0, a1: (k - 1) / (k + 1), x: 0, y: 0 };
}
function gainAt(s, f) {
  const w = 2 * Math.PI * f / sampleRate, c = Math.cos(w), n = Math.sin(w);
  return Math.hypot(s.b0 + s.b1 * c, s.b1 * n) / Math.hypot(1 + s.a1 * c, s.a1 * n);
}

class Meter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sections = [...HIGH.map(f => section(f, true)), ...LOW.map(f => section(f, false))];
    this.gain = 1 / this.sections.reduce((g, s) => g * gainAt(s, 1000), 1); // 0 dB at 1 kHz
    this.block = Math.round(sampleRate / 8);
    this.sum = 0; this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      let v = ch[i] * this.gain;
      for (const s of this.sections) {
        const y = s.b0 * v + s.b1 * s.x - s.a1 * s.y;
        s.x = v; s.y = y; v = y;
      }
      this.sum += v * v;
      if (++this.n === this.block) {
        this.port.postMessage(this.sum / this.n);
        this.sum = 0; this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('meter', Meter);
