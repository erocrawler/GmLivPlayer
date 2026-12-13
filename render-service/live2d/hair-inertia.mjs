// Angular frequency (rad/s), damping ratio, response amplitude.
// Longer strands follow more slowly and retain more momentum.
const strands = {
  front:   [23, 0.60, 0.23],
  side:    [18, 0.52, 0.32],
  sideTip: [13, 0.40, 0.48],
  back:    [15, 0.47, 0.38],
  backTip: [10, 0.34, 0.56],
  ribbon:  [12, 0.31, 0.64],
};

const finite = x => Number.isFinite(x) ? x : 0;
const clamp = x => Math.max(-1, Math.min(1, x));

// One instance per character. Inputs in degrees and seconds; gain is unitless.
export function createHairInertia(options = {}) {
  const gain = finite(options.gain ?? 1);
  const springs = Object.entries(strands).map(([name, [w, z, scale]]) =>
    ({ name, w, z, scale, x: 0, v: 0 }));
  let previous, speed = 0;

  return function step({ yaw, roll, bodyYaw, dt = 1 / 60 }) {
    const angle = finite(yaw) + 0.75 * finite(roll) + 0.35 * finite(bodyYaw);
    if (previous === undefined || dt > 1) {
      // Prime at the initial pose; don't replay motion across a long pause.
      previous = angle;
      speed = 0;
      for (const s of springs) s.x = s.v = 0;
    } else if (Number.isFinite(dt) && dt > 0) {
      const rate = 180 * clamp((previous - angle) / dt / 180);
      previous = angle;
      // Substep both filter and semi-implicit spring for consistent frame timing.
      const n = Math.ceil(dt * 240);
      const h = dt / n;
      const alpha = -Math.expm1(-h / 0.055);
      for (let i = 0; i < n; i++) {
        speed += alpha * (rate - speed);
        const drive = Math.tanh(speed / 24);
        for (const s of springs) {
          s.v += h * s.w * (s.w * (drive * s.scale - s.x) - 2 * s.z * s.v);
          s.x += h * s.v;
        }
      }
    }
    const out = {};
    for (const s of springs) out[s.name] = clamp(gain * s.x);
    return out;
  };
}
