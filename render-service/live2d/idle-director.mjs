// Fractions of the available half-range, not degrees: rigs differ in scale.
export const idleAxes = {
  AngleX: .058, AngleY: .032, AngleZ: .035,
  BodyAngleX: .067, BodyAngleY: .036, BodyAngleZ: .07,
};

function randomFor(seed) {
  let state = 2166136261;
  for (const c of String(seed)) state = Math.imul(state ^ c.codePointAt(0), 16777619);
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function createIdleDirector(seed) {
  // Independent head adjustments and slower weight shifts. Hold each target
  // exactly; schedule from segment boundaries so frame rate doesn't alter RNG.
  function track(speed, random) {
    const target = () => Array.from({ length: 3 }, () => random() * 2 - 1);
    let from = target(), to = target();
    let start = speed * random(), end = start + speed * (.9 + random());
    return time => {
      while (time >= end) {
        from = to;
        to = random() < .2 ? [0, 0, 0] : target();
        start = end + speed * (.55 + random() * 1.85);
        end = start + speed * (.9 + random());
      }
      const u = Math.max(0, (time - start) / (end - start));
      const mix = u * u * (3 - 2 * u);
      return from.map((v, i) => v + (to[i] - v) * mix);
    };
  }
  const head = track(.85, randomFor(seed)), body = track(1.55, randomFor(seed + ":body"));
  let time = 0;
  return dt => {
    if (Number.isFinite(dt) && dt > 0) time += dt;
    const values = [...head(time), ...body(time)];
    return Object.fromEntries(Object.entries(idleAxes).map(([id, scale], i) => [id, values[i] * scale]));
  };
}

export function applyIdle(p, axes, pose, motion, baseLoop, set) {
  if (!baseLoop || motion?.current !== baseLoop || motion.oneShot) return;
  for (const [axis, i] of axes) {
    if (Object.hasOwn(motion.held, p.ids[i])) continue;
    const neutral = p.defaultValues[i];
    const span = Math.min(p.maximumValues[i] - neutral, neutral - p.minimumValues[i]);
    if (span > 0) set(i, neutral + pose[axis] * span);
  }
}
