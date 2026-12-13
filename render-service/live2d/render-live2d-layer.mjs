// Each actor runs the existing frame-stepped bundle in its own same-origin realm.
// Keep the shipped /jobs page and its bundle byte-for-byte unchanged. The hooks
// below are isolated to this iframe and the parent never imports them.
import { createIdleDirector, idleAxes, applyIdle } from './idle-director.mjs';
import { createBlinkDirector, stepBlinkDirector } from './blink-envelope.mjs';

try {
  window.Live2DCubismCore = window.PurismCore;
  const core = window.PurismCore;
  if (!core?.Model) throw new Error('PurismCore is unavailable');

  const stage = document.getElementById('stage');
  const getContext = stage.getContext.bind(stage);
  const seed = new URLSearchParams(location.search).get('seed') || '0';
  const blink = createBlinkDirector(seed);
  // Scene seeds are "layerIndex:actorId"; reordering layers must not change idle.
  const idle = createIdleDirector(seed.replace(/^\d+:/, ''));
  let idlePose;
  let gl, inStep = false, turn = null, lastPose = null, curMouth = 0, curVowel = 0, curBlink = null;
  stage.getContext = (name, options) => {
    const context = getContext(name, options);
    if (name === 'webgl2' && context && gl !== context) {
      gl = context;
      const clearColor = gl.clearColor.bind(gl);
      // Only the actor's on-screen framebuffer becomes transparent. The
      // bundle's own mask buffers keep their clear values and blending math.
      gl.clearColor = (r, g, b, a) => inStep && gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === null
        ? clearColor(0, 0, 0, 0) : clearColor(r, g, b, a);
      stage.addEventListener('webglcontextlost', () => { window.err = 'actor WebGL context lost'; });
    }
    return context;
  };

  const aliases = { bodyYaw: ['ParamBodyAngleX', 'BodyAngleX'], yaw: ['ParamAngleX', 'AngleX'], pitch: ['ParamAngleY', 'AngleY'],
    eye: ['ParamEyeBallX', 'EyeBallX'], eyeY: ['ParamEyeBallY', 'EyeBallY'], mouth: ['ParamMouthOpenY'] };
  const findParam = (p, ids) => ids.map((id) => p.ids.indexOf(id)).find((i) => i >= 0) ?? -1;
  const BINARY_SWAP_PARAMS = ['ParamEyeHide', 'ParamEyeCircle', 'ParamEyeHau', 'ParamEyeSmileArc', 'ParamEyeSpiral', 'ParamMouthWobble'];
  const indices = new WeakMap(), baseUpdate = core.Model.prototype.update;
  core.Model.prototype.update = function () {
    if (!inStep) return baseUpdate.call(this);
    const p = this.parameters;
    let meta = indices.get(this);
    if (!meta) {
      meta = {
        axes: Object.keys(idleAxes).map(id => [id, findParam(p, ['Param' + id, id])]).filter(([, i]) => i >= 0),
        turn: Object.fromEntries(Object.entries(aliases).map(([k, ids]) => [k, findParam(p, ids)])),
        binary: BINARY_SWAP_PARAMS.map((id) => p.ids.indexOf(id)).filter((i) => i >= 0),
        outfits: p.ids.map((id, i) => (/^ParamOutfit/.test(id) ? i : -1)).filter((i) => i >= 0),
        mouthForm: findParam(p, ['ParamMouthForm', 'MouthForm']),
        eyeL: findParam(p, ['ParamEyeLOpen', 'EyeLOpen']),
        eyeR: findParam(p, ['ParamEyeROpen', 'EyeROpen']),
      };
      indices.set(this, meta);
    }
    // Snap binary art-eye/mouth swap parameters at 0.25 and ParamOutfit* swaps at 0.5 so even
    // un-rebuilt .moc3 models switch crisply without mid-fade ghosting; graded facial params stay continuous.
    const restored = [];
    const setTemp = (i, v) => {
      if (i < 0) return;
      const clamped = Math.min(p.maximumValues[i], Math.max(p.minimumValues[i], v));
      restored.push([i, p.values[i]]);
      p.values[i] = clamped;
    };
    for (const bi of meta.binary) {
      const value = p.values[bi];
      const snapped = value >= 0.25 ? 1 : 0;
      if (snapped !== value) { restored.push([bi, value]); p.values[bi] = snapped; }
    }
    for (const oi of meta.outfits) {
      const value = p.values[oi];
      const snapped = value >= 0.5 ? 1 : 0;
      if (snapped !== value) { restored.push([oi, value]); p.values[oi] = snapped; }
    }
    // motionState reflects auto-return to idle inside this very step.
    applyIdle(p, meta.axes, idlePose, window.motionState(), window.baseLoop(), setTemp);
    if (curBlink) {
      setTemp(meta.eyeL, curBlink.eyeL);
      setTemp(meta.eyeR, curBlink.eyeR);
    }
    if (meta.mouthForm >= 0 && curMouth > 0.05 && Math.abs(curVowel) > 1e-4) {
      setTemp(meta.mouthForm, p.values[meta.mouthForm] + curVowel * curMouth * 0.75);
    }
    // Overlay small 2D looks just for the Core evaluation. Never write back
    // into the motion queue or change the actual mouth curve on either actor.
    for (const [k, i] of Object.entries(meta.turn)) {
      if (i < 0 || !turn?.[k]) continue;
      setTemp(i, p.values[i] + turn[k]);
    }
    lastPose = Object.fromEntries(Object.entries(meta.turn).filter(([, i]) => i >= 0).map(([k, i]) => [k, +p.values[i].toFixed(4)]));
    if (meta.mouthForm >= 0) lastPose.mouthForm = +p.values[meta.mouthForm].toFixed(4);
    try { return baseUpdate.call(this); }
    finally { for (let k = restored.length - 1; k >= 0; k--) p.values[restored[k][0]] = restored[k][1]; }
  };

  window.stepLayer = ({ mouth, vowel = 0, dt, turn: look }) => {
    if (window.err) throw new Error(window.err);
    if (!window.ready || !gl) throw new Error('actor is not ready');
    inStep = true; turn = look; lastPose = null;
    curMouth = Math.max(0, Math.min(1, Number(mouth) || 0));
    curVowel = Math.max(-1, Math.min(1, Number(vowel) || 0));
    idlePose = idle(dt);
    curBlink = stepBlinkDirector(blink, dt);
    try {
      const res = window.step(mouth, dt);
      return { ...res, eye: +Math.min(curBlink.eyeL, curBlink.eyeR).toFixed(4), pose: lastPose };
    } finally { inStep = false; turn = null; curMouth = 0; curVowel = 0; curBlink = null; }
  };
  window.disposeLayer = () => gl?.getExtension('WEBGL_lose_context')?.loseContext();
  await import('./live2d-assets/render-live2d-mLkFVdhR.js');
} catch (error) {
  window.err = String(error.message || error);
}
