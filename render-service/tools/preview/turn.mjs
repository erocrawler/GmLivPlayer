// Offline Plana preview only. The neck bounds are in this rig's model units.
import { createHairInertia } from '../../live2d/hair-inertia.mjs';
import { bindHair } from '../../live2d/hair-mesh.mjs';

export function liftNeck(d, yaw) {
  const pts = d.vertexPositions[d.ids.indexOf('body_torso')];
  if (!pts) return;
  const q = Math.max(-1, Math.min(1, yaw / 30));
  let top = -Infinity;
  for (let i = 1; i < pts.length; i += 2) top = Math.max(top, pts[i]);
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i + 1] > top - .005 && Math.abs(pts[i]) < .055) {
      pts[i] += .009 * q;
      pts[i + 1] += .023 * q * q;
    }
  }
}

// One instance per actor. Advance at 30 Hz from frame -360 for warm-up.
// Apply pose before Core update, then call deform once on refreshed vertices.
export function createTurnPreview({ hair = true } = {}) {
  const spring = createHairInertia();
  let bound;
  return frame => {
    const pose = turnPose(frame / 30);
    let motion;
    if (hair) {
      pose.ParamHairFront = pose.ParamHairBack = pose.ParamHairSide = 0;
      motion = spring({ yaw: pose.ParamAngleX, roll: pose.ParamAngleZ,
        bodyYaw: pose.ParamBodyAngleX, dt: 1 / 30 });
    }
    return { pose, deform(d) {
      if (hair) {
        bound ??= bindHair(d);
        bound(motion);
      }
      liftNeck(d, pose.ParamAngleX);
    } };
  };
}

function turnPose(t) {
  const a = t * Math.PI / 6, s = Math.sin, c = Math.cos;
  const smooth = x => {
    x = Math.max(0, Math.min(1, x));
    return x ** 3 * (10 + x * (-15 + 6 * x));
  };
  const wave = (x, start, stop) => smooth((x-start)/1.12) - smooth((x-stop)/1.16);
  const look = x => wave(x, 6.65, 8.95) - wave(x, 1.45, 3.91);
  const q = look(t), body = look(t-.18), g = look(t+.13);
  let eye = 1;
  for (const w of [1.41, 4.55, 6.6, 9.91]) {
    eye -= smooth((t-w)/.086) - smooth((t-w-.095)/.146);
  }
  return {
    ParamAngleX: 29.65*q+.8*s(a*2)*(1-Math.abs(q)),
    ParamAngleY: 1.3*s(3*a-.5)-2.8*(look(t+.18)-look(t-.18)),
    ParamAngleZ: -1.65*q+.85*s(2*a+.2),
    ParamEyeBallX: .42*g,
    ParamEyeBallY: .05*s(a*2),
    ParamEyeLOpen: eye,
    ParamEyeROpen: eye,
    ParamBodyAngleX: 3.65*body+.38*s(a),
    ParamBodyAngleY: .35*s(3*a),
    ParamBodyAngleZ: .7*s(2*a-.35)-.84*body,
    ParamBreath: .44-.32*c(3*a),
    ParamHaloFloat: .4*s(3*a-.4),
    ParamHairFront:  .65*(look(t-.13)-q)+.045*s(4*a),
    ParamHairBack: .65*(look(t-.24)-q)+.065*s(3*a+.5)
  };
}
