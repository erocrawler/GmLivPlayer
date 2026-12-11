import { highlightAt, NAMEPLATE_DEFAULTS, lerp, lerpHex } from './scene-core.mjs';

const params = new URLSearchParams(location.search);
const canvas = document.querySelector('#stage');
const ctx = canvas.getContext('2d', { alpha: false });
const W = canvas.width = Number(params.get('w') || 1280);
const H = canvas.height = Number(params.get('h') || 720);
const bgColor = params.get('bgc') || '#20222b';
const imageSmoothingQuality = 'high';
const safeModel = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const blend = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
const ease = (s) => s * s * (3 - 2 * s);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const layers = new Map();
let spec, background = null, shots = [], initialized = false;
window.err = null;

function loadBg() {
  const url = params.get('bg');
  if (!url) return Promise.resolve(null);
  if (!/^\/assets\/bg\//.test(url)) throw new Error('invalid scene background path');
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not load scene background'));
    img.src = url;
  });
}

async function loadLayer(actor) {
  if (!safeModel.test(actor.live2d)) throw new Error(`invalid Live2D model for actor ${actor.id}`);
  if (actor.idle === false) throw new Error('idle:false is not supported by the Live2D scene player');
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
  // A portrait buffer close to output height times the largest zoom, bounded
  // to 1080x1920 per actor. We composite these raw buffers, never encoded clips.
  const maxZoom = Math.max(1, ...(spec.camera2d?.keys || []).map((k) => k.zoom ?? (k.focus != null ? 2.5 : 1)));
  const h = actor.place.h * (actor.place.scale ?? 1) * H;
  const res = clamp(Math.ceil(h * Math.min(maxZoom, 2.6) * 0.72 / 32) * 32, 512, 1080);
  frame.src = './render-live2d-layer.html?' + new URLSearchParams({ model: actor.live2d, res, seed: `${layers.size}:${actor.id}` });
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  const layer = { actor, frame, glWindow: null, source: null, bounds: null, warnings: [] };
  layers.set(actor.id, layer); document.body.append(frame);
  await loaded;
  const w = layer.glWindow = frame.contentWindow;
  const timeout = performance.now() + 120000;
  while (!w.ready && !w.err) {
    if (performance.now() > timeout) throw new Error(`timed out loading actor ${actor.id}`);
    await delay(20);
  }
  if (w.err) throw new Error(`${actor.id}: ${w.err}`);
  if (!w.stepLayer || !w.startMotion || !w.setExprs) throw new Error(`Live2D layer ABI unavailable for ${actor.id}`);
  layer.source = w.document.getElementById('stage');
  if (!layer.source) throw new Error(`missing actor canvas for ${actor.id}`);
  layer.warnings = [w.__motionError, w.__exprError, w.__physicsError].filter(Boolean);
  for (let i = 0; i < 6; i++) w.stepLayer({ mouth: 0, dt: 1 / 24 });
  layer.bounds = measureBounds(layer.source, actor.id);
  return layer;
}

// Measure the initial opaque silhouette once, rather than hard-coding the
// model's scale/origin or having the camera track each blink and hand gesture.
// Trim a tail row or two of anti-aliased stray pixels by counting covered pixels.
function measureBounds(source, id) {
  const small = document.createElement('canvas');
  small.width = 144; small.height = Math.round(small.width * source.height / source.width);
  const c = small.getContext('2d', { willReadFrequently: true });
  c.drawImage(source, 0, 0, small.width, small.height);
  const { data } = c.getImageData(0, 0, small.width, small.height);
  const corners = [0, small.width - 1, (small.height - 1) * small.width, small.width * small.height - 1];
  if (corners.every((i) => data[i * 4 + 3] >= 248))
    throw new Error(`opaque Live2D layer ${id}: transparent clear adapter was not applied`);
  let x0 = small.width, y0 = small.height, x1 = -1, y1 = -1, total = 0;
  for (let y = 0; y < small.height; y++) {
    let count = 0, lo = small.width, hi = -1;
    for (let x = 0; x < small.width; x++) if (data[(y * small.width + x) * 4 + 3] > 48) {
      lo = Math.min(lo, x); hi = Math.max(hi, x); count++;
    }
    if (count < 2) continue;
    total += count; y0 = Math.min(y0, y); y1 = Math.max(y1, y); x0 = Math.min(x0, lo); x1 = Math.max(x1, hi);
  }
  if (total < 50 || y1 <= y0) throw new Error(`blank Live2D layer for ${id}`);
  const sx = source.width / small.width, sy = source.height / small.height;
  return { cx: (x0 + x1 + 1) * sx / 2, foot: (y1 + 1) * sy, height: (y1 - y0 + 1) * sy };
}

