// Position cues are authored in metres in the stage's camera-relative basis.
// Named anchors are in GLB world units; project them onto that same basis so a
// segment between a named anchor and a regular key interpolates consistently.
const D = Math.PI / 180;
export function resolveMove(move, origin, facing, unitsPerMeter, defaultYaw) {
  const c = Math.cos(facing), s = Math.sin(facing);
  const keys = move.map(k => {
    if (!k.anchor) return { ...k };
    const dx = (k.anchor.x - origin.x) / unitsPerMeter, dz = (k.anchor.z - origin.z) / unitsPerMeter;
    return { ...k, x: k.x + c * dx - s * dz, z: k.z + s * dx + c * dz };
  });
  let yaw = defaultYaw;
  keys.forEach((k, i) => {
    const n = keys[i + 1], dx = n ? n.x - k.x : 0, dz = n ? n.z - k.z : 0;
    if (k.yaw == null) k.yaw = Math.hypot(dx, dz) > 1e-6 ? Math.atan2(dx, dz) / D : yaw;
    yaw = k.yaw;
  });
  return keys;
}

const mix = (a, b, t) => a + (b - a) * t;
const ease = (type, t) => type === 'in' ? t*t : type === 'out' ? t*(2-t) : type === 'inout' ? t*t*(3-2*t) : t;
export function moveAt(keys, t, defaultYaw) {
  if (!keys.length) return { x: 0, y: 0, z: 0, yaw: defaultYaw };
  let i = 0;
  while (i + 1 < keys.length && keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1] || a;
  const ratio = a === b ? 0 : Math.max(0, (t - a.t) / (b.t - a.t));
  const f = ease(a.ease, ratio);
  const from = keys[i - 1]?.yaw ?? a.yaw;
  const delta = ((a.yaw - from + 180) % 360 + 360) % 360 - 180;
  const u = Math.min(1, Math.max(0, (t - a.t) / 0.4));
  return { x: mix(a.x, b.x, f), y: mix(a.y, b.y, f), z: mix(a.z, b.z, f), yaw: from + delta * ease('inout', u) };
}

const FADE = 0.3;
export function clipWindow(cue, cycle, next, opening) {
  const duration = cue.loop === true ? (next ? next.t - cue.t + FADE : Infinity)
    : typeof cue.loop === 'number' ? cycle * cue.loop : cycle;
  return { ...cue, cycle, duration, opening };
}
export function clipAt(c, t) {
  const dt = c.opening ? Math.max(0, t - c.t) : t - c.t;
  if (dt < 0 || dt >= c.duration) return { weight: 0, time: 0 };
  return { weight: Math.min(1, c.opening ? 1 : dt / FADE, (c.duration - dt) / FADE), time: c.loop ? dt % c.cycle : dt };
}
