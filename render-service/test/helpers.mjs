// test helpers: the real readWav / envelope of service/server.mjs (extracted from its text, so the tests run against what /jobs runs)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
export function serverFns(file = path.join(here, '../server.mjs')) {
  const src = fs.readFileSync(file, 'utf8');
  const grab = (name) => { const m = new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`).exec(src); if (!m) throw new Error(`server.mjs has no function ${name}`); return m[0]; };
  return new Function('fs', `${grab('readWav')}\n${grab('envelope')}\nreturn {readWav, envelope}`)(fs);
}
// a synthetic voiced tone with a syllable envelope, 16-bit mono
export function tone(rate, sec, hz, syl = 4, amp = 0.45) {
  const n = Math.round(rate * sec), x = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / rate; x[i] = amp * (Math.sin(2 * Math.PI * hz * t) + 0.5 * Math.sin(4 * Math.PI * hz * t)) * (0.5 + 0.5 * Math.sin(2 * Math.PI * syl * t - 1.2)); }
  return x;
}
// a ctx for validateScene with two fake models and a few fake WAVs
export function fakeCtx(over = {}) {
  const caps = { expressions: ['smile', 'happy', 'angry', 'sad', 'relaxed', 'surprised'], actions: ['nod', 'shake', 'tilt', 'hop', 'shy'] };
  const audio = { 'a1.wav': { dur: 1.5, rate: 24000 }, 'b1.wav': { dur: 1.0, rate: 24000 }, 'long.wav': { dur: 60, rate: 24000 } };
  return { vrmCaps: (n) => (/^(x|y|z|w)\.vrm$/.test(n) ? caps : null), hasBg: (n) => n === 'bg.jpg', safeName: (n) => /^[A-Za-z0-9_.-]{1,80}$/.test(n) && !n.startsWith('.'),
    audioInfo: (n) => { if (n === 'bad.wav') throw new Error('WAV must be 16-bit PCM'); return audio[n] || null; }, limits: {}, ...over };
}
export const duo = (extra = {}) => ({ schema: 'arona-scene/1', canvas: { orientation: 'landscape', fps: 24 }, actors: [{ id: 'a', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }],
  timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav' }], ...extra });
