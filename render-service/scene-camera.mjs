// scene-camera: the arona-scene/1 camera over time — pure functions shared by the service (validation, /scenes/validate summary,
// speaker shots) and the render page (render-scene.html). No DOM, no three.js, no fs.
//
// A camera is { base, keys }:  base = the state before the first key; keys = [{t, dur, ease, ...state}] sorted by t, unique t.
// A state is { x, y, zoom, pitch, yaw, lens, focus, follow }:
//   x y zoom pitch yaw lens   the room view numbers of /jobs (src/room.ts RoomView): lens shift, dolly, orbit, longer lens
//   focus   actor id | null   "frame this actor like the room's views frame the stand point": the camera is moved sideways by the actor's
//                             displacement from the stand point (slot + walk), so a named view (half, bust ...) is the same shot of THAT actor
//   follow  {actor, amount} | null   /jobs `follow`: the camera goes along by `amount` (0..1) of the actor's own walk (its `move`), y never
// cameraAt(cam, t) is a PURE function of t (no state from the previous frame): frames can be rendered in any order. A key with dur 0 is a cut
// (what /jobs viewTimeline does); a key with dur > 0 eases from the previous state to its own over [t, t+dur] (the next key must not start before
// that: the previous state would otherwise be "wherever the transition had got to", which only a stateful camera can know).
// The numbers are interpolated linearly as given, never by the shortest way round: yaw 170 -> -170 swings through 0 (the range is [-180, 180]); cut instead.
export const CAMERA_VIEW_KEYS = ['x', 'y', 'zoom', 'pitch', 'yaw', 'lens'];
export const CAMERA_VIEW_RANGES = { x: [-2, 2], y: [-2, 2], zoom: [0.2, 5], pitch: [-60, 60], yaw: [-180, 180], lens: [1, 4] };   // = bg3d-config VIEW_RANGES without gaze (no actor tracks the lens here: use lookAt)
export const CAMERA_DEFAULTS = { x: 0, y: 0, zoom: 1, pitch: 0, yaw: 0, lens: 1 };
export const FOCUS_HEIGHT_RANGE = [-2, 2];
const clamp = (x, [lo, hi]) => Math.max(lo, Math.min(hi, x));
const neutral = (x, at) => (Math.abs(x - at) < 1e-6 ? at : x);   // metres the camera may be lowered/raised to frame a shorter/taller figure

/** Vertical focus framing. Every actor reports its standing head height in metres above its own feet
 *  (render-scene.html measures it from the head bone after placement). The tallest actor present is the
 *  reference the room's close-ups were authored against, so a shorter figure gets the camera lowered by
 *  exactly the difference and keeps the face where the authored shot puts it. A solo actor is its own
 *  reference (offset 0): a scene with one figure renders as before.
 *  mode: 'auto' (default) | 'off' (legacy fixed height) | number (metres, overrides auto). */
export function focusOffsets(heads = {}, mode = 'auto') {
  const ids = Object.keys(heads);
  const out = {};
  if (mode === 'off') { for (const id of ids) out[id] = 0; return out; }
  if (typeof mode === 'number' && Number.isFinite(mode)) { const v = clamp(mode, FOCUS_HEIGHT_RANGE); for (const id of ids) out[id] = v; return out; }
  const ref = Math.max(0, ...ids.map((id) => Number(heads[id]) || 0));
  for (const id of ids) out[id] = neutral(clamp((Number(heads[id]) || 0) - ref, FOCUS_HEIGHT_RANGE), 0);
  return out;
}

/** Blend the same weights as ground tracking, with the un-focused share of a transition neutral. */
export function focusFramingAt(ops, offsets) {
  let offsetM = 0;
  for (const { kind, actor, k } of ops) {
    if (kind !== 'focus') continue;
    const v = offsets?.[actor];
    if (v) offsetM += k * v;
  }
  return { offsetM };
}

export const focusActors = (cam) => [...new Set([cam.base, ...cam.keys].map(s => s.focus).filter(Boolean))];
export const CAMERA_EASES = ['linear', 'in', 'out', 'inout'];
export const CAMERA_LIMITS = { maxKeys: 100, maxDur: 10, followRange: [0, 1] };
export const SPEAKER_DEFAULTS = { dur: 0.5, ease: 'inout', lead: 0.15, minShot: 0.8, outro: 'hold' };
export const SPEAKER_RANGES = { dur: [0, 3], lead: [0, 2], minShot: [0, 10] };
export const SPEAKER_KEYS = ['shot', 'lens', 'dur', 'ease', 'lead', 'minShot', 'outro'];

const EASE = { linear: (k) => k, in: (k) => k * k, out: (k) => k * (2 - k), inout: (k) => k * k * (3 - 2 * k) };
/** eased progress of a transition: k in [0,1] -> [0,1]; exactly 0 and 1 at the ends (smoothstep is the default: zero speed at both ends) */
export const easeAt = (name, k) => (k <= 0 ? 0 : k >= 1 ? 1 : EASE[name || 'inout'](k));
const mix = (a, b, e) => (e <= 0 ? a : e >= 1 ? b : a + (b - a) * e);
const TOL = 1e-9;

