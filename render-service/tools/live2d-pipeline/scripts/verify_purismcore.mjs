#!/usr/bin/env node
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.LIVE2D_ROOT || path.join(SCRIPT_DIR, '..'));
const WORK = path.resolve(process.env.LIVE2D_WORK || ROOT);
const CHAR = (process.env.LIVE2D_CHAR || 'arona').toLowerCase();
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'configs', `${CHAR}.json`), 'utf8'));
const NAME = CFG.name;

// PurismCore: LIVE2D_PURISM_CORE overrides; default = <repo>/render-service/live2d/Core/purismcore.js, derived from this
// file's location (render-service/tools/live2d-pipeline/scripts/ -> ../../../live2d/Core/purismcore.js).
const PURISM_PATH = path.resolve(process.env.LIVE2D_PURISM_CORE || path.join(SCRIPT_DIR, '..', '..', '..', 'live2d', 'Core', 'purismcore.js'));
if (!fs.existsSync(PURISM_PATH)) {
  console.error(`verify_purismcore: PurismCore not found at ${PURISM_PATH}\n` +
    '  Set LIVE2D_PURISM_CORE=<path to purismcore.js> (it ships in render-service/live2d/Core/purismcore.js).');
  process.exit(2);
}
const DIST = path.resolve(WORK, CFG.dist_dir);
const LANDMARKS = path.resolve(WORK, CFG.parts_dir, 'landmarks.json');
const VERIFY = path.resolve(WORK, CFG.verify_dir);

function checkMotion3(text, known) {
  const m = JSON.parse(text);
  const fin = (x) => typeof x === 'number' && Number.isFinite(x);
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.Version !== 3) throw new Error('Version must be 3');
  const me = m.Meta;
  if (!me || typeof me !== 'object' || Array.isArray(me)) throw new Error('Meta missing');
  if (!fin(me.Duration) || me.Duration <= 0 || me.Duration > 120) throw new Error('bad Duration');
  if (!fin(me.Fps) || me.Fps <= 0 || me.Fps > 240) throw new Error('bad Fps');
  if (typeof me.Loop !== 'boolean') throw new Error('Loop must be boolean');
  if (!Array.isArray(m.Curves) || !m.Curves.length || m.Curves.length > 2000) throw new Error('bad Curves');
  if (me.CurveCount !== m.Curves.length) throw new Error(`CurveCount ${me.CurveCount} != ${m.Curves.length}`);
  let seg = 0;
  let pt = 0;
  const unknown = [];
  for (const c of m.Curves) {
    if (!['Parameter', 'PartOpacity', 'Model'].includes(c.Target)) throw new Error(`bad Target ${c.Target}`);
    const S = c.Segments;
    if (!Array.isArray(S) || S.length < 2 || !S.every(fin)) throw new Error('bad Segments');
    pt++;
    let i = 2;
    while (i < S.length) {
      const t = S[i];
      seg++;
      if (t === 1) {
        if (i + 7 > S.length) throw new Error('truncated bezier');
        pt += 3;
        i += 7;
      } else if (t === 0 || t === 2 || t === 3) {
        if (i + 3 > S.length) throw new Error('truncated segment');
        pt += 1;
        i += 3;
      } else {
        throw new Error(`bad segment type ${t}`);
      }
    }
    if (known && c.Target === 'Parameter' && !known.params.has(c.Id)) unknown.push(c.Id);
  }
  if (me.TotalSegmentCount !== seg) throw new Error(`TotalSegmentCount ${me.TotalSegmentCount} != ${seg}`);
  if (me.TotalPointCount !== pt) throw new Error(`TotalPointCount ${me.TotalPointCount} != ${pt}`);
  if (unknown.length) throw new Error(`unknown motion curve params: ${unknown.join(', ')}`);
  return { duration: me.Duration, fps: me.Fps, curves: m.Curves.length, seg, pt };
}

function evalCurve(S, t) {
  let t0 = S[0];
  let v0 = S[1];
  if (t <= t0) return v0;
  let i = 2;
  while (i < S.length) {
    const type = S[i];
    if (type === 1) {
      const c1t = S[i + 1], c1v = S[i + 2];
      const c2t = S[i + 3], c2v = S[i + 4];
      const t1 = S[i + 5], v1 = S[i + 6];
      if (t <= t1 || i + 7 >= S.length) {
        if (t >= t1) return v1;
        let lo = 0, hi = 1;
        for (let k = 0; k < 40; k++) {
          const u = 0.5 * (lo + hi);
          const om = 1 - u;
          const bt = om * om * om * t0 + 3 * om * om * u * c1t + 3 * om * u * u * c2t + u * u * u * t1;
          if (bt < t) lo = u;
          else hi = u;
        }
        const u = 0.5 * (lo + hi);
        const om = 1 - u;
        return om * om * om * v0 + 3 * om * om * u * c1v + 3 * om * u * u * c2v + u * u * u * v1;
      }
      t0 = t1;
      v0 = v1;
      i += 7;
    } else {
      const t1 = S[i + 1], v1 = S[i + 2];
      if (t <= t1 || i + 3 >= S.length) {
        if (t >= t1) return v1;
        if (type === 0) return v0 + (v1 - v0) * ((t - t0) / Math.max(1e-9, t1 - t0));
        if (type === 2) return v0;
        if (type === 3) return v1;
      }
      t0 = t1;
      v0 = v1;
      i += 3;
    }
  }
  return v0;
}