function makeShots(keys) {
  const compile = [];
  for (const k of keys) {
    const actor = layers.get(k.focus)?.actor;
    if (k.focus != null && !actor) throw new Error(`unknown Live2D camera focus: ${k.focus}`);
    const zoom = k.zoom ?? (actor ? 2.5 : 1);
    let target = [0.5, 0.5, zoom];
    if (actor) {
      const { cx, footY, h, scale = 1 } = actor.place;
      const normalH = h * scale;
      const highestTop = Math.min(...[0, 1].map((hl) => {
        const style = highlightAt(spec.highlight, hl);
        return footY - style.lift * 0.5 - normalH * style.scale;
      }));
      // Preserve headroom for the neutral silhouette (including tall hats /
      // halos) even when highlight grows or lifts the actor. Keep the default
      // upper-body crop if it already leaves enough room.
      const cy = Math.min(footY - 0.77 * normalH, highestTop + (0.5 - 0.045) / zoom);
      target = [cx, cy, zoom];
    }
    compile.push({ ...k, focus: k.focus ?? null, from: poseAt(k.t, compile).pose, target });
  }
  return compile;
}

function poseAt(t, keys = shots) {
  for (let i = keys.length - 1; i >= 0; i--) {
    const k = keys[i];
    if (t < k.t - 1e-9) continue;
    const progress = k.dur ? ease(clamp((t - k.t) / k.dur, 0, 1)) : 1;
    return { pose: blend(k.from, k.target, progress), focus: k.focus };
  }
  return { pose: [0.5, 0.5, 1], focus: null };
}

function yawTo(actor, id) {
  if (!id || id === 'camera') return 0;
  const other = layers.get(id)?.actor;
  return other ? Math.sign(other.place.cx - actor.place.cx) : 0;
}
function gaze(actor, lk) {
  const look = actor.look;
  const base = actor.place.face === 'right' ? 1 : actor.place.face === 'left' ? -1 : 0;
  const direction = look && lk ? lerp(yawTo(actor, lk.from), yawTo(actor, lk.to), lk.k) : base;
  if (Math.abs(direction) < 1e-8) return null;
  return { yaw: direction * Math.min(18, (look?.maxYawDeg ?? 30) * (look?.headWeight ?? .55)),
    eye: direction * Math.min(.48, .36 * (look?.eyeWeight ?? 1)) };
}

function drawPlate(layer, px, py, visibleH, camZoom, hl) {
  if (!spec.nameplate?.enabled) return;
  const P = spec.nameplate;
  const position = P.pos === 'auto' ? layer.actor.place.plate : P.pos;
  const fontSize = Math.round(clamp(P.fontSize * H, 11, 60));
  const h = fontSize * 1.45;
  ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  const name = layer.actor.name || layer.actor.id;
  const width = ctx.measureText(name).width + fontSize * 1.3;
  const y = position === 'above' ? py - visibleH * camZoom - h - 3 : py + 3;
  // Omit plates which don't fit: tight shots shouldn't show clipped text or cover the halo.
  if (px - width / 2 < 0 || px + width / 2 > W || y < 0 || y + h > H) return;
  ctx.globalAlpha = lerp(P.opacity, P.activeOpacity, hl);
  ctx.fillStyle = lerpHex(P.bg, P.activeBg, hl);
  ctx.beginPath(); ctx.roundRect(px - width / 2, y, width, h, h * 0.25); ctx.fill();
  ctx.globalAlpha = 1; ctx.fillStyle = lerpHex(P.color, P.activeColor, hl);
  ctx.fillText(name, px, y + h / 2);
}

