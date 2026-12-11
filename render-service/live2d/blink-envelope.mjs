// Asymmetric 3-phase Live2D blink envelope with deterministic per-actor desync,
// adapted from mixel-toolbox/packages/live2d-engine/src/blinkEnvelope.ts (MIT):
//   1. Fast snap close (0.00 -> 0.26, EaseInQuad)
//   2. Solid closed dwell (0.26 -> 0.45, exact 0.000 so 24-30fps renders always catch shut eyes)
//   3. Smooth reopen with subtle overshoot (0.45 -> 1.00, EaseOutCubic + settle)

function hashSeed(seed) {
  const s = String(seed ?? 0);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = hashSeed(seed) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Single-eyelid normalized openness multiplier at blink phase u in [0, 1]. */
export function evaluateBlinkCurve(u) {
  if (u <= 0 || u >= 1) return 1.0;
  if (u < 0.26) {
    const t = u / 0.26;
    return 1.0 - t * t;
  }
  if (u <= 0.45) return 0.0;
  const t = (u - 0.45) / 0.55;
  const inv = 1.0 - t;
  const base = 1.0 - inv * inv * inv;
  const overshoot = Math.sin(Math.min(1, t) * Math.PI) * t * 0.032;
  return Math.min(1.035, base + overshoot);
}

/** Create a deterministic blink state machine (eyes stay 1.0 during initial >=1.1s warmup). */
export function createBlinkDirector(seed = 0) {
  const rng = mulberry32(seed);
  return {
    rng,
    nowSec: 0,
    nextBlinkSec: 1.1 + rng() * 2.2,
    active: false,
    elapsedSec: 0,
    durationSec: 0.255,
    rightLagSec: 0,
    pendingDouble: false,
  };
}

/** Advance blink state by dtSec seconds and return { eyeL, eyeR, isBlinking }. */
export function stepBlinkDirector(state, dtSec) {
  const dt = Math.max(0, Number(dtSec) || 0);
  state.nowSec += dt;

  if (!state.active && state.nowSec >= state.nextBlinkSec) {
    state.active = true;
    state.elapsedSec = 0;
    state.durationSec = 0.235 + state.rng() * 0.045;
    state.rightLagSec = (state.rng() - 0.5) * 0.014;
    state.pendingDouble = state.rng() < 0.22;
  }

  if (!state.active) {
    return { eyeL: 1.0, eyeR: 1.0, isBlinking: false };
  }

  state.elapsedSec += dt;
  const totalSpan = state.durationSec + Math.abs(state.rightLagSec);

  if (state.elapsedSec >= totalSpan) {
    state.active = false;
    state.elapsedSec = 0;
    if (state.pendingDouble) {
      state.pendingDouble = false;
      state.nextBlinkSec = state.nowSec + 0.165;
    } else {
      state.nextBlinkSec = state.nowSec + 2.5 + state.rng() * 3.4;
    }
    return { eyeL: 1.0, eyeR: 1.0, isBlinking: false };
  }

  const leftStart = state.rightLagSec < 0 ? -state.rightLagSec : 0;
  const rightStart = state.rightLagSec > 0 ? state.rightLagSec : 0;
  const uL = (state.elapsedSec - leftStart) / state.durationSec;
  const uR = (state.elapsedSec - rightStart) / state.durationSec;

  return {
    eyeL: evaluateBlinkCurve(uL),
    eyeR: evaluateBlinkCurve(uR),
    isBlinking: true,
  };
}
