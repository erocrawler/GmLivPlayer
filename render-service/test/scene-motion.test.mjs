import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMove, moveAt, clipWindow, clipAt } from '../scene-motion.mjs';
import { validateScene, buildFramePlan } from '../scene-plan.mjs';
import { fakeCtx, duo } from './helpers.mjs';

const close = (got, want) => assert.ok(Math.abs(got - want) < 1e-8, `${got} != ${want}`);
const ctx = {
  ...fakeCtx(),
  roomCaps: f => f === 'room.glb' ? { glb: { camera: {}, lights: [] },
    config: { anchors: { seat: { x: 18, y: 0.34, z: 4, yaw: -90 } }, views: { wide: { zoom: 1 } } } } : null,
  hasAnimation: f => f === 'walk.vrma',
};
test('one shared room, checked camera preset and per-actor cue resolution', () => {
  const b = duo();
  b.background = { bg3d: 'room.glb' };
  b.camera = { view: 'wide' };
  b.actors[0].move = [{ t: 2, at: 'seat', yaw: 'auto' }, { t: 0, x: -1 }];
  b.actors[1].animations = [{ file: 'walk.vrma', t: 1, loop: 2.5, layer: 'upper' }];
  const { scene } = validateScene(b, ctx);
  assert.equal(scene.view.zoom, 1);
  assert.deepEqual(scene.actors[0].move.map(m => m.t), [0, 2]);
  const { anchor, y, yaw } = scene.actors[0].move[1];
  assert.deepEqual({ anchor, y, yaw }, { anchor: { x: 18, z: 4 }, y: 0.34, yaw: null });
  assert.equal(scene.actors[0].animations, undefined);
  assert.equal(scene.actors[1].move, undefined);
  assert.equal(scene.actors[1].animations[0].loop, 2.5);
});

test('room and motion validation rejects conflicting backgrounds, invalid assets and malformed cues', () => {
  const invalid = [
    [{ background: { bg3d: 'room.glb', color: '#ffffff' } }, 'background'],
    [{ background: { bg3d: '../room.glb' } }, 'background.bg3d'],
    [{ background: { bg3d: 'room.glb' }, camera: { view: 'missing' } }, 'camera.view'],
    [{ camera: { view: 'wide' } }, 'camera.view'],
  ];
  const check = (body, path) => assert.throws(() => validateScene(body, ctx), e => e.errors.some(x => x.path === path));
  for (const [patch, path] of invalid) check(duo(patch), path);
  for (const [patch, path] of [
    [{ move: [{ at: 'seat' }] }, 'move[0].at'],
    [{ move: [{ t: 1 }, { t: 1 }] }, 'move'],
    [{ move: [{ ease: 'fast' }] }, 'move[0].ease'],
    [{ animations: [{ file: 'other.vrma' }] }, 'animations[0].file'],
    [{ animations: [{ file: 'walk.vrma', loop: 0 }] }, 'animations[0].loop'],
    [{ animations: [{ file: 'walk.vrma', layer: 'lower' }] }, 'animations[0].layer'],
    [{ actions: [{ name: 'bogus' }] }, 'actions[0].name'],
  ]) {
    const b = duo();
    Object.assign(b.actors[1], patch);
    check(b, 'actors[1].' + path);
  }
});

test('actor actions fire once in pre-roll and alongside a different speaker’s action', () => {
  const b = duo({ pre: 0.5, canvas: { width: 640, height: 360, fps: 12 } });
  b.timeline[0].action = 'nod';
  b.actors[1].actions = [{ t: -0.25, name: 'nod' }, { t: 0, name: 'nod' }];
  const p = buildFramePlan(validateScene(b, ctx).scene, {});
  assert.deepEqual(p.frame(3).actors.b.acts, ['nod']);
  assert.equal(p.frame(4).actors.b.acts, undefined);
  assert.deepEqual(p.frame(6).actors.a.acts, ['nod']);
  assert.deepEqual(p.frame(6).actors.b.acts, ['nod']);
  assert.equal(p.frame(7).actors.a.acts, undefined);
});

