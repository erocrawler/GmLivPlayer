import test from 'node:test'; import assert from 'node:assert/strict';
import { lineTarget, lineTargets, buildLookSegments, holdSegments, bridgeDips, easeBetween, SWING, lookFrame, dirAngles, softClamp, lookAngles, boneShares, eyeTurn, wrapDeg, LOOKAT_DEFAULTS, LOOKAT_RANGES } from '../scene-look.mjs';
import { validateScene, buildFramePlan, SceneValidationError, httpStatusFor } from '../scene-plan.mjs';
import { fakeCtx, duo } from './helpers.mjs';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} !~ ${b}`);
const codes = (body, ctx = fakeCtx()) => { try { validateScene(body, ctx); return []; } catch (e) { assert.ok(e instanceof SceneValidationError, String(e)); return e.errors.map((x) => x.code); } };
const trio = (extra = {}, tl) => ({ schema: 'arona-scene/1', canvas: { orientation: 'landscape', fps: 24 }, pre: 0, post: 0,
  actors: [{ id: 'a', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }, { id: 'c', vrm: 'z.vrm' }],
  timeline: tl || [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 0.5 }, { speaker: 'c', audio: 'b1.wav', gap: 0.5 }, { speaker: 'a', audio: 'b1.wav', gap: 3 }], ...extra });
const A = (ids) => ids.map((id, i) => ({ id, cx: 0.2 + 0.3 * i }));
const segsOf = (scene, id) => buildLookSegments(scene)[id];
const targetAt = (segs, t) => { let r = segs[0].target; for (const s of segs) if (s.t <= t + 1e-9) r = s.target; return r; };

// ---------------------------------------------------------------- who is addressed
test('lineTarget: explicit `to` wins; two actors face each other; 3+: the speaker answered, else the next different speaker, else the nearest', () => {
  const lines = [{ speaker: 'a' }, { speaker: 'b' }, { speaker: 'c', to: 'a' }, { speaker: 'c' }, { speaker: 'a', to: 'camera' }];
  assert.equal(lineTarget(A(['a', 'b']), [{ speaker: 'a' }, { speaker: 'a' }], 1), 'b', 'with two actors it is always the other');
  assert.equal(lineTarget(A(['a', 'b', 'c']), lines, 0), 'b', 'first line: the next different speaker (the one who will answer)');
  assert.equal(lineTarget(A(['a', 'b', 'c']), lines, 1), 'a', 'b answers a');
  assert.equal(lineTarget(A(['a', 'b', 'c']), lines, 2), 'a', 'explicit to');
  assert.equal(lineTarget(A(['a', 'b', 'c']), lines, 3), 'b', 'c again, no to: the last different speaker before it is b');
  assert.equal(lineTarget(A(['a', 'b', 'c']), lines, 4), 'camera');
  const solo = [{ speaker: 'b' }, { speaker: 'b' }];
  assert.equal(lineTarget([{ id: 'a', cx: 0.1 }, { id: 'b', cx: 0.5 }, { id: 'c', cx: 0.62 }], solo, 0), 'c', 'one speaker only: the nearest one on the stage');
  assert.equal(lineTarget([{ id: 'a', cx: 0.5 }], [{ speaker: 'a' }], 0), null, 'alone: nobody');
  assert.equal(lineTarget([{ id: 'a', cx: 0.5 }], [{ speaker: 'a', to: 'camera' }], 0), 'camera');
});

// ---------------------------------------------------------------- target curves
const mk = (look = {}, over = {}) => { const { scene } = validateScene(duo({ lookAt: look, ...over }), fakeCtx()); return scene; };
test('duo auto: the speaker turns to the other a lead before its line, holds, then returns; the listener follows after its reaction time and stays through the pause', () => {
  const sc = mk({ mode: 'auto' }, { pre: 0, timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 3 }] });
  const [l1, l2] = sc.timeline, P = LOOKAT_DEFAULTS, a = segsOf(sc, 'a'), b = segsOf(sc, 'b');
  assert.equal(a[0].target, null); assert.equal(b[0].target, null);
  near(a[1].t, l1.start - P.leadMs / 1000); assert.equal(a[1].target, 'b');
  near(b[1].t, l1.start + P.delayMs / 1000); assert.equal(b[1].target, 'a');
  near(a[2].t, l1.end + P.holdMs / 1000); assert.equal(a[2].target, null, 'speaker back to neutral after the hold');
  near(b[2].t, l1.end + P.listenHoldMs / 1000); assert.equal(b[2].target, null, 'and goes back to neutral after the listen hold');
  assert.equal(targetAt(b, l1.end + 1.0), 'a', 'the listener keeps looking at the last speaker through a pause of 1 s');
  // line 2 (b speaks, 3 s later): b turns to a, a (listener) follows
  assert.equal(targetAt(b, l2.start), 'a'); assert.equal(targetAt(a, l2.start + 0.5), 'b');
});
test('lines back to back: no trip through neutral between them (the hold covers the gap)', () => {
  const sc = mk({}, { timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 0.2 }, { speaker: 'a', audio: 'a1.wav', gap: 0.2 }] });
  for (const id of ['a', 'b']) { const s = segsOf(sc, id); assert.ok(s.slice(1).every((x) => x.target !== null) || s.at(-1).target === null, `${id}: ${JSON.stringify(s)}`); assert.equal(s.slice(1, -1).filter((x) => x.target === null).length, 0, `${id} never goes neutral mid-dialogue`); }
});
test('a short pause in the claims (gap 0.35 s between two lines) is bridged: no dip to neutral; a long pause still returns to rest', () => {
  const sc = mk({}, { timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 0.35 }, { speaker: 'a', audio: 'a1.wav', gap: 0.35 }] });
  for (const id of ['a', 'b']) assert.equal(segsOf(sc, id).slice(1, -1).filter((x) => x.target === null).length, 0, id + JSON.stringify(segsOf(sc, id)));
  const far = mk({}, { timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 4 }] });
  assert.deepEqual(segsOf(far, 'a').map((x) => x.target), [null, 'b', null, 'b', null], 'a: turns to b, back to rest in the long pause, turns again when b talks, rest at the end');
  assert.deepEqual(bridgeDips([{ t: -Infinity, target: null }, { t: 1, target: 'a' }, { t: 2, target: null }, { t: 2.2, target: 'a' }, { t: 5, target: null }], 0.65).map((x) => x.target), [null, 'a', null]);
});
test('trio: the speaker looks at `to` (or the one it answers), the others look at the speaker', () => {
  const { scene } = validateScene(trio({ lookAt: {} }, [{ speaker: 'a', audio: 'a1.wav', to: 'c' }, { speaker: 'b', audio: 'b1.wav', gap: 0.5 }, { speaker: 'c', audio: 'b1.wav', gap: 0.5, to: 'camera' }]), fakeCtx());
  const [l1, l2, l3] = scene.timeline, mid = (l) => (l.start + l.end) / 2;
  assert.deepEqual(lineTargets(scene), ['c', 'a', 'camera']);
  assert.equal(targetAt(segsOf(scene, 'a'), mid(l1)), 'c'); assert.equal(targetAt(segsOf(scene, 'b'), mid(l1)), 'a'); assert.equal(targetAt(segsOf(scene, 'c'), mid(l1)), 'a');
  assert.equal(targetAt(segsOf(scene, 'b'), mid(l2)), 'a', 'b answers a'); assert.equal(targetAt(segsOf(scene, 'a'), mid(l2)), 'b'); assert.equal(targetAt(segsOf(scene, 'c'), mid(l2)), 'b');
  assert.equal(targetAt(segsOf(scene, 'c'), mid(l3)), 'camera', 'to: camera'); assert.equal(targetAt(segsOf(scene, 'a'), mid(l3)), 'c'); assert.equal(targetAt(segsOf(scene, 'b'), mid(l3)), 'c');
});
test('returnToNeutral:false keeps the last gaze for ever; mode off / absent gives no curve; mode <id> is a fixed gaze that only an explicit `to` overrides', () => {
  const sc = mk({ returnToNeutral: false });
  assert.equal(segsOf(sc, 'a').at(-1).target, 'b'); assert.equal(segsOf(sc, 'b').at(-1).target, 'a');
  const off = mk({ mode: 'auto' }, {}); assert.deepEqual(buildLookSegments({ ...off, actors: off.actors.map((a) => ({ ...a, look: undefined })) }), {});
  const { scene } = validateScene(trio({ actors: [{ id: 'a', vrm: 'x.vrm', lookAt: { mode: 'c' } }, { id: 'b', vrm: 'y.vrm', lookAt: {} }, { id: 'c', vrm: 'z.vrm', lookAt: { mode: 'off' } }] }, [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 0.5, to: 'a' }]), fakeCtx());
  const s = buildLookSegments(scene); assert.deepEqual(Object.keys(s).sort(), ['a', 'b']);
  assert.deepEqual(s.a, [{ t: -Infinity, target: 'c' }], 'fixed gaze on c from the very start, even while b talks to it');
  assert.equal(targetAt(s.b, scene.timeline[1].start + 0.1), 'a');
});
test('minimum hold: quick back-and-forth does not make the head dart; a short change back to what it already looks at is dropped', () => {
  const segs = [{ t: -Infinity, target: null }, { t: 1.0, target: 'a' }, { t: 1.1, target: 'b' }, { t: 1.2, target: 'a' }, { t: 3, target: 'b' }];
  const h = holdSegments(segs, 0.5);
  assert.deepEqual(h.map((x) => x.target), [null, 'a', 'b'], JSON.stringify(h));
  near(h[1].t, 1.0); near(h[2].t, 3);
  const h2 = holdSegments([{ t: -Infinity, target: null }, { t: 1, target: 'a' }, { t: 1.1, target: 'b' }, { t: 5, target: null }], 0.5);
  assert.deepEqual(h2.map((x) => [x.t, x.target]), [[-Infinity, null], [1, 'a'], [1.5, 'b'], [5, null]], 'a change that comes too soon waits for the hold to be up');
  for (let i = 2; i < h.length; i++) assert.ok(h[i].t - h[i - 1].t >= 0.5 - 1e-9);
  const scene = mk({ minHoldMs: 100, easeMs: 50 });
  const gaps = (s) => s.slice(1).map((x, i) => (i ? x.t - s[i].t : Infinity)); for (const id of ['a', 'b']) assert.ok(gaps(segsOf(scene, id)).every((g) => g >= 0.1 - 1e-9));
});
test('a hold shorter than the (swing) ease is lengthened to it, so a turn is never cut in half', () => {
  const sc = mk({ easeMs: 600, minHoldMs: 50, delayMs: 0, leadMs: 0 }, { timeline: [{ speaker: 'a', duration: 0.3 }, { speaker: 'b', duration: 0.3, gap: 0.05 }, { speaker: 'a', duration: 0.3, gap: 0.05 }] });
  for (const id of ['a', 'b']) { const s = segsOf(sc, id); for (let i = 2; i < s.length; i++) assert.ok(s[i].t - s[i - 1].t >= 0.6 * SWING - 1e-9, `${id} ${JSON.stringify(s)}`); }
});

// ---------------------------------------------------------------- per frame
test('swing: going straight from one person to another takes SWING x the ease (the head covers up to twice the angle); from/to rest takes the plain ease', () => {
  const segs = [{ t: -Infinity, target: null }, { t: 1, target: 'a' }, { t: 3, target: 'b' }, { t: 6, target: null }], e = 0.25;
  assert.equal(easeBetween(null, 'a', e), e); assert.equal(easeBetween('a', null, e), e); assert.equal(easeBetween('a', 'b', e), e * SWING); assert.equal(easeBetween('a', 'a', e), e);
  assert.ok(lookFrame(segs, 3 + e, e).k < 1, 'still turning after one plain ease'); assert.equal(lookFrame(segs, 3 + e * SWING, e).k, 1);
  assert.deepEqual(lookFrame(segs, 3 + e * SWING, e), { to: 'b', from: null, k: 1 });
  assert.equal(lookFrame(segs, 1 + e, e).k, 1, 'rest -> target is the plain ease');
  const mid = lookFrame(segs, 3 + e * SWING / 2, e); assert.equal(mid.from, 'a'); assert.equal(mid.to, 'b'); assert.ok(Math.abs(mid.k - 0.5) < 1e-4);
});
test('lookFrame: at rest -> null; a turn is a smoothstep of k over the ease; before/after settle; a pure function of t', () => {
  const segs = [{ t: -Infinity, target: null }, { t: 1, target: 'b' }, { t: 3, target: null }], ease = 0.25;
  assert.equal(lookFrame(segs, 0.5, ease), null);
  assert.deepEqual(lookFrame(segs, 1, ease), { to: 'b', from: null, k: 0 });
  const mid = lookFrame(segs, 1.125, ease); assert.equal(mid.to, 'b'); assert.equal(mid.from, null); near(mid.k, 0.5, 1e-4);
  assert.deepEqual(lookFrame(segs, 1.25, ease), { to: 'b', from: null, k: 1 }); assert.deepEqual(lookFrame(segs, 2, ease), { to: 'b', from: null, k: 1 });
  const back = lookFrame(segs, 3.1, ease); assert.equal(back.to, null); assert.equal(back.from, 'b'); assert.ok(back.k > 0 && back.k < 1);
  assert.equal(lookFrame(segs, 3.25, ease), null);
  let prev = 0; for (let t = 1; t <= 1.25; t += 0.01) { const k = lookFrame(segs, t, ease).k; assert.ok(k >= prev - 1e-12 && k <= 1); prev = k; }
  assert.deepEqual(lookFrame(segs, 1.1, ease), lookFrame(segs, 1.1, ease));
  assert.deepEqual(lookFrame([{ t: -Infinity, target: 'c' }], -5, ease), { to: 'c', from: null, k: 1 }, 'a fixed gaze is there from the first frame');
});
test('frame plan: look is absent unless lookAt is on; present on the frames of a turn; frame(i) is independent of the order frames are asked in; old scripts get identical plans', () => {
  const ctx = fakeCtx(), base = validateScene(duo(), ctx).scene, withLook = validateScene(duo({ lookAt: {} }), ctx).scene, env = { a: () => 0.3, b: () => 0.2 };
  const p0 = buildFramePlan(base, env), p1 = buildFramePlan(withLook, env);
  for (let i = 0; i < p0.frames; i += 5) { const f = p0.frame(i); for (const id of ['a', 'b']) assert.equal('look' in f.actors[id], false); }
  const g = (i) => JSON.stringify(p1.frame(i)); const fwd = [...Array(p1.frames).keys()].map(g), rev = [...Array(p1.frames).keys()].reverse().map(g).reverse(); assert.deepEqual(fwd, rev);
  const mid = Math.round((withLook.timeline[0].start + withLook.timeline[0].end) / 2 * 24) + Math.round(0.6 * 24);
  assert.deepEqual([p1.frame(mid).actors.a.look.to, p1.frame(mid).actors.b.look.to], ['b', 'a']);
  const strip = (f) => JSON.stringify({ ...f, actors: Object.fromEntries(Object.entries(f.actors).map(([k, v]) => { const { look, ...r } = v; return [k, r]; })) });
  for (let i = 0; i < p0.frames; i++) assert.equal(strip(p1.frame(i)), JSON.stringify(p0.frame(i)), `lookAt must not change anything but the look field (frame ${i})`);
});

// ---------------------------------------------------------------- geometry
test('dirAngles: +z forward, +x positive yaw, +y positive pitch', () => {
  const z = dirAngles([0, 0, 1]); near(z.yaw, 0); near(z.pitch, 0);
  near(dirAngles([1, 0, 1]).yaw, 45); near(dirAngles([-1, 0, 0]).yaw, -90); near(dirAngles([0, 1, 1]).pitch, 45); near(dirAngles([0, -1, 1]).pitch, -45);
  near(dirAngles([0, 0, -1]).yaw, 180); assert.ok(Number.isFinite(dirAngles([0, 1, 0]).pitch));
});
test('softClamp: identity below 70% of the limit, monotone, odd, never reaches the limit, no corner at the join; zero limit = no turn', () => {
  near(softClamp(10, 35), 10); near(softClamp(-24, 35), -24); near(softClamp(0, 35), 0);
  let prev = -1; for (let x = 0; x <= 400; x += 0.5) { const y = softClamp(x, 35); assert.ok(y >= prev - 1e-12, 'monotone'); assert.ok(y < 35 + 1e-9, `${x}->${y}`); prev = y; near(softClamp(-x, 35), -y); }
  assert.ok(softClamp(180, 35) > 34.9); near(softClamp(24.5 + 1e-6, 35) - softClamp(24.5 - 1e-6, 35), 2e-6, 1e-8);
  assert.equal(softClamp(50, 0), 0); near(wrapDeg(190), -170); near(wrapDeg(-190), 170); near(wrapDeg(720), 0);
});
test('lookAngles: each end is limited first and the blend by k is linear, so the ease takes its whole time; the limit is never exceeded at any k', () => {
  const P = { maxYawDeg: 35, maxPitchDeg: 10 }, to = { yaw: 68, pitch: 25 };
  const r0 = lookAngles(null, to, 0, P), r1 = lookAngles(null, to, 1, P), rh = lookAngles(null, to, 0.5, P);
  near(r0.yaw, 0); near(r0.pitch, 0); assert.ok(r1.yaw > 34.9 && r1.yaw <= 35); assert.ok(r1.pitch > 9.9 && r1.pitch <= 10); near(rh.yaw, r1.yaw / 2); near(rh.pitch, r1.pitch / 2);
  for (let k = 0; k <= 1; k += 0.05) { const r = lookAngles({ yaw: -170, pitch: -40 }, { yaw: 120, pitch: 80 }, k, P); assert.ok(Math.abs(r.yaw) <= 35 && Math.abs(r.pitch) <= 10); }
  near(lookAngles({ yaw: 10, pitch: 2 }, { yaw: 20, pitch: 4 }, 1, P).yaw, 20); near(lookAngles({ yaw: 10, pitch: 2 }, { yaw: 20, pitch: 4 }, 1, P).eyeYaw, 0, 1e-9);
  assert.ok(Math.abs(r1.eyeYaw - (68 - r1.yaw)) < 1e-9, 'the eyes get what the neck could not');
  assert.deepEqual([lookAngles(null, null, 1, P).yaw, lookAngles(to, to, 0.3, { maxYawDeg: 0, maxPitchDeg: 0 }).yaw], [0, 0]);
  // angular speed: 35 degrees over the default 250 ms smoothstep peaks at 1.5 x 140 = 210 deg/s
  let worst = 0, last = 0; for (let t = 0; t <= 0.25 + 1e-9; t += 0.001) { const k = (t / 0.25) ** 2 * (3 - 2 * t / 0.25), y = lookAngles(null, to, Math.min(1, k), P).yaw; worst = Math.max(worst, Math.abs(y - last) / 0.001); last = y; }
  assert.ok(worst < 230, `peak ${worst}`);
});
test('boneShares: normalised, a missing neck gives its share to the head, the spine share is split with the chest', () => {
  const P = { headWeight: 0.55, neckWeight: 0.3, spineWeight: 0.15 }, s = boneShares(P); near(s.head + s.neck + s.spine + s.chest, 1); near(s.head, 0.55); near(s.chest, 0.06); near(s.spine, 0.09);
  const n = boneShares(P, { neck: false, chest: true }); near(n.head, 0.85); assert.equal(n.neck, 0);
  const c = boneShares(P, { neck: true, chest: false }); near(c.spine, 0.15); assert.equal(c.chest, 0);
  const w = boneShares({ headWeight: 2, neckWeight: 0, spineWeight: 0 }); near(w.head, 1);
  assert.deepEqual(boneShares({ headWeight: 0, neckWeight: 0, spineWeight: 0 }), { head: 0, neck: 0, spine: 0, chest: 0 });
  near(eyeTurn(40, 1), 25); near(eyeTurn(-40, 0.5), -20); near(eyeTurn(10, 0), 0);
});

// ---------------------------------------------------------------- protocol
test('validation: absent lookAt = off (no look on any actor, no `to` key); a lookAt block (scene or actor) turns it on with the documented defaults', () => {
  const off = validateScene(duo(), fakeCtx()).scene; assert.ok(off.actors.every((a) => !('look' in a))); assert.ok(off.timeline.every((l) => !('to' in l)));
  const on = validateScene(duo({ lookAt: {} }), fakeCtx()).scene; assert.deepEqual(on.actors[0].look, LOOKAT_DEFAULTS);
  const mixed = validateScene(duo({ lookAt: { maxYawDeg: 20 }, actors: [{ id: 'a', vrm: 'x.vrm', lookAt: { maxYawDeg: 50, mode: 'b' } }, { id: 'b', vrm: 'y.vrm', lookAt: { mode: 'off' } }] }), fakeCtx()).scene;
  assert.equal(mixed.actors[0].look.maxYawDeg, 50); assert.equal(mixed.actors[0].look.mode, 'b'); assert.equal('look' in mixed.actors[1], false);
  const only = validateScene(duo({ actors: [{ id: 'a', vrm: 'x.vrm', lookAt: { easeMs: 400 } }, { id: 'b', vrm: 'y.vrm' }] }), fakeCtx()).scene;
  assert.equal(only.actors[0].look.easeMs, 400); assert.equal(only.actors[0].look.mode, 'auto'); assert.equal('look' in only.actors[1], false, 'only the actor that has a block looks');
  assert.equal(Object.keys(LOOKAT_RANGES).length + 2, Object.keys(LOOKAT_DEFAULTS).length);
});
test('validation: error codes and paths for lookAt / to', () => {
  const e = (b) => { try { validateScene(b, fakeCtx()); return null; } catch (x) { return x; } };
  assert.deepEqual(codes(duo({ lookAt: { mode: 'ghost' } })), ['E_SCENE_LOOKAT_TARGET'], 'scene-level mode is only auto/off');
  assert.deepEqual(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', lookAt: { mode: 'ghost' } }, { id: 'b', vrm: 'y.vrm' }] })), ['E_SCENE_LOOKAT_TARGET']);
  assert.deepEqual(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', lookAt: { mode: 'a' } }, { id: 'b', vrm: 'y.vrm' }] })), ['E_SCENE_LOOKAT_SELF']);
  assert.deepEqual(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', lookAt: { mode: 7 } }, { id: 'b', vrm: 'y.vrm' }] })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(duo({ lookAt: { maxYawDeg: 120 } })), ['E_SCENE_LOOKAT_RANGE']);
  assert.deepEqual(codes(duo({ lookAt: { easeMs: 'fast' } })), ['E_SCENE_LOOKAT_RANGE']);
  assert.deepEqual(codes(duo({ lookAt: { headWeight: 0, neckWeight: 0, spineWeight: 0 } })).slice(0, 2), ['E_SCENE_LOOKAT_RANGE', 'E_SCENE_LOOKAT_RANGE']);
  assert.deepEqual(codes(duo({ lookAt: { headWeight: -1 } })), ['E_SCENE_LOOKAT_RANGE']);
  assert.deepEqual(codes(duo({ lookAt: { delayMs: NaN } })), ['E_SCENE_LOOKAT_RANGE']);
  assert.deepEqual(codes(duo({ lookAt: { surprise: 1 } })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(duo({ lookAt: { returnToNeutral: 'yes' } })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(duo({ lookAt: 3 })), ['E_SCENE_SCHEMA']);
  const t = (to) => duo({ lookAt: {}, timeline: [{ speaker: 'a', audio: 'a1.wav', to }, { speaker: 'b', audio: 'b1.wav' }] });
  assert.deepEqual(codes(t('ghost')), ['E_SCENE_LOOKAT_TARGET']); assert.deepEqual(codes(t('a')), ['E_SCENE_LOOKAT_SELF']); assert.deepEqual(codes(t(3)), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(t('auto')), ['E_SCENE_LOOKAT_TARGET']); assert.deepEqual(codes(t('off')), ['E_SCENE_LOOKAT_TARGET']);
  assert.deepEqual(codes(t('camera')), []); assert.deepEqual(codes(t('b')), []);
  const x = e(t('ghost')); assert.equal(x.path, 'timeline[0].to'); assert.match(x.message, /ghost/);
  assert.equal(e(duo({ lookAt: { maxYawDeg: 120 } })).path, 'lookAt.maxYawDeg');
  assert.equal(e(duo({ actors: [{ id: 'a', vrm: 'x.vrm', lookAt: { mode: 'ghost' } }, { id: 'b', vrm: 'y.vrm' }] })).path, 'actors[0].lookAt.mode');
  for (const c of ['E_SCENE_LOOKAT_TARGET', 'E_SCENE_LOOKAT_SELF', 'E_SCENE_LOOKAT_RANGE']) assert.equal(httpStatusFor(c), 400);
  // `to` without lookAt: allowed (it is just recorded), with a warning that it changes nothing; reserved words cannot be actor ids once they would be ambiguous
  const w = validateScene(duo({ timeline: [{ speaker: 'a', audio: 'a1.wav', to: 'b' }, { speaker: 'b', audio: 'b1.wav' }] }), fakeCtx()).warnings; assert.deepEqual(w.map((x) => x.code), ['E_SCENE_LOOKAT_UNUSED']);
  assert.deepEqual(codes(duo({ lookAt: {}, actors: [{ id: 'camera', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }], timeline: [{ speaker: 'camera', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav' }] })), ['E_SCENE_LOOKAT_TARGET']);
  assert.deepEqual(codes(duo({ actors: [{ id: 'camera', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }], timeline: [{ speaker: 'camera', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav' }] })), [], 'old scripts with such ids still work');
  const solo = validateScene({ schema: 'arona-scene/1', actors: [{ id: 'a', vrm: 'x.vrm' }], lookAt: {}, timeline: [{ speaker: 'a', audio: 'a1.wav' }] }, fakeCtx()).warnings; assert.deepEqual(solo.map((x) => x.code), ['E_SCENE_LOOKAT_NOOP']);
  assert.deepEqual(validateScene({ schema: 'arona-scene/1', actors: [{ id: 'a', vrm: 'x.vrm' }], lookAt: {}, timeline: [{ speaker: 'a', audio: 'a1.wav', to: 'camera' }] }, fakeCtx()).warnings, []);
});
test('single actor with to:"camera" looks at the camera while it talks; the frame plan says so', () => {
  const { scene } = validateScene({ schema: 'arona-scene/1', canvas: { orientation: 'landscape', fps: 24 }, pre: 0, post: 0, actors: [{ id: 'a', vrm: 'x.vrm' }], lookAt: {}, timeline: [{ speaker: 'a', audio: 'a1.wav', to: 'camera' }] }, fakeCtx());
  const plan = buildFramePlan(scene, { a: () => 0.2 }); assert.equal(plan.frame(18).actors.a.look.to, 'camera'); assert.equal(plan.frame(60).actors.a.look, undefined, 'long after the line it is back at rest');
});
test('four actors: auto rule on a round-robin, every listener looks at the speaker, no actor targets itself', () => {
  const ids = ['a', 'b', 'c', 'd'], v = ['x', 'y', 'z', 'w'];
  const { scene } = validateScene({ schema: 'arona-scene/1', canvas: { orientation: 'landscape', fps: 24 }, pre: 0, post: 0, lookAt: {}, actors: ids.map((id, i) => ({ id, vrm: v[i] + '.vrm' })),
    timeline: [...ids, ...ids].map((s) => ({ speaker: s, audio: 'b1.wav', gap: 0.4 })) }, fakeCtx());
  const segs = buildLookSegments(scene);
  for (const [id, s] of Object.entries(segs)) for (const x of s) assert.notEqual(x.target, id);
  for (const l of scene.timeline) { const m = (l.start + l.end) / 2; for (const id of ids) if (id !== l.speaker) assert.equal(targetAt(segs[id], m), l.speaker); assert.notEqual(targetAt(segs[l.speaker], m), l.speaker); }
});

// ---------------------------------------------------------------- examples & docs stay in step with the validator
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
test('every shipped flat example validates (with permissive models/audio), and the look-at ones really turn on look-at', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../examples'), caps = { expressions: ['smile', 'happy', 'angry', 'sad', 'relaxed', 'surprised'], actions: ['nod', 'shake', 'tilt', 'hop', 'shy'] };
  const ctx = fakeCtx({ vrmCaps: () => caps, audioInfo: () => ({ dur: 1.5, rate: 24000 }), hasBg: () => true, hasAnimation: () => true });
  let checked = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json') && !/screenplay/.test(x))   // screenplays (news-duo-screenplay.json) are hydrogen's input to tools/news_compile.py, not scene requests
   ) {
    const body = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (body.background?.bg3d) continue;   // rooms need the real GLB: covered by the dev smoke
    const { scene } = validateScene(body, ctx); checked++;
    if (/lookat/.test(f)) assert.ok(scene.actors.some((a) => a.look), `${f}: lookAt should be on`);
    else assert.ok(scene.actors.every((a) => !a.look), `${f}: an old example must not turn look-at on`);
  }
  assert.ok(checked >= 6, `checked ${checked}`);
});
test('the `to`s of the shipped 3-person example resolve the way the docs say', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../examples'), body = JSON.parse(fs.readFileSync(path.join(dir, 'trio-lookat.json'), 'utf8'));
  const caps = { expressions: ['smile'], actions: ['nod'] }, { scene } = validateScene(body, fakeCtx({ vrmCaps: () => caps, audioInfo: () => ({ dur: 1.5, rate: 24000 }) }));
  assert.deepEqual(lineTargets(scene), ['miku', 'arona', 'camera']);
});
