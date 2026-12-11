// Formant 5-vowel lip-sync cue for WAV speech tracks, adapted from src/runtime/vowel.ts and
// mixel-toolbox/packages/live2d-tracker/src/vowelFormant.ts (MIT). Zero dependencies.
// Measures two formant band log-ratios per ~21 ms Blackman window:
//   back  = dB(300..900 Hz / 1800..3500 Hz)  (high for round O/U, low for wide I/E)
//   close = dB(250..650 Hz / 650..1300 Hz)   (keeps open A off "wide")
// Output is smoothed in [-1, 1]: -1 round (O/U), 0 open/neutral (A/rest), +1 wide (I/E).

const BACK = [300, 900, 1800, 3500];
const CLOSE = [250, 650, 650, 1300];
const PRIOR = 15;
const ROUND_AT = 10;
const WIDE_AT = 3;
const CLOSE_AT = 8;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export class VowelCue {
  constructor() {
    this.center = PRIOR;
    this.value = 0;
    this._seen = 0;
  }

  /** Push one linear power spectrum frame (bin k at k * hz) at normalized loudness [0..1]. */
  push(power, hz, level, dt) {
    const sum = (a, b) => {
      let s = 1e-12;
      const step = Math.max(1e-3, hz);
      const k0 = Math.max(1, Math.ceil(a / step));
      const k1 = Math.min(power.length - 1, Math.floor((b - 1e-9) / step));
      for (let k = k0; k <= k1; k++) s += Math.max(0, power[k]);
      return s;
    };
    const back = 10 * Math.log10(sum(BACK[0], BACK[1]) / sum(BACK[2], BACK[3]));
    const close = 10 * Math.log10(sum(CLOSE[0], CLOSE[1]) / sum(CLOSE[2], CLOSE[3]));
    let target = 0;
    if (level > 0.15) {
      if (level > 0.3) {
        this._seen += dt;
        const k = Math.min(1, dt / Math.min(3, 0.3 + this._seen));
        this.center += (clamp(back, 8, 24) - this.center) * k;
      }
      const round = (back - this.center) / ROUND_AT;
      const wide = ((this.center - back) / WIDE_AT) * clamp((close - CLOSE_AT + 4) / 4, 0, 1);
      target = clamp(wide > 0 ? wide : -Math.max(0, round), -1, 1);
    }
    this.value += (target - this.value) * Math.min(1, dt / 0.035);
    return this.value;
  }

  reset() {
    this.value = 0;
  }
}

/** In-place radix-2 Cooley-Tukey FFT on power-of-two Float32Array buffers. */
export function radix2Fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    const wr = Math.cos(a), wi = Math.sin(a);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const p = i + k, q = p + half;
        const tr = re[q] * cr - im[q] * ci;
        const ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti;
        re[p] += tr; im[p] += ti;
        const c2 = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = c2;
      }
    }
  }
}

/** Build a 100 Hz (3-frame lead) formant vowel interpolator (tSec) => [-1, 1] for a mono PCM track. */
export function vowelTrack({ x, rate }, envAt, { fps = 100, lead = 3 } = {}) {
  if (!x || !x.length || !rate) return () => 0;
  const hop = rate / fps;
  const m = Math.ceil(x.length / Math.max(1, Math.round(hop)));
  const size = Math.max(64, 1 << Math.round(Math.log2(0.0213 * rate)));
  const denom = Math.max(1, size - 1);
  const win = Float32Array.from(
    { length: size },
    (_, i) => 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / denom) + 0.08 * Math.cos((4 * Math.PI * i) / denom),
  );
  const re = new Float32Array(size), im = new Float32Array(size), pw = new Float32Array(size >> 1);
  const out = new Float32Array(m);
  const cue = new VowelCue();
  const half = size >> 1;
  for (let f = 0; f < m; f++) {
    const c = Math.round((f + lead) * hop);
    for (let i = 0; i < size; i++) {
      const j = c - half + i;
      re[i] = (j >= 0 && j < x.length ? x[j] : 0) * win[i];
      im[i] = 0;
    }
    radix2Fft(re, im);
    for (let k = 0; k < half; k++) pw[k] = re[k] * re[k] + im[k] * im[k];
    const lv = envAt ? envAt(f / fps) : 0;
    out[f] = cue.push(pw, rate / size, lv, 1 / fps);
  }
  return (t) => {
    const f = t * fps;
    if (f < 0 || f >= m) return 0;
    const i = Math.floor(f), k = f - i;
    return (out[i] ?? 0) * (1 - k) + (out[i + 1] ?? 0) * k;
  };
}