function sampleMotion(motionJson, t, heldOverrides = null) {
  const out = {};
  for (const c of motionJson.Curves) {
    if (c.Target === 'Parameter') out[c.Id] = evalCurve(c.Segments, t);
  }
  if (heldOverrides) {
    for (const [k, v] of heldOverrides.entries()) out[k] = v;
  }
  return out;
}

function loadPurismCore() {
  return new Promise((resolve, reject) => {
    const code = fs.readFileSync(PURISM_PATH, 'utf8');
    const ctx = {
      console, setTimeout, clearTimeout, URL, WebAssembly, TextDecoder, TextEncoder,
      performance, crypto: webcrypto, fetch, Uint8Array, Int32Array, Float32Array, ArrayBuffer,
      DataView, Math, Date, Promise, Error, Object, Array, Number, String, Boolean,
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.runInNewContext(code, ctx);
    setTimeout(() => {
      try {
        assert.ok(ctx.PurismCore && ctx.PurismCore.Version.csmGetVersion() > 0, 'PurismCore failed to init');
        resolve(ctx.PurismCore);
      } catch (e) {
        reject(e);
      }
    }, 300);
  });
}

function snapshotModel(model, paramsSummary) {
  const dr = model.drawables;
  const drawables = [];
  for (let i = 0; i < dr.count; i++) {
    drawables.push({
      id: dr.ids[i],
      renderOrder: model.renderOrders[i],
      opacity: +dr.opacities[i].toFixed(4),
      masks: Array.from(dr.masks[i]),
      positions: Array.from(dr.vertexPositions[i]).map((v) => +v.toFixed(6)),
      uvs: Array.from(dr.vertexUvs[i]).map((v) => +v.toFixed(6)),
      indices: Array.from(dr.indices[i]),
    });
  }
  return { params: paramsSummary, drawables };
}

function evaluatePose(model, pIds, pDefaults, overrides) {
  for (let i = 0; i < pDefaults.length; i++) model.parameters.values[i] = pDefaults[i];
  for (const [pid, val] of Object.entries(overrides)) {
    const pi = pIds.indexOf(pid);
    assert.ok(pi >= 0, `Unknown param ${pid}`);
    model.parameters.values[pi] = val;
  }
  model.update();
  assert.equal(model.getLastError(), 0, `PurismCore update error: ${model.getLastError()}`);
  return snapshotModel(model, overrides);
}

// Simulate the player's step(): reset defaults -> apply me() weighted expressions -> overwrite auto-blink & mouth!
function evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, activeWeights, extraOverrides = {}) {
  for (let i = 0; i < pDefaults.length; i++) model.parameters.values[i] = pDefaults[i];

  // Same as the player's me() loop across active weighted expressions
  for (const [alias, weight] of Object.entries(activeWeights)) {
    if (weight <= 0) continue;
    const def = expDefs[alias];
    assert.ok(def, `Missing exp3 definition for ${alias}`);
    for (const p of def.Parameters || []) {
      const pi = pIds.indexOf(p.Id);
      assert.ok(pi >= 0, `${alias}: unknown param ${p.Id}`);
      const cur = model.parameters.values[pi];
      if (p.Blend === 'Multiply') {
        model.parameters.values[pi] = cur * (1.0 + (p.Value - 1.0) * weight);
      } else if (p.Blend === 'Overwrite') {
        model.parameters.values[pi] = cur + (p.Value - cur) * weight;
      } else {
        model.parameters.values[pi] = cur + p.Value * weight;
      }
    }
  }

  // Clamp within model bounds
  for (let i = 0; i < pIds.length; i++) {
    model.parameters.values[i] = Math.max(pMins[i], Math.min(pMaxs[i], model.parameters.values[i]));
  }

  // Forced post-expression runtime overrides matching render-live2d (auto-blink + lip sync!)
  const blinkOpen = extraOverrides.blinkOpen ?? 1.0;
  model.parameters.values[pIds.indexOf('ParamEyeLOpen')] = blinkOpen;
  model.parameters.values[pIds.indexOf('ParamEyeROpen')] = blinkOpen;
  model.parameters.values[pIds.indexOf('ParamMouthOpenY')] = extraOverrides.mouthOpen ?? 0.0;
  for (const [k, v] of Object.entries(extraOverrides)) {
    if (k === 'blinkOpen' || k === 'mouthOpen') continue;
    const pi = pIds.indexOf(k);
    assert.ok(pi >= 0, `Unknown extra param ${k}`);
    model.parameters.values[pi] = v;
  }

  model.update();
  assert.equal(model.getLastError(), 0, `Expression PurismCore error: ${model.getLastError()}`);
  const summary = { weights: activeWeights, ...extraOverrides };
  return snapshotModel(model, summary);
}

