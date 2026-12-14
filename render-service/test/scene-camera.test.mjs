import test from 'node:test'; import assert from 'node:assert/strict';
import { cameraAt, easeAt, makeState, speakerKeys, cameraSummary, isDynamic, cameraActors, focusOffsets, focusFramingAt, CAMERA_DEFAULTS } from '../scene-camera.mjs';
import { validateScene, buildFramePlan, SceneValidationError } from '../scene-plan.mjs';
import { fakeCtx, duo } from './helpers.mjs';

const near = (a, b, m = '') => assert.ok(Math.abs(a - b) < 1e-6, `${m} ${a} != ${b}`);
const key = (t, o = {}) => ({ ...makeState(o), t, dur: o.dur ?? 0, ease: o.ease ?? 'inout' });
const camOf = (keys, base = {}) => ({ base: makeState(base), keys });

test('easeAt: exactly 0 and 1 at the ends, monotone, smoothstep has zero slope at both ends', () => {
  for (const e of ['linear', 'in', 'out', 'inout']) { assert.equal(easeAt(e, 0), 0, e); assert.equal(easeAt(e, 1), 1, e); assert.equal(easeAt(e, -3), 0); assert.equal(easeAt(e, 9), 1); let p = 0; for (let i = 1; i <= 100; i++) { const v = easeAt(e, i / 100); assert.ok(v >= p, `${e} monotone at ${i}`); p = v; } }
  near(easeAt('inout', 0.5), 0.5); near(easeAt('linear', 0.25), 0.25); near(easeAt('in', 0.5), 0.25); near(easeAt('out', 0.5), 0.75);
  assert.ok(easeAt('inout', 0.01) < 0.001, 'smoothstep starts slowly'); assert.ok(1 - easeAt('inout', 0.99) < 0.001, 'and ends slowly');
  assert.equal(easeAt(undefined, 0.5), 0.5, 'default is inout');
});
test('a camera without keys is its base at every t (and not dynamic unless focus / follow)', () => {
  const cam = camOf([], { zoom: 2, lens: 1.5 });
  for (const t of [-5, 0, 3.3, 99]) { const c = cameraAt(cam, t); assert.equal(c.zoom, 2); assert.equal(c.lens, 1.5); assert.deepEqual(c.ops, []); }
  assert.equal(isDynamic(cam), false);
  assert.equal(isDynamic(camOf([], { focus: 'a' })), true); assert.equal(isDynamic(camOf([], { follow: { actor: 'a', amount: 0.5 } })), true); assert.equal(isDynamic(camOf([], { follow: { actor: 'a', amount: 0 } })), false);
  assert.equal(isDynamic(camOf([key(1)])), true);
});
test('cuts (dur 0) are what /jobs viewTimeline does: the latest key whose t has passed wins; before the first key the base applies', () => {
  const cam = camOf([key(1, { zoom: 3 }), key(2, { zoom: 4, x: 0.5 })], { zoom: 1 });
  assert.equal(cameraAt(cam, 0.999).zoom, 1); assert.equal(cameraAt(cam, 1).zoom, 3); assert.equal(cameraAt(cam, 1.5).zoom, 3); assert.equal(cameraAt(cam, 2).zoom, 4); assert.equal(cameraAt(cam, 2).x, 0.5); assert.equal(cameraAt(cam, 100).zoom, 4);
  assert.equal(cameraAt(cam, 1 - 1e-12).zoom, 3, 'a frame time one rounding error before the key still lands on it (i/fps - pre is not exact)');
  assert.equal(cameraAt(cam, -10).x, 0);
});
test('a key state with no numbers is the room camera (the defaults), not "the previous key" (the plan decides what a view-less key means)', () => {
  const cam = camOf([key(1, { zoom: 3, lens: 2 }), key(2, {})], { zoom: 1 });
  const c = cameraAt(cam, 2.5); assert.equal(c.zoom, CAMERA_DEFAULTS.zoom); assert.equal(c.lens, 1);
});
test('transitions: start exactly at t, end exactly at t+dur, constant after; endpoints are the exact numbers (no float residue)', () => {
  const cam = camOf([key(1, { zoom: 3, yaw: 20, lens: 2, dur: 2, ease: 'linear' })], { zoom: 1 });
  assert.equal(cameraAt(cam, 0.5).zoom, 1); assert.equal(cameraAt(cam, 1).zoom, 1, 'at t itself the move has not started');
  near(cameraAt(cam, 2).zoom, 2); near(cameraAt(cam, 2).yaw, 10); near(cameraAt(cam, 2).lens, 1.5);
  assert.equal(cameraAt(cam, 3).zoom, 3, 'exactly the key value at t+dur'); assert.equal(cameraAt(cam, 3 + 1e-10).zoom, 3); assert.equal(cameraAt(cam, 50).yaw, 20);
  const cam2 = camOf([key(0, { zoom: 0.7, dur: 0.3, ease: 'inout' })], { zoom: 0.3 }); assert.equal(cameraAt(cam2, 0.3).zoom, 0.7);
});
test('ease shapes: in is slower at the start, out slower at the end, inout symmetric; each hits the end value', () => {
  const at = (ease, t) => cameraAt(camOf([key(0, { zoom: 5, dur: 1, ease })], { zoom: 1 }), t).zoom;
  assert.ok(at('in', 0.25) < at('linear', 0.25)); assert.ok(at('out', 0.25) > at('linear', 0.25));
  near(at('inout', 0.5), 3); near(at('inout', 0.25) + at('inout', 0.75), 6, 'symmetric');
  for (const e of ['linear', 'in', 'out', 'inout']) { assert.equal(at(e, 1), 5, e); assert.equal(at(e, 0), 1, e); }
});
test('chained transitions start from the previous key\'s own values (not from where an interrupted move had got to)', () => {
  const cam = camOf([key(1, { zoom: 3, dur: 1 }), key(3, { zoom: 2, dur: 1 })], { zoom: 1 });
  assert.equal(cameraAt(cam, 2).zoom, 3); assert.equal(cameraAt(cam, 3).zoom, 3, 'holds 3 until the second key');
  const mid = cameraAt(cam, 3.5).zoom; assert.ok(mid < 3 && mid > 2); assert.equal(cameraAt(cam, 4).zoom, 2);
});
test('pure function of t: any order, any repetition gives the same answers (frames render out of order)', () => {
  const cam = camOf([key(0.4, { zoom: 3, dur: 1.2 }), key(2.5, { x: -0.3, yaw: 40, dur: 0.5, focus: 'a' }), key(4, { zoom: 1, follow: { actor: 'b', amount: 0.5 } })], { zoom: 1, follow: { actor: 'b', amount: 1 } });
  const ts = Array.from({ length: 200 }, (_, i) => -0.6 + i * 0.037), fwd = ts.map((t) => JSON.stringify(cameraAt(cam, t)));
  const order = ts.map((_, i) => (i * 73) % ts.length), shuffled = order.map((i) => JSON.stringify(cameraAt(cam, ts[i])));
  order.forEach((i, j) => assert.equal(shuffled[j], fwd[i]));
  assert.deepEqual(ts.map((t) => JSON.stringify(cameraAt(cam, t))), fwd);
});
test('focus / follow: weights blend over a transition, merge per actor, and are exact at the ends', () => {
  const cam = camOf([key(1, { focus: 'b', dur: 1, ease: 'linear' }), key(3, { focus: null, follow: { actor: 'a', amount: 0.5 } })], { focus: 'a' });
  assert.deepEqual(cameraAt(cam, 0.5).ops, [{ kind: 'focus', actor: 'a', k: 1 }]);
  const mid = cameraAt(cam, 1.5).ops; assert.equal(mid.length, 2); near(mid.find((o) => o.actor === 'a').k, 0.5); near(mid.find((o) => o.actor === 'b').k, 0.5);
  assert.deepEqual(cameraAt(cam, 2).ops, [{ kind: 'focus', actor: 'b', k: 1 }], 'the finished transition is exactly the new target');
  assert.deepEqual(cameraAt(cam, 3).ops, [{ kind: 'follow', actor: 'a', k: 0.5 }]);
  const same = camOf([key(1, { focus: 'a', dur: 1 })], { focus: 'a' }); assert.deepEqual(cameraAt(same, 1.5).ops, [{ kind: 'focus', actor: 'a', k: 1 }], 'a->a does not flicker: weights add up to 1');
  const f = camOf([key(1, { follow: { actor: 'a', amount: 0.5 }, dur: 1, ease: 'linear' })], { follow: { actor: 'a', amount: 1 } }); near(cameraAt(f, 1.5).ops[0].k, 0.75);
  assert.deepEqual(cameraActors(cam).sort(), ['a', 'b']);
});
test('speakerKeys: a key at each change of speaker (lead before the line), no key for the same speaker again, dur clamped to the next key', () => {
  const lines = [{ speaker: 'a', start: 0, end: 2 }, { speaker: 'a', start: 2.3, end: 3 }, { speaker: 'b', start: 3.3, end: 4.1 }, { speaker: 'a', start: 4.4, end: 6 }];
  const base = makeState({ zoom: 1 }), k = speakerKeys(lines, base, { shot: { zoom: 2, lens: 2 }, dur: 0.5, lead: 0.1, minShot: 0.8 });
  assert.deepEqual(k.map((x) => [x.t, x.focus]), [[-0.1, 'a'], [3.2, 'b'], [4.3, 'a']]);
  assert.deepEqual(k.map((x) => x.dur), [0.5, 0.5, 0.5]); assert.ok(k.every((x) => x.zoom === 2 && x.lens === 2 && x.auto));
  const tight = speakerKeys([{ speaker: 'a', start: 0, end: 1 }, { speaker: 'b', start: 1.0, end: 1.2 }, { speaker: 'a', start: 1.35, end: 3 }], base, { shot: {}, lead: 0, minShot: 0.8 });
  assert.deepEqual(tight.map((x) => x.focus), ['a'], 'a one-word interjection (shorter than minShot) does not cut away');
  const clamp = speakerKeys([{ speaker: 'a', start: 0, end: 1 }, { speaker: 'b', start: 1.0, end: 2 }], base, { shot: {}, lead: 0, minShot: 0.5, dur: 3 }); assert.equal(clamp[0].dur, 1, 'never longer than the time to the next key');
  const wide = speakerKeys(lines, base, { shot: {}, outro: 'wide', dur: 0.5 }); const last = wide[wide.length - 1]; near(last.t, 6.5); assert.equal(last.focus, null); assert.equal(last.zoom, 1);
});
test('cameraSummary: the validate view of the keys and the number of picture changes', () => {
  const s = cameraSummary(camOf([key(1, { zoom: 3 }), key(2, { zoom: 2, focus: 'a', dur: 0.5 })], { zoom: 1 }), 'fixed');
  assert.equal(s.switches, 2); assert.equal(s.cuts, 1); assert.equal(s.transitions, 1); assert.equal(s.keys[0].cut, true); assert.equal(s.keys[1].dur, 0.5); assert.equal(s.keys[1].focus, 'a'); assert.equal(s.dynamic, true);
});