test('movement holds before/after, eases translation and takes the shortest turn', () => {
  const keys = resolveMove([{ t: 0, x: 0, y: 0, z: 0, yaw: 179, ease: 'in' },
    { t: 2, x: 4, y: 1, z: 0, yaw: -179 }], null, 0, 1, 0);
  assert.deepEqual(moveAt(keys, -1, 0), { x: 0, y: 0, z: 0, yaw: 179 });
  assert.deepEqual(moveAt(keys, 1, 0), { x: 1, y: 0.25, z: 0, yaw: 179 });
  close(moveAt(keys, 2.2, 0).yaw, 180);
  close(moveAt(keys, 5, 0).yaw, 181);
  close(moveAt(keys, 5, 0).x, 4);
});

test('anchors recover world positions from rotated origins; auto yaw follows each actor path', () => {
  const k = { t: 0, x: 0, y: 0.34, z: 0, yaw: null, anchor: { x: 18, z: 4 } };
  const a = resolveMove([k, { t: 1, x: 2, y: 0, z: 2, yaw: null }], { x: 10, z: 8 }, Math.PI/2, 4, 0);
  const b = resolveMove([k], { x: 2, z: 12 }, Math.PI/2, 4, 22);
  close(a[0].x, 1); close(a[0].z, 2); close(a[0].yaw, 90); close(a[1].yaw, 90);
  close(b[0].x, 2); close(b[0].z, 4); close(b[0].yaw, 22);
  assert.equal(k.yaw, null);
});

test('clip clocks handle pre-roll pose, partial loops, transition and post-clip rest', () => {
  const c = clipWindow({ t: 0, loop: 2.5 }, 1, undefined, true);
  assert.deepEqual(clipAt(c, -0.4), { time: 0, weight: 1 });
  assert.deepEqual(clipAt(c, 1.25), { time: 0.25, weight: 1 });
  assert.deepEqual(clipAt(c, 2.5), { time: 0, weight: 0 });
  const loop = clipWindow({ t: 1, loop: true }, 1, { t: 3 }, false);
  close(clipAt(loop, 3.15).weight, 0.5);
  assert.deepEqual(clipAt(loop, 0.5), { time: 0, weight: 0 });
});

test('upper overlay leaves the body clip’s legs alone; retargeted pose never leaks to another actor', async () => {
  const { actorClips } = await import('../scene-clips.mjs');
  class Sample {
    constructor(x = 0) { this.x = x; }
    clone() { return new Sample(this.x); }
    copy(s) { this.x = s.x; return this; }
    fromArray([x]) { this.x = x; return this; }
    slerp(next, t) { this.x += (next.x - this.x) * t; return this; }
  }
  const model = () => ({ humanoid: { normalizedHumanBones: Object.fromEntries(['leftUpperLeg', 'leftUpperArm']
    .map(name => [name, { node: { name, quaternion: new Sample() } }])) } });
  const track = (name, result) => ({ name: name + '.quaternion', createInterpolant: () => ({ evaluate: () => [result] }) });
  const load = async f => () => ({ duration: 2, tracks: [track('leftUpperLeg', f === 'walk' ? 1 : 7), track('leftUpperArm', f === 'walk' ? 2 : 8)] });
  const a = model(), b = model();
  const values = ({ humanoid: { normalizedHumanBones: n } }) => [n.leftUpperLeg.node.quaternion.x, n.leftUpperArm.node.quaternion.x];
  const stack = await actorClips(a, [{ file: 'walk', t: 0 }, { file: 'wave', t: 0.5, layer: 'upper' }], load);
  const later = await actorClips(b, [{ file: 'walk', t: 1.5 }], load);
  stack.apply(1); later.apply(1);
  assert.deepEqual(values(a), [1, 8]);
  assert.deepEqual(values(b), [0, 0]);
  stack.restore();
  assert.deepEqual(values(a), [0, 0]);
});
