import test from 'node:test';
import assert from 'node:assert/strict';
import { validateScene, buildFramePlan, SceneValidationError } from '../scene-plan.mjs';

const ctx = {
  safeName: n => /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(n),
  vrmCaps: () => ({ actions: [], expressions: [] }),
  live2dCaps: n => ['Arona', 'Plana'].includes(n)
    ? { motions: [{ alias: 'nod' }, { alias: 'look_front' }], expressions: ['happy', 'shy'] } : null,
  audioInfo: n => /^[abc]\.wav$/.test(n) ? { dur: 1, rate: 24000 } : null,
  hasBg: n => n === 'studio.png',
};
const fixture = () => ({
  schema: 'arona-scene/1', pre: 0.5, post: 0.5,
  canvas: { width: 640, height: 360, fps: 10 }, background: { image: 'studio.png' },
  actors: [{ id: 'a', live2d: 'Arona' }, { id: 'b', live2d: 'Plana' }],
  timeline: [{ speaker: 'a', audio: 'a.wav', action: 'nod', expr: { happy: 1 } },
    { speaker: 'b', audio: 'b.wav', start: 1.2, expr: { shy: 0.6 } }, { speaker: 'a', audio: 'c.wav', start: 2.4 }],
});
const issue = (mutate, code, path) => {
  const b = fixture(); mutate(b);
  assert.throws(() => validateScene(b, ctx), e => e instanceof SceneValidationError && e.errors.some(x => x.code === code && x.path === path));
};

test('Live2D shares a timeline but isolates expressions, cues and speaking envelopes', () => {
  const body = fixture(); body.lookAt = { mode: 'auto' }; body.canvas = { orientation: 'portrait', fps: 10 };
  const { scene } = validateScene(body, ctx);
  assert.equal(scene.backend, 'live2d');
  assert.deepEqual(scene.actors.map(a => a.live2d), ['Arona', 'Plana']);
  assert.equal(scene.camera2d, undefined);
  assert.equal(scene.canvas.height, 1280);
  const own = id => t => scene.timeline.some(l => l.speaker === id && t >= l.start && t < l.end) ? 1 : 0;
  const plan = buildFramePlan(scene, { a: own('a'), b: own('b') });
  assert.equal(plan.frame(0).actors.a.mouth, 0);
  const { actors: a } = plan.frame(5);
  assert.deepEqual(a.a.acts, ['nod']); assert.equal(a.a.expr.happy, 1); assert.ok(a.a.mouth > 0); assert.equal(a.b.mouth, 0);
  const { actors: b } = plan.frame(17);
  assert.equal(b.a.mouth, 0); assert.ok(b.b.mouth > 0); assert.equal(b.b.expr.shy, 0.6);
});

test('speaker camera switches A→B→A then wide, with durable shots in gaps', () => {
  const body = fixture(); body.camera2d = { mode: 'speaker', zoom: 2.1, dur: 0.2 };
  const { scene } = validateScene(body, ctx);
  assert.deepEqual(scene.camera2d.keys, [
    { t: 0, focus: 'a', zoom: 2.1, dur: 0.2 },
    { t: 1.2, focus: 'b', zoom: 2.1, dur: 0.2 },
    { t: 2.4, focus: 'a', zoom: 2.1, dur: 0.2 },
    { t: 3.4, focus: null, zoom: 1, dur: 0.2 },
  ]);
  body.timeline[1].speaker = 'a'; body.camera2d.outro = 'hold';
  assert.deepEqual(validateScene(body, ctx).scene.camera2d.keys.map(k => k.focus), ['a']);
});

test('manual camera validates keys and shot transitions', () => {
  const body = fixture(); body.camera2d = { keys: [{ t: -0.5, focus: null }, { t: 0, focus: 'a', dur: 0.2 }, { t: 1.2, focus: 'b', zoom: 2.4 }] };
  const { scene } = validateScene(body, ctx);
  assert.deepEqual(scene.camera2d.keys.map(k => [k.focus, k.zoom]), [[null, 1], ['a', 1.8], ['b', 2.4]]);
  issue(b => { b.camera2d = { keys: [{ t: 0, focus: 'c' }] }; }, 'E_SCENE_CAMERA_TARGET', 'camera2d.keys[0].focus');
  issue(b => { b.camera2d = { keys: [{ t: 0, focus: 'a', dur: 0.5 }, { t: 0.25, focus: 'b' }] }; }, 'E_SCENE_CAMERA_TIME', 'camera2d.keys[1].t');
  issue(b => { b.camera2d = { mode: 'speaker', zoom: '2' }; }, 'E_SCENE_CAMERA_RANGE', 'camera2d.zoom');
});

