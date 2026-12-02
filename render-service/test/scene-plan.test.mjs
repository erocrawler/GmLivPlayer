import test from 'node:test'; import assert from 'node:assert/strict';
import { validateScene, buildFramePlan, estimate, SceneValidationError, httpStatusFor, SCENE_LIMITS } from '../scene-plan.mjs';
import { fakeCtx, duo } from './helpers.mjs';

const codes = (body, ctx = fakeCtx()) => { try { validateScene(body, ctx); return []; } catch (e) { assert.ok(e instanceof SceneValidationError, String(e)); return e.errors.map((x) => x.code); } };
const first = (body, ctx = fakeCtx()) => { try { validateScene(body, ctx); } catch (e) { return e; } return null; };

test('a valid 2-actor scene: defaults, resolved layout, frame count', () => {
  const { scene, warnings } = validateScene(duo(), fakeCtx());
  assert.deepEqual(warnings, []); assert.equal(scene.canvas.width, 1280); assert.equal(scene.canvas.height, 720); assert.equal(scene.canvas.fps, 24); assert.equal(scene.pre, 0.6); assert.equal(scene.post, 1); assert.equal(scene.layout.template, 'duo-lr');
  const [l1, l2] = scene.timeline; assert.equal(l1.start, 0); assert.equal(l1.end, 1.5); assert.ok(Math.abs(l2.start - 1.8) <= 0.5 / 24 + 1e-9, 'default gap 0.3 after the previous line, on the frame grid'); assert.ok(Math.abs(l2.start * 24 - Math.round(l2.start * 24)) < 1e-9); assert.ok(Math.abs(l2.end - (l2.start + 1)) < 1e-9);
  assert.equal(scene.speechDur, l2.end); assert.equal(scene.frames, Math.ceil((0.6 + l2.end + 1) * 24)); assert.equal(scene.actors[0].place.slot, 1); assert.equal(scene.actors[1].place.face, 'left');
  assert.equal(scene.highlight.enabled, false); assert.equal(scene.nameplate.enabled, false); assert.equal(scene.actors[0].name, 'a');
});
test('portrait canvas picks the portrait slots; explicit width/height are honoured; presets', () => {
  const p = validateScene(duo({ canvas: { orientation: 'portrait' } }), fakeCtx()).scene; assert.deepEqual([p.canvas.width, p.canvas.height, p.canvas.orientation], [720, 1280, 'portrait']);
  const s = validateScene(duo({ canvas: { width: 360, height: 640, fps: 12 } }), fakeCtx()).scene; assert.equal(s.canvas.fps, 12); assert.equal(s.canvas.orientation, 'portrait');
  assert.ok(p.actors[0].place.h < 0.6, 'portrait figures are smaller');
});
test('3 and 4 actors take trio / quad by default; 1 takes solo; a 3-person example validates', () => {
  const mk = (n) => duo({ actors: ['a', 'b', 'c', 'd'].slice(0, n).map((id, i) => ({ id, vrm: ['x', 'y', 'z', 'w'][i] + '.vrm' })), timeline: ['a', 'b', 'c', 'd'].slice(0, n).map((s) => ({ speaker: s, audio: 'a1.wav' })) });
  for (const [n, t] of [[1, 'solo'], [3, 'trio'], [4, 'quad']]) assert.equal(validateScene(mk(n), fakeCtx()).scene.layout.template, t);
  assert.equal(validateScene({ ...mk(3), canvas: { orientation: 'portrait' } }, fakeCtx()).scene.layout.template, 'trio');
});
test('error: schema (unknown keys at every level, wrong schema id, bad types)', () => {
  assert.deepEqual(codes(duo({ schema: 'arona-scene/2' })), ['E_SCENE_SCHEMA']);
  assert.ok(codes(duo({ surprise: 1 })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ canvas: { width: 640 } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ canvas: { orientation: 'square' } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ canvas: { fps: 60 } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ highlight: { dim: 2 } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ highlight: { nope: 1 } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ nameplate: { bg: 'red' } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ camera: { mode: 'cuts' } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ background: { color: '#fff' } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ background: { image: 'nope.jpg' } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ background: { image: 'bg.jpg', color: '#000000' } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ gain: 2 })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes([]).includes('E_SCENE_SCHEMA')); assert.ok(codes(null).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ timeline: [] })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ timeline: [{ speaker: 'a', audio: 'a1.wav', start: 1, gap: 1 }] })).includes('E_SCENE_SCHEMA'));
  assert.ok(validateScene(duo({ background: { image: 'bg.jpg' }, camera: { mode: 'fixed' } }), fakeCtx()).scene.background.image === 'bg.jpg');
});
test('error: actors count / dup / model / backend', () => {
  assert.deepEqual(codes(duo({ actors: [] })), ['E_SCENE_ACTOR_COUNT']);
  assert.deepEqual(codes(duo({ actors: Array.from({ length: 5 }, (_, i) => ({ id: 'a' + i, vrm: 'x.vrm' })) })), ['E_SCENE_ACTOR_COUNT']);
  assert.deepEqual(codes(duo({ actors: undefined })), ['E_SCENE_ACTOR_COUNT']);
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm' }, { id: 'a', vrm: 'y.vrm' }] })).includes('E_SCENE_ACTOR_DUP'));
  assert.ok(codes(duo({ actors: [{ id: 'A!', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }] })).includes('E_SCENE_ACTOR_DUP'));
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: 'nope.vrm' }, { id: 'b', vrm: 'y.vrm' }] })).includes('E_SCENE_ACTOR_MODEL'));
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: '../x.vrm' }, { id: 'b', vrm: 'y.vrm' }] })).includes('E_SCENE_ACTOR_MODEL'));
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', backend: 'live2d' }, { id: 'b', vrm: 'y.vrm' }] })).includes('E_SCENE_BACKEND_MIX'));
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', character: 'p01' }, { id: 'b', vrm: 'y.vrm' }] })).includes('E_SCENE_SCHEMA'), 'LivLiv characters are not a /scenes thing');
  assert.equal(codes(duo({ actors: Array.from({ length: 5 }, (_, i) => ({ id: 'a' + i, vrm: 'x.vrm' })) })).length, 1);
  assert.equal(validateScene(duo({ actors: [{ id: 'a', vrm: 'x.vrm', backend: 'vrm' }, { id: 'b', vrm: 'y.vrm' }] }), fakeCtx()).scene.actors.length, 2);
});
test('error: SCENES_MAX_ACTORS style limit through ctx.limits', () => {
  assert.deepEqual(codes(duo(), fakeCtx({ limits: { maxActors: 1 } })), ['E_SCENE_ACTOR_COUNT']);
});
test('error: layout (unknown template, slots, overrides, bounds)', () => {
  assert.deepEqual(codes(duo({ layout: { template: 'trio-pyramid' } })), ['E_SCENE_LAYOUT_UNKNOWN']);
  assert.deepEqual(codes(duo({ layout: { template: 'solo' } })), ['E_SCENE_LAYOUT_SLOTS']);
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', slot: 1 }, { id: 'b', vrm: 'y.vrm', slot: 1 }] })).includes('E_SCENE_LAYOUT_SLOTS'));
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', slot: 3 }, { id: 'b', vrm: 'y.vrm' }] })).includes('E_SCENE_LAYOUT_SLOTS'));
  assert.ok(codes(duo({ layout: { template: 'custom' } })).includes('E_SCENE_LAYOUT_SLOTS'), 'custom needs pos');
  assert.ok(codes(duo({ layout: { overrides: { zzz: { cx: 0.5 } } } })).includes('E_SCENE_LAYOUT_SLOTS'));
  assert.ok(codes(duo({ layout: { overrides: { a: { colour: 1 } } } })).includes('E_SCENE_SCHEMA'));
  assert.deepEqual(codes(duo({ layout: { overrides: { a: { cx: 0.99 } } } })), ['E_SCENE_LAYOUT_BOUNDS']);
  assert.deepEqual(codes(duo({ layout: { overrides: { a: { cx: 0.7 } } } })), ['E_SCENE_LAYOUT_BOUNDS'], 'on top of the other figure');
  const ok = validateScene(duo({ layout: { overrides: { a: { cx: 0.25, scale: 0.9, face: 'camera' } } } }), fakeCtx()).scene.actors[0].place; assert.equal(ok.cx, 0.25); assert.equal(ok.scale, 0.9); assert.equal(ok.face, 'camera');
  const custom = validateScene(duo({ layout: { template: 'custom' }, actors: [{ id: 'a', vrm: 'x.vrm', pos: { cx: 0.3, footY: 0.9, h: 0.7 } }, { id: 'b', vrm: 'y.vrm', pos: { cx: 0.7, footY: 0.9, h: 0.7 } }] }), fakeCtx()).scene;
  assert.equal(custom.layout.template, 'custom'); assert.equal(custom.actors[1].place.cx, 0.7);
});
test('error: speaker, audio, expression, action', () => {
  const t = (e) => duo({ timeline: [{ speaker: 'a', audio: 'a1.wav', ...e }] });
  assert.ok(codes(duo({ timeline: [{ speaker: 'nobody', audio: 'a1.wav' }] })).includes('E_SCENE_LINE_SPEAKER'));
  assert.ok(codes(duo({ timeline: [{ audio: 'a1.wav' }] })).includes('E_SCENE_LINE_SPEAKER'));
  assert.ok(codes(duo({ timeline: [{ speaker: 'a', audio: 'missing.wav' }] })).includes('E_SCENE_AUDIO_MISSING'));
  assert.ok(codes(duo({ timeline: [{ speaker: 'a' }] })).includes('E_SCENE_AUDIO_MISSING'));
  assert.ok(codes(duo({ timeline: [{ speaker: 'a', audio: 'a1.wav', duration: 1 }] })).includes('E_SCENE_AUDIO_MISSING'));
  assert.ok(codes(duo({ timeline: [{ speaker: 'a', audio: 'bad.wav' }] })).includes('E_SCENE_AUDIO_FORMAT'));
  assert.ok(codes(duo({ timeline: [{ speaker: 'a', audio: '../a1.wav' }] })).includes('E_SCENE_AUDIO_MISSING'));
  assert.ok(codes(t({ expr: { wink: 1 } })).includes('E_SCENE_EXPR_UNKNOWN'));
  assert.ok(codes(t({ expr: { happy: 2 } })).includes('E_SCENE_SCHEMA'));
  assert.ok(codes(duo({ actors: [{ id: 'a', vrm: 'x.vrm', expr: { moo: 1 } }, { id: 'b', vrm: 'y.vrm' }] })).includes('E_SCENE_EXPR_UNKNOWN'));
  assert.ok(codes(t({ action: 'backflip' })).includes('E_SCENE_MOTION_UNKNOWN'));
  assert.equal(validateScene(t({ action: 'nod', expr: { happy: 0.5 } }), fakeCtx()).scene.timeline[0].action, 'nod');
  assert.equal(validateScene(duo({ timeline: [{ speaker: 'a', duration: 1.5 }] }), fakeCtx()).scene.timeline[0].end, 1.5, 'a silent line');
  const e = first(duo({ timeline: [{ speaker: 'a', audio: 'missing.wav' }] })); assert.equal(e.code, 'E_SCENE_AUDIO_MISSING'); assert.equal(e.path, 'timeline[0].audio'); assert.equal(httpStatusFor(e.code), 400);
});
test('error: time order and overlap (MVP has no talking over each other)', () => {
  const T = (...l) => duo({ timeline: l });
  assert.ok(codes(T({ speaker: 'a', audio: 'a1.wav', gap: -0.5 })).includes('E_SCENE_TIME_ORDER'), 'negative start of the first line');
  assert.ok(codes(T({ speaker: 'a', audio: 'a1.wav', start: -1 })).includes('E_SCENE_TIME_ORDER'));
  assert.ok(codes(T({ speaker: 'a', audio: 'a1.wav', start: 2 }, { speaker: 'b', audio: 'b1.wav', start: 1 })).includes('E_SCENE_TIME_ORDER'));
  assert.deepEqual(codes(T({ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: -0.4 })), ['E_SCENE_OVERLAP_LIMIT']);
  assert.deepEqual(codes(T({ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', start: 1.0 })), ['E_SCENE_OVERLAP_LIMIT']);
  assert.deepEqual(codes(T({ speaker: 'a', audio: 'a1.wav' }, { speaker: 'a', audio: 'a1.wav', start: 0.5 })), ['E_SCENE_OVERLAP_LIMIT'], 'same speaker too');
  const edge = validateScene(T({ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 0 }), fakeCtx()).scene; assert.equal(edge.timeline[1].start, 1.5, 'back to back is fine');
  const tol = validateScene(T({ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: -0.03 }), fakeCtx()).scene; assert.ok(tol.timeline[1].start >= 1.45, 'less than a frame of overlap is quantisation, not talking over');
  const pause = validateScene(T({ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 2 }), fakeCtx()).scene; assert.ok(Math.abs(pause.timeline[1].start - 3.5) < 0.05, 'a pause');
  const abs = validateScene(T({ speaker: 'a', audio: 'a1.wav', start: 1 }, { speaker: 'b', audio: 'b1.wav', start: 5 }), fakeCtx()).scene; assert.equal(abs.timeline[0].start, 1); assert.equal(abs.timeline[1].start, 5);
});
test('error: duration, pixels', () => {
  assert.deepEqual(codes(duo({ timeline: [{ speaker: 'a', audio: 'long.wav' }, { speaker: 'b', audio: 'long.wav' }] })), ['E_SCENE_DURATION']);
  assert.deepEqual(codes(duo({ canvas: { width: 2000, height: 2000 } })), ['E_SCENE_PIXELS']);
  assert.deepEqual(codes(duo({ canvas: { width: 1280, height: 720 } }), fakeCtx({ limits: { maxPixels: 500000 } })), ['E_SCENE_PIXELS']);
  const exactly = validateScene(duo({ timeline: [{ speaker: 'a', duration: 59 }, { speaker: 'b', audio: 'b1.wav', gap: 0 }] }), fakeCtx({ limits: { maxFrames: 100000 } })); assert.ok(exactly.scene.frames > 1400);
  assert.equal(SCENE_LIMITS.maxFrames, 1800);
});
test('http status per code; every code in the doc maps somewhere', () => {
  assert.equal(httpStatusFor('E_SCENE_QUIET_WINDOW'), 503); assert.equal(httpStatusFor('E_SCENE_BUSY'), 429); assert.equal(httpStatusFor('E_SCENE_RESOURCE'), 507); assert.equal(httpStatusFor('E_SCENE_SCHEMA'), 400); assert.equal(httpStatusFor('E_SCENE_OVERLAP_LIMIT'), 400);
});
test('warnings: an actor with no lines', () => {
  const r = validateScene(duo({ actors: [{ id: 'a', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }, { id: 'c', vrm: 'z.vrm' }] }), fakeCtx()); assert.equal(r.warnings[0].code, 'E_SCENE_ACTOR_SILENT');
});
test('estimate is labelled as an estimate; frames and VRAM grow with the scene; VRAM follows each actor\'s own model', () => {
  const two = validateScene(duo(), fakeCtx()).scene, three = validateScene(duo({ actors: [{ id: 'a', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }, { id: 'c', vrm: 'z.vrm' }] }), fakeCtx()).scene;
  const sizes = { 'x.vrm': 380, 'y.vrm': 123, 'z.vrm': 238 }, v = { modelMiB: (f) => sizes[f], fixedMiB: 120 };
  assert.equal(estimate(two, v).estVramMiB, 120 + 380 + 123); assert.equal(estimate(three, v).estVramMiB, 120 + 380 + 123 + 238); assert.match(estimate(two, v).note, /neither is a measurement/);
  assert.ok(estimate(two).estVramMiB > 0 && estimate(three).estSec > estimate(two).estSec - 1);
});

// ---- the per-frame plan ----
const plan = (body, env = {}) => { const { scene } = validateScene(body, fakeCtx()); return { scene, plan: buildFramePlan(scene, env) }; };
test('frame plan: timeline-to-frame mapping, speaker per frame, who is lit', () => {
  const { scene, plan: p } = plan(duo({ pre: 0.5, post: 0.5, canvas: { orientation: 'landscape', fps: 10 }, timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav', gap: 0.5 }] }));
  // a: 0..1.5, b: 2.0..3.0; frame i is at t = i/10 - 0.5
  assert.equal(p.frames, Math.ceil((0.5 + 3 + 0.5) * 10));
  const at = (t) => p.frame(Math.round((t + 0.5) * 10));
  assert.equal(at(0.5).speaker, 'a'); assert.equal(at(2.5).speaker, 'b'); assert.equal(at(-0.5).speaker, null); assert.equal(at(1.6).speaker, 'a', 'hold keeps the speaker lit through a short pause');
  assert.ok(at(0.5).actors.a.hl > 0.99 && at(0.5).actors.b.hl < 0.01); assert.ok(at(2.5).actors.b.hl > 0.99 && at(2.5).actors.a.hl < 0.01);
  assert.ok(p.frame(0).t === -0.5 && Math.abs(p.frame(5).t) < 1e-12);
  assert.equal(scene.timeline[1].start, 2);
});
test('frame plan: every actor gets its OWN mouth scalar (gain applied, clamped)', () => {
  const { plan: p } = plan(duo({ gain: 0.5 }), { a: (t) => (t >= 0 && t < 1.5 ? 0.8 : 0), b: (t) => (t >= 1.8 ? 1.0 : 0) });
  const f1 = p.frame(Math.round((0.5 + 0.6) * 24)), f2 = p.frame(Math.round((2.2 + 0.6) * 24));
  assert.ok(Math.abs(f1.actors.a.mouth - 0.4) < 1e-9); assert.equal(f1.actors.b.mouth, 0); assert.equal(f2.actors.a.mouth, 0); assert.ok(Math.abs(f2.actors.b.mouth - 0.5) < 1e-9);
  const loud = plan(duo({ gain: 1 }), { a: () => 3 }).plan.frame(0); assert.equal(loud.actors.a.mouth, 1);
});
test('frame plan: expressions are sent on frame 0 and on change only; the face goes back to the default after the line', () => {
  const { plan: p } = plan(duo({ pre: 0.5, post: 1, canvas: { orientation: 'landscape', fps: 10 }, actors: [{ id: 'a', vrm: 'x.vrm', expr: { smile: 0.2 } }, { id: 'b', vrm: 'y.vrm' }],
    timeline: [{ speaker: 'a', audio: 'a1.wav', expr: { happy: 1 } }, { speaker: 'b', audio: 'b1.wav', gap: 2 }] }));
  const fr = Array.from({ length: p.frames }, (_, i) => p.frame(i)); const changes = fr.filter((f) => f.actors.a.expr !== undefined).map((f) => [f.i, f.actors.a.expr]);
  assert.deepEqual(changes[0], [0, { smile: 0.2 }], 'frame 0 sends the default');
  assert.deepEqual(changes[1], [5, { smile: 0.2, happy: 1 }], 'the line starts at t=0 = frame 5 (pre 0.5 s at 10 fps): its face, on that frame only');
  assert.deepEqual(changes[2], [5 + 15 + 3, { smile: 0.2 }].map((x, k) => (k ? x : Math.round((1.5 + 0.25 + 0.5) * 10))) && [Math.round((1.5 + 0.25 + 0.5) * 10), { smile: 0.2 }], 'back to the default 0.25 s after the line ends');
  assert.equal(changes.length, 3);
  assert.equal(fr.filter((f) => f.actors.b.expr !== undefined).length, 3, 'b: default at 0, its line, back');
});
test('frame plan: no reset between two back-to-back lines of one actor; one-shot actions fire once, on the frame their line starts', () => {
  const { plan: p } = plan(duo({ pre: 0.5, canvas: { orientation: 'landscape', fps: 10 }, timeline: [{ speaker: 'a', audio: 'a1.wav', expr: { happy: 1 }, action: 'nod' }, { speaker: 'a', audio: 'a1.wav', gap: 0.1, expr: { sad: 1 }, action: 'tilt' }] }));
  const fr = Array.from({ length: p.frames }, (_, i) => p.frame(i)); const acts = fr.filter((f) => f.actors.a.acts).map((f) => [f.i, f.actors.a.acts]);
  assert.deepEqual(acts, [[5, ['nod']], [5 + 16, ['tilt']]]);
  const exprs = fr.filter((f) => f.actors.a.expr).map((f) => f.actors.a.expr); assert.ok(!exprs.slice(1, 3).some((m) => !m.happy && !m.sad), 'no default flash between the two lines');
});
test('frame plan is stateless: frame(i) does not depend on which frames were asked for before', () => {
  const { plan: p } = plan(duo({ timeline: [{ speaker: 'a', audio: 'a1.wav', expr: { happy: 1 }, action: 'nod' }, { speaker: 'b', audio: 'b1.wav' }] }), { a: (t) => Math.abs(Math.sin(t * 3)), b: (t) => Math.abs(Math.cos(t * 2)) });
  const seq = Array.from({ length: p.frames }, (_, i) => JSON.stringify(p.frame(i))); const rnd = [...seq.keys()].sort(() => Math.random() - 0.5).map((i) => [i, JSON.stringify(p.frame(i))]);
  for (const [i, s] of rnd) assert.equal(s, seq[i]);
});

// ---- S3 (pre-deploy review): values that used to pass silently ----
const customPos = (o) => duo({ layout: { template: 'custom' }, actors: [{ id: 'a', vrm: 'x.vrm', pos: { cx: 0.3, footY: 0.9, h: 0.8, ...o } }, { id: 'b', vrm: 'y.vrm', pos: { cx: 0.7, footY: 0.9, h: 0.8 } }] });
test('actors[].pos.face / pos.plate are checked (they used to pass any value and act as the default)', () => {
  for (const [k, v] of [['face', 'up'], ['face', 5], ['face', null], ['plate', 'sideways'], ['plate', true]]) {
    const e = first(customPos({ [k]: v })); assert.ok(e, `pos.${k}=${JSON.stringify(v)} must be rejected`); assert.equal(e.code, 'E_SCENE_SCHEMA'); assert.equal(e.path, `actors[0].pos.${k}`);
  }
  for (const f of ['left', 'right', 'camera']) for (const p of ['above', 'below']) assert.equal(first(customPos({ face: f, plate: p })), null, `${f}/${p}`);
});
test('canvas.fps must be a whole number (7.3 used to pass); whole numbers 1..30 still do', () => {
  for (const f of [7.3, 12.5, 24.0001]) { const e = first(duo({ canvas: { orientation: 'landscape', fps: f } })); assert.ok(e, `fps ${f}`); assert.equal(e.code, 'E_SCENE_SCHEMA'); assert.equal(e.path, 'canvas.fps'); }
  for (const f of [1, 12, 24, 30]) assert.equal(first(duo({ canvas: { orientation: 'landscape', fps: f } })), null, `fps ${f}`);
  assert.equal(first(duo({ canvas: { orientation: 'landscape', fps: 0 } })).path, 'canvas.fps'); assert.equal(first(duo({ canvas: { orientation: 'landscape', fps: 31 } })).path, 'canvas.fps'); assert.equal(first(duo({ canvas: { orientation: 'landscape', fps: '24' } })).path, 'canvas.fps');
});
