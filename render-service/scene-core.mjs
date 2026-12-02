// scene-core: pure helpers shared by the render service (node) and the multi-actor page (render-scene.html, browser).
// No DOM, no three.js, no fs: everything here is a function of its arguments, so it is unit-tested in node
// (test/scene-core.test.mjs) and the page applies exactly what the tests checked.
//
// Coordinates are fractions of the canvas: cx = horizontal centre (0..1 of the width), footY = where the feet are
// (0..1 of the height, from the top), h = the figure's full height (0..1 of the canvas height), z = draw order layer
// (bigger = nearer the camera), face = where the figure looks.

export const SCENE_SCHEMA = 'arona-scene/1';
export const FACES = ['left', 'right', 'camera'];
export const FACE_YAW_DEG = { left: -22, right: 22, camera: 0 };   // rotation.y, degrees: + turns the figure toward screen-right

// slot tables: [cx, footY, h, z, face, plate]; slots are numbered 1.. from the left (then top to bottom)
const S = (cx, footY, h, z, face, plate = 'below') => ({ cx, footY, h, z, face, plate });
export const LAYOUTS = {
  solo: {
    doc: 'one figure in the middle',
    landscape: [S(0.50, 0.915, 0.82, 1, 'camera')],
    portrait: [S(0.50, 0.93, 0.60, 1, 'camera')],
  },
  'duo-lr': {
    doc: 'two figures face to face, left and right',
    landscape: [S(0.30, 0.915, 0.80, 1, 'right'), S(0.70, 0.915, 0.80, 1, 'left')],
    portrait: [S(0.28, 0.93, 0.48, 1, 'right'), S(0.72, 0.93, 0.48, 1, 'left')],
  },
  trio: {
    doc: 'three figures: the middle one a step nearer (landscape: in a row; portrait: a pyramid, the back figure in the middle)',
    landscape: [S(0.20, 0.915, 0.68, 1, 'right'), S(0.50, 0.925, 0.76, 2, 'camera'), S(0.80, 0.915, 0.68, 1, 'left')],
    portrait: [S(0.27, 0.93, 0.46, 2, 'right'), S(0.50, 0.66, 0.36, 1, 'camera', 'above'), S(0.73, 0.93, 0.46, 2, 'left')],
  },
  quad: {
    doc: 'four figures (landscape: a row; portrait: 2 x 2, the upper pair behind)',
    landscape: [S(0.14, 0.915, 0.60, 1, 'right'), S(0.38, 0.915, 0.60, 1, 'right'), S(0.62, 0.915, 0.60, 1, 'left'), S(0.86, 0.915, 0.60, 1, 'left')],
    portrait: [S(0.28, 0.60, 0.30, 1, 'right', 'above'), S(0.72, 0.60, 0.30, 1, 'left', 'above'), S(0.28, 0.93, 0.40, 2, 'right'), S(0.72, 0.93, 0.40, 2, 'left')],
  },
  custom: { doc: 'no slots: every actor gives its own pos {cx, footY, h, z?}', landscape: [], portrait: [] },
};
export const layoutNames = () => Object.keys(LAYOUTS);
export const orientationOf = (w, h) => (w >= h ? 'landscape' : 'portrait');

/** Where each actor stands. actors: [{id, slot?, pos?, face?, scale?}]. Returns {[id]: {cx, footY, h, z, face, plate, slot}} or throws
 *  {code, message, path}. overrides: {[id]: partial pos}. Unslotted actors take the free slots in the order given. */
