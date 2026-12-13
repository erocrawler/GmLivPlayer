// scene-plan: the arona-scene/1 protocol — validation (with the E_SCENE_* codes), timeline resolution, and the per-frame plan.
// Pure: file-system and model knowledge arrive through `ctx`, so everything here is unit-tested in node without a server.
import { SCENE_SCHEMA, FACES, LAYOUTS, layoutNames, orientationOf, resolveLayout, layoutProblems, activation, quantize, frameTime, frameCount,
  HIGHLIGHT_DEFAULTS, NAMEPLATE_DEFAULTS } from './scene-core.mjs';

import { planLive2dCamera } from './scene-live2d-camera.mjs';
import { roomView, VIEW_DEFAULTS } from './bg3d-config.mjs';
import { parseFilter } from './fx-config.mjs';
import { CAMERA_VIEW_KEYS, CAMERA_VIEW_RANGES, CAMERA_DEFAULTS, CAMERA_EASES, CAMERA_LIMITS, FOCUS_HEIGHT_RANGE, SPEAKER_DEFAULTS, SPEAKER_RANGES, SPEAKER_KEYS, makeState, speakerKeys, isDynamic } from './scene-camera.mjs';
import { LOOKAT_DEFAULTS, LOOKAT_RANGES, LOOKAT_KEYS, LOOKAT_RESERVED, lineTarget, buildLookSegments, lookFrame } from './scene-look.mjs';

export const SCENE_LIMITS = { maxActors: 4, maxLines: 60, maxFrames: 1800, maxPixels: 2.2e6, defaultGap: 0.3, resetAfter: 0.25 };
export const CANVAS_PRESETS = { landscape: { width: 1280, height: 720 }, portrait: { width: 720, height: 1280 } };
export const DEFAULT_TEMPLATE = { 1: 'solo', 2: 'duo-lr', 3: 'trio', 4: 'quad' };

export class SceneValidationError extends Error {
  constructor(errors, warnings = []) { super(errors[0].message); this.name = 'SceneValidationError'; this.errors = errors; this.warnings = warnings; this.code = errors[0].code; this.path = errors[0].path; }
}
const HTTP = { E_SCENE_QUIET_WINDOW: 503, E_SCENE_BUSY: 429, E_SCENE_RESOURCE: 507 };
export const httpStatusFor = (code) => HTTP[code] || 400;

const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
const LIVE2D_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const ID_RE = /^[a-z][a-z0-9_]{0,19}$/, HEX_RE = /^#[0-9a-fA-F]{6}$/, EXPR_RE = /^[A-Za-z0-9_]{1,40}$/;

/** Check a request body against arona-scene/1. ctx: {vrmCaps(name)->{expressions,actions}|null, hasBg(name), audioInfo(name)->{dur,rate}|null (throws Error on a bad WAV),
 *  safeName(n), roomCaps(n), hasAnimation(n), limits?}. Returns {scene, warnings}; throws SceneValidationError with every error found (the first one is the headline). */
