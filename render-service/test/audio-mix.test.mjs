import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { wavInfo, resample, buildTracks, writeWav, rmsWindow } from '../audio-mix.mjs';
import { serverFns, tone } from './helpers.mjs';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-audio-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('writeWav -> wavInfo / the server\'s readWav agree on rate, length and samples', () => {
  const { readWav } = serverFns(), x = tone(24000, 0.5, 220), f = path.join(tmp, 'a.wav'); writeWav(f, x, 24000);
  const i = wavInfo(f); assert.equal(i.rate, 24000); assert.equal(i.ch, 1); assert.ok(Math.abs(i.dur - 0.5) < 1e-6);
  const w = readWav(f); assert.equal(w.rate, 24000); assert.equal(w.x.length, x.length); assert.ok(Math.abs(w.x[1000] - x[1000]) < 1 / 32768 + 1e-9);
});
test('wavInfo rejects what /jobs rejects: not a WAV, not 16-bit PCM', () => {
  const f = path.join(tmp, 'junk.wav'); fs.writeFileSync(f, Buffer.from('hello world, I am not a wav file at all')); assert.throws(() => wavInfo(f), /not a WAV/);
  const b = Buffer.alloc(60); b.write('RIFF', 0); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(16, 40);
  const g = path.join(tmp, 'float.wav'); fs.writeFileSync(g, b); assert.throws(() => wavInfo(g), /16-bit PCM/);
});
test('wavInfo of a stereo file counts frames, not samples; a data size larger than the file is clipped to the file', () => {
  const n = 2400, b = Buffer.alloc(44 + n * 4); b.write('RIFF', 0); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(24000, 24); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(0x7fffffff, 40);
  const f = path.join(tmp, 's.wav'); fs.writeFileSync(f, b); const i = wavInfo(f); assert.equal(i.ch, 2); assert.ok(Math.abs(i.dur - 0.1) < 1e-9);
});
test('resample keeps duration and a tone\'s energy', () => {
  const x = tone(16000, 1, 300), y = resample(x, 16000, 24000); assert.equal(y.length, 24000); assert.equal(resample(x, 16000, 16000), x);
  assert.ok(Math.abs(rmsWindow(y, 24000, 0, 1) / rmsWindow(x, 16000, 0, 1) - 1) < 0.02);
});
test('buildTracks: each line lands on its speaker\'s track at its start; the mix is the sum; tracks are silent elsewhere', () => {
  const R = 24000, a = tone(R, 1, 220), b = tone(R, 1, 330, 4.3);
  const T = buildTracks([{ speaker: 'a', start: 0.5, x: a, rate: R }, { speaker: 'b', start: 2.0, x: b, rate: R }, { speaker: 'a', start: 4, dur: 1 }], ['a', 'b', 'c'], 5);
  assert.equal(T.rate, R); assert.equal(T.mix.length, 5 * R); assert.equal(Object.keys(T.tracks).join(), 'a,b,c');
  assert.ok(rmsWindow(T.tracks.a, R, 0.5, 1.5) > 0.05); assert.equal(rmsWindow(T.tracks.a, R, 0, 0.49), 0); assert.equal(rmsWindow(T.tracks.a, R, 1.51, 5), 0);
  assert.ok(rmsWindow(T.tracks.b, R, 2.0, 3.0) > 0.05); assert.equal(rmsWindow(T.tracks.b, R, 0, 1.99), 0); assert.equal(rmsWindow(T.tracks.c, R, 0, 5), 0, 'a speaker with no line has a silent track');
  for (const [t0, t1] of [[0.5, 1.5], [2, 3]]) assert.ok(Math.abs(rmsWindow(T.mix, R, t0, t1) - Math.max(rmsWindow(T.tracks.a, R, t0, t1), rmsWindow(T.tracks.b, R, t0, t1))) < 1e-9, 'with no overlap the mix equals the one speaker');
  assert.equal(rmsWindow(T.mix, R, 3.01, 5), 0);
});
test('buildTracks: samples land on the right index (sample-exact), rates are unified, loud mixes are scaled below clipping', () => {
  const R = 8000, one = new Float32Array(R).fill(0.5), T = buildTracks([{ speaker: 'a', start: 1, x: one, rate: R }], ['a'], 3); assert.equal(T.mix[R - 1], 0); assert.equal(T.mix[R], 0.5); assert.equal(T.mix[2 * R - 1], 0.5); assert.equal(T.mix[2 * R], 0);
  const mixed = buildTracks([{ speaker: 'a', start: 0, x: new Float32Array(8000).fill(0.5), rate: 8000 }, { speaker: 'b', start: 0, x: new Float32Array(24000).fill(0.25), rate: 24000 }], ['a', 'b'], 1);
  assert.equal(mixed.rate, 24000); assert.equal(mixed.tracks.a.length, 24000);
  const loud = buildTracks([{ speaker: 'a', start: 0, x: new Float32Array(100).fill(0.9), rate: 1000 }, { speaker: 'b', start: 0, x: new Float32Array(100).fill(0.9), rate: 1000 }], ['a', 'b'], 0.1); assert.ok(Math.max(...loud.mix) <= 0.98 + 1e-6); assert.ok(loud.peak > 1.5);
  assert.equal(buildTracks([], ['a'], 1).rate, 24000, 'all-silent scene');
});
test('per-speaker mouth envelope: the server\'s own envelope(), run on each speaker\'s track, opens only in that speaker\'s own lines', () => {
  const { envelope } = serverFns(), R = 24000, a = tone(R, 1.5, 220, 3.7), b = tone(R, 1.0, 330, 4.3);
  const T = buildTracks([{ speaker: 'a', start: 0, x: a, rate: R }, { speaker: 'b', start: 2.0, x: b, rate: R }], ['a', 'b'], 3.1);
  const ea = envelope({ x: T.tracks.a, rate: R }), eb = envelope({ x: T.tracks.b, rate: R }), peak = (e, t0, t1) => { let m = 0; for (let t = t0; t < t1; t += 0.01) m = Math.max(m, e(t)); return m; };
  assert.ok(peak(ea, 0.1, 1.4) > 0.5, 'a opens while a talks'); assert.ok(peak(eb, 2.1, 2.9) > 0.5, 'b opens while b talks');
  assert.ok(peak(ea, 1.7, 3.0) < 0.02, 'a stays shut while b talks'); assert.ok(peak(eb, 0, 1.95) < 0.02, 'b stays shut while a talks');
  const whole = envelope({ x: T.mix, rate: R }); assert.ok(peak(whole, 1.7, 1.95) < 0.02);
});
test('rmsWindow edge cases', () => { assert.equal(rmsWindow(new Float32Array(10), 10, 5, 5), 0); assert.equal(rmsWindow(new Float32Array(10).fill(1), 10, -5, 100), 1); });