// ---- validation (arona-scene/1 camera block) ----
const ctx = { ...fakeCtx(), roomCaps: (f) => (f === 'room.glb' ? { glb: { camera: {}, lights: [] }, config: { views: { wide: { x: 0, y: 0, zoom: 1, pitch: 0, yaw: 0, gaze: 1, lens: 1 }, face: { x: 0, y: 0.03, zoom: 3.2, pitch: 0, yaw: 0, gaze: 1, lens: 3 } } } } : null) };
const room = (camera, extra = {}) => duo({ background: { bg3d: 'room.glb' }, camera, ...extra });
const errs = (body) => { try { validateScene(body, ctx); return []; } catch (e) { assert.ok(e instanceof SceneValidationError, String(e)); return e.errors; } };
const codes = (body) => errs(body).map((e) => e.code);
const ok = (body) => validateScene(body, ctx).scene;

test('camera.view: a named preset still works, a numeric object works, both give scene.view; no camera block leaves old scenes untouched', () => {
  assert.equal(ok(room({ view: 'face' })).view.zoom, 3.2); assert.equal(ok(room({ view: 'face' })).camera, undefined, 'a static view is not a moving camera');
  const v = ok(room({ view: { zoom: 2.5, y: 0.1, lens: 2 } })).view; assert.equal(v.zoom, 2.5); assert.equal(v.lens, 2); assert.equal(v.yaw, 0);
  assert.equal(ok(room({ lens: 2 })).view.lens, 2); assert.equal(ok(room({ view: 'face', lens: 1.5 })).view.lens, 1.5, 'camera.lens beats the preset\'s own');
  const old = ok(duo({ background: { bg3d: 'room.glb' }, camera: { mode: 'fixed', view: 'wide' } })); assert.equal(old.camera, undefined); assert.deepEqual(old.view, { x: 0, y: 0, zoom: 1, pitch: 0, yaw: 0, gaze: 1, lens: 1 });
});
test('camera.view / numbers are checked strictly: ranges, unknown keys, gaze is not a camera key here', () => {
  assert.deepEqual(codes(room({ view: { zoom: 9 } })), ['E_SCENE_CAMERA_RANGE']); assert.deepEqual(codes(room({ view: { zoom: '2' } })), ['E_SCENE_CAMERA_RANGE']);
  assert.deepEqual(codes(room({ view: { gaze: 1 } })), ['E_SCENE_SCHEMA']); assert.deepEqual(codes(room({ view: { zoom: 2, bogus: 1 } })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(room({ lens: 5 })), ['E_SCENE_CAMERA_RANGE']); assert.deepEqual(codes(room({ lens: 0.5 })), ['E_SCENE_CAMERA_RANGE']);
  assert.deepEqual(codes(room({ view: 'nope' })), ['E_SCENE_ROOM']); assert.deepEqual(codes(room({ view: 5 })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(room({ bogus: 1 })), ['E_SCENE_SCHEMA']); assert.deepEqual(codes(room({ mode: 'cuts' })), ['E_SCENE_SCHEMA']);
});
test('every camera move needs a bg3d room: a flat layout has one fixed camera (E_SCENE_ROOM)', () => {
  for (const camera of [{ view: { zoom: 2 } }, { lens: 2 }, { focus: 'a' }, { viewTimeline: [{ t: 1, view: { zoom: 2 } }] }, { mode: 'speaker' }]) assert.ok(codes(duo({ camera })).includes('E_SCENE_ROOM'), JSON.stringify(camera));
  assert.deepEqual(codes(duo({ camera: { mode: 'fixed' } })), []);
});
test('viewTimeline: keys are sorted, resolved against the room\'s views, and keep dur / ease; the plan carries them', () => {
  const sc = ok(room({ view: 'wide', viewTimeline: [{ t: 3, view: 'face', dur: 0.6, ease: 'out', focus: 'b' }, { t: 1, view: { zoom: 2 } }] }));
  assert.deepEqual(sc.camera.keys.map((k) => k.t), [1, 3]); assert.equal(sc.camera.keys[1].zoom, 3.2); assert.equal(sc.camera.keys[1].lens, 3); assert.equal(sc.camera.keys[1].focus, 'b'); assert.equal(sc.camera.keys[1].dur, 0.6); assert.equal(sc.camera.keys[1].ease, 'out');
  assert.equal(sc.camera.keys[0].dur, 0); assert.equal(sc.camera.keys[0].zoom, 2); assert.equal(sc.camera.base.zoom, 1);
  assert.equal(cameraAt(sc.camera, 2).zoom, 2);
});
test('viewTimeline key without a view keeps the BASE view (a key lists what changes); lens on the key wins over the view\'s; an object view starts from the defaults', () => {
  const sc = ok(room({ view: 'face', viewTimeline: [{ t: 1, lens: 2.5 }, { t: 2, view: 'wide', lens: 1.2 }, { t: 3, follow: false }, { t: 4, view: { zoom: 2 } }] }));
  const k = sc.camera.keys; assert.equal(k[0].zoom, 3.2); assert.equal(k[0].y, 0.03); assert.equal(k[0].lens, 2.5, 'face is lens 3; the key says 2.5');
  assert.equal(k[1].zoom, 1); assert.equal(k[1].lens, 1.2); assert.equal(k[2].zoom, 3.2, 'back to the base, not "the previous key"'); assert.equal(k[2].lens, 3);
  assert.equal(k[3].zoom, 2); assert.equal(k[3].y, 0); assert.equal(k[3].lens, 1, 'a numeric view object names its own numbers; the rest are the defaults (as /jobs)');
  assert.equal(ok(room({ lens: 2, viewTimeline: [{ t: 1, focus: 'a' }] })).camera.keys[0].lens, 2, 'camera.lens is part of the base a key keeps');
});
test('viewTimeline errors: time order (E_SCENE_CAMERA_TIME), a transition cut short, ranges, unknown keys, too many', () => {
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1 }, { t: 1 }] })), ['E_SCENE_CAMERA_TIME']);
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, dur: 2, view: 'face' }, { t: 2, view: 'wide' }] })), ['E_SCENE_CAMERA_TIME']);
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, dur: 1, view: 'face' }, { t: 2, view: 'wide' }] })), [], 'arriving exactly when the next key starts is fine');
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 999 }] })), ['E_SCENE_CAMERA_TIME']); assert.deepEqual(codes(room({ viewTimeline: [{ view: 'wide' }] })).length, 0, 't defaults to 0 like every cue');
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, dur: -1 }] })), ['E_SCENE_CAMERA_RANGE']); assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, dur: 11 }] })), ['E_SCENE_CAMERA_RANGE']);
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, dur: 1, ease: 'bounce' }] })), ['E_SCENE_CAMERA_RANGE']);
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, speed: 1 }] })), ['E_SCENE_SCHEMA']); assert.deepEqual(codes(room({ viewTimeline: 'x' })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(room({ viewTimeline: Array.from({ length: 101 }, (_, i) => ({ t: i })) })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, view: 'face' }, { t: 2, view: 'ghost' }] })), ['E_SCENE_ROOM']);
  assert.deepEqual(codes(room({ viewTimeline: [null] })), ['E_SCENE_SCHEMA']);
});
test('focus and follow name an actor id (E_SCENE_CAMERA_TARGET); follow needs that actor to move; keys inherit the base follow / focus', () => {
  const mv = (o = {}) => room({ follow: 'a', ...o }, { actors: [{ id: 'a', vrm: 'x.vrm', move: [{ t: 0, x: 0 }, { t: 2, x: 1 }] }, { id: 'b', vrm: 'y.vrm' }] });
  const sc = ok(mv()); assert.deepEqual(sc.camera.base.follow, { actor: 'a', amount: 1 });
  assert.deepEqual(codes(room({ follow: 'a' })), ['E_SCENE_CAMERA_TARGET'], 'a has no move');
  assert.deepEqual(codes(room({ follow: 'zed' })), ['E_SCENE_CAMERA_TARGET']); assert.deepEqual(codes(room({ focus: 'zed' })), ['E_SCENE_CAMERA_TARGET']);
  assert.deepEqual(codes(mv({ follow: { actor: 'a', amount: 2 } })), ['E_SCENE_CAMERA_RANGE']); assert.deepEqual(codes(mv({ follow: { actor: 'a', extra: 1 } })), ['E_SCENE_SCHEMA']);
  const k = ok(mv({ viewTimeline: [{ t: 1, view: 'face' }, { t: 2, view: 'wide', follow: 0.5 }, { t: 3, view: 'wide', follow: false }, { t: 4, focus: 'b' }] })).camera.keys;
  assert.deepEqual(k[0].follow, { actor: 'a', amount: 1 }, 'inherits'); assert.deepEqual(k[1].follow, { actor: 'a', amount: 0.5 }, 'a number is a share of the base follow actor (as /jobs)'); assert.equal(k[2].follow, null); assert.equal(k[3].focus, 'b');
  assert.deepEqual(codes(room({ viewTimeline: [{ t: 1, follow: 0.5 }] })), ['E_SCENE_CAMERA_TARGET'], 'a bare number needs camera.follow to name the actor');
  assert.deepEqual(ok(mv({ viewTimeline: [{ t: 1, focus: 'b' }, { t: 2, focus: null }] })).camera.keys.map((x) => x.focus), ['b', null]);
});
test('camera.mode "speaker": keys are written from the resolved timeline; it refuses an explicit viewTimeline; options are checked', () => {
  const sc = ok(room({ mode: 'speaker', speaker: { lens: 2.4, dur: 0.4, lead: 0.1, outro: 'wide' } }));
  assert.equal(sc.camera.mode, 'speaker'); assert.deepEqual(sc.camera.keys.slice(0, 2).map((k) => k.focus), ['a', 'b']); assert.ok(sc.camera.keys.every((k) => k.auto)); assert.equal(sc.camera.keys[0].lens, 2.4); assert.equal(sc.camera.keys.at(-1).focus, null, 'outro wide goes back to the base');
  near(sc.camera.keys[0].t, -0.1);
  const l2 = sc.timeline[1]; near(sc.camera.keys[1].t, l2.start - 0.1);
  assert.deepEqual(codes(room({ mode: 'speaker', viewTimeline: [{ t: 1 }] })), ['E_SCENE_CAMERA_TIME']);
  assert.deepEqual(codes(room({ mode: 'speaker', speaker: { lens: 9 } })), ['E_SCENE_CAMERA_RANGE']); assert.deepEqual(codes(room({ mode: 'speaker', speaker: { dur: 5 } })), ['E_SCENE_CAMERA_RANGE']);
  assert.deepEqual(codes(room({ mode: 'speaker', speaker: { outro: 'zoom' } })), ['E_SCENE_CAMERA_RANGE']); assert.deepEqual(codes(room({ mode: 'speaker', speaker: { mystery: 1 } })), ['E_SCENE_SCHEMA']);
  assert.deepEqual(codes(room({ speaker: { lens: 2 } })), ['E_SCENE_SCHEMA'], 'speaker options without the mode');
  assert.equal(ok(room({ mode: 'speaker', speaker: { shot: 'face' } })).camera.keys[0].zoom, 3.2); assert.deepEqual(codes(room({ mode: 'speaker', speaker: { shot: 'nope' } })), ['E_SCENE_ROOM']);
});
test('speaker default shot: the room\'s own "half" view when it has one, else a plain 2x lens; speaker.lens still wins', () => {
  const noHalf = { ...ctx, roomCaps: (f) => (f === 'room.glb' ? { glb: { camera: {}, lights: [] }, config: { views: { wide: { zoom: 1 } } } } : null) };
  const k0 = validateScene(room({ mode: 'speaker' }), noHalf).scene.camera.keys[0]; assert.equal(k0.zoom, 1); assert.equal(k0.lens, 2);
  const withHalf = { ...ctx, roomCaps: (f) => (f === 'room.glb' ? { glb: { camera: {}, lights: [] }, config: { views: { half: { x: 0, y: -0.07, zoom: 2.7, lens: 2, gaze: 1 } } } } : null) };
  const k1 = validateScene(room({ mode: 'speaker' }), withHalf).scene.camera.keys[0]; assert.equal(k1.zoom, 2.7); assert.equal(k1.y, -0.07); assert.equal(k1.lens, 2);
  assert.equal(validateScene(room({ mode: 'speaker', speaker: { lens: 1.5 } }), withHalf).scene.camera.keys[0].lens, 1.5);
});
test('the frame plan is untouched by a camera: same frames, same keys, with or without camera fields', () => {
  const env = { a: () => 0.3, b: () => 0.2 };
  const plain = buildFramePlan(ok(room({ view: 'face' })), env), moving = buildFramePlan(ok(room({ view: 'face', viewTimeline: [{ t: 1, view: 'wide', dur: 1 }], focus: 'a' })), env);
  assert.equal(plain.frames, moving.frames);
  for (const i of [0, 10, 30, 55]) assert.equal(JSON.stringify(plain.frame(i)), JSON.stringify(moving.frame(i)), `frame ${i}: the camera is the page's job, the plan stays a function of the timeline`);
});

