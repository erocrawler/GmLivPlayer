import test from 'node:test';
import assert from 'node:assert/strict';
import { vowelTrack, VowelCue, radix2Fft } from '../vowel-track.mjs';
import { evaluateBlinkCurve, createBlinkDirector, stepBlinkDirector } from '../live2d/blink-envelope.mjs';
import { validateScene, buildFramePlan } from '../scene-plan.mjs';
import { fakeCtx, duo, serverFns } from './helpers.mjs';

function synthTone(rate, sec, partials) {
  const n = Math.round(rate * sec);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    let s = 0;
    for (const [hz, amp] of partials) s += amp * Math.sin(2 * Math.PI * hz * t);
    x[i] = s;
  }
  return x;
}

test('vowelTrack classifies low-formant (O/U) negative and wide high-F2 (I/E) positive', () => {
  const rate = 24000;
  const roundX = synthTone(rate, 0.5, [[450, 0.45], [720, 0.25]]);
  const wideX = synthTone(rate, 0.5, [[350, 0.25], [2400, 0.40]]);
  const silent = new Float32Array(Math.round(rate * 0.4));

  const { envelope } = serverFns();
  const vRound = vowelTrack({ x: roundX, rate }, envelope({ x: roundX, rate }));
  const vWide = vowelTrack({ x: wideX, rate }, envelope({ x: wideX, rate }));
  const vSilent = vowelTrack({ x: silent, rate }, () => 0);

  assert.ok(vRound(0.25) < -0.25, `expected negative O/U vowel cue, got ${vRound(0.25)}`);
  assert.ok(vWide(0.25) > 0.25, `expected positive I/E vowel cue, got ${vWide(0.25)}`);
  assert.equal(vSilent(0.2), 0);
  assert.equal(vRound(-0.1), 0);
  assert.equal(vRound(10), 0);
});

test('radix2Fft recovers fundamental peak bin cleanly', () => {
  const n = 256, rate = 24000, targetBin = 8;
  const hz = (targetBin * rate) / n;
  const re = new Float32Array(n), im = new Float32Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * hz * i) / rate);
  radix2Fft(re, im);
  let bestBin = 0, bestPow = -1;
  for (let k = 0; k < n >> 1; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    if (p > bestPow) { bestPow = p; bestBin = k; }
  }
  assert.equal(bestBin, targetBin);
  const cue = new VowelCue();
  assert.equal(cue.value, 0);
  cue.reset();
  assert.equal(cue.value, 0);
});

test('buildFramePlan includes optional vowel channel only when vowels are supplied', () => {
  const { scene: sc, warnings } = validateScene(duo(), fakeCtx());
  assert.deepEqual(warnings, []);
  const envs = { a: (t) => (t >= 0 && t < 1.5 ? 0.8 : 0), b: () => 0 };
  const planPlain = buildFramePlan(sc, envs);
  assert.equal(planPlain.frame(10).actors.a.vowel, undefined);

  const planWithVowels = buildFramePlan(sc, envs, { a: () => -0.6, b: () => 2.5 });
  const fr = planWithVowels.frame(10);
  assert.equal(fr.actors.a.vowel, -0.6);
  assert.equal(fr.actors.b.vowel, 1);
});

test('evaluateBlinkCurve holds exact 0.0 across [0.26, 0.45] with asymmetric snap/reopen', () => {
  assert.equal(evaluateBlinkCurve(0), 1);
  assert.equal(evaluateBlinkCurve(1), 1);
  assert.equal(evaluateBlinkCurve(0.26), 0);
  assert.equal(evaluateBlinkCurve(0.35), 0);
  assert.equal(evaluateBlinkCurve(0.45), 0);
  // Halfway through close (0.13) -> 1 - 0.5^2 = 0.75; reopen at 0.725 (halfway through 0.45..1.0) > 0.85
  assert.ok(Math.abs(evaluateBlinkCurve(0.13) - 0.75) < 1e-6);
  assert.ok(evaluateBlinkCurve(0.725) > evaluateBlinkCurve(0.13));
});

test('stepBlinkDirector stays open during warmup, catches 0.0 at 24fps, and desyncs across seeds', () => {
  const dA1 = createBlinkDirector('0:arona');
  const dA2 = createBlinkDirector('0:arona');
  const dB = createBlinkDirector('1:plana');
  const dt = 1 / 24;

  // Initial 6 warmup frames (0.25s) must stay fully open so measureBounds sees wide-open eyes
  for (let i = 0; i < 6; i++) {
    const a1 = stepBlinkDirector(dA1, dt);
    const a2 = stepBlinkDirector(dA2, dt);
    const b = stepBlinkDirector(dB, dt);
    assert.deepEqual(a1, { eyeL: 1, eyeR: 1, isBlinking: false });
    assert.deepEqual(a2, a1);
    assert.deepEqual(b, { eyeL: 1, eyeR: 1, isBlinking: false });
  }

  let closedA = 0, closedB = 0, differCount = 0;
  for (let i = 6; i < 24 * 12; i++) {
    const a1 = stepBlinkDirector(dA1, dt);
    const a2 = stepBlinkDirector(dA2, dt);
    const b = stepBlinkDirector(dB, dt);
    assert.deepEqual(a2, a1);
    if (a1.eyeL === 0 || a1.eyeR === 0) closedA++;
    if (b.eyeL === 0 || b.eyeR === 0) closedB++;
    if (Math.abs(a1.eyeL - b.eyeL) > 0.05) differCount++;
  }
  assert.ok(closedA >= 1, `expected >=1 fully closed blink frame for actor A, got ${closedA}`);
  assert.ok(closedB >= 1, `expected >=1 fully closed blink frame for actor B, got ${closedB}`);
  assert.ok(differCount >= 2, `expected actors to blink at different times, differCount=${differCount}`);
});