export function validateScene(body, ctx) {
  const L = { ...SCENE_LIMITS, ...(ctx.limits || {}) }, errors = [], warnings = [];
  const err = (code, path, message) => errors.push({ code, path, message });
  const warn = (code, path, message) => warnings.push({ code, path, message });
  const bail = () => { if (errors.length) throw new SceneValidationError(errors, warnings); };
  if (!isObj(body)) { err('E_SCENE_SCHEMA', '', 'body must be a JSON object'); bail(); }
  const keysOk = (o, allowed, path) => { let ok = true; for (const k of Object.keys(o)) if (!allowed.includes(k)) { ok = false; err('E_SCENE_SCHEMA', path ? `${path}.${k}` : k, `unknown key "${k}"${path ? ` in ${path}` : ''} (have: ${allowed.join(', ')})`); } return ok; };
  const num = (v, d, lo, hi, path, code = 'E_SCENE_SCHEMA') => { const x = v === undefined ? d : v; if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) { err(code, path, `${path} must be a number in [${lo}, ${hi}]`); return d; } return x; };
  keysOk(body, ['schema', 'canvas', 'pre', 'post', 'layout', 'background', 'actors', 'timeline', 'highlight', 'nameplate', 'camera', 'gain', 'lookAt', 'filter', 'camera2d'], '');
  if (body.schema !== SCENE_SCHEMA) err('E_SCENE_SCHEMA', 'schema', `schema must be "${SCENE_SCHEMA}"`);

  // ---- canvas ----
  let canvas = { width: 0, height: 0, fps: 24 };
  { const c = body.canvas === undefined ? {} : body.canvas;
    if (!isObj(c)) err('E_SCENE_SCHEMA', 'canvas', 'canvas must be an object');
    else {
      keysOk(c, ['orientation', 'width', 'height', 'fps'], 'canvas');
      const hasW = c.width !== undefined, hasH = c.height !== undefined;
      if (hasW !== hasH) err('E_SCENE_SCHEMA', 'canvas', 'give both width and height, or neither (orientation picks 1280x720 / 720x1280)');
      let w, h;
      if (hasW && hasH) { w = c.width; h = c.height; if (!Number.isInteger(w) || !Number.isInteger(h) || w < 64 || h < 64 || w > 2048 || h > 2048) { err('E_SCENE_SCHEMA', 'canvas', 'width/height must be integers in [64, 2048]'); w = h = 0; } }
      else { const o = c.orientation === undefined ? 'landscape' : c.orientation; if (!CANVAS_PRESETS[o]) { err('E_SCENE_SCHEMA', 'canvas.orientation', 'orientation must be "landscape" (1280x720) or "portrait" (720x1280)'); w = h = 0; } else ({ width: w, height: h } = CANVAS_PRESETS[o]); }
      if (w && h && w * h > L.maxPixels) err('E_SCENE_PIXELS', 'canvas', `too many pixels (${w * h} > ${L.maxPixels})`);
      canvas = { width: w, height: h, fps: num(c.fps, 24, 1, 30, 'canvas.fps') };
      if (!Number.isInteger(canvas.fps)) { err('E_SCENE_SCHEMA', 'canvas.fps', 'canvas.fps must be a whole number in [1, 30] (e.g. 12 or 24)'); canvas.fps = 24; }
    } }
  const pre = num(body.pre, 0.6, 0, 10, 'pre'), post = num(body.post, 1, 0, 10, 'post'), gain = num(body.gain, 0.65, 0, 1, 'gain');

  const live2d = Array.isArray(body.actors) && body.actors.some(a => isObj(a) && a.live2d !== undefined);
  if (live2d) {
    if (canvas.width % 2 || canvas.height % 2) err('E_SCENE_SCHEMA', 'canvas', 'Live2D scene width and height must be even for H.264');
    if (body.actors.length > 2) err('E_SCENE_ACTOR_COUNT', 'actors', 'Live2D scenes support at most two actors');
    if (body.background?.bg3d !== undefined || body.camera !== undefined)
      err('E_SCENE_ROOM', body.camera !== undefined ? 'camera' : 'background.bg3d', 'Live2D scenes use flat backgrounds and camera2d');
    if (body.filter !== undefined) err('E_SCENE_FILTER', 'filter', 'filters are not supported for Live2D scenes');
  } else if (body.camera2d !== undefined) err('E_SCENE_ROOM', 'camera2d', 'camera2d is for Live2D scenes only');
  bail();

  // ---- filter: the post-processing of /jobs (fx.js), same names / keys / strengths (fx-config.mjs); absent = none (the old pipeline) ----
  let filter = null;
  if (body.filter !== undefined) {
    const strict = (v, d, lo, hi, name) => { const x = v === undefined ? d : v; if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) throw Object.assign(new Error(`${name} must be a number in [${lo}, ${hi}]`), { path: name }); return x; };
    try { filter = parseFilter(body.filter, strict); } catch (e) { err('E_SCENE_FILTER', e.path || 'filter', e.message); }
  }

  // ---- background: one flat backdrop or one shared 3D room ----
  let background = { color: '#20222b' };
  if (body.background !== undefined) {
    const b = body.background;
    if (!isObj(b) || !keysOk(b, ['color', 'image', 'bg3d'], 'background')) { if (!isObj(b)) err('E_SCENE_SCHEMA', 'background', 'background must be {color}, {image}, or {bg3d}'); }
    else if (['color', 'image', 'bg3d'].filter(k => b[k] !== undefined).length > 1) err('E_SCENE_SCHEMA', 'background', 'give only one of color, image or bg3d');
    else if (b.color !== undefined) { if (typeof b.color !== 'string' || !HEX_RE.test(b.color)) err('E_SCENE_SCHEMA', 'background.color', 'color must be #rrggbb'); else background = { color: b.color }; }
    else if (b.image !== undefined) { if (typeof b.image !== 'string' || !ctx.safeName(b.image) || !ctx.hasBg(b.image)) err('E_SCENE_SCHEMA', 'background.image', 'unknown bg asset (see /info assets.bg)'); else background = { image: b.image }; }
    else if (b.bg3d !== undefined) {
      try {
        const caps = typeof b.bg3d === 'string' && ctx.safeName(b.bg3d) && /\.glb$/i.test(b.bg3d) && ctx.roomCaps?.(b.bg3d);
        if (!caps?.glb?.camera) throw new Error('unknown bg3d GLB with a perspective camera (see /info bg3d)');
        if (caps.error) throw new Error(caps.error);
        background = { bg3d: b.bg3d, config: caps.config || {}, lights: caps.glb.lights };
      } catch (e) { err('E_SCENE_ROOM', 'background.bg3d', e.message); }
    }
  }

  // Match the /jobs cue shapes, but reject unknown keys and overly long arrays instead of dropping them.
  const cues = (value, path, allowed, read, code = 'E_SCENE_SCHEMA') => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 200) { err(code, path, 'must be an array of at most 200 cues'); return []; }
    return value.flatMap((c, i) => {
      const p = `${path}[${i}]`;
      if (!isObj(c)) { err(code, p, 'cue must be an object'); return []; }
      keysOk(c, ['t', ...allowed], p);
      return [{ t: num(c.t, 0, -10, 120, `${p}.t`), ...read(c, p) }];
    }).sort((a, b) => a.t - b.t);
  };

  const animationFiles = new Map();
  const hasAnimation = file => {
    if (!animationFiles.has(file)) animationFiles.set(file, ctx.hasAnimation?.(file));
    return animationFiles.get(file);
  };

  // ---- actors ----
  const actors = [], seen = new Set();
  if (!Array.isArray(body.actors) || body.actors.length < 1 || body.actors.length > L.maxActors) err('E_SCENE_ACTOR_COUNT', 'actors', `actors must be an array of 1..${L.maxActors}`);
  else body.actors.forEach((a, i) => {
    const p = `actors[${i}]`;
    if (!isObj(a)) { err('E_SCENE_SCHEMA', p, 'actor must be an object'); return; }
    keysOk(a, ['id', 'name', 'vrm', 'live2d', 'backend', 'slot', 'pos', 'face', 'scale', 'idle', 'expr', 'move', 'animations', 'actions', 'lookAt'], p);
    if (typeof a.id !== 'string' || !ID_RE.test(a.id)) err('E_SCENE_ACTOR_DUP', `${p}.id`, `actor id must match ${ID_RE}`);
    else if (seen.has(a.id)) err('E_SCENE_ACTOR_DUP', `${p}.id`, `duplicate actor id "${a.id}"`);
    else seen.add(a.id);
    let caps = null;
    if (live2d) {
      if (a.vrm !== undefined || a.live2d === undefined || (a.backend !== undefined && a.backend !== 'live2d'))
        err('E_SCENE_BACKEND_MIX', p, 'all actors in a Live2D scene must use live2d, without vrm');
      else if (typeof a.live2d !== 'string' || !LIVE2D_MODEL_RE.test(a.live2d) || !ctx.safeName(a.live2d))
        err('E_SCENE_ACTOR_MODEL', `${p}.live2d`, 'live2d must be a model name from /info live2dModels');
      else {
        const c = ctx.live2dCaps?.(a.live2d);
        if (!c) err('E_SCENE_ACTOR_MODEL', `${p}.live2d`, `unknown Live2D model "${a.live2d}"`);
        else caps = { expressions: c.expressions, expressionLevels: c.expressionLevels, outfitMotionGuards: c.outfitMotionGuards || {}, actions: c.motions.map(m => m.alias) };
      }
      for (const key of ['move', 'animations']) if (a[key] !== undefined)
        err('E_SCENE_SCHEMA', `${p}.${key}`, `${key} is not supported for Live2D; use model action aliases`);
    } else {
      if (a.backend !== undefined && a.backend !== 'vrm') err('E_SCENE_BACKEND_MIX', `${p}.backend`, 'use vrm or live2d consistently for all actors');
      if (typeof a.vrm !== 'string' || !ctx.safeName(a.vrm)) err('E_SCENE_ACTOR_MODEL', `${p}.vrm`, 'vrm must be a model file name from /info vrmModels (with the extension)');
      else { caps = ctx.vrmCaps(a.vrm); if (!caps) err('E_SCENE_ACTOR_MODEL', `${p}.vrm`, `unknown vrm asset "${a.vrm}"`); }
    }
    if (a.name !== undefined && (typeof a.name !== 'string' || a.name.length > 24 || /[\u0000-\u001f]/.test(a.name))) err('E_SCENE_SCHEMA', `${p}.name`, 'name must be a string (<=24 chars, no control chars)');
    if (a.face !== undefined && !FACES.includes(a.face)) err('E_SCENE_SCHEMA', `${p}.face`, `face must be one of ${FACES.join(', ')}`);
    if (a.slot !== undefined && !Number.isInteger(a.slot)) err('E_SCENE_LAYOUT_SLOTS', `${p}.slot`, 'slot must be an integer (1 = leftmost)');
    if (a.pos !== undefined) { if (!isObj(a.pos) || !keysOk(a.pos, ['cx', 'footY', 'h', 'z', 'face', 'plate'], `${p}.pos`)) { if (!isObj(a.pos)) err('E_SCENE_SCHEMA', `${p}.pos`, 'pos must be {cx, footY, h, z?}'); } else { num(a.pos.cx, 0.5, 0, 1, `${p}.pos.cx`); num(a.pos.footY, 0.96, 0, 1.2, `${p}.pos.footY`); num(a.pos.h, 0.8, 0.1, 1.5, `${p}.pos.h`); num(a.pos.z, 1, 0, 9, `${p}.pos.z`);
      if (a.pos.face !== undefined && !FACES.includes(a.pos.face)) err('E_SCENE_SCHEMA', `${p}.pos.face`, `face must be one of ${FACES.join(', ')}`);
      if (a.pos.plate !== undefined && !['above', 'below'].includes(a.pos.plate)) err('E_SCENE_SCHEMA', `${p}.pos.plate`, 'plate must be above or below'); } }
    const scale = a.scale === undefined ? undefined : num(a.scale, 1, 0.3, 2, `${p}.scale`);
    if (a.idle !== undefined && typeof a.idle !== 'boolean') err('E_SCENE_SCHEMA', `${p}.idle`, 'idle must be true or false');
    if (live2d && a.idle === false) err('E_SCENE_SCHEMA', `${p}.idle`, 'the Live2D player requires its base idle loop');
    const expr = checkExpr(a.expr, caps, `${p}.expr`, err);
    const move = cues(a.move, `${p}.move`, ['x', 'y', 'z', 'yaw', 'ease', 'at'], (c, cp) => {
      const anchors = background.config?.anchors;
      const anchor = typeof c.at === 'string' && anchors && Object.hasOwn(anchors, c.at) ? anchors[c.at] : null;
      if (c.at !== undefined && !anchor) err('E_SCENE_ROOM', `${cp}.at`, 'unknown room anchor (see /info bg3d)');
      if (c.ease !== undefined && !['linear', 'in', 'out', 'inout'].includes(c.ease)) err('E_SCENE_SCHEMA', `${cp}.ease`, 'ease must be linear, in, out or inout');
      return { x: num(c.x, 0, -50, 50, `${cp}.x`), y: num(c.y, anchor?.y ?? 0, -1, 3, `${cp}.y`), z: num(c.z, 0, -50, 50, `${cp}.z`),
        yaw: c.yaw === 'auto' ? null : c.yaw === undefined ? anchor?.yaw ?? null : num(c.yaw, 0, -360, 360, `${cp}.yaw`),
        ease: c.ease, ...(anchor && { anchor: { x: anchor.x, z: anchor.z } }) };
    });
    if (move.some((m, i) => i > 0 && m.t === move[i - 1].t)) err('E_SCENE_TIME_ORDER', `${p}.move`, 'move key times must be unique');
    const animations = cues(a.animations, `${p}.animations`, ['file', 'loop', 'layer'], (c, cp) => {
      if (typeof c.file !== 'string' || !ctx.safeName(c.file) || !/\.vrma$/i.test(c.file) || !hasAnimation(c.file))
        err('E_SCENE_MOTION_UNKNOWN', `${cp}.file`, 'unknown VRMA asset (see /info animations)');
      if (c.layer !== undefined && c.layer !== 'upper') err('E_SCENE_SCHEMA', `${cp}.layer`, 'layer must be upper or omitted');
      const loop = c.loop === undefined || typeof c.loop === 'boolean' ? c.loop : num(c.loop, 1, 0.01, 1000, `${cp}.loop`);
      return { file: c.file, loop, layer: c.layer };
    });
    const actions = cues(a.actions, `${p}.actions`, ['name'], (c, cp) => {
      if (typeof c.name !== 'string' || (caps && !caps.actions.includes(c.name)))
        err('E_SCENE_MOTION_UNKNOWN', `${cp}.name`, 'unknown action (see /info model capabilities)');
      return { name: c.name };
    });
    actors.push({ id: a.id, name: a.name ?? a.id, vrm: a.vrm, live2d: a.live2d, slot: a.slot, pos: a.pos, face: a.face, scale, idle: a.idle !== false, expr, caps, move, animations, actions, lookRaw: a.lookAt, idx: i });
  });
  const byId = new Map(actors.map((a) => [a.id, a]));

  // ---- layout ----
  let layoutT = null, overrides = {};
  { const l = body.layout === undefined ? {} : body.layout;
    if (!isObj(l)) err('E_SCENE_SCHEMA', 'layout', 'layout must be an object');
    else {
      keysOk(l, ['template', 'overrides'], 'layout');
      layoutT = l.template === undefined ? DEFAULT_TEMPLATE[actors.length] || null : l.template;
      if (layoutT !== null && (typeof layoutT !== 'string' || !LAYOUTS[layoutT])) { err('E_SCENE_LAYOUT_UNKNOWN', 'layout.template', `unknown layout template "${l.template}" (have: ${layoutNames().join(', ')})`); layoutT = null; }
      if (l.overrides !== undefined) {
        if (!isObj(l.overrides)) err('E_SCENE_SCHEMA', 'layout.overrides', 'overrides must be an object keyed by actor id');
        else for (const [id, o] of Object.entries(l.overrides)) {
          if (!byId.has(id)) { err('E_SCENE_LAYOUT_SLOTS', `layout.overrides.${id}`, `override for unknown actor "${id}"`); continue; }
          if (!isObj(o) || !keysOk(o, ['cx', 'footY', 'h', 'z', 'face', 'scale', 'plate'], `layout.overrides.${id}`)) { if (!isObj(o)) err('E_SCENE_SCHEMA', `layout.overrides.${id}`, 'override must be an object'); continue; }
          if (o.cx !== undefined) num(o.cx, 0.5, 0, 1, `layout.overrides.${id}.cx`);
          if (o.footY !== undefined) num(o.footY, 0.96, 0, 1.2, `layout.overrides.${id}.footY`);
          if (o.h !== undefined) num(o.h, 0.8, 0.1, 1.5, `layout.overrides.${id}.h`);
          if (o.z !== undefined) num(o.z, 1, 0, 9, `layout.overrides.${id}.z`);
          if (o.scale !== undefined) num(o.scale, 1, 0.3, 2, `layout.overrides.${id}.scale`);
          if (o.face !== undefined && !FACES.includes(o.face)) err('E_SCENE_SCHEMA', `layout.overrides.${id}.face`, `face must be one of ${FACES.join(', ')}`);
          if (o.plate !== undefined && !['above', 'below'].includes(o.plate)) err('E_SCENE_SCHEMA', `layout.overrides.${id}.plate`, 'plate must be above or below');
        }
        overrides = isObj(l.overrides) ? l.overrides : {};
      }
    } }

  // ---- highlight / nameplate / camera ----
  const highlight = { ...HIGHLIGHT_DEFAULTS }, nameplate = { ...NAMEPLATE_DEFAULTS };
  if (body.highlight !== undefined) {
    if (!isObj(body.highlight)) err('E_SCENE_SCHEMA', 'highlight', 'highlight must be an object');
    else { const h = body.highlight; keysOk(h, Object.keys(HIGHLIGHT_DEFAULTS), 'highlight');
      if (h.enabled !== undefined) { if (typeof h.enabled !== 'boolean') err('E_SCENE_SCHEMA', 'highlight.enabled', 'enabled must be true or false'); else highlight.enabled = h.enabled; }
      const R = { dim: [0, 1], scaleSpeaker: [0.8, 1.3], scaleOthers: [0.7, 1.2], back: [0, 1], lift: [0, 0.05], ease: [0.01, 2], hold: [0, 3], lead: [0, 1] };
      for (const [k, [lo, hi]] of Object.entries(R)) if (h[k] !== undefined) highlight[k] = num(h[k], highlight[k], lo, hi, `highlight.${k}`); }
  }
  if (body.nameplate !== undefined) {
    if (!isObj(body.nameplate)) err('E_SCENE_SCHEMA', 'nameplate', 'nameplate must be an object');
    else { const n = body.nameplate; keysOk(n, Object.keys(NAMEPLATE_DEFAULTS), 'nameplate');
      if (n.enabled !== undefined) { if (typeof n.enabled !== 'boolean') err('E_SCENE_SCHEMA', 'nameplate.enabled', 'enabled must be true or false'); else nameplate.enabled = n.enabled; }
      if (n.pos !== undefined) { if (!['auto', 'above', 'below'].includes(n.pos)) err('E_SCENE_SCHEMA', 'nameplate.pos', 'pos must be auto, above or below'); else nameplate.pos = n.pos; }
      for (const k of ['color', 'activeColor', 'bg', 'activeBg']) if (n[k] !== undefined) { if (typeof n[k] !== 'string' || !HEX_RE.test(n[k])) err('E_SCENE_SCHEMA', `nameplate.${k}`, `${k} must be #rrggbb`); else nameplate[k] = n[k]; }
      nameplate.fontSize = num(n.fontSize, nameplate.fontSize, 0.01, 0.1, 'nameplate.fontSize');
      nameplate.opacity = num(n.opacity, nameplate.opacity, 0, 1, 'nameplate.opacity'); nameplate.activeOpacity = num(n.activeOpacity, nameplate.activeOpacity, 0, 1, 'nameplate.activeOpacity'); }
  }
  // ---- camera: one fixed view of the room (camera.view), or a camera that moves (viewTimeline / focus / follow / mode "speaker"); rooms only ----
  let view = VIEW_DEFAULTS, camera = null, cameraMode = 'fixed', speakerRaw = null;
  const NEED_ROOM = 'the camera views and moves are for a bg3d room (a flat layout has one fixed camera): give background.bg3d';
  if (body.camera !== undefined) {
    const c = body.camera;
    if (!isObj(c)) err('E_SCENE_SCHEMA', 'camera', 'camera must be an object');
    else {
      keysOk(c, ['mode', 'view', 'lens', 'focus', 'focusHeight', 'follow', 'viewTimeline', 'speaker'], 'camera');
      if (c.mode !== undefined && c.mode !== 'fixed' && c.mode !== 'speaker') err('E_SCENE_SCHEMA', 'camera.mode', 'camera.mode must be "fixed" or "speaker"');
      else if (c.mode === 'speaker') cameraMode = 'speaker';
      const cn = (v, d, lo, hi, path) => num(v, d, lo, hi, path, 'E_SCENE_CAMERA_RANGE');
      // a view: a room preset name, or {x,y,zoom,pitch,yaw,lens} (the ranges of /jobs view); returns the numbers it names (a preset names all of them)
      const readView = (v, path) => {
        if (typeof v === 'string') {
          if (!background.bg3d) { err('E_SCENE_ROOM', path, 'view must name a preset of the bg3d room'); return null; }
          try { const rv = roomView(v, background.config.views, background.bg3d); return { rv, nums: Object.fromEntries(CAMERA_VIEW_KEYS.map((k) => [k, rv[k]])) }; } catch (e) { err('E_SCENE_ROOM', path, e.message); return null; }
        }
        if (!isObj(v)) { err('E_SCENE_SCHEMA', path, 'view must be a room view name or an object {x, y, zoom, pitch, yaw, lens}'); return null; }
        if (!background.bg3d) { err('E_SCENE_ROOM', path, NEED_ROOM); return null; }
        if (!keysOk(v, CAMERA_VIEW_KEYS, path)) return null;
        const nums = {};
        for (const k of CAMERA_VIEW_KEYS) if (v[k] !== undefined) nums[k] = cn(v[k], CAMERA_DEFAULTS[k], ...CAMERA_VIEW_RANGES[k], `${path}.${k}`);
        return { rv: { ...VIEW_DEFAULTS, ...nums }, nums };
      };
      const actorRef = (id, path, what) => { if (typeof id !== 'string' || !byId.has(id)) { err('E_SCENE_CAMERA_TARGET', path, `${what} "${id}" is not an actor id (have: ${[...byId.keys()].join(', ')})`); return null; } return id; };
      const followOf = (f, baseFollow, path) => {   // string = that actor, whole; {actor, amount?}; in a key also a number / bool = the share (of the camera's own follow actor) as in /jobs; false / null = off
        if (f === undefined) return baseFollow;
        if (f === null || f === false) return null;
        let actor, amount = 1;
        if (typeof f === 'string') actor = f;
        else if (typeof f === 'number' || f === true) { if (!baseFollow) { err('E_SCENE_CAMERA_TARGET', path, 'a number/true follow needs camera.follow to say whom to follow (give an actor id or {actor, amount})'); return null; } actor = baseFollow.actor; amount = f === true ? 1 : cn(f, 1, 0, 1, path); }
        else if (isObj(f)) { if (!keysOk(f, ['actor', 'amount'], path)) return null; actor = f.actor; if (f.amount !== undefined) amount = cn(f.amount, 1, 0, 1, `${path}.amount`); }
        else { err('E_SCENE_SCHEMA', path, 'follow must be an actor id or {actor, amount}'); return null; }
        if (actorRef(actor, f !== null && typeof f === 'object' ? `${path}.actor` : path, 'follow') === null) return null;
        if (!byId.get(actor).move.length) { err('E_SCENE_CAMERA_TARGET', path, `follow needs actor "${actor}" to have a move (the camera follows the actor's walk; nothing to follow)`); return null; }
        return { actor, amount };
      };
      const focusOf = (f, baseFocus, path) => (f === undefined ? baseFocus : f === null || f === false ? null : actorRef(f, path, 'focus'));
      // the base shot
      let bv = null;
      if (c.view !== undefined) { bv = readView(c.view, 'camera.view'); if (bv) view = bv.rv; }
      const lens = c.lens === undefined ? undefined : cn(c.lens, 1, ...CAMERA_VIEW_RANGES.lens, 'camera.lens');
      if (c.lens !== undefined && !background.bg3d) err('E_SCENE_ROOM', 'camera.lens', NEED_ROOM);
      if (lens !== undefined) view = { ...view, lens };
      const fh = c.focusHeight;
      const focusHeight = fh === undefined || fh === 'auto' || fh === 'off' ? fh : cn(fh, undefined, ...FOCUS_HEIGHT_RANGE, 'camera.focusHeight');
      if (fh !== undefined && !background.bg3d) err('E_SCENE_ROOM', 'camera.focusHeight', NEED_ROOM);
      const hasMove = c.focus !== undefined || c.follow !== undefined || c.viewTimeline !== undefined || cameraMode === 'speaker';
      if (hasMove && !background.bg3d) err('E_SCENE_ROOM', 'camera', NEED_ROOM);
      const baseFocus = c.focus === undefined ? null : focusOf(c.focus, null, 'camera.focus'), baseFollow = followOf(c.follow, null, 'camera.follow');
      const baseNums = { ...(bv?.nums || {}), ...(lens !== undefined ? { lens } : {}) };
      const base = makeState({ ...baseNums, focus: baseFocus, follow: baseFollow });
      // keys
      const keys = [];
      if (c.viewTimeline !== undefined) {
        if (cameraMode === 'speaker') err('E_SCENE_CAMERA_TIME', 'camera.viewTimeline', 'give a viewTimeline or camera.mode "speaker" (which writes the keys itself), not both');
        else if (!Array.isArray(c.viewTimeline) || c.viewTimeline.length > CAMERA_LIMITS.maxKeys) err('E_SCENE_SCHEMA', 'camera.viewTimeline', `viewTimeline must be an array of at most ${CAMERA_LIMITS.maxKeys} keys [{t, view?, lens?, focus?, follow?, dur?, ease?}]`);
        else c.viewTimeline.forEach((k, i) => {
          const p = `camera.viewTimeline[${i}]`;
          if (!isObj(k)) { err('E_SCENE_SCHEMA', p, 'viewTimeline key must be an object'); return; }
          keysOk(k, ['t', 'view', 'lens', 'focus', 'follow', 'dur', 'ease'], p);
          const t = num(k.t, 0, -10, 120, `${p}.t`, 'E_SCENE_CAMERA_TIME');
          // no view = the base view unchanged (camera.view / camera.lens): a key lists what changes. (/jobs resets to the room's camera; an authored object view still starts from the defaults, as there)
          const kv = k.view === undefined ? null : readView(k.view, `${p}.view`);
          const klens = k.lens === undefined ? undefined : cn(k.lens, 1, ...CAMERA_VIEW_RANGES.lens, `${p}.lens`);
          const dur = k.dur === undefined ? 0 : cn(k.dur, 0, 0, CAMERA_LIMITS.maxDur, `${p}.dur`);
          if (k.ease !== undefined && !CAMERA_EASES.includes(k.ease)) err('E_SCENE_CAMERA_RANGE', `${p}.ease`, `ease must be one of ${CAMERA_EASES.join(', ')}`);
          keys.push({ ...makeState({ ...(kv ? kv.nums : baseNums), ...(klens !== undefined ? { lens: klens } : {}), focus: focusOf(k.focus, baseFocus, `${p}.focus`), follow: followOf(k.follow, baseFollow, `${p}.follow`) }),
            t, dur, ease: CAMERA_EASES.includes(k.ease) ? k.ease : SPEAKER_DEFAULTS.ease });
        });
        keys.sort((a, b) => a.t - b.t);
        keys.forEach((k, i) => {
          const n = keys[i + 1];
          if (n && n.t - k.t < 1e-9) err('E_SCENE_CAMERA_TIME', 'camera.viewTimeline', `key times must be unique (two keys at t=${k.t})`);
          else if (n && k.t + k.dur > n.t + 1e-9) err('E_SCENE_CAMERA_TIME', 'camera.viewTimeline', `the key at t=${k.t} takes ${k.dur} s to arrive but the next key starts at t=${n.t}: shorten dur or move the next key (a transition cannot be cut short: the camera has no memory of where it had got to)`);
        });
      }
      if (cameraMode === 'speaker') {
        speakerRaw = c.speaker === undefined ? {} : c.speaker;
        if (!isObj(speakerRaw)) { err('E_SCENE_SCHEMA', 'camera.speaker', 'camera.speaker must be an object {shot, lens, dur, ease, lead, minShot, outro}'); speakerRaw = {}; }
      } else if (c.speaker !== undefined) err('E_SCENE_SCHEMA', 'camera.speaker', 'camera.speaker belongs to camera.mode "speaker"');
      camera = { base, keys, ...(focusHeight !== undefined && { focusHeight }) };
    }
  }

  // ---- timeline ----
  const lines = [];
  if (!Array.isArray(body.timeline) || body.timeline.length < 1 || body.timeline.length > L.maxLines) err('E_SCENE_SCHEMA', 'timeline', `timeline must be an array of 1..${L.maxLines} entries`);
  else {
    const ids = new Set();
    body.timeline.forEach((t, i) => {
      const p = `timeline[${i}]`;
      if (!isObj(t)) { err('E_SCENE_SCHEMA', p, 'timeline entry must be an object'); return; }
      keysOk(t, ['id', 'speaker', 'audio', 'duration', 'text', 'start', 'gap', 'expr', 'action', 'to'], p);
      const id = t.id === undefined ? `l${i + 1}` : t.id;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_]{1,24}$/.test(id) || ids.has(id)) err('E_SCENE_SCHEMA', `${p}.id`, 'id must be unique, [A-Za-z0-9_]{1,24}'); else ids.add(id);
      const who = byId.get(t.speaker);
      if ((typeof t.speaker !== 'string' || !who) && !errors.some((e) => e.code === 'E_SCENE_ACTOR_COUNT')) err('E_SCENE_LINE_SPEAKER', `${p}.speaker`, `speaker "${t.speaker}" is not an actor id (have: ${[...byId.keys()].join(', ')})`);
      let dur = null, rate = null;
      if ((t.audio === undefined) === (t.duration === undefined)) err('E_SCENE_AUDIO_MISSING', p, 'give exactly one of audio (an uploaded WAV) or duration (a silent line, seconds)');
      else if (t.audio !== undefined) {
        if (typeof t.audio !== 'string' || !ctx.safeName(t.audio)) err('E_SCENE_AUDIO_MISSING', `${p}.audio`, 'audio must be an uploaded WAV file name');
        else { let info = null; try { info = ctx.audioInfo(t.audio); } catch (e) { err('E_SCENE_AUDIO_FORMAT', `${p}.audio`, `${t.audio}: ${e.message}`); info = false; }
          if (info === null) err('E_SCENE_AUDIO_MISSING', `${p}.audio`, `unknown audio asset "${t.audio}" (PUT /assets/audio/<name>.wav first)`); else if (info) { dur = info.dur; rate = info.rate; if (!(dur > 0)) err('E_SCENE_AUDIO_FORMAT', `${p}.audio`, `${t.audio} has no samples`); } }
      } else dur = num(t.duration, 1, 0.05, 60, `${p}.duration`);
      if (t.text !== undefined && (typeof t.text !== 'string' || t.text.length > 200 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t.text))) err('E_SCENE_SCHEMA', `${p}.text`, 'text must be a string (<=200 chars)');
      if (t.start !== undefined && t.gap !== undefined) err('E_SCENE_SCHEMA', p, 'give start or gap, not both');
      if (t.start !== undefined && (typeof t.start !== 'number' || !Number.isFinite(t.start) || t.start < 0 || t.start > 600)) err('E_SCENE_TIME_ORDER', `${p}.start`, 'start must be a number >= 0 (seconds from the first audio sample)');
      if (t.gap !== undefined && (typeof t.gap !== 'number' || !Number.isFinite(t.gap) || t.gap < -60 || t.gap > 60)) err('E_SCENE_SCHEMA', `${p}.gap`, 'gap must be a number (seconds after the previous line ends)');
      const expr = checkExpr(t.expr, who?.caps, `${p}.expr`, err);
      let action = null;
      if (t.action !== undefined) { if (typeof t.action !== 'string' || (who?.caps && !who.caps.actions.includes(t.action))) err('E_SCENE_MOTION_UNKNOWN', `${p}.action`, `unknown action "${t.action}"${who?.caps ? ` (have: ${who.caps.actions.join(', ')})` : ''}`); else action = t.action; }
      // `to`: who this line is said to (look-at). An actor id other than the speaker, or "camera"; checked against the actors when they are all known
      let to = null;
      if (t.to !== undefined) {
        if (typeof t.to !== 'string') err('E_SCENE_SCHEMA', `${p}.to`, 'to must be an actor id or "camera"');
        else if (t.to === 'camera') to = 'camera';
        else if (LOOKAT_RESERVED.includes(t.to) && !byId.has(t.to)) err('E_SCENE_LOOKAT_TARGET', `${p}.to`, `"${t.to}" is not an actor id (to is an actor id or "camera")`);
        else if (t.to === t.speaker) err('E_SCENE_LOOKAT_SELF', `${p}.to`, `a line cannot be said to its own speaker "${t.to}"`);
        else if (!byId.has(t.to) && !errors.some((e) => e.code === 'E_SCENE_ACTOR_COUNT')) err('E_SCENE_LOOKAT_TARGET', `${p}.to`, `to "${t.to}" is not an actor id (have: ${[...byId.keys()].join(', ')}; or "camera")`);
        else to = t.to;
      }
      lines.push({ id, speaker: t.speaker, audio: t.audio ?? null, text: t.text ?? '', dur, rate, startIn: t.start, gapIn: t.gap, expr, action, to });
    });
  }
  bail();   // everything structural is settled; the checks below need clean actors / lines

  // ---- look-at: scene-level defaults + per-actor overrides -> one resolved parameter set per actor that looks (absent lookAt = off, so old scripts do not change) ----
  const parseLook = (raw, path) => {
    if (raw === undefined) return null;
    if (!isObj(raw)) { err('E_SCENE_SCHEMA', path, 'lookAt must be an object'); return {}; }
    keysOk(raw, LOOKAT_KEYS, path);
    const out = {};
    if (raw.mode !== undefined) out.mode = raw.mode;
    for (const [k, [d, lo, hi]] of Object.entries(LOOKAT_RANGES)) if (raw[k] !== undefined) out[k] = num(raw[k], d, lo, hi, `${path}.${k}`, 'E_SCENE_LOOKAT_RANGE');
    if (raw.returnToNeutral !== undefined) { if (typeof raw.returnToNeutral !== 'boolean') err('E_SCENE_SCHEMA', `${path}.returnToNeutral`, 'returnToNeutral must be true or false'); else out.returnToNeutral = raw.returnToNeutral; }
    return out;
  };
  const topLook = parseLook(body.lookAt, 'lookAt');
  if (topLook && topLook.mode !== undefined && topLook.mode !== 'auto' && topLook.mode !== 'off') err('E_SCENE_LOOKAT_TARGET', 'lookAt.mode', 'the scene-level lookAt.mode is "auto" or "off"; name a target per actor (actors[].lookAt.mode)');
  const lookOf = new Map();
  for (const a of actors) {
    const path = `actors[${a.idx}].lookAt`, own = parseLook(a.lookRaw, path);
    const topMode = topLook?.mode === 'auto' || topLook?.mode === 'off' ? topLook.mode : undefined;   // a bad scene-level mode was reported once above
    const mode = own?.mode ?? topMode ?? (own || topLook ? 'auto' : 'off');
    if (typeof mode !== 'string') { err('E_SCENE_SCHEMA', `${path}.mode`, 'mode must be "auto", "off" or an actor id'); continue; }
    if (mode !== 'auto' && mode !== 'off') {
      if (mode === a.id) err('E_SCENE_LOOKAT_SELF', `${path}.mode`, `actor "${a.id}" cannot be told to look at itself`);
      else if (!byId.has(mode)) err('E_SCENE_LOOKAT_TARGET', `${path}.mode`, `mode "${mode}" is not "auto", "off" or an actor id (have: ${[...byId.keys()].join(', ')})`);
    }
    if (mode === 'off') continue;
    const P = { ...LOOKAT_DEFAULTS, ...(topLook || {}), ...(own || {}), mode };
    if (!(P.headWeight + P.neckWeight + P.spineWeight > 0)) err('E_SCENE_LOOKAT_RANGE', path, 'headWeight + neckWeight + spineWeight must be > 0');
    lookOf.set(a.id, P);
  }
  if (lookOf.size || lines.some((l) => l.to)) for (const a of actors) if (LOOKAT_RESERVED.includes(a.id)) err('E_SCENE_LOOKAT_TARGET', `actors[${a.idx}].id`, `actor id "${a.id}" is a reserved word of lookAt/to (auto, off, camera): rename it`);
  lines.forEach((l, i) => { if (l.to && !lookOf.has(l.speaker)) warn('E_SCENE_LOOKAT_UNUSED', `timeline[${i}].to`, `"${l.speaker}" has lookAt off, so to "${l.to}" changes nothing (listeners still look at the speaker)`); });
  if (lookOf.size && actors.length === 1 && !lines.some((l) => l.to === 'camera')) warn('E_SCENE_LOOKAT_NOOP', 'lookAt', 'a single actor has no one to look at (give a line to: "camera")');

  // ---- layout resolution ----
  const orientation = orientationOf(canvas.width, canvas.height), tpl = layoutT || (actors.every((a) => a.pos) ? 'custom' : null);
  let place;
  try { place = resolveLayout(tpl || 'custom', orientation, actors, overrides); }
  catch (e) { err(e.code || 'E_SCENE_LAYOUT_SLOTS', e.path || 'layout', e.message); bail(); }
  for (const pr of (background.bg3d ? [] : layoutProblems(place, canvas.width / canvas.height))) err('E_SCENE_LAYOUT_BOUNDS', 'layout', `${pr.id}: ${pr.why}`);

  // ---- time resolution (MVP: one voice at a time) ----
  const tol = 1 / canvas.fps + 1e-6;
  let prevEnd = 0, prevStart = 0;
  lines.forEach((l, i) => {
    const p = `timeline[${i}]`;
    let s = l.startIn !== undefined ? l.startIn : prevEnd + (l.gapIn !== undefined ? l.gapIn : (i === 0 ? 0 : L.defaultGap));
    if (l.startIn !== undefined && i > 0 && s < prevStart - 1e-9) { err('E_SCENE_TIME_ORDER', `${p}.start`, `start ${s}s is before the previous line's start ${prevStart}s: timeline entries must be in time order`); return; }
    if (s < 0) { err('E_SCENE_TIME_ORDER', p, `line starts at ${s.toFixed(3)}s (< 0): a negative gap on the first line, or a start before the audio begins`); return; }
    s = quantize(s, canvas.fps);
    if (i > 0 && s < prevEnd - tol) { err('E_SCENE_OVERLAP_LIMIT', p, `line "${l.id}" starts ${(prevEnd - s).toFixed(2)}s before "${lines[i - 1].id}" ends: overlapping speech (talking over each other) is not supported in /scenes MVP`); return; }
    l.start = s; l.end = s + l.dur; prevStart = s; prevEnd = Math.max(prevEnd, l.end);
  });
  bail();
  const speechDur = prevEnd, frames = frameCount(pre, speechDur, post, canvas.fps), videoSec = pre + speechDur + post;
  if (frames > L.maxFrames) err('E_SCENE_DURATION', 'timeline', `too many frames (${frames} > ${L.maxFrames}): ${videoSec.toFixed(1)} s at ${canvas.fps} fps; split the scene or lower fps`);
  bail();

  // camera.mode "speaker": the close-ups are keys like any other, written from the resolved timeline (so /scenes/validate shows them)
  if (cameraMode === 'speaker') {
    const sp = speakerRaw, so = {};
    keysOk(sp, SPEAKER_KEYS, 'camera.speaker');
    for (const [k, [lo, hi]] of Object.entries(SPEAKER_RANGES)) if (sp[k] !== undefined) so[k] = num(sp[k], SPEAKER_DEFAULTS[k], lo, hi, `camera.speaker.${k}`, 'E_SCENE_CAMERA_RANGE');
    if (sp.lens !== undefined) so.lens = num(sp.lens, 1, ...CAMERA_VIEW_RANGES.lens, 'camera.speaker.lens', 'E_SCENE_CAMERA_RANGE');
    if (sp.ease !== undefined) { if (!CAMERA_EASES.includes(sp.ease)) err('E_SCENE_CAMERA_RANGE', 'camera.speaker.ease', `ease must be one of ${CAMERA_EASES.join(', ')}`); else so.ease = sp.ease; }
    if (sp.outro !== undefined) { if (sp.outro !== 'hold' && sp.outro !== 'wide') err('E_SCENE_CAMERA_RANGE', 'camera.speaker.outro', 'outro must be "hold" (stay on the last speaker) or "wide" (back to the base view)'); else so.outro = sp.outro; }
    const half = background.config?.views?.half;   // the room's own waist-up view when it has one (data-driven), else a plain 2x lens
    let shot = half ? Object.fromEntries(CAMERA_VIEW_KEYS.map((k) => [k, half[k]])) : { zoom: 1, lens: 2 };
    if (sp.shot !== undefined) {
      if (typeof sp.shot === 'string') { try { const rv = roomView(sp.shot, background.config.views, background.bg3d); shot = Object.fromEntries(CAMERA_VIEW_KEYS.map((k) => [k, rv[k]])); } catch (e) { err('E_SCENE_ROOM', 'camera.speaker.shot', e.message); } }
      else if (isObj(sp.shot) && keysOk(sp.shot, CAMERA_VIEW_KEYS, 'camera.speaker.shot')) { shot = {}; for (const k of CAMERA_VIEW_KEYS) if (sp.shot[k] !== undefined) shot[k] = num(sp.shot[k], CAMERA_DEFAULTS[k], ...CAMERA_VIEW_RANGES[k], `camera.speaker.shot.${k}`, 'E_SCENE_CAMERA_RANGE'); }
      else if (!isObj(sp.shot)) err('E_SCENE_SCHEMA', 'camera.speaker.shot', 'shot must be a room view name or {x, y, zoom, pitch, yaw, lens}');
    }
    bail();
    camera.keys = speakerKeys(lines.map((l) => ({ speaker: l.speaker, start: l.start, end: l.end })), camera.base, { ...so, shot });
  }
  bail();

  const camera2d = live2d ? planLive2dCamera(body.camera2d, byId, lines, err) : null;
  bail();
  const speakersWithLines = new Set(lines.map((l) => l.speaker));
  for (const a of actors) if (!speakersWithLines.has(a.id)) warn('E_SCENE_ACTOR_SILENT', `actors.${a.id}`, `actor "${a.id}" has no lines (no speech track)`);
  if (live2d) {
    for (const a of actors) {
      const guards = a.caps?.outfitMotionGuards;
      if (!guards || !Object.keys(guards).length) continue;
      for (const act of a.actions || []) {
        for (const [outfit, blocked] of Object.entries(guards)) {
          if ((a.expr?.[outfit] ?? 0) > 0 && Array.isArray(blocked) && blocked.includes(act.name)) {
            warn('W_SCENE_OUTFIT_MOTION', `actors[${a.idx}].actions`, `actor "${a.id}" outfit "${outfit}" may clip with motion "${act.name}"`);
          }
        }
      }
    }
    lines.forEach((l, i) => {
      if (!l.action) return;
      const who = byId.get(l.speaker);
      const guards = who?.caps?.outfitMotionGuards;
      if (!guards) return;
      const effective = { ...who.expr, ...l.expr };
      for (const [outfit, blocked] of Object.entries(guards)) {
        if ((effective[outfit] ?? 0) > 0 && Array.isArray(blocked) && blocked.includes(l.action)) {
          warn('W_SCENE_OUTFIT_MOTION', `timeline[${i}].action`, `actor "${l.speaker}" outfit "${outfit}" may clip with motion "${l.action}"`);
        }
      }
    });
  }
  const scene = {
    schema: SCENE_SCHEMA, canvas: { ...canvas, orientation }, pre, post, gain, background, layout: { template: tpl, orientation },
    actors: actors.map((a) => ({ id: a.id, name: a.name, ...(live2d ? { live2d: a.live2d } : { vrm: a.vrm }), idle: a.idle, expr: a.expr, place: place[a.id], ...(lookOf.has(a.id) && { look: lookOf.get(a.id) }), ...(a.move.length && { move: a.move }), ...(a.animations.length && { animations: a.animations }), ...(a.actions.length && { actions: a.actions }) })),
    timeline: lines.map((l) => ({ id: l.id, speaker: l.speaker, audio: l.audio, text: l.text, start: l.start, end: l.end, dur: l.dur, rate: l.rate, expr: l.expr, action: l.action, ...(l.to && { to: l.to }) })),
    highlight, nameplate, ...(live2d && { backend: 'live2d' }), ...(camera2d && { camera2d }), ...(background.bg3d && { view }), ...(filter && { filter }), ...(camera && isDynamic(camera) && { camera: { mode: cameraMode, base: camera.base, keys: camera.keys, ...(camera.focusHeight !== undefined && { focusHeight: camera.focusHeight }) } }), speechDur, frames, videoSec: +videoSec.toFixed(3),
  };
  return { scene, warnings };
}