// ---- the shipped examples (rooms included, with a stand-in for arona_room.glb's .bg.json) stay valid ----
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
test('every shipped example validates, rooms too; the camera / filter examples really switch the features on, and no old example grows a camera or a filter', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../examples'), caps = { expressions: ['smile', 'happy', 'angry', 'sad', 'relaxed', 'surprised'], actions: ['nod', 'shake', 'tilt', 'hop', 'shy'] };
  const view = (o) => ({ x: 0, y: 0, zoom: 1, pitch: 0, yaw: 0, gaze: 1, lens: 1, ...o });
  const roomCaps = (f) => (f === 'arona_room.glb' ? { glb: { camera: {}, lights: [] }, config: { views: { wide: view({}), full: view({ y: 0.21, zoom: 2.5 }), half: view({ y: -0.07, zoom: 2.7, lens: 2 }), bust: view({ y: -0.058, zoom: 3.6, lens: 2 }), face: view({ y: 0.03, zoom: 3.2, lens: 3 }) },
    anchors: { 'desk15-seat': { x: 12.54, z: 13.45, y: 0.34, yaw: 0 }, 'desk15-side': { x: 15.56, z: 11.87, y: 0, yaw: 0 } } } } : null);
  const ctx = fakeCtx({ vrmCaps: () => caps, audioInfo: () => ({ dur: 1.5, rate: 24000 }), hasBg: () => true, hasAnimation: () => true, roomCaps });
  const seen = {};
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json') && !/screenplay/.test(x))   // screenplays (news-duo-screenplay.json) are hydrogen's input to tools/news_compile.py, not scene requests
   ) {
    const { scene } = validateScene(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), ctx); seen[f] = scene;
    // The lookat-camera-filter fixture has only a fixed camera.view; that normalizes to scene.view.
    const fixedView = f === 'duo-room-lookat-camera-filter.json';
    const wantsCamera = !fixedView && /camera|speaker/.test(f);
    const wantsFilter = /filter|camera/.test(f) && f !== 'duo-room-camera.json';
    if (fixedView) assert.equal(scene.view.zoom, 2.1, `${f}: fixed view`);
    assert.equal(!!scene.camera, wantsCamera, `${f}: camera`); assert.equal(!!scene.filter, wantsFilter, `${f}: filter`);
  }
  assert.ok(Object.keys(seen).length >= 16);
  assert.equal(seen['duo-room-camera.json'].camera.keys.length, 3); assert.equal(seen['duo-room-camera.json'].camera.keys[0].focus, 'arona');
  assert.equal(seen['duo-dialogue-camera.json'].camera.mode, 'speaker'); assert.ok(seen['duo-dialogue-camera.json'].camera.keys.length >= 4); assert.equal(seen['duo-dialogue-camera.json'].filter.grade, 0.5);
});

