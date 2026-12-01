// audio-mix: what /scenes needs beyond readWav/envelope (which stay in server.mjs and are injected): reading only a WAV's
// header, putting every line's samples on a per-speaker track at its start time, summing the tracks into the one soundtrack,
// and writing 16-bit PCM. Mono throughout (readWav keeps the first channel, as /jobs does).
import fs from 'node:fs';

/** Header-only look at a WAV: {rate, ch, bits, fmt, dur, dataBytes}. Throws Error('...') on a file that is not 16-bit PCM WAV. */
export function wavInfo(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, head = Buffer.alloc(Math.min(size, 4096));
    fs.readSync(fd, head, 0, head.length, 0);
    if (head.length < 12 || head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') throw new Error('audio is not a WAV');
    let o = 12, rate = 0, ch = 1, bits = 0, fmt = 0, dataLen = -1;
    while (o + 8 <= head.length) {
      const id = head.toString('ascii', o, o + 4), sz = head.readUInt32LE(o + 4);
      if (id === 'fmt ') { fmt = head.readUInt16LE(o + 8); ch = head.readUInt16LE(o + 10); rate = head.readUInt32LE(o + 12); bits = head.readUInt16LE(o + 22); }
      if (id === 'data') { dataLen = Math.min(sz, size - (o + 8)); break; }
      o += 8 + sz + (sz & 1);
    }
    if (fmt !== 1 || bits !== 16 || dataLen < 0 || !rate || !ch) throw new Error('WAV must be 16-bit PCM');
    return { rate, ch, bits, fmt, dataBytes: dataLen, dur: Math.floor(dataLen / (2 * ch)) / rate };
  } finally { fs.closeSync(fd); }
}

/** linear-interpolation resample of a mono Float32Array */
export function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.max(1, Math.round((x.length * to) / from)), y = new Float32Array(n), r = from / to;
  for (let i = 0; i < n; i++) { const p = i * r, i0 = Math.floor(p), k = p - i0; y[i] = (x[i0] ?? 0) * (1 - k) + (x[Math.min(x.length - 1, i0 + 1)] ?? 0) * k; }
  return y;
}

/** Per-speaker tracks and the mix. lines: [{speaker, start, x?: Float32Array, rate?: number}] (start in seconds from the first audio
 *  sample; no x = a silent line). totalSec: length of every track. Returns {rate, tracks:{speaker: Float32Array}, mix, peak}.
 *  The common rate is the highest one among the lines (24000 when none has audio). Lines of different speakers that overlap in time add. */
export function buildTracks(lines, speakers, totalSec) {
  const rate = lines.reduce((m, l) => (l.x ? Math.max(m, l.rate) : m), 0) || 24000;
  const n = Math.ceil(totalSec * rate), tracks = Object.fromEntries(speakers.map((s) => [s, new Float32Array(n)])), mix = new Float32Array(n);
  for (const l of lines) {
    if (!l.x) continue;
    const x = resample(l.x, l.rate, rate), at = Math.round(l.start * rate), t = tracks[l.speaker];
    for (let i = 0; i < x.length; i++) { const j = at + i; if (j < 0 || j >= n) continue; t[j] += x[i]; mix[j] += x[i]; }
  }
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(mix[i]));
  if (peak > 0.98) { const g = 0.98 / peak; for (let i = 0; i < n; i++) mix[i] *= g; }   // no clipping in the summed soundtrack (tracks only feed the mouth)
  return { rate, tracks, mix, peak };
}

export function writeWav(file, x, rate) {
  const n = x.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8, 'ascii'); buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36, 'ascii'); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, buf);
}

/** RMS of x over [t0, t1) seconds */
export function rmsWindow(x, rate, t0, t1) {
  const a = Math.max(0, Math.floor(t0 * rate)), b = Math.min(x.length, Math.floor(t1 * rate));
  if (b <= a) return 0; let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a));
}
