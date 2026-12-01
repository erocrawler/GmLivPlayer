// scene-look: "look at each other while talking" for arona-scene/1 — pure functions shared by the render service (node: validation, timeline -> target
// curves, per-frame plan) and the multi-actor page (browser: angles -> bone rotations). No DOM, no three.js, no fs: unit-tested in node
// (test/scene-look.test.mjs) and the page applies exactly what the tests checked.
//
// The split of work (why it is built this way):
//   * WHO looks at WHOM, and WHEN, is a function of the timeline only. buildLookSegments() turns it into one piecewise-constant target list per actor;
//     lookFrame(segs, t, ease) turns that into {to, from, k} for any t — a pure function of t, so frames still render in any order (the scene plan is
//     stateless; a damped spring would need the previous frame and would break that).
//   * HOW FAR to turn is geometry, so only the page can know it (positions come from the layout, the room and the walk cues): the page gets {to, from, k},
//     computes the yaw/pitch to the target's eyes in the actor's own frame, soft-limits it, blends from->to by k and spreads the angle over head/neck/spine.
// The result is an overlay on the bones the single-actor player already writes each frame; it never touches hips/legs, so walking cannot slide.

export const D2R = Math.PI / 180;

// every number the protocol accepts: [default, min, max]
export const LOOKAT_RANGES = {
  maxYawDeg: [35, 0, 90], maxPitchDeg: [10, 0, 45],
  headWeight: [0.55, 0, 1], neckWeight: [0.30, 0, 1], spineWeight: [0.15, 0, 1], eyeWeight: [1, 0, 1],
  trackMs: [250, 0, 1000], easeMs: [250, 50, 2000], delayMs: [120, 0, 2000], leadMs: [80, 0, 1000], holdMs: [350, 0, 3000], minHoldMs: [400, 0, 3000], listenHoldMs: [2000, 0, 10000],
};
export const LOOKAT_DEFAULTS = { mode: 'auto', ...Object.fromEntries(Object.entries(LOOKAT_RANGES).map(([k, [d]]) => [k, d])), returnToNeutral: true };
export const LOOKAT_KEYS = ['mode', ...Object.keys(LOOKAT_RANGES), 'returnToNeutral'];
export const LOOKAT_RESERVED = ['auto', 'off', 'camera'];   // words with a meaning in `mode` / `to`

const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
export const wrapDeg = (a) => ((a + 180) % 360 + 360) % 360 - 180;

// ---------------------------------------------------------------- who looks at whom

/** Where speaker `actor` looks during line `i`: the line's own `to` (an actor id or "camera") when given; else, with two actors, the other one; else the
 *  last DIFFERENT speaker before this line (the one being answered), else the next different speaker (the one who will answer), else the nearest actor on the
 *  stage by horizontal position. `actors`: [{id, cx}] in scene order; `lines`: [{speaker, to?}]. Returns an actor id or "camera". */
export function lineTarget(actors, lines, i) {
  const l = lines[i], S = l.speaker;
  if (l.to) return l.to;
  if (actors.length < 2) return null;
  if (actors.length === 2) return actors.find((a) => a.id !== S).id;
  for (let j = i - 1; j >= 0; j--) if (lines[j].speaker !== S) return lines[j].speaker;
  for (let j = i + 1; j < lines.length; j++) if (lines[j].speaker !== S) return lines[j].speaker;
  const me = actors.find((a) => a.id === S);
  return actors.filter((a) => a.id !== S).sort((a, b) => Math.abs(a.cx - me.cx) - Math.abs(b.cx - me.cx))[0].id;
}

const EPS = 1e-9;
/** a head swinging straight from one person to another covers up to twice the angle of a turn from rest, so it takes this much longer (peak speed stays
 *  <= 2 x maxYaw / ease: 280 deg/s at the defaults, as against 210 deg/s for rest -> target) */
export const SWING = 1.5;
export const easeBetween = (from, to, easeSec) => (from != null && to != null && from !== to ? easeSec * SWING : easeSec);
/** intervals {from, to, target, prio}: the target at t is that of the interval that started last among those covering t (a speaker's claim beats a listener's
 *  on a tie); nothing covering t = neutral (null). Returns [{t, target}] with t = -Infinity first, equal neighbours merged. */