export function resolveLayout(template, orientation, actors, overrides = {}) {
  const T = LAYOUTS[template];
  if (!T) throw sceneErr('E_SCENE_LAYOUT_UNKNOWN', `unknown layout template "${template}" (have: ${layoutNames().join(', ')})`, 'layout.template');
  const slots = T[orientation] || [];
  const used = new Map();
  actors.forEach((a, i) => {
    if (a.slot === undefined || a.slot === null) return;
    if (!Number.isInteger(a.slot) || a.slot < 1 || a.slot > slots.length)
      throw sceneErr('E_SCENE_LAYOUT_SLOTS', `actors[${i}].slot must be 1..${slots.length} for layout ${template}`, `actors[${i}].slot`);
    if (used.has(a.slot)) throw sceneErr('E_SCENE_LAYOUT_SLOTS', `slot ${a.slot} is taken by both "${used.get(a.slot)}" and "${a.id}"`, `actors[${i}].slot`);
    used.set(a.slot, a.id);
  });
  const free = slots.map((_, k) => k + 1).filter((k) => !used.has(k));
  const out = {};
  actors.forEach((a, i) => {
    let base;
    if (a.pos) base = { cx: 0.5, footY: 0.92, h: 0.8, z: 1, face: 'camera', plate: 'below', ...a.pos };
    else if (template === 'custom') throw sceneErr('E_SCENE_LAYOUT_SLOTS', `layout "custom" needs pos {cx, footY, h} on actors[${i}]`, `actors[${i}].pos`);
    else {
      let s = a.slot;
      if (s === undefined || s === null) { s = free.shift(); if (s === undefined) throw sceneErr('E_SCENE_LAYOUT_SLOTS', `layout ${template} has ${slots.length} slots for ${actors.length} actors`, 'actors'); }
      base = { ...slots[s - 1], slot: s };
    }
    const o = overrides[a.id] || {};
    const r = { ...base, ...o };
    if (a.face) r.face = a.face;                       // an actor's own `face` beats the template, an explicit override beats both
    if (o.face) r.face = o.face;
    if (a.scale !== undefined && o.scale === undefined) r.scale = a.scale;
    r.scale = r.scale === undefined ? 1 : r.scale;
    out[a.id] = r;
  });
  return out;
}

/** Everything that must stay in frame: the figure's box (width ~ 0.36 of its height, centred on cx) inside the canvas by at least
 *  `tol` (a share of the box allowed outside), and no two boxes overlapping by more than `maxOverlap` of the narrower one. */
export function layoutProblems(place, aspect, { tol = 0.15, maxOverlap = 0.4, widthRatio = 0.36 } = {}) {
  const probs = [], boxes = [];
  for (const [id, p] of Object.entries(place)) {
    const hh = p.h * p.scale, wFrac = (hh * widthRatio) / aspect;           // box width as a share of the canvas width
    const x0 = p.cx - wFrac / 2, x1 = p.cx + wFrac / 2, y0 = p.footY - hh, y1 = p.footY;
    const outside = (Math.max(0, -x0) + Math.max(0, x1 - 1)) / wFrac, outsideY = (Math.max(0, -y0) + Math.max(0, y1 - 1)) / hh;
    if (outside > tol || outsideY > tol) probs.push({ id, why: `figure leaves the canvas (${(Math.max(outside, outsideY) * 100).toFixed(0)}% outside, max ${(tol * 100).toFixed(0)}%)` });
    boxes.push({ id, x0, x1, y0, y1, z: p.z });
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.z !== b.z) continue;                      // different layers overlap on purpose (one in front of the other)
    const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (ox > 0 && oy > 0) { const narrow = Math.min(a.x1 - a.x0, b.x1 - b.x0); if (ox / narrow > maxOverlap) probs.push({ id: `${a.id},${b.id}`, why: `figures overlap by ${(ox / narrow * 100).toFixed(0)}% of the narrower one (max ${(maxOverlap * 100).toFixed(0)}%)` }); }
  }
  return probs;
}

export const CAMERA = { fovDeg: 20, viewHeightM: 2.0 };   // fixed camera: it sees a 2 m tall slice of the plane the figures stand on

/** World placement of an actor's group (the page puts the VRM's own scene inside it).
 *  p: {cx, footY, h, z, scale}; view: {aspect}; gauge: {height, feetY} the model's own units (feetY = lowest point in model space at scale 1)
 *  extra: {scale (highlight), lift (m), dz (m)}. The camera looks down -z from (0, camY, D); a figure nearer the camera by dz is drawn
 *  bigger and shifted by perspective — both are compensated, so `scale` is the only thing that changes its size on screen. */
