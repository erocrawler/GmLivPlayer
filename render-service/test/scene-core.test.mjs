import test from 'node:test'; import assert from 'node:assert/strict';
import { LAYOUTS, layoutNames, resolveLayout, layoutProblems, placeActor, CAMERA, activation, highlightAt, HIGHLIGHT_DEFAULTS, frameTime, timeFrame, frameCount, quantize, lerpHex, plateAnchor, orientationOf } from '../scene-core.mjs';

const project = (P, yWorld, aspect) => { // camera at (0,camY,camZ) looking down -z, vertical fov: world point (y) at depth P.z -> fraction from the top of the canvas
  const t = Math.tan(CAMERA.fovDeg * Math.PI / 360); const ndc = (yWorld - P.camY) / ((P.camZ - P.z) * t); return 0.5 - ndc / 2; };
const projectX = (P, xWorld) => { const t = Math.tan(CAMERA.fovDeg * Math.PI / 360); return 0.5 + (xWorld / ((P.camZ - P.z) * t * P.aspect)) / 2; };

test('every template has the same number of slots in both orientations, all inside the canvas', () => {
  for (const [name, T] of Object.entries(LAYOUTS)) {
    assert.equal(T.landscape.length, T.portrait.length, name);
    for (const s of [...T.landscape, ...T.portrait]) { assert.ok(s.cx > 0 && s.cx < 1 && s.footY > 0 && s.footY <= 1 && s.h > 0.2 && s.h < 1, `${name} ${JSON.stringify(s)}`); assert.ok(['left', 'right', 'camera'].includes(s.face)); }
  }
  assert.deepEqual(layoutNames(), ['solo', 'duo-lr', 'trio', 'quad', 'custom']);
  assert.equal(LAYOUTS['duo-lr'].landscape.length, 2); assert.equal(LAYOUTS.trio.landscape.length, 3); assert.equal(LAYOUTS.quad.landscape.length, 4);
});
test('stock templates fit their canvas with no figure out of frame or on top of a neighbour (both canvases)', () => {
  const sizes = { landscape: [1280, 720], portrait: [720, 1280] };
  for (const [name, n] of [['solo', 1], ['duo-lr', 2], ['trio', 3], ['quad', 4]]) for (const o of ['landscape', 'portrait']) {
    const actors = Array.from({ length: n }, (_, i) => ({ id: 'a' + i })), place = resolveLayout(name, o, actors);
    const [w, h] = sizes[o]; assert.deepEqual(layoutProblems(place, w / h), [], `${name} ${o}`);
  }
});
test('resolveLayout: slots by order, explicit slots, overrides and face precedence', () => {
  const p = resolveLayout('duo-lr', 'landscape', [{ id: 'a' }, { id: 'b' }]);
  assert.equal(p.a.slot, 1); assert.equal(p.b.slot, 2); assert.ok(p.a.cx < p.b.cx); assert.equal(p.a.face, 'right'); assert.equal(p.b.face, 'left');
  const q = resolveLayout('duo-lr', 'landscape', [{ id: 'a', slot: 2 }, { id: 'b' }]); assert.equal(q.a.slot, 2); assert.equal(q.b.slot, 1);
  const r = resolveLayout('duo-lr', 'landscape', [{ id: 'a', face: 'camera' }, { id: 'b' }], { a: { cx: 0.4, h: 0.5 }, b: { face: 'right' } });
  assert.equal(r.a.cx, 0.4); assert.equal(r.a.h, 0.5); assert.equal(r.a.face, 'camera'); assert.equal(r.b.face, 'right'); assert.equal(r.a.scale, 1);
  assert.equal(resolveLayout('trio', 'portrait', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]).b.plate, 'above');
  assert.equal(resolveLayout('custom', 'landscape', [{ id: 'a', pos: { cx: 0.5, footY: 0.9, h: 0.7 } }]).a.h, 0.7);
});
test('resolveLayout errors carry the E_SCENE_LAYOUT_* code and a path', () => {
  const code = (f) => { try { f(); } catch (e) { return [e.code, e.path]; } return null; };
  assert.deepEqual(code(() => resolveLayout('nope', 'landscape', [{ id: 'a' }])), ['E_SCENE_LAYOUT_UNKNOWN', 'layout.template']);
  assert.equal(code(() => resolveLayout('duo-lr', 'landscape', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]))[0], 'E_SCENE_LAYOUT_SLOTS');
  assert.equal(code(() => resolveLayout('duo-lr', 'landscape', [{ id: 'a', slot: 1 }, { id: 'b', slot: 1 }]))[0], 'E_SCENE_LAYOUT_SLOTS');
  assert.equal(code(() => resolveLayout('duo-lr', 'landscape', [{ id: 'a', slot: 3 }]))[0], 'E_SCENE_LAYOUT_SLOTS');
  assert.equal(code(() => resolveLayout('custom', 'landscape', [{ id: 'a' }]))[0], 'E_SCENE_LAYOUT_SLOTS');
});
test('layoutProblems flags a figure that leaves the canvas and two same-layer figures on top of each other', () => {
  const out = layoutProblems({ a: { cx: 0.98, footY: 0.9, h: 0.8, z: 1, scale: 1 } }, 16 / 9); assert.equal(out.length, 1); assert.match(out[0].why, /leaves the canvas/);
  const lap = layoutProblems({ a: { cx: 0.5, footY: 0.9, h: 0.8, z: 1, scale: 1 }, b: { cx: 0.52, footY: 0.9, h: 0.8, z: 1, scale: 1 } }, 16 / 9); assert.ok(lap.some((p) => /overlap/.test(p.why)));
  assert.deepEqual(layoutProblems({ a: { cx: 0.5, footY: 0.9, h: 0.8, z: 1, scale: 1 }, b: { cx: 0.52, footY: 0.9, h: 0.8, z: 2, scale: 1 } }, 16 / 9), [], 'different layers may overlap');
});
test('placeActor: feet land on footY and the head on footY-h, at any depth, aspect and scale (the perspective is compensated)', () => {
  const gauge = { height: 0.16, feetY: -0.0002 };           // Arona's model units
  for (const aspect of [16 / 9, 9 / 16, 1]) for (const z of [1, 2]) for (const ex of [{}, { scale: 1.03, dz: -0.15, lift: 0 }, { scale: 0.98, dz: 0.2 }]) {
    const p = { cx: 0.3, footY: 0.915, h: 0.8, z, scale: 1 }, P = placeActor(p, { aspect }, gauge, ex);
    const feet = project(P, P.y + gauge.feetY * P.s, aspect), top = project(P, P.y + (gauge.feetY + gauge.height) * P.s, aspect);
    assert.ok(Math.abs(feet - p.footY) < 1e-9, `feet ${feet} aspect ${aspect} z ${z}`);
    assert.ok(Math.abs((feet - top) - p.h * (ex.scale ?? 1)) < 1e-9, `height ${feet - top}`);
    assert.ok(Math.abs(projectX(P, P.x) - p.cx) < 1e-9, 'cx');
  }
});
test('placeActor: a nearer draw layer is nearer the camera but looks the same size', () => {
  const g = { height: 1, feetY: 0 }, a = placeActor({ cx: 0.5, footY: 0.9, h: 0.5, z: 1, scale: 1 }, { aspect: 1.7 }, g), b = placeActor({ cx: 0.5, footY: 0.9, h: 0.5, z: 2, scale: 1 }, { aspect: 1.7 }, g);
  assert.ok(b.z > a.z); assert.ok(b.s < a.s);   // nearer -> smaller world scale for the same screen size
});
test('activation: trapezoid per line, hold after it, max over lines, pure in t', () => {
  const lines = [{ start: 1, end: 2 }, { start: 5, end: 6 }], hl = { ease: 0.25, hold: 0.5, lead: 0 };
  assert.equal(activation(lines, 0, hl), 0); assert.equal(activation(lines, 1.5, hl), 1); assert.equal(activation(lines, 1, hl), 0);
  assert.ok(Math.abs(activation(lines, 1.125, hl) - 0.5) < 1e-9, 'half way up the ramp');
  assert.equal(activation(lines, 2.4, hl), 1, 'still held'); assert.ok(Math.abs(activation(lines, 2.5 + 0.125, hl) - 0.5) < 1e-9); assert.equal(activation(lines, 3.0, hl), 0);
  assert.equal(activation(lines, 5.5, hl), 1); assert.equal(activation([], 1, hl), 0);
  assert.equal(activation(lines, 1.5, { ...hl, lead: 0.5 }), 1); assert.ok(activation(lines, 0.75, { ...hl, lead: 0.5 }) > 0, 'lead starts it early');
});
test('highlightAt: speaker is full size and bright, others dimmer/smaller/back; disabled = neutral; linear in a', () => {
  const H = { ...HIGHLIGHT_DEFAULTS, enabled: true }, on = highlightAt(H, 1), off = highlightAt(H, 0), mid = highlightAt(H, 0.5);
  assert.deepEqual(on, { bright: 1, scale: H.scaleSpeaker, dz: 0, lift: H.lift }); assert.equal(off.bright, H.dim); assert.equal(off.scale, H.scaleOthers); assert.equal(off.dz, -H.back);
  assert.ok(Math.abs(mid.bright - (1 + H.dim) / 2) < 1e-12);
  assert.deepEqual(highlightAt({ ...H, enabled: false }, 0), { bright: 1, scale: 1, dz: 0, lift: 0 }); assert.equal(HIGHLIGHT_DEFAULTS.enabled, false, 'highlight is off unless asked for (duo 2026-12-02)');
});
test('time <-> frame mapping', () => {
  assert.equal(frameTime(0, 24, 0.6), -0.6); assert.ok(Math.abs(frameTime(24, 24, 0.6) - 0.4) < 1e-12);
  for (const [fps, pre] of [[24, 0.6], [12, 0.5], [30, 1]]) for (const i of [0, 1, 7, 100, 719]) assert.equal(timeFrame(frameTime(i, fps, pre), fps, pre), i);
  assert.equal(frameCount(0.6, 4.583, 1, 24), Math.ceil(6.183 * 24)); assert.equal(frameCount(0, 1, 0, 24), 24);
  assert.ok(Math.abs(quantize(3.6, 12) - 43 / 12) < 1e-12);
  assert.equal(orientationOf(1280, 720), 'landscape'); assert.equal(orientationOf(720, 1280), 'portrait'); assert.equal(orientationOf(500, 500), 'landscape');
});
test('colour mix and plate anchors', () => {
  assert.equal(lerpHex('#000000', '#ffffff', 0.5), '#808080'); assert.equal(lerpHex('#102030', '#102030', 0.3), '#102030');
  const below = plateAnchor({ cx: 0.3, footY: 0.915, h: 0.8, scale: 1, plate: 'below' }, 'auto', 0.07), above = plateAnchor({ cx: 0.5, footY: 0.66, h: 0.36, scale: 1, plate: 'above' }, 'auto', 0.07);
  assert.equal(below.anchor, 'top'); assert.ok(below.y + 0.07 <= 0.99 + 1e-9); assert.equal(above.anchor, 'bottom'); assert.ok(above.y < 0.66 - 0.36 + 1e-9);
  assert.equal(plateAnchor({ cx: 0.5, footY: 0.66, h: 0.36, scale: 1, plate: 'above' }, 'below', 0.07).anchor, 'top', 'explicit pos beats the slot default');
});