async function main() {
  const refs = JSON.parse(fs.readFileSync(path.join(DIST, `${NAME}.model3.json`), 'utf8')).FileReferences;
  const assets = [
    refs.Moc, refs.Physics, refs.DisplayInfo,
    ...refs.Textures,
    ...refs.Expressions.map(({ File }) => File),
    ...Object.values(refs.Motions).flatMap((entries) => entries.map(({ File }) => File)),
  ];
  for (const asset of assets) {
    assert.ok(asset && fs.statSync(path.resolve(DIST, asset), { throwIfNoEntry: false })?.isFile(),
      `missing bundle asset: ${asset}`);
  }
  const P = await loadPurismCore();
  const mocBuf = fs.readFileSync(path.resolve(DIST, refs.Moc));
  const ab = mocBuf.buffer.slice(mocBuf.byteOffset, mocBuf.byteOffset + mocBuf.byteLength);
  const moc = P.Moc.fromArrayBuffer(ab);
  assert.ok(moc, 'Moc.fromArrayBuffer returned null');
  const model = P.Model.fromMoc(moc);
  assert.ok(model, 'Model.fromMoc returned null');

  model.update();
  assert.equal(model.getLastError(), 0, `Initial update error: ${model.getLastError()}`);

  const expectedParams = [
    'ParamAngleX', 'ParamAngleY', 'ParamAngleZ',
    'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamBreath',
    'ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile',
    'ParamEyeBallX', 'ParamEyeBallY',
    'ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle',
    'ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthWobble', 'ParamCheek',
    'ParamEyeHide', 'ParamEyeCircle', 'ParamEyeStar', 'ParamEyeJitome',
    'ParamEyeSmileArc', 'ParamEyeRelaxed', 'ParamEyeHau', 'ParamEyeSpiral',
    'ParamEyeSad', 'ParamEyeCry', 'ParamAngryPuff', 'ParamSweat', 'ParamGloom',
    'ParamArmRShoulder', 'ParamArmRElbow', 'ParamHandRWrist', 'ParamHandRForm',
    'ParamArmLShoulder', 'ParamArmLElbow', 'ParamHandLWrist', 'ParamHandLForm',
    'ParamHairFront', 'ParamHairSide', 'ParamHairBack', 'ParamHaloFloat',
  ];
  // Outfit parameters (config "outfits") are appended after the standard contract by build_live2d.py
  const OUTFITS = CFG.outfits || {};
  for (const od of Object.values(OUTFITS)) expectedParams.push(od.param);
  const pIds = Array.from(model.parameters.ids);
  assert.deepEqual(pIds, expectedParams, `Parameter list mismatch (${pIds.length})`);
  const pDefaults = Array.from(model.parameters.defaultValues);
  const pMins = Array.from(model.parameters.minimumValues);
  const pMaxs = Array.from(model.parameters.maximumValues);
  // Enforce invariant parameter contract defaults/ranges + appended ParamOutfit* constraints
  const pIndex = Object.fromEntries(pIds.map((id, i) => [id, i]));
  for (const [id, minV, maxV, defV] of [
    ['ParamAngleX', -30, 30, 0], ['ParamAngleY', -30, 30, 0], ['ParamAngleZ', -30, 30, 0],
    ['ParamBodyAngleX', -10, 10, 0], ['ParamBodyAngleY', -10, 10, 0], ['ParamBodyAngleZ', -10, 10, 0],
    ['ParamEyeLOpen', 0, 1, 1], ['ParamEyeROpen', 0, 1, 1],
    ['ParamMouthOpenY', 0, 1, 0], ['ParamMouthForm', -1, 1, 0],
    ['ParamArmRShoulder', -1, 1, 0], ['ParamArmRElbow', -1, 1, 0],
    ['ParamArmLShoulder', -1, 1, 0], ['ParamArmLElbow', -1, 1, 0],
  ]) {
    const idx = pIndex[id];
    assert.ok(idx !== undefined, `missing core parameter ${id}`);
    assert.equal(pMins[idx], minV, `${id} min`);
    assert.equal(pMaxs[idx], maxV, `${id} max`);
    assert.equal(pDefaults[idx], defV, `${id} default`);
  }
  for (let idx = 46; idx < pIds.length; idx++) {
    const oid = pIds[idx];
    assert.match(oid, /^ParamOutfit[A-Z][A-Za-z0-9_]*$/, `non-core param ${oid} must use ParamOutfit* naming`);
    assert.equal(pMins[idx], 0, `${oid} min`);
    assert.equal(pMaxs[idx], 1, `${oid} max`);
    assert.equal(pDefaults[idx], 0, `${oid} default`);
  }

  const dr = model.drawables;
  const dIds = Array.from(dr.ids);
  const ro = Array.from(model.renderOrders);
  const byRo = dIds.map((id, i) => ({ id, ro: ro[i] })).sort((a, b) => a.ro - b.ro).map((x) => x.id);
  // Full-sleeve mode (default) draws body_torso at full_sleeve.draw_order.torso (516 = over the whole arm, 510 = legacy place).
  const FS = CFG.full_sleeve || {};
  const fsOn = FS.enabled !== false;
  const torsoDo = fsOn ? Number((FS.draw_order || {}).torso ?? 516) : null;
  const expectedOrder = CFG.part_specs
    .map(([name, d]) => [name, name === 'body_torso' && fsOn ? torsoDo : d])
    .sort((a, b) => a[1] - b[1])
    .map((x) => x[0]);
  assert.deepEqual(byRo, expectedOrder, `Unexpected render order:\n got: ${byRo.join(', ')}\n exp: ${expectedOrder.join(', ')}`);

  const idxOf = (id) => dIds.indexOf(id);
  assert.deepEqual(Array.from(dr.masks[idxOf('eye_L_iris')]), [idxOf('eye_L_sclera')], 'eye_L_iris mask mismatch');
  assert.deepEqual(Array.from(dr.masks[idxOf('eye_R_iris')]), [idxOf('eye_R_sclera')], 'eye_R_iris mask mismatch');
  assert.deepEqual(Array.from(dr.masks[idxOf('eye_L_star')]), [idxOf('eye_L_sclera')], 'eye_L_star mask mismatch');
  assert.deepEqual(Array.from(dr.masks[idxOf('eye_R_star')]), [idxOf('eye_R_sclera')], 'eye_R_star mask mismatch');

  // Neutral parent-relative limb bounds check
  const landmarks = JSON.parse(fs.readFileSync(LANDMARKS, 'utf8'));
  const [W, H] = landmarks.canvas;
  const pxToModel = (px, py) => [(px - W * 0.5) / W, (H * 0.5 - py) / W];
  const boundsFromFrame = (frame, id) => {
    const pos = frame.drawables.find((d) => d.id === id).positions;
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (let j = 0; j < pos.length; j += 2) {
      if (pos[j] < minX) minX = pos[j];
      if (pos[j] > maxX) maxX = pos[j];
      if (pos[j + 1] < minY) minY = pos[j + 1];
      if (pos[j + 1] > maxY) maxY = pos[j + 1];
    }
    return { minX, maxX, minY, maxY };
  };
  const opOf = (frame, id) => frame.drawables.find((d) => d.id === id).opacity;

  const neutralFrame = evaluatePose(model, pIds, pDefaults, {});
  for (const id of ['body_torso', 'head_face', 'arm_R_upper', 'arm_R_lower', 'hand_R_open', 'arm_L_upper', 'arm_L_lower', 'hand_L_open']) {
    const box = landmarks.bboxes[id];
    const [expMinX, expMaxY] = pxToModel(box[0], box[1]);
    const [expMaxX, expMinY] = pxToModel(box[2], box[3]);
    const b = boundsFromFrame(neutralFrame, id);
    const sleevePiece = fsOn && /^arm_[RL]_(upper|lower)$/.test(id);
    if (sleevePiece) continue;  // checked below as one surface per arm
    for (const [k, got, exp] of [['minX', b.minX, expMinX], ['maxX', b.maxX, expMaxX], ['minY', b.minY, expMinY], ['maxY', b.maxY, expMaxY]]) {
      assert.ok(Math.abs(got - exp) < 0.015, `${id}.${k}=${got.toFixed(4)} off from ${exp.toFixed(4)}`);
    }
  }
  if (fsOn) {
    // The sleeve is built from generated art (possibly trimmed or mirrored), so
    // the old raw-art bbox is not the expected bounds of the emitted mesh.
    const sleeveBounds = JSON.parse(fs.readFileSync(path.join(VERIFY, 'full_sleeve', 'neutral_bounds.json'), 'utf8'));
    for (const id of ['arm_R_upper', 'arm_R_lower', 'arm_L_upper', 'arm_L_lower',
      ...Object.entries(CFG.extra_parts || {}).filter(([, spec]) => /^sleeve_(?:cuff_)?[RL]$/.test(spec.bind)).map(([name]) => name)]) {
      const b = boundsFromFrame(neutralFrame, id);
      const [ox, oy] = pxToModel(...landmarks[`shoulder_${id.split("_")[1]}_pivot`]);
      for (const k of ['minX', 'maxX', 'minY', 'maxY']) {
        const expected = sleeveBounds[id]?.[k] + (k.endsWith("X") ? ox : oy);
        assert.ok(Number.isFinite(expected) && Math.abs(b[k] - expected) < 0.015,
          `${id}.${k}=${b[k].toFixed(4)} off from emitted mesh bounds ${expected}`);
      }
    }
  }
  console.log(`${pIds.length} params, ${dIds.length} drawables, masks, and neutral limb geometry verified.`);

  // Validate all motion3.json files with server.mjs checkMotion3 rules
  const cdi = JSON.parse(fs.readFileSync(path.join(DIST, `${NAME}.cdi3.json`), 'utf8'));
  const known = { params: new Set((cdi.Parameters || []).map((p) => p.Id)) };
  const motionDir = path.join(DIST, 'motions');
  const motions = {};
  for (const f of fs.readdirSync(motionDir).sort()) {
    if (!f.endsWith('.motion3.json')) continue;
    const raw = fs.readFileSync(path.join(motionDir, f), 'utf8');
    checkMotion3(raw, known);
    motions[f.replace('.motion3.json', '')] = JSON.parse(raw);
  }

  // Evaluate motion sequences & N() hold-map coexistence
  const seqSpecs = {
    idle: [0.0, 1.0, 2.0, 3.0, 4.5, 6.0],
    hand_wave: [0.0, 0.45, 0.70, 1.00, 1.30, 1.60, 2.15, 2.80],
    pointing: [0.0, 0.25, 0.45, 1.05, 1.75, 2.25, 2.60],
    hand_wave_left: [0.0, 1.00, 2.80],
    pointing_left: [0.0, 1.05, 2.60],
  };
  for (const actionName of ['hand_wave', 'pointing']) {
    const m = motions[actionName];
    const held = new Map(Object.entries(sampleMotion(m, m.Meta.Duration)));
    const sampled = seqSpecs.idle.map((t) => sampleMotion(motions.idle, t, held));
    for (const pid of ['ParamBodyAngleZ', 'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamAngleX', 'ParamBreath']) {
      const vals = sampled.map((s) => s[pid]);
      assert.ok(Math.max(...vals) - Math.min(...vals) > 0.05, `idle ${pid} froze after ${actionName}`);
    }
  }

  for (const [name, motion] of Object.entries(motions)) {
    seqSpecs[name] ??= [0, .25, .5, .75, 1].map(f => f * motion.Meta.Duration);
  }
  const evaluatedSeqs = {};
  for (const [mname, times] of Object.entries(seqSpecs)) {
    evaluatedSeqs[mname] = times.map((t) => ({ t, ...evaluatePose(model, pIds, pDefaults, sampleMotion(motions[mname], t)) }));
  }
  assert.equal(opOf(evaluatedSeqs.pointing[3], 'hand_R_point'), 1.0);
  assert.equal(opOf(evaluatedSeqs.pointing[3], 'hand_R_open'), 0.0);
  assert.equal(opOf(evaluatedSeqs.pointing[3], 'hand_R_palm'), 0.0);
  // hand_wave: at t=1.00 the main hand must be the open palm (Form=-1), nothing else
  assert.equal(opOf(evaluatedSeqs.hand_wave[3], 'hand_R_palm'), 1.0);
  assert.equal(opOf(evaluatedSeqs.hand_wave[3], 'hand_R_open'), 0.0);
  assert.equal(opOf(evaluatedSeqs.hand_wave[3], 'hand_R_point'), 0.0);
  assert.equal(opOf(evaluatedSeqs.hand_wave_left[1], 'hand_L_palm'), 1.0);
  assert.equal(opOf(evaluatedSeqs.hand_wave_left[1], 'hand_L_open'), 0.0);
  assert.equal(opOf(evaluatedSeqs.pointing_left[1], 'hand_L_point'), 1.0);
  assert.equal(opOf(evaluatedSeqs.pointing_left[1], 'hand_L_palm'), 0.0);
  // rest (t=0 and end): relaxed hand only
  for (const [mn, idx] of [['hand_wave', 0], ['hand_wave', 7], ['pointing', 0], ['pointing', 6]]) {
    assert.equal(opOf(evaluatedSeqs[mn][idx], 'hand_R_open'), 1.0, `${mn}[${idx}] relaxed hand not restored`);
  }
  // no motion frame may show two hand poses of the same hand at once above 1.0 total
  for (const [mn, frames] of Object.entries(evaluatedSeqs)) {
    for (const fr of frames) {
      for (const sd of ['R', 'L']) {
        const tot = ['open', 'point', 'palm'].map((v) => opOf(fr, `hand_${sd}_${v}`)).reduce((a, b) => a + b, 0);
        assert.ok(tot > 0.99 && tot < 1.01, `${mn} t=${fr.t} hand_${sd} opacity sum ${tot}`);
      }
    }
  }

  for (const [alias, od] of Object.entries(CFG.outfits || {})) {
    const blocked = new Set(od.blocks_motions || []);
    for (const [name, times] of Object.entries(seqSpecs)) {
      for (const t of times) {
        for (const v of blocked.has(name) ? [0] : [0, 1]) {
          const fr = evaluatePose(model, pIds, pDefaults, {...sampleMotion(motions[name], t), [od.param]: v});
          for (const id of od.hide) assert.equal(opOf(fr, id), 1 - v, `${alias} ${name} ${t}: ${id}`);
          for (const id of od.show) assert.equal(opOf(fr, id), v, `${alias} ${name} ${t}: ${id}`);
        }
      }
    }
  }
  console.log(`Sampled ${Object.keys(evaluatedSeqs).length} motions and verified drawable gating in supported outfits.`);
  // Load & verify the generated model config (20 expression aliases)
  const cfg = JSON.parse(fs.readFileSync(path.join(DIST, `${NAME}.config.json`), 'utf8'));
  const expDefs = {};
  for (const [alias, info] of Object.entries(cfg.expressions)) {
    expDefs[alias] = JSON.parse(fs.readFileSync(path.join(DIST, info.file), 'utf8'));
  }
  const expAliases = Object.keys(expDefs).sort();
  const outfitAliases = Object.keys(CFG.outfits || {});
  const N_EXPR = 20 + outfitAliases.length;
  assert.equal(expAliases.length, N_EXPR, `Expected ${N_EXPR} expressions in config, got ${expAliases.length}`);
  assert.deepEqual([...(cfg.outfits || [])].sort(), [...outfitAliases].sort(), 'config outfits list');
  const binaryAliases = new Set(['hauEyes', 'surprised', 'roundEyes', 'smileEyes', 'spiralEyes', 'wobbleMouth', ...outfitAliases]);
  for (const alias of expAliases) {
    assert.deepEqual(
      cfg.expressions[alias].levels,
      binaryAliases.has(alias) ? [0, 1] : [0, 0.5, 1],
      `${alias} expression levels`,
    );
  }
  console.log(`Loaded ${N_EXPR} expressions from ${NAME}.config.json:`, expAliases.join(', '));

  // Evaluate EVERY expression individually (with forced auto-blink ParamEyeL/ROpen=1.0 simulation!)
  const evaluatedExprs = { neutral: neutralFrame };
  for (const alias of expAliases) {
    evaluatedExprs[alias] = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { [alias]: 1.0 }, { blinkOpen: 1.0 });
  }

  // Strict semantic assertions on key requested expressions
  // Outfit swaps: weight 0 & 1 plus step-switch at 0.49 vs 0.51 (zero cross-fade), plus blocksMotions propagation
  for (const [alias, od] of Object.entries(CFG.outfits || {})) {
    for (const n of od.show) { assert.equal(opOf(evaluatedExprs[alias], n), 1.0, `${alias}: ${n} shown`); assert.equal(opOf(neutralFrame, n), 0.0, `neutral: ${n} hidden`); }
    for (const n of od.hide) { assert.equal(opOf(evaluatedExprs[alias], n), 0.0, `${alias}: ${n} hidden`); assert.equal(opOf(neutralFrame, n), 1.0, `neutral: ${n} shown`); }
    const stepOff = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { [alias]: 0.49 }, {});
    const stepOn = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { [alias]: 0.51 }, {});
    for (const n of od.show) {
      assert.equal(opOf(stepOff, n), 0.0, `${alias} @0.49: ${n} hidden`);
      assert.equal(opOf(stepOn, n), 1.0, `${alias} @0.51: ${n} shown`);
    }
    for (const n of od.hide) {
      assert.equal(opOf(stepOff, n), 1.0, `${alias} @0.49: ${n} shown`);
      assert.equal(opOf(stepOn, n), 0.0, `${alias} @0.51: ${n} hidden`);
    }
    if (Array.isArray(od.blocks_motions)) {
      const expectedBlocked = od.blocks_motions.filter((m) => Object.hasOwn(cfg.motions || {}, m));
      assert.deepEqual(cfg.expressions[alias].blocksMotions || [], expectedBlocked, `${alias} blocksMotions`);
    }
  }
  assert.equal(opOf(evaluatedExprs.surprised, 'eye_L_circle'), 1.0);
  assert.equal(opOf(evaluatedExprs.surprised, 'eye_R_circle'), 1.0);
  assert.equal(opOf(evaluatedExprs.surprised, 'eye_L_sclera'), 0.0);
  assert.equal(opOf(evaluatedExprs.surprised, 'eye_L_iris'), 0.0);
  assert.equal(opOf(evaluatedExprs.surprised, 'eye_L_lashes'), 0.0);

  assert.equal(opOf(evaluatedExprs.roundEyes, 'eye_L_circle'), 1.0);
  assert.equal(opOf(evaluatedExprs.roundEyes, 'eye_L_sclera'), 0.0);

  assert.equal(opOf(evaluatedExprs.starEyes, 'eye_L_star'), 1.0);
  assert.equal(opOf(evaluatedExprs.starEyes, 'eye_R_star'), 1.0);
  assert.equal(opOf(evaluatedExprs.starEyes, 'eye_L_iris'), 1.0);
  assert.equal(opOf(evaluatedExprs.starEyes, 'eye_L_sclera'), 1.0);

  for (const jAlias of ['jitome', 'jitomeEyes']) {
    assert.equal(opOf(evaluatedExprs[jAlias], 'eye_L_lashes'), 1.0);
    assert.equal(opOf(evaluatedExprs[jAlias], 'eye_R_lashes'), 1.0);
    assert.equal(opOf(evaluatedExprs[jAlias], 'eye_L_jitome'), 0.0);
    assert.equal(opOf(evaluatedExprs[jAlias], 'eye_L_sclera'), 1.0);
  }

  assert.equal(opOf(evaluatedExprs.sweat, 'fx_sweat'), 1.0);
  assert.equal(opOf(evaluatedExprs.cry, 'eye_L_tears_cry'), 1.0);
  assert.equal(opOf(evaluatedExprs.cry, 'eye_L_tears_sad'), 1.0);
  assert.equal(opOf(evaluatedExprs.sad, 'eye_L_tears_sad'), 1.0);
  assert.equal(opOf(evaluatedExprs.relaxed, 'eye_L_lashes'), 1.0);
  assert.equal(opOf(evaluatedExprs.relaxed, 'eye_R_lashes'), 1.0);
  assert.equal(opOf(evaluatedExprs.relaxed, 'eye_L_relaxed'), 0.0);

  for (const [alias, layer] of [['smileEyes', 'eye_L_smile_arc'], ['hauEyes', 'eye_L_hau'], ['spiralEyes', 'eye_L_spiral']]) {
    assert.equal(opOf(evaluatedExprs[alias], layer), 1.0);
    assert.equal(opOf(evaluatedExprs[alias], 'eye_L_sclera'), 0.0);
    assert.equal(opOf(evaluatedExprs[alias], 'eye_L_iris'), 0.0);
    assert.equal(opOf(evaluatedExprs[alias], 'eye_L_lashes'), 0.0);
  }

  // Assert graded [0, 0.5, 1] expressions keep single crisp lashes at 0.5
  for (const alias of ['relaxed', 'jitome']) {
    const mid = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { [alias]: 0.5 }, {});
    assert.equal(opOf(mid, 'eye_L_lashes'), 1.0, `${alias} @0.5 eye_L_lashes`);
    assert.equal(opOf(mid, 'eye_R_lashes'), 1.0, `${alias} @0.5 eye_R_lashes`);
    assert.equal(opOf(mid, 'eye_L_relaxed'), 0.0, `${alias} @0.5 eye_L_relaxed`);
    assert.equal(opOf(mid, 'eye_L_jitome'), 0.0, `${alias} @0.5 eye_L_jitome`);
  }

  // Assert binary step-switch [0, 0.24, 0.26, 1] swaps cleanly without ghosting
  for (const [alias, overlay] of [['hauEyes', 'eye_L_hau'], ['surprised', 'eye_L_circle'], ['smileEyes', 'eye_L_smile_arc'], ['spiralEyes', 'eye_L_spiral']]) {
    const off = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { [alias]: 0.24 }, {});
    assert.equal(opOf(off, 'eye_L_sclera'), 1.0, `${alias} @0.24 sclera`);
    assert.equal(opOf(off, 'eye_L_lashes'), 1.0, `${alias} @0.24 lashes`);
    assert.equal(opOf(off, overlay), 0.0, `${alias} @0.24 ${overlay}`);
    for (const w of [0.26, 0.5]) {
      const on = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { [alias]: w }, {});
      assert.equal(opOf(on, 'eye_L_sclera'), 0.0, `${alias} @${w} sclera`);
      assert.equal(opOf(on, 'eye_L_iris'), 0.0, `${alias} @${w} iris`);
      assert.equal(opOf(on, 'eye_L_lashes'), 0.0, `${alias} @${w} lashes`);
      assert.equal(opOf(on, overlay), 1.0, `${alias} @${w} ${overlay}`);
    }
  }
  const wobOff = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { wobbleMouth: 0.24 }, {});
  assert.equal(opOf(wobOff, 'mouth_closed'), 1.0);
  assert.equal(opOf(wobOff, 'mouth_wobble'), 0.0);
  for (const w of [0.26, 0.5]) {
    const wobOn = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { wobbleMouth: w }, {});
    assert.equal(opOf(wobOn, 'mouth_closed'), 0.0, `wobbleMouth @${w} mouth_closed`);
    assert.equal(opOf(wobOn, 'mouth_wobble'), 1.0, `wobbleMouth @${w} mouth_wobble`);
  }

  // Assert angry cheek puff actually widens head_face geometry significantly beyond neutral
  assert.equal(opOf(evaluatedExprs.angry, 'cheek_puff'), 1.0);
  const neutFaceW = boundsFromFrame(neutralFrame, 'head_face').maxX - boundsFromFrame(neutralFrame, 'head_face').minX;
  const angryFaceW = boundsFromFrame(evaluatedExprs.angry, 'head_face').maxX - boundsFromFrame(evaluatedExprs.angry, 'head_face').minX;
  assert.ok(angryFaceW - neutFaceW > 0.015, `angry head_face width gain too small: ${(angryFaceW - neutFaceW).toFixed(4)}`);

  // Assert wobbleMouth hides mouth_closed at rest and transitions cleanly to mouth_open while talking
  assert.equal(opOf(evaluatedExprs.wobbleMouth, 'mouth_wobble'), 1.0);
  assert.equal(opOf(evaluatedExprs.wobbleMouth, 'mouth_closed'), 0.0);
  const wobbleTalking = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, { wobbleMouth: 1.0 }, { mouthOpen: 0.7 });
  assert.ok(opOf(wobbleTalking, 'mouth_open') > 0.8);
  assert.equal(opOf(wobbleTalking, 'mouth_wobble'), 0.0);

  // Evaluate 6 realistic prod combinations & talking tests
  const comboSpecs = [
    ['happy_smileEyes', { happy: 1.0, smileEyes: 1.0 }, {}],
    ['starEyes_talk', { starEyes: 1.0 }, { mouthOpen: 0.75 }],
    ['angry_talk', { angry: 1.0 }, { mouthOpen: 0.65 }],
    ['surprised_talk', { surprised: 1.0 }, { mouthOpen: 0.85 }],
    ['sweat_talk', { sweat: 1.0 }, { mouthOpen: 0.65 }],
    ['jitome_gaze_side', { jitome: 1.0 }, { ParamEyeBallX: -0.75, ParamEyeBallY: 0.15, ParamAngleX: 12 }],
  ];
  const evaluatedCombos = {};
  for (const [cname, weights, extras] of comboSpecs) {
    evaluatedCombos[cname] = evaluateExpressions(model, pIds, pDefaults, pMins, pMaxs, expDefs, weights, extras);
  }
  console.log(`All ${N_EXPR} expressions + 6 multi-expression/talking combos verified in PurismCore.`);

  const posesSpec = [
    ['hand_wave_peak', sampleMotion(motions.hand_wave, 1.00)],
    ['hand_wave_peak2', sampleMotion(motions.hand_wave, 1.30)],
    ['pointing_peak', sampleMotion(motions.pointing, 1.05)],
    ['pointing_left_peak', sampleMotion(motions.pointing_left, 1.05)],
    ['hand_wave_left_peak', sampleMotion(motions.hand_wave_left, 1.00)],
    ['look_right', { ParamAngleX: 24, ParamBodyAngleX: 6, ParamEyeBallX: 0.85, ParamHairFront: 0.4, ParamHairBack: -0.4 }],
    ['look_left', { ParamAngleX: -24, ParamBodyAngleX: -6, ParamEyeBallX: -0.85, ParamHairFront: -0.4, ParamHairBack: 0.4 }],
    ['happy_blush', { ParamCheek: 1.0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0, ParamEyeHide: 1.0, ParamEyeSmileArc: 1.0, ParamMouthForm: 1.0, ParamMouthOpenY: 0.4 }],
    ['talk_open', { ParamMouthOpenY: 1.0, ParamBreath: 0.7, ParamMouthForm: 0.5 }],
  ];
  const posesOut = { neutral: neutralFrame };
  for (const [poseName, overrides] of posesSpec) {
    posesOut[poseName] = evaluatePose(model, pIds, pDefaults, overrides);
  }

  fs.mkdirSync(VERIFY, { recursive: true });
  fs.writeFileSync(path.join(VERIFY, 'purismcore_motions.json'), JSON.stringify({ canvas: model.canvasinfo, sequences: evaluatedSeqs }));
  fs.writeFileSync(path.join(VERIFY, 'purismcore_poses.json'), JSON.stringify({ canvas: model.canvasinfo, poses: posesOut }));
  fs.writeFileSync(path.join(VERIFY, 'purismcore_expressions.json'), JSON.stringify({ canvas: model.canvasinfo, expressions: evaluatedExprs, combos: evaluatedCombos }));
  console.log('Saved purismcore_motions.json, purismcore_poses.json, and purismcore_expressions.json.');

  model.release();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
