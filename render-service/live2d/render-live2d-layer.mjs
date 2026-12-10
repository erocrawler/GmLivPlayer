// Each actor runs the existing frame-stepped bundle in its own same-origin realm.
// Keep the shipped /jobs page and its bundle byte-for-byte unchanged. The hooks
// below are isolated to this iframe and the parent never imports them.
try {
  window.Live2DCubismCore = window.PurismCore;
  const core = window.PurismCore;
  if (!core?.Model) throw new Error('PurismCore is unavailable');

  const stage = document.getElementById('stage');
  const getContext = stage.getContext.bind(stage);
  let gl, inStep = false, turn = null, lastPose = null;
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

  const aliases = { yaw: ['ParamAngleX', 'AngleX'], pitch: ['ParamAngleY', 'AngleY'],
    eye: ['ParamEyeBallX', 'EyeBallX'], eyeY: ['ParamEyeBallY', 'EyeBallY'], mouth: ['ParamMouthOpenY'] };
  const BINARY_SWAP_PARAMS = ['ParamEyeHide', 'ParamEyeCircle', 'ParamEyeHau', 'ParamEyeSmileArc', 'ParamEyeSpiral', 'ParamMouthWobble'];
  const indices = new WeakMap(), baseUpdate = core.Model.prototype.update;
  core.Model.prototype.update = function () {
    if (!inStep) return baseUpdate.call(this);
    const p = this.parameters;
    let meta = indices.get(this);
    if (!meta) {
      meta = {
        turn: Object.fromEntries(Object.entries(aliases).map(([k, ids]) => [k, ids.map((id) => p.ids.indexOf(id)).find((i) => i >= 0) ?? -1])),
        binary: BINARY_SWAP_PARAMS.map((id) => p.ids.indexOf(id)).filter((i) => i >= 0),
      };
      indices.set(this, meta);
    }
    // Snap binary art-eye/mouth swap parameters at 0.25 so even un-rebuilt .moc3 models
    // switch crisply without mid-fade ghosting; graded facial params remain continuous.
    const restored = [];
    for (const bi of meta.binary) {
      const value = p.values[bi];
      const snapped = value >= 0.25 ? 1 : 0;
      if (snapped !== value) { restored.push([bi, value]); p.values[bi] = snapped; }
    }
    // Overlay small 2D looks just for the Core evaluation. Never write back
    // into the motion queue or change the actual mouth curve on either actor.
    for (const [k, i] of Object.entries(meta.turn)) {
      if (i < 0 || !turn?.[k]) continue;
      const value = p.values[i];
      const next = Math.min(p.maximumValues[i], Math.max(p.minimumValues[i], value + turn[k]));
      restored.push([i, value]); p.values[i] = next;
    }
    lastPose = Object.fromEntries(Object.entries(meta.turn).filter(([, i]) => i >= 0).map(([k, i]) => [k, +p.values[i].toFixed(4)]));
    try { return baseUpdate.call(this); }
    finally { for (const [i, value] of restored) p.values[i] = value; }
  };

  window.stepLayer = ({ mouth, dt, turn: look }) => {
    if (window.err) throw new Error(window.err);
    if (!window.ready || !gl) throw new Error('actor is not ready');
    inStep = true; turn = look; lastPose = null;
    try { return { ...window.step(mouth, dt), pose: lastPose }; }
    finally { inStep = false; turn = null; }
  };
  window.disposeLayer = () => gl?.getExtension('WEBGL_lose_context')?.loseContext();
  await import('./live2d-assets/render-live2d-mLkFVdhR.js');
} catch (error) {
  window.err = String(error.message || error);
}
