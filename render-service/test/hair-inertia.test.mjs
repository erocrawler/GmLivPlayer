import test from 'node:test';
import assert from 'node:assert/strict';
import { createHairInertia } from '../live2d/hair-inertia.mjs';

function turn(fps, ease = t => t) {
  const step = createHairInertia();
  return Array.from({ length: 4 * fps + 1 }, (_, i) =>
    step({ yaw: -30 * ease(Math.min(1, i / fps / 1.12)), dt: 1 / fps }).backTip);
}

for (const [name, ease] of Object.entries({
  linear: t => t, smooth: t => t * t * (3 - 2 * t),
})) {
  test(name + ': lag, overshoot, settle and frame-rate agreement', t => {
    const ref = turn(120, ease);
    for (const fps of [24, 30, 60, 120]) {
      const a = turn(fps, ease);
      const peak = Math.max(...a);
      const rebound = Math.min(...a.slice(Math.ceil(1.12 * fps)));
      t.diagnostic(JSON.stringify({ fps, peak, rebound }));
      assert.ok(a[1] > 0 && peak >= 0.45 && peak <= 0.75);
      assert.ok(rebound < -0.02);
      assert.ok(a.slice(3 * fps).every(x => Math.abs(x) < 0.003));
      assert.ok(a.every((x, i) => Math.abs(x - ref[i * 120 / fps]) < 0.025));
    }
  });
}

test('prime, hold zero dt, respond to roll/body and bound every channel', () => {
  const step = createHairInertia({ gain: 10 });
  const rest = step({ yaw: 30 });
  assert.deepEqual(rest, { front: 0, side: 0, sideTip: 0, back: 0, backTip: 0, ribbon: 0 });
  assert.deepEqual(step({ yaw: 0, dt: 0 }), rest);
  for (const key of ['roll', 'bodyYaw']) {
    step({ yaw: 30, dt: 2 });
    const out = step({ yaw: 30, [key]: 30, dt: 0.2 });
    assert.ok(Object.values(out).every(x => x < 0 && x >= -1));
  }
});