function sweep(intervals) {
  const times = [...new Set(intervals.flatMap((v) => [v.from, v.to]).filter(Number.isFinite))].sort((a, b) => a - b);
  const at = (t) => { let best = null; for (const v of intervals) if (v.from <= t + EPS && t < v.to - EPS && (!best || v.from > best.from + EPS || (Math.abs(v.from - best.from) <= EPS && v.prio > best.prio))) best = v; return best ? best.target : null; };
  const segs = [{ t: -Infinity, target: at(-Infinity) }];
  for (const t of times) { const target = at(t); if (target !== segs[segs.length - 1].target) segs.push({ t, target }); }
  return segs;
}
/** A short dip to neutral between two gazes (X, rest for less than `gap`, Y) is not a return to rest, just a pause in the claims: the gaze stays on X until Y
 *  starts, so a quick exchange never sends the head to the middle and back. A rest between the same target on both sides is dropped as well. */
export function bridgeDips(segs, gap) {
  const out = [];
  segs.forEach((s, i) => {
    if (s.target == null && i > 0 && i + 1 < segs.length && segs[i + 1].target != null && segs[i + 1].t - s.t < gap - EPS) return;
    if (out.length && out[out.length - 1].target === s.target) return;
    out.push(s);
  });
  return out;
}
/** A change of target must have lasted `hold` seconds before the next one starts: a change that comes too soon waits (until the hold is up) and, if yet
 *  another change comes meanwhile, only the latest is made; a change back to what the actor already looks at is dropped. Stops quick back-and-forth. */
export function holdSegments(segs, hold) {
  const out = [segs[0]]; let cur = segs[0].target, since = segs[0].t, pending = null;
  const flush = (upTo) => { if (pending && pending.due <= upTo + EPS) { if (pending.target !== cur) { out.push({ t: pending.due, target: pending.target }); cur = pending.target; since = pending.due; } pending = null; } };
  for (const s of segs.slice(1)) {
    flush(s.t);
    if (s.target === cur) { pending = null; continue; }
    pending = { target: s.target, due: Math.max(s.t, since + hold) }; flush(s.t);
  }
  flush(Infinity);
  return out;
}

/** the resolved addressee of every line (what `to` means once the auto rule / a fixed `mode` has run), parallel to scene.timeline */
export function lineTargets(scene) {
  const actors = scene.actors.map((a) => ({ id: a.id, cx: a.place?.cx ?? 0.5 })), lines = scene.timeline;
  return lines.map((l, i) => { const P = scene.actors.find((a) => a.id === l.speaker)?.look; return l.to || (P && P.mode !== 'auto' ? P.mode : lineTarget(actors, lines, i)); });
}
/** Per-actor target curves for a validated scene: {[actorId]: [{t, target}]}, only for actors whose `look` is on. `scene.actors[i].look` is the resolved
 *  parameter set (see validateScene), `scene.timeline[i]` has speaker/start/end/to. Pure. */
export function buildLookSegments(scene) {
  const lines = scene.timeline, out = {}, targets = lineTargets(scene);
  for (const a of scene.actors) {
    const P = a.look; if (!P) continue;
    const iv = [], back = P.returnToNeutral;   // false: the gaze stays where it last turned
    const fixed = P.mode !== 'auto' ? P.mode : null;
    if (fixed) iv.push({ from: -Infinity, to: Infinity, target: fixed, prio: 0 });
    lines.forEach((l, i) => {
      if (l.speaker === a.id) {
        // the speaker turns toward whom it talks to a little before the first word and holds it a moment after the last
        iv.push({ from: l.start - P.leadMs / 1000, to: back ? l.end + P.holdMs / 1000 : Infinity, target: targets[i], prio: 2 });
      } else if (!fixed) {
        // a listener turns to the speaker after a short reaction time and keeps looking through the pause that follows
        iv.push({ from: l.start + P.delayMs / 1000, to: back ? l.end + P.listenHoldMs / 1000 : Infinity, target: l.speaker, prio: 1 });
      }
    });
    iv.sort((x, y) => x.from - y.from);
    const hold = Math.max(P.minHoldMs, P.easeMs * SWING) / 1000;   // a hold shorter than the (swing) ease would cut a turn in half
    out[a.id] = holdSegments(bridgeDips(sweep(iv.filter((v) => v.from < v.to)), hold + P.easeMs / 1000), hold);
  }
  return out;
}