/** a state with every field present */
export const makeState = (o = {}) => ({ ...CAMERA_DEFAULTS, ...Object.fromEntries(CAMERA_VIEW_KEYS.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])), focus: o.focus ?? null, follow: o.follow ?? null });

// what the camera has to add on top of the room view: [{kind:'focus'|'follow', actor, k}] — k = share of that actor's displacement
const opsOf = (s, w, out) => {
  const add = (kind, actor, k) => { if (!(k > 0)) return; const o = out.find((x) => x.kind === kind && x.actor === actor); if (o) o.k += k; else out.push({ kind, actor, k }); };
  if (s.focus) add('focus', s.focus, w);
  if (s.follow && s.follow.amount > 0) add('follow', s.follow.actor, w * s.follow.amount);
};

/** the camera at scene time t: {x, y, zoom, pitch, yaw, lens, ops}. ops = [{kind, actor, k}] (weights already include the transition and `amount`) */
export function cameraAt(cam, t) {
  const keys = cam.keys || [];
  let i = -1;
  for (let j = 0; j < keys.length; j++) { if (keys[j].t <= t + TOL) i = j; else break; }
  const b = i < 0 ? cam.base : keys[i], a = i <= 0 ? cam.base : keys[i - 1];
  const e = i < 0 || !(b.dur > 0) ? 1 : easeAt(b.ease, (t - b.t) / b.dur);
  const out = {};
  for (const k of CAMERA_VIEW_KEYS) out[k] = e >= 1 ? b[k] : mix(a[k], b[k], e);
  const ops = [];
  if (e < 1) opsOf(a, 1 - e, ops);
  if (e > 0) opsOf(b, e, ops);
  out.ops = ops;
  return out;
}

/** true when the camera is anything but one fixed view: the page then re-places it every frame (otherwise it keeps the picture it was mounted with) */
export const isDynamic = (cam) => !!cam && ((cam.keys && cam.keys.length > 0) || !!cam.base.focus || (!!cam.base.follow && cam.base.follow.amount > 0));

/** actor ids a camera needs the page to know the displacement of */
export function cameraActors(cam) {
  const ids = new Set();
  for (const s of [cam.base, ...(cam.keys || [])]) { if (s.focus) ids.add(s.focus); if (s.follow) ids.add(s.follow.actor); }
  return [...ids];
}

/** auto close-ups: the keys of camera.mode "speaker". lines: [{speaker, start, end}] in time order; base: the camera's base state; opts: SPEAKER_DEFAULTS +
 *  {shot: state-numbers of the close-up, lens?}. A change of speaker cuts/eases to `focus: speaker` at line.start - lead, unless that shot would last < minShot
 *  (a one-word interjection does not cut the picture; the camera stays on the previous speaker); `dur` shrinks to fit before the next key; `outro: "wide"` goes back to `base` shortly after the last line. */
export function speakerKeys(lines, base, opts) {
  const o = { ...SPEAKER_DEFAULTS, ...opts }, raw = [];
  for (const l of lines) if (!raw.length || raw[raw.length - 1].speaker !== l.speaker) raw.push({ speaker: l.speaker, t: +(l.start - o.lead).toFixed(6) });
  // a shot that would last < minShot (a one-word interjection) is not cut to: the picture stays on whoever it was on; the last shot always stays
  const kept = raw.filter((r, i) => i === raw.length - 1 || raw[i + 1].t - r.t >= o.minShot - TOL).filter((r, i, a) => i === 0 || a[i - 1].speaker !== r.speaker);
  const keys = kept.map((r) => ({ ...makeState({ ...o.shot, ...(o.lens !== undefined ? { lens: o.lens } : {}) }), t: r.t, dur: o.dur, ease: o.ease, focus: r.speaker, follow: base.follow, auto: true }));
  if (o.outro === 'wide' && keys.length && lines.length) {
    const t = +(Math.max(...lines.map((l) => l.end)) + 0.5).toFixed(6);
    if (t - keys[keys.length - 1].t >= o.minShot - TOL) keys.push({ ...base, t, dur: o.dur, ease: o.ease, auto: true });
  }
  keys.forEach((k, i) => { const next = keys[i + 1]; if (next) k.dur = Math.max(0, Math.min(k.dur, +(next.t - k.t).toFixed(6))); });
  return keys;
}

/** what /scenes/validate shows: the base shot and each key, plus the number of picture changes */
export function cameraSummary(cam, mode = 'fixed') {
  const r = (n) => +n.toFixed(4), view = (s) => Object.fromEntries(CAMERA_VIEW_KEYS.map((k) => [k, r(s[k])]));
  const keys = (cam.keys || []).map((k) => ({ t: r(k.t), ...(k.dur > 0 ? { dur: r(k.dur), ease: k.ease || 'inout' } : { cut: true }), view: view(k), ...(k.focus && { focus: k.focus }), ...(k.follow && { follow: k.follow }), ...(k.auto && { auto: true }) }));
  return { mode, dynamic: isDynamic(cam), ...(cam.focusHeight !== undefined && { focusHeight: cam.focusHeight }), base: { ...view(cam.base), ...(cam.base.focus && { focus: cam.base.focus }), ...(cam.base.follow && { follow: cam.base.follow }) },
    keys, switches: keys.length, cuts: keys.filter((k) => k.cut).length, transitions: keys.filter((k) => !k.cut).length };
}