function checkExpr(e, caps, path, err) {
  if (e === undefined) return {};
  if (!isObj(e)) { err('E_SCENE_SCHEMA', path, 'expr must be an object {expressionId: weight 0..1}'); return {}; }
  const out = {};
  for (const [id, w] of Object.entries(e).slice(0, 20)) {
    if (!EXPR_RE.test(id) || (caps && !caps.expressions.includes(id))) { err('E_SCENE_EXPR_UNKNOWN', `${path}.${id}`, `unknown expression "${id}"${caps ? ` (have: ${caps.expressions.join(', ')})` : ''}`); continue; }
    if (typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 1) { err('E_SCENE_SCHEMA', `${path}.${id}`, 'expression weight must be a number in [0, 1]'); continue; }
    const levels = caps?.expressionLevels?.[id];
    if (Array.isArray(levels) && !levels.some((v) => Math.abs(v - w) < 1e-6)) {
      err('E_SCENE_SCHEMA', `${path}.${id}`, `unsupported expression weight ${w} for "${id}" (supported: [${levels.join(', ')}])`);
      continue;
    }
    out[id] = w;
  }
  return out;
}

/** Per-frame plan. envelopes: {actorId: (t)=>0..1} (each from that speaker's own track). Stateless: frame(i) depends on i only. */
export function buildFramePlan(scene, envelopes, vowels = null) {
  const { fps, } = scene.canvas, pre = scene.pre, R = SCENE_LIMITS.resetAfter;
  const per = new Map(scene.actors.map((a) => [a.id, { a, lines: scene.timeline.filter((l) => l.speaker === a.id), events: [], actions: [] }]));
  for (const st of per.values()) {
    const { a, lines, events } = st;
    events.push({ t: -Infinity, map: { ...a.expr } });                       // the actor's default face
    lines.forEach((l, k) => {
      events.push({ t: l.start, map: { ...a.expr, ...l.expr } });
      const next = lines[k + 1]?.start ?? Infinity;
      if (l.end + R < next) events.push({ t: l.end + R, map: { ...a.expr } }); // back to the default face shortly after the line (unless the next line starts first)
    });
    events.sort((x, y) => x.t - y.t);
    st.actions = [...(a.actions || []), ...lines.filter(l => l.action).map(l => ({ t: l.start, name: l.action }))].sort((x, y) => x.t - y.t);
  }
  const look = scene.actors.some((a) => a.look) ? buildLookSegments(scene) : null;       // {actorId: [{t, target}]}: when each actor looks at whom (a function of the timeline only)
  const idxAt = (st, t) => { let k = 0; for (let j = 0; j < st.events.length; j++) if (st.events[j].t <= t + 1e-9) k = j; else break; return k; };
  const frame = (i) => {
    const t = frameTime(i, fps, pre), tp = i === 0 ? -Infinity : frameTime(i - 1, fps, pre), out = {};
    let speaker = null, best = 0.5;
    for (const [id, st] of per) {
      const a = activation(st.lines, t, scene.highlight);
      if (a > best) { best = a; speaker = id; }
      const f = { mouth: Math.max(0, Math.min(1, (envelopes[id] ? envelopes[id](t) : 0) * scene.gain)), hl: a };
      if (vowels?.[id]) f.vowel = Math.max(-1, Math.min(1, vowels[id](t)));
      const k = idxAt(st, t);
      if (i === 0 || k !== idxAt(st, tp)) f.expr = st.events[k].map;
      const acts = st.actions.filter(a => a.t <= t + 1e-9 && a.t > tp + 1e-9).map(a => a.name);
      if (acts.length) f.acts = acts;
      if (look?.[id]) {
        const at = (offset) => lookFrame(look[id], t - offset, st.a.look.easeMs / 1000);
        const lk = at(0);
        if (lk) f.look = lk;
        // Sample the same debounced track; never delay speech, action or camera clocks.
        if (st.a.live2d) {
          f.headLook = at(0.10);
          f.bodyLook = at(0.19);
        }
      }
      out[id] = f;
    }
    return { i, t, speaker, actors: out };
  };
  return { frames: scene.frames, fps, pre, frame };
}

/** Rough numbers for /scenes/validate. Software-rendered runs are 10-100x slower and say nothing about the 3090.
 *  vram: {modelMiB(vrmFile) -> MiB, fixedMiB} — per-model sizes come from vram-estimate.mjs (file-based, x0.6..x1.5). */
export function estimate(scene, vram = { modelMiB: () => 400, fixedMiB: 120 }) {
  const n = scene.actors.length, models = scene.actors.map((a) => vram.modelMiB(a.vrm, a.live2d));
  return { frames: scene.frames, videoSec: scene.videoSec, ...(scene.backend !== 'live2d' && { estSec: Math.round(7 + 20 + scene.frames * (0.065 + 0.012 * (n - 1))) }), estVramMiB: Math.round(vram.fixedMiB + models.reduce((s, x) => s + x, 0)),
    note: scene.backend === 'live2d' ? 'estVramMiB uses a conservative per-actor allowance; no Live2D GPU render-time measurement yet' : 'estSec extrapolates /jobs logs (0.056-0.076 s/frame single actor) and estVramMiB comes from the VRM files (x0.6..x1.5); neither is a measurement of /scenes on the 3090' };
}