test('focus height: the tallest actor in the scene is the reference, a shorter one lowers the camera by the difference', () => {
  const heads = { arona: 1.34, fish: 0.98 };
  const o = focusOffsets(heads);
  assert.equal(o.arona, 0, 'the tallest keeps the authored shot: Arona does not change');
  near(o.fish, -0.36, 'the fish lowers the camera by its own shortfall');
  assert.deepEqual(focusOffsets({ solo: 0.7 }), { solo: 0 }, 'a solo actor is its own reference: single-figure scenes render as before');
  assert.deepEqual(focusOffsets({}), {}, 'no actors, no offsets');
  assert.deepEqual(focusOffsets({ a: 1, b: 0.5 }, 'off'), { a: 0, b: 0 }, 'off = the legacy fixed height');
  assert.deepEqual(focusOffsets({ a: 1, b: 0.5 }, -0.4), { a: -0.4, b: -0.4 }, 'a number overrides auto for every focused actor');
  assert.deepEqual(focusOffsets({ a: 9, b: 0 }), { a: 0, b: -2 }, 'the offset is clamped to the range');
  assert.deepEqual(focusOffsets({ a: 1.2, b: 1.2 }), { a: 0, b: 0 }, 'equal heights: nobody moves');
});
test('focus height: the vertical offset follows the same transition weights as the ground tracking', () => {
  const off = { a: 0, b: -0.4 };
  near(focusFramingAt([{ kind: 'focus', actor: 'b', k: 1 }], off).offsetM, -0.4);
  near(focusFramingAt([{ kind: 'focus', actor: 'b', k: 0.5 }, { kind: 'focus', actor: 'a', k: 0.5 }], off).offsetM, -0.2, 'half way through a cut to the other speaker');
  near(focusFramingAt([{ kind: 'focus', actor: 'b', k: 0.25 }, { kind: 'follow', actor: 'b', k: 0.75 }], off).offsetM, -0.1, 'follow never adds height');
  assert.equal(focusFramingAt([], off).offsetM, 0);
  assert.equal(focusFramingAt([{ kind: 'focus', actor: 'b', k: 1 }], null).offsetM, 0, 'no measurements: no offset');
});

test('camera.focusHeight: auto by default, off and a number are accepted, out of range and flat layouts are not', () => {
  const face = (fh) => room({ mode: 'speaker', focusHeight: fh });
  for (const v of ['auto', 'off', 0, 0.35, -0.2]) { const c = ok(face(v)).camera; assert.equal(c.focusHeight, v, String(v) + ' is accepted'); }
  const auto = ok(room({ mode: 'speaker' })).camera; assert.equal(auto.focusHeight, undefined, 'auto is the default: the plan does not carry the word');
  assert.deepEqual(codes(room({ mode: 'speaker', focusHeight: 5 })), ['E_SCENE_CAMERA_RANGE']);
  assert.deepEqual(codes(room({ mode: 'speaker', focusHeight: 'tall' })), ['E_SCENE_CAMERA_RANGE']);
  assert.deepEqual(codes(duo({ background: { image: 'bg.jpg' }, camera: { focusHeight: 'auto' } })), ['E_SCENE_ROOM'], 'a flat layout has no depth to frame');
});
