// The checked reading of a job's / scene's `filter` (post-processing, fx.js). ONE definition for both endpoints: server.mjs (/jobs) and scene-plan.mjs (/scenes)
// import it, so the names, the keys and the strength range cannot drift apart. Pure; throws Error(message) — the caller turns that into its own 400 / E_SCENE_FILTER.
// "blue-night" or {preset, bloom, dof, dofRange, grade, outline, bgBlur, sparkle}: each strength is a multiplier of the preset (1 = preset, 0 = that effect off).
// Absent / null / false = no filter (the old pipeline, untouched). fx.js holds the presets themselves.
export const FILTERS = ['blue-night'];
export const FILTER_KEYS = ['preset', 'bloom', 'dof', 'dofRange', 'grade', 'outline', 'bgBlur', 'sparkle'];
export const FILTER_STRENGTH = [0, 2];
/** num(v, default, lo, hi, name) -> number (throws): the caller's own number reader, so /jobs keeps its lenient one and /scenes its strict one */
export function parseFilter(f, num) {
  if (f === undefined || f === null || f === false) return null;
  const o = typeof f === 'string' ? { preset: f } : f;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('filter must be a preset name or an object');
  for (const k of Object.keys(o)) if (!FILTER_KEYS.includes(k)) throw new Error(`unknown filter key "${k}" (have: ${FILTER_KEYS.join(', ')})`);
  const preset = o.preset === undefined ? 'blue-night' : o.preset;
  if (!FILTERS.includes(preset)) throw new Error(`unknown filter preset "${preset}" (have: ${FILTERS.join(', ')})`);
  const r = { preset };
  for (const k of FILTER_KEYS.slice(1)) if (o[k] !== undefined) r[k] = num(o[k], 1, FILTER_STRENGTH[0], FILTER_STRENGTH[1], `filter.${k}`);
  return r;
}