/** {to, from, k} at time t, or null when the actor is simply at rest. `to`/`from`: an actor id, "camera" or null (= facing its own forward). The turn from
 *  `from` to `to` is a smoothstep over `easeSec` from the moment the target changed; segments are at least one (swing) ease long, so `from` is always settled; a straight swing between two people takes SWING x the ease. */
export function lookFrame(segs, t, easeSec) {
  let i = 0; while (i + 1 < segs.length && segs[i + 1].t <= t + EPS) i++;
  const s = segs[i], k = i === 0 ? 1 : smooth((t - s.t) / easeBetween(segs[i - 1].target, s.target, easeSec));
  if (k >= 1) return s.target == null ? null : { to: s.target, from: null, k: 1 };
  return { to: s.target, from: segs[i - 1].target, k: +k.toFixed(5) };
}

// ---------------------------------------------------------------- how far to turn (geometry; plain numbers, degrees)

/** direction d = [x, y, z] in the actor's own frame (+z forward, +y up, +x the way a positive yaw turns) -> yaw/pitch in degrees (pitch up = positive) */
export function dirAngles(d) {
  const h = Math.hypot(d[0], d[2]);
  return { yaw: Math.atan2(d[0], d[2]) / D2R, pitch: Math.atan2(d[1], Math.max(h, 1e-9)) / D2R };
}
/** a limit with no corner: the identity up to 70% of `m`, then a tanh that approaches `m` and never passes it (C1 at the join) */
export function softClamp(x, m) {
  if (!(m > 0)) return 0;
  const a = Math.abs(x), k = 0.7 * m;
  if (a <= k) return x;
  const r = m - k;
  return Math.sign(x) * (k + r * Math.tanh((a - k) / r));
}
/** the turn of the whole head-and-spine chain: each end (`from`, `to`: {yaw, pitch} raw angles to the target, or null = neutral) is limited first and the two
 *  are blended by k — so the ease takes exactly its time, whatever the raw angle. `eye`: what the limit left over (raw - turn), for the eyes. */
export function lookAngles(from, to, k, { maxYawDeg, maxPitchDeg }) {
  const lim = (r) => (r ? { yaw: softClamp(wrapDeg(r.yaw), maxYawDeg), pitch: softClamp(r.pitch, maxPitchDeg) } : { yaw: 0, pitch: 0 });
  const raw = (r) => (r ? { yaw: wrapDeg(r.yaw), pitch: r.pitch } : { yaw: 0, pitch: 0 });
  const a = lim(from), b = lim(to), ra = raw(from), rb = raw(to), mix = (x, y) => x + (y - x) * k;
  const yaw = mix(a.yaw, b.yaw), pitch = mix(a.pitch, b.pitch);
  return { yaw, pitch, eyeYaw: mix(ra.yaw, rb.yaw) - yaw, eyePitch: mix(ra.pitch, rb.pitch) - pitch };
}
/** how the turn is shared by the bones: weights are shares (normalised), a bone the model lacks gives its share to the head; the spine share is split
 *  60/40 between spine and chest when there is a chest. Returns {head, neck, spine, chest} summing to 1. */
export function boneShares(P, has = { neck: true, chest: true }) {
  const sum = P.headWeight + P.neckWeight + P.spineWeight;
  if (!(sum > 0)) return { head: 0, neck: 0, spine: 0, chest: 0 };
  let head = P.headWeight / sum, neck = P.neckWeight / sum, sp = P.spineWeight / sum;
  if (!has.neck) { head += neck; neck = 0; }
  const chest = has.chest ? sp * 0.4 : 0;
  return { head, neck, spine: sp - chest, chest };
}
/** turn an eye residual into lookAt degrees: scaled by eyeWeight and kept in the +-`max` range the single-actor page already allows */
export const eyeTurn = (v, w, max = 25) => Math.max(-max, Math.min(max, v * w));