window.initScene = async (init) => {
  if (layers.size) throw new Error('dispose the existing Live2D scene before loading another');
  if (!ctx || !Number.isInteger(W) || !Number.isInteger(H) || W < 64 || H < 64 || W * H > 2.2e6)
    throw new Error('invalid Live2D scene canvas');
  spec = { ...init, nameplate: { ...NAMEPLATE_DEFAULTS, ...init.nameplate } };
  if (!Array.isArray(spec.actors) || spec.actors.length < 1 || spec.actors.length > 4)
    throw new Error('one to four Live2D actors required');
  try {
    background = await loadBg();
    for (const actor of spec.actors) await loadLayer(actor);
    shots = makeShots(spec.camera2d?.keys || []);
    initialized = true;
    return { actors: [...layers.values()].map(({ actor, source, bounds, warnings, glWindow }) => ({
      id: actor.id, live2d: actor.live2d, width: source.width, height: source.height,
      bounds, warnings, expressions: glWindow.exprIds(), motions: glWindow.motionIds(),
    })), renderer: window.renderer() };
  } catch (error) {
    window.disposeScene();
    throw error;
  }
};

window.stepScene = (frame) => {
  if (!initialized) throw new Error('Live2D scene is not initialized');
  const time = frame.t ?? 0;
  const camera = poseAt(time);
  const [cx, cy, zoom] = camera.pose;
  const X = clamp(cx, 0.5 / zoom, 1 - 0.5 / zoom) * W;
  const Y = clamp(cy, 0.5 / zoom, 1 - 0.5 / zoom) * H;
  const tx = W / 2 - X * zoom, ty = H / 2 - Y * zoom;
  const applied = {};
  ctx.globalAlpha = 1; ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = bgColor; ctx.fillRect(0, 0, W, H);
  ctx.setTransform(zoom, 0, 0, zoom, tx, ty);
  ctx.imageSmoothingQuality = imageSmoothingQuality;
  if (background) {
    const s = Math.max(W / background.width, H / background.height);
    const w = background.width * s, h = background.height * s;
    ctx.drawImage(background, (W - w) / 2, (H - h) / 2, w, h);
  }
  // Step ALL actors off-camera as well, on exactly the same dt. The camera
  // changes only composition, never animation/mouth state or the scene clock.
  const plates = [], paint = [];
  for (const layer of layers.values()) {
    const { actor, glWindow: player, source, bounds } = layer;
    const f = frame.actors?.[actor.id] || {};
    const mouth = clamp(f.mouth ?? 0, 0, 1), vowel = clamp(f.vowel ?? 0, -1, 1), hl = clamp(f.hl ?? 0, 0, 1);
    if (f.expr !== undefined) player.setExprs(f.expr);
    for (const act of f.acts || []) if (!player.startMotion(act, 2)) throw new Error(`unknown Live2D motion ${act} for ${actor.id}`);
    const result = player.stepLayer({ mouth, vowel, dt: frame.dt, turn: gaze(actor, f.look) });
    const h = highlightAt(spec.highlight, hl);
    const { z, cx, footY } = actor.place;
    const figureH = actor.place.h * (actor.place.scale ?? 1) * h.scale * H;
    const s = figureH / bounds.height, px = cx * W, py = (footY - h.lift * 0.5) * H;
    paint.push({ source, left: px - bounds.cx * s, top: py - bounds.foot * s, s, z: z + h.dz, alpha: h.bright });
    plates.push([layer, px * zoom + tx, py * zoom + ty, figureH, zoom, hl]);
    applied[actor.id] = { mouthParam: result.pose?.mouth ?? null, blink: result.eye,
      motion: result.motion, pose: result.pose, expressions: result.expr, hl, scale: s, t: result.t };
  }
  // Stable sort: actors in a front layer are composited last.
  paint.sort((a, b) => a.z - b.z);
  for (const a of paint) {
    ctx.globalAlpha = a.alpha;
    ctx.drawImage(a.source, a.left, a.top, a.source.width * a.s, a.source.height * a.s);
  }
  ctx.globalAlpha = 1; ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (const p of plates) drawPlate(...p);
  applied.__camera = { focus: camera.focus, zoom, cx: X / W, cy: Y / H };
  return applied;
};

window.disposeScene = () => {
  const count = layers.size;
  for (const { frame, glWindow } of layers.values()) {
    try { glWindow?.disposeLayer?.(); } catch {}
    frame.remove();
  }
  layers.clear(); shots = []; background = null; initialized = false;
  return { disposed: count };
};
window.renderer = () => 'live2d-scene (PurismCore actor layers + Canvas2D composition)';
window.sceneReady = true;
