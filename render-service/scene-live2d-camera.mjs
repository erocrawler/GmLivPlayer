// Flat Live2D camera: absolute shot keys in scene time (t=0 is first audio).
// Defaults keep both actors in frame until the first speaker starts.
export function planLive2dCamera(input, byId, lines, err) {
  if (input === undefined) return null;
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  const root = 'camera2d';
  const validKeys = (obj, keys, path) => {
    for (const k of Object.keys(obj)) if (!keys.includes(k))
      err('E_SCENE_SCHEMA', `${path}.${k}`, `unknown camera2d field "${k}"`);
  };
  const range = (v, fallback, lo, hi, path) => {
    if (v === undefined && fallback !== undefined) return fallback;
    if (!Number.isFinite(v) || v < lo || v > hi) {
      err('E_SCENE_CAMERA_RANGE', path, `expected a number in [${lo}, ${hi}]`);
      return fallback ?? lo;
    }
    return v;
  };
  if (!object(input)) { err('E_SCENE_SCHEMA', root, 'camera2d must be an object'); return null; }
  if (input.mode === 'speaker') {
    validKeys(input, ['mode', 'zoom', 'dur', 'outro'], root);
    const zoom = range(input.zoom, 1.8, 1, 3, 'camera2d.zoom');
    const dur = range(input.dur, 0, 0, 3, 'camera2d.dur');
    if (input.outro !== undefined && !['wide', 'hold'].includes(input.outro))
      err('E_SCENE_SCHEMA', 'camera2d.outro', 'outro must be wide or hold');
    const keys = [];
    for (const l of lines) {
      if (keys.at(-1)?.focus === l.speaker) continue;
      const key = { t: l.start, focus: l.speaker, zoom, dur };
      if (keys.at(-1)?.t === key.t) keys.pop();
      keys.push(key);
    }
    if (input.outro !== 'hold' && keys.length)
      keys.push({ t: Math.max(...lines.map(l => l.end)), focus: null, zoom: 1, dur });
    for (let i = 0; i < keys.length - 1; i++) keys[i].dur = Math.min(dur, keys[i+1].t - keys[i].t);
    return { mode: 'speaker', keys };
  }
  validKeys(input, ['keys'], root);
  if (!Array.isArray(input.keys) || input.keys.length < 1 || input.keys.length > 100) {
    err('E_SCENE_SCHEMA', 'camera2d.keys', 'give between 1 and 100 keys or use mode: speaker');
    return null;
  }
  const keys = [];
  input.keys.forEach((k, i) => {
    const p = `camera2d.keys[${i}]`;
    if (!object(k)) { err('E_SCENE_SCHEMA', p, 'key must be {t, focus, zoom?, dur?}'); return; }
    validKeys(k, ['t', 'focus', 'zoom', 'dur'], p);
    const t = range(k.t, undefined, -10, 600, `${p}.t`);
    if (k.focus !== null && (typeof k.focus !== 'string' || !byId.has(k.focus)))
      err('E_SCENE_CAMERA_TARGET', `${p}.focus`, 'use an actor id or null for the wide shot');
    const zoom = range(k.zoom, k.focus === null ? 1 : 1.8, 1, 3, `${p}.zoom`);
    if (k.focus === null && zoom !== 1) err('E_SCENE_CAMERA_RANGE', `${p}.zoom`, 'wide shot requires zoom 1');
    const dur = range(k.dur, 0, 0, 3, `${p}.dur`);
    const prev = keys.at(-1);
    if (prev && (t <= prev.t || t < prev.t + prev.dur - 1e-9))
      err('E_SCENE_CAMERA_TIME', `${p}.t`, 'keys must be in strictly increasing order and must not overlap');
    keys.push({ t, focus: k.focus, zoom, dur });
  });
  return { mode: 'manual', keys };
}
