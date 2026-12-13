import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTurnPreview, liftNeck } from '../tools/preview/turn.mjs';

test('only the central upper neck follows yaw; lift is symmetric', () => {
  for (const q of [-1, 0, 1]) {
    const pts = [0, 0, .06, 0, 0, -.01];
    liftNeck({ ids: ['body_torso'], vertexPositions: [pts] }, q * 30);
    assert.deepEqual(pts, [.009*q, .023*q*q, .06, 0, 0, -.01]);
  }
});

test('V3 replaces authored hair channels without changing V2 head motion', () => {
  const v2 = createTurnPreview({ hair: false }), v3 = createTurnPreview();
  let moved = false;
  const d = { ids: ["back_hair"], vertexPositions: [] };
  for (let i = -360; i < 360; i++) {
    const { pose, deform } = v3(i);
    const base = v2(i).pose;
    assert.equal(pose.ParamAngleX, base.ParamAngleX);
    assert.equal(pose.ParamHairBack, 0);
    const pts = [0, 1, 1, 0];
    d.vertexPositions[0] = pts;
    deform(d);
    assert.ok(pts.every(Number.isFinite));
    assert.equal(pts[0], 0);
    moved ||= pts[2] !== 1;
  }
  assert.ok(moved);
});