test('rejects mixed backends, unknown models/cues and incompatible features explicitly', () => {
  issue(b => { b.actors[1] = { id: 'b', vrm: 'b.vrm' }; }, 'E_SCENE_BACKEND_MIX', 'actors[1]');
  issue(b => { b.actors[1].live2d = '../Plana'; }, 'E_SCENE_ACTOR_MODEL', 'actors[1].live2d');
  issue(b => { b.actors[1].live2d = 'Other'; }, 'E_SCENE_ACTOR_MODEL', 'actors[1].live2d');
  issue(b => { b.actors.push({ id: 'c', live2d: 'Arona' }); }, 'E_SCENE_ACTOR_COUNT', 'actors');
  issue(b => { b.timeline[0].action = 'missing'; }, 'E_SCENE_MOTION_UNKNOWN', 'timeline[0].action');
  issue(b => { b.timeline[0].expr = { missing: 1 }; }, 'E_SCENE_EXPR_UNKNOWN', 'timeline[0].expr.missing');
  issue(b => { b.actors[0].idle = false; }, 'E_SCENE_SCHEMA', 'actors[0].idle');
  issue(b => { b.actors[0].animations = []; }, 'E_SCENE_SCHEMA', 'actors[0].animations');
  issue(b => { b.camera = { mode: 'speaker' }; }, 'E_SCENE_ROOM', 'camera');
  issue(b => { b.background = { bg3d: 'studio.glb' }; }, 'E_SCENE_ROOM', 'background.bg3d');
  issue(b => { b.canvas.width = 641; }, 'E_SCENE_SCHEMA', 'canvas');
  issue(b => { b.filter = 'blue-night'; }, 'E_SCENE_FILTER', 'filter');
});

test('enforces allowed Live2D expression weight tiers when expressionLevels are declared', () => {
  const tierCaps = {
    motions: [{ alias: 'nod' }],
    expressions: ['hauEyes', 'relaxed', 'happy', 'shy'],
    expressionLevels: { hauEyes: [0, 1], relaxed: [0, 0.5, 1], happy: [0, 0.5, 1], shy: [0, 0.5, 1] },
  };
  const tierCtx = { ...ctx, live2dCaps: n => ['Arona', 'Plana'].includes(n) ? tierCaps : null };

  const base = () => {
    const f = fixture();
    f.timeline[1].expr = { shy: 0.5 };
    return f;
  };
  const ok = base();
  ok.actors[0].expr = { happy: 0.5 };
  ok.timeline[0].expr = { hauEyes: 1 };
  ok.timeline[1].expr = { relaxed: 0.5 };
  ok.timeline[2].expr = { hauEyes: 0, relaxed: 1 };
  assert.equal(validateScene(ok, tierCtx).scene.timeline[1].expr.relaxed, 0.5);

  for (const [mutate, errPath, expectedList] of [
    [b => { b.timeline[0].expr = { hauEyes: 0.5 }; }, 'timeline[0].expr.hauEyes', '[0, 1]'],
    [b => { b.timeline[1].expr = { relaxed: 0.3 }; }, 'timeline[1].expr.relaxed', '[0, 0.5, 1]'],
    [b => { b.actors[0].expr = { hauEyes: 0.25 }; }, 'actors[0].expr.hauEyes', '[0, 1]'],
  ]) {
    const b = base();
    mutate(b);
    assert.throws(
      () => validateScene(b, tierCtx),
      e => e instanceof SceneValidationError && e.errors.some(x => x.code === 'E_SCENE_SCHEMA' && x.path === errPath && x.message.includes(expectedList)),
    );
  }
});

test('emits W_SCENE_OUTFIT_MOTION warning when active outfit conflicts with blocked motion', () => {
  const guardCaps = n => ({
    motions: [{ alias: 'nod' }, { alias: 'hand_wave' }],
    expressions: n === 'Plana' ? ['happy', 'coatDraped'] : ['happy'],
    expressionLevels: n === 'Plana' ? { happy: [0, 0.5, 1], coatDraped: [0, 1] } : { happy: [0, 0.5, 1] },
    outfitMotionGuards: n === 'Plana' ? { coatDraped: ['hand_wave'] } : {},
  });
  const gCtx = { ...ctx, live2dCaps: n => ['Arona', 'Plana'].includes(n) ? guardCaps(n) : null };

  // Safe default look (coatDraped not set) + guarded motion -> zero warnings
  const safe = {
    schema: 'arona-scene/1', pre: 0.5, post: 0.5,
    canvas: { width: 640, height: 360, fps: 10 }, background: { image: 'studio.png' },
    actors: [{ id: 'a', live2d: 'Arona' }, { id: 'b', live2d: 'Plana' }],
    timeline: [
      { speaker: 'a', audio: 'a.wav', action: 'nod' },
      { speaker: 'b', audio: 'b.wav', start: 1.2, action: 'hand_wave' },
    ],
  };
  assert.deepEqual(validateScene(safe, gCtx).warnings, []);

  // Safe unblocked motion (nod) even with coatDraped active -> zero warnings
  const safeNod = structuredClone(safe);
  safeNod.actors[1].expr = { coatDraped: 1 };
  safeNod.timeline[1].action = 'nod';
  assert.deepEqual(validateScene(safeNod, gCtx).warnings, []);

  // Active coatDraped: 1 paired with hand_wave -> W_SCENE_OUTFIT_MOTION warning (both actor.actions & timeline[].action)
  const warnActor = structuredClone(safe);
  warnActor.actors[1].expr = { coatDraped: 1 };
  warnActor.actors[1].actions = [{ t: 0.5, name: 'hand_wave' }];
  const wRes = validateScene(warnActor, gCtx);
  assert.equal(wRes.warnings.filter(w => w.code === 'W_SCENE_OUTFIT_MOTION').length, 2);
});