export function placeActor(p, view, gauge, extra = {}) {
  const Vh = CAMERA.viewHeightM, D = Vh / 2 / Math.tan((CAMERA.fovDeg * Math.PI) / 360), Vw = Vh * view.aspect;
  const dz = (extra.dz || 0) + (p.z - 1) * 0.12;                     // each draw layer a step (0.12 m) nearer
  const k = (D - dz) / D;                                             // a plane nearer the camera shows k times smaller world units per pixel
  const s = ((p.h * p.scale * (extra.scale ?? 1) * Vh) / gauge.height) * k;
  const xWorld = (p.cx - 0.5) * Vw * k, feetWorld = (1 - p.footY - 0.5) * Vh * k + Vh / 2 + (extra.lift || 0) * Vh;
  // camera looks at y = Vh/2, so the screen centre is y = Vh/2; feet at footY from the top
  return { x: xWorld, y: feetWorld - gauge.feetY * s, z: dz, s, camY: Vh / 2, camZ: D, aspect: view.aspect };
}

// ---- highlight ----
export const HIGHLIGHT_DEFAULTS = { enabled: false, dim: 0.78, scaleSpeaker: 1.03, scaleOthers: 0.98, back: 0.15, lift: 0.0, ease: 0.25, hold: 0.35, lead: 0.0 };
const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
/** How "on" an actor is at time t (0..1): each of its lines is a trapezoid — it rises over `ease` seconds from `lead` before the line,
 *  holds through the line and `hold` seconds after it, and falls over `ease`. A function of t alone, so frames render in any order. */
export function activation(lines, t, hl = HIGHLIGHT_DEFAULTS) {
  const ease = Math.max(1e-6, hl.ease ?? 0.25), hold = hl.hold ?? 0, lead = hl.lead ?? 0;
  let a = 0;
  for (const l of lines) {
    const up = smooth((t - (l.start - lead)) / ease), down = 1 - smooth((t - (l.end + hold)) / ease);
    a = Math.max(a, Math.min(up, down));
  }
  return a;
}
/** a (0..1, how much the actor is the speaker) → what the page does to it. enabled:false → all neutral. */
export function highlightAt(hl, a) {
  if (!hl || hl.enabled === false) return { bright: 1, scale: 1, dz: 0, lift: 0 };
  const mix = (o, s) => o + (s - o) * a;
  return { bright: mix(hl.dim, 1), scale: mix(hl.scaleOthers, hl.scaleSpeaker), dz: mix(-hl.back, 0), lift: mix(0, hl.lift) };
}

// ---- time <-> frames ----
export const frameTime = (i, fps, pre) => i / fps - pre;                 // scene time (s from the first audio sample) of frame i
export const timeFrame = (t, fps, pre) => Math.round((t + pre) * fps);     // nearest frame to scene time t
export const quantize = (t, fps) => Math.round(t * fps) / fps;
export const frameCount = (pre, dur, post, fps) => Math.ceil((pre + dur + post) * fps);

// ---- name plates ----
export const NAMEPLATE_DEFAULTS = { enabled: false, pos: 'auto', fontSize: 0.034, color: '#e8ecf4', activeColor: '#ffffff', bg: '#2b3040', activeBg: '#4a78d8', opacity: 0.72, activeOpacity: 0.95 };
/** where a plate's anchor goes (canvas fractions): below the feet or above the head */
export function plateAnchor(p, pos, plateH = 0.07) {   // plateH: the plate's height as a share of the canvas height
  const where = pos === 'auto' ? (p.plate || 'below') : pos, hh = p.h * p.scale;
  return where === 'above' ? { x: p.cx, y: Math.max(plateH + 0.01, p.footY - hh - 0.01), where, anchor: 'bottom' }
    : { x: p.cx, y: Math.min(p.footY + 0.008, 0.99 - plateH), where, anchor: 'top' };   // under the feet, pushed up just far enough to stay on the canvas
}
export const lerp = (a, b, k) => a + (b - a) * k;
export function lerpHex(c0, c1, k) {
  const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const a = p(c0), b = p(c1);
  return '#' + a.map((v, i) => Math.round(lerp(v, b[i], k)).toString(16).padStart(2, '0')).join('');
}

export function sceneErr(code, message, path) { const e = new Error(message); e.code = code; e.path = path; return e; }
