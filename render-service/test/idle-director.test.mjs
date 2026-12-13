import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdleDirector, idleAxes, applyIdle } from '../live2d/idle-director.mjs';

function series(seed, fps = 30) {
  const step = createIdleDirector(seed);
  return Array.from({ length: fps * 120 }, () => step(1 / fps));
}

test('repeatable, frame-rate independent, bounded and paused', () => {
  const a = series('a'), b = series('b'), fast = series('a', 60);
  assert.deepEqual(a, series('a'));
  for (const [axis, limit] of Object.entries(idleAxes)) {
    const x = a.map(p => p[axis]), y = b.map(p => p[axis]);
    assert(x.every((v,i) => Math.abs(v) <= limit && Math.abs(v-fast[2*i+1][axis]) < 1e-10));
    const pauses = x.filter((v,i) => v === x[i-1]).length / x.length;
    assert(pauses > .25 && pauses < .8);
    const center = arr => {
      const mean = arr.reduce((s,v) => s+v,0) / arr.length;
      return arr.map(v => v-mean);
    };
    const dot = (u,v) => u.reduce((s,n,i) => s+n*v[i],0);
    const u = center(x), v = center(y);
    const correlation = dot(u,v) / Math.sqrt(dot(u,u)*dot(v,v));
    assert(Math.abs(correlation) < .55);
    assert(x.some((value,i) => i >= 180 && Math.abs(value-x[i-180]) > limit));
    console.log(axis, { pauses, correlation });
  }
});

test('replace loop only; leave held and action channels alone', () => {
  const p = { ids:['ParamBodyAngleX'], defaultValues:[0], maximumValues:[10], minimumValues:[-10] };
  const run = motion => {
    let value = 3;
    applyIdle(p, [['BodyAngleX',0]], {BodyAngleX:.05}, motion, 'idle', (_,v) => { value = v; });
    return value;
  };
  assert.equal(run({current:'idle',held:{}}), .5);
  assert.equal(run({current:'idle',held:{ParamBodyAngleX:0}}), 3);
  assert.equal(run({current:'wave',held:{}}), 3);
  assert.equal(run({current:'idle',oneShot:{},held:{}}), 3);
});
