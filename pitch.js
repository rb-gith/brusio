'use strict';

/* Turns a spectrum into bars, a clear tone (if there is one) and a note. Nothing here touches the screen. */
const PITCH_BARS = 16, PITCH_LOW = 20, PITCH_HIGH = 20000;
const PITCH_SPAN = Math.log(PITCH_HIGH / PITCH_LOW);
const barOf = hz => Math.max(0, Math.min(PITCH_BARS - 1, Math.floor(Math.log(hz / PITCH_LOW) / PITCH_SPAN * PITCH_BARS)));

// "B" curve of sound meters, in dB: softens deep rumble a little, but keeps the hum of a fridge
function weightB(f) {
  const a = 12194 ** 2, q = f * f;
  return 20 * Math.log10(a * q * f / ((q + 20.6 ** 2) * Math.sqrt(q + 158.5 ** 2) * (q + a))) + 0.17;
}

function newPitch(sampleRate, size) {
  const step = sampleRate / size, n = Math.min(size / 2, Math.floor(PITCH_HIGH / step));
  const weight = new Float32Array(n), db = new Float32Array(n), power = new Float64Array(n);
  for (let i = 1; i < n; i++) weight[i] = weightB(i * step);
  const TONE = 15;                             // dB above the sounds around it: noise alone doesn't reach this
  const FAINT = 20;                            // dB: quieter tones are ignored
  let bars = null, recent = [], frames = 0;

  // Usual level around each frequency (the median, so a tone doesn't count), at points 1/3 octave apart
  function background() {
    const list = [];
    for (let f = 25; f < n * step; f *= 1.26) {
      const c = f / step;
      const from = Math.max(2, Math.floor(Math.min(c / 1.3, c - 25))), to = Math.min(n - 1, Math.ceil(Math.max(c * 1.3, c + 25)));
      const every = Math.max(1, Math.floor((to - from) / 200)), some = [];
      for (let i = from; i <= to; i += every) some.push(db[i]);
      some.sort((a, b) => a - b);
      list.push([c, some[some.length >> 1]]);
    }
    return list;
  }

  // Strongest frequency that stands out clearly, or null
  function findTone() {
    const around = background(), out = new Float32Array(n);
    let k = 0, best = -1;
    const isPeak = i => out[i] >= TONE && db[i] > FAINT && db[i] >= db[i - 1] && db[i] >= db[i + 1];
    const first = Math.ceil(40 / step), last = Math.min(n - 2, Math.floor(16000 / step));
    for (let i = first - 2; i <= last + 1; i++) {
      while (k < around.length - 2 && around[k + 1][0] < i) k++;
      const [x0, y0] = around[k], [x1, y1] = around[k + 1];
      out[i] = db[i] - (y0 + (y1 - y0) * Math.max(0, Math.min(1, (i - x0) / (x1 - x0))));
    }
    for (let i = first; i <= last; i++) if (isPeak(i) && (best < 0 || db[i] > db[best])) best = i;
    if (best < 0) return null;
    // Voices and instruments: an overtone can be stronger than the note itself
    for (const d of [3, 2]) {
      const c = Math.round(best / d);
      let low = -1;
      for (let i = Math.max(first, c - 1); i <= c + 1; i++) if (isPeak(i) && db[i] > db[best] - 12) low = i;
      if (low > 0) { best = low; break; }
    }
    const a = db[best - 1], b = db[best], c = db[best + 1], bend = a - 2 * b + c;
    return (best + (bend ? 0.5 * (a - c) / bend : 0)) * step;
  }

  return {
    // spectrum: dB values from the browser; offset turns them into approximate dB of sound
    add(spectrum, offset) {
      const sums = new Float64Array(PITCH_BARS);
      const k = frames++ ? 0.45 : 1;
      for (let i = 1; i < n; i++) {
        const p = Number.isFinite(spectrum[i]) ? 10 ** ((spectrum[i] + offset + weight[i]) / 10) : 0;
        power[i] += k * (p - power[i]);
        db[i] = 10 * Math.log10(power[i] + 1e-6);
        if (i * step >= PITCH_LOW) sums[barOf(i * step)] += p / 1.73; // 1.73: width of the analysis window
      }
      const now = Array.from(sums, s => 10 * Math.log10(s + 1e-3));
      bars = bars ? bars.map((v, i) => v + (now[i] > v ? 0.6 : 0.25) * (now[i] - v)) : now;
      recent.push(findTone());
      if (recent.length > 5) recent.shift();
      return this.result();
    },
    result() {
      const tones = recent.filter(v => v !== null).sort((a, b) => a - b);
      const hz = tones.length >= 3 ? tones[tones.length >> 1] : null;
      const part = [0, 0, 0];                  // low, middle, high
      bars.forEach((v, i) => {
        const mid = PITCH_LOW * Math.exp((i + 0.5) / PITCH_BARS * PITCH_SPAN);
        part[mid < 300 ? 0 : mid < 2500 ? 1 : 2] += 10 ** (v / 10);
      });
      const all = part[0] + part[1] + part[2], top = part.indexOf(Math.max(...part));
      return { bars, hz, mostly: part[top] > all * 0.6 ? ['low', 'middle', 'high'][top] : 'mix' };
    },
  };
}

// Nearest note: English with its height on the keyboard, Italian without (Italian numbering differs)
const NOTES = {
  en: ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'],
  it: ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'],
};
function noteName(hz, language) {
  const m = Math.round(69 + 12 * Math.log2(hz / 440));
  return NOTES[language][m % 12] + (language === 'en' ? Math.floor(m / 12) - 1 : '');
}
