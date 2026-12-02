import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { parseFilter, FILTERS, FILTER_KEYS } from '../fx-config.mjs';
import { validateScene, SceneValidationError, buildFramePlan } from '../scene-plan.mjs';
import { fakeCtx, duo } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// the /jobs reading as it was BEFORE it moved to fx-config.mjs (server.mjs validate() at a1c6a96): the shared one must answer exactly alike for /jobs
const lenient = (v, d, lo, hi, name) => { const x = v === undefined ? d : +v; if (!Number.isFinite(x) || x < lo || x > hi) throw new Error(`${name} must be in [${lo}, ${hi}]`); return x; };
const legacy = (f) => {
  const FILTERS_ = ['blue-night'], KEYS = ['preset', 'bloom', 'dof', 'dofRange', 'grade', 'outline', 'bgBlur', 'sparkle'];
  if (f === undefined || f === null || f === false) return null; const o = typeof f === 'string' ? { preset: f } : f;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('filter must be a preset name or an object');
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) throw new Error(`unknown filter key "${k}" (have: ${KEYS.join(', ')})`);
  const preset = o.preset === undefined ? 'blue-night' : o.preset; if (!FILTERS_.includes(preset)) throw new Error(`unknown filter preset "${preset}" (have: ${FILTERS_.join(', ')})`);
  const r = { preset }; for (const k of KEYS.slice(1)) if (o[k] !== undefined) r[k] = lenient(o[k], 1, 0, 2, `filter.${k}`); return r;
};
const run = (fn, f) => { try { return { ok: fn(f) }; } catch (e) { return { err: e.message }; } };

test('/jobs filter reading moved to fx-config.mjs without changing a single answer (values and messages)', () => {
  const inputs = [undefined, null, false, 'blue-night', 'nope', 5, [], {}, { preset: 'blue-night' }, { preset: 'x' }, { bloom: 0.5, dof: 2, dofRange: 0, grade: 1.5, outline: 0, bgBlur: 1, sparkle: 0.2 }, { bloom: 3 }, { bloom: -1 }, { bloom: '1.5' }, { bloom: 'a' }, { bloom: NaN }, { wat: 1 }, { preset: 'blue-night', _P: {} }, true, 0];
  for (const f of inputs) assert.deepEqual(run((x) => parseFilter(x, lenient), f), run(legacy, f), JSON.stringify(f));
});
test('server.mjs uses the shared reading (no private preset list left to drift from /scenes)', () => {
  const src = fs.readFileSync(path.join(here, '../server.mjs'), 'utf8');
  assert.match(src, /from '\.\/fx-config\.mjs'/); assert.doesNotMatch(src, /FILTER_KEYS\s*=/); assert.doesNotMatch(src, /const FILTERS\s*=/);
  assert.match(fs.readFileSync(path.join(here, '../scene-plan.mjs'), 'utf8'), /from '\.\/fx-config\.mjs'/);
  assert.deepEqual(FILTERS, ['blue-night']); assert.deepEqual(FILTER_KEYS.slice(0, 3), ['preset', 'bloom', 'dof']);
});

const codes = (body) => { try { validateScene(body, fakeCtx()); return []; } catch (e) { assert.ok(e instanceof SceneValidationError, String(e)); return e.errors.map((x) => `${x.code}@${x.path}`); } };
test('/scenes filter: same names and keys as /jobs; a preset name or an object; absent / null / false = no filter and nothing in the scene', () => {
  assert.deepEqual(validateScene(duo({ filter: 'blue-night' }), fakeCtx()).scene.filter, { preset: 'blue-night' });
  assert.deepEqual(validateScene(duo({ filter: { bloom: 0.5, dof: 0, sparkle: 2 } }), fakeCtx()).scene.filter, { preset: 'blue-night', bloom: 0.5, dof: 0, sparkle: 2 });
  assert.deepEqual(validateScene(duo({ filter: {} }), fakeCtx()).scene.filter, { preset: 'blue-night' });
  for (const f of [undefined, null, false]) assert.equal(validateScene(duo({ filter: f }), fakeCtx()).scene.filter, undefined);
  const old = validateScene(duo(), fakeCtx()).scene; assert.equal('filter' in old, false, 'an old script carries no filter key');
});
test('/scenes filter errors: E_SCENE_FILTER, strict types (a string number is refused here), range [0,2], unknown key / preset, path names the key', () => {
  assert.deepEqual(codes(duo({ filter: 'sepia' })), ['E_SCENE_FILTER@filter']); assert.deepEqual(codes(duo({ filter: { preset: 'sepia' } })), ['E_SCENE_FILTER@filter']);
  assert.deepEqual(codes(duo({ filter: { glow: 1 } })), ['E_SCENE_FILTER@filter']); assert.deepEqual(codes(duo({ filter: [] })), ['E_SCENE_FILTER@filter']); assert.deepEqual(codes(duo({ filter: 7 })), ['E_SCENE_FILTER@filter']);
  assert.deepEqual(codes(duo({ filter: { bloom: 2.5 } })), ['E_SCENE_FILTER@filter.bloom']); assert.deepEqual(codes(duo({ filter: { dof: -0.1 } })), ['E_SCENE_FILTER@filter.dof']);
  assert.deepEqual(codes(duo({ filter: { grade: '1' } })), ['E_SCENE_FILTER@filter.grade'], 'scenes are strict about types, like the rest of arona-scene/1');
  assert.deepEqual(codes(duo({ filter: { bloom: 2, dof: 0, grade: 1 } })), [], 'the ends of the range are in');
  assert.deepEqual(codes(duo({ filter: { bloom: null } })), ['E_SCENE_FILTER@filter.bloom']);
});
test('a filter never reaches the frame plan: the per-frame data is the same with and without it (the page applies it after drawing)', () => {
  const env = { a: () => 0.3, b: () => 0.2 }, p0 = buildFramePlan(validateScene(duo(), fakeCtx()).scene, env), p1 = buildFramePlan(validateScene(duo({ filter: { bloom: 1.5 } }), fakeCtx()).scene, env);
  assert.equal(p0.frames, p1.frames); for (const i of [0, 7, 30]) assert.equal(JSON.stringify(p0.frame(i)), JSON.stringify(p1.frame(i)));
});
test('fx.js stays ONE file for both pages: render.html and render-scene.html both import it, and nothing else defines installFx', () => {
  const read = (f) => fs.readFileSync(path.join(here, '..', f), 'utf8');
  assert.match(read('render.html'), /import\('\/fx\.js'\)/); assert.match(read('render-scene.html'), /import\('\/fx\.js'\)/);
  for (const f of fs.readdirSync(path.join(here, '..')).filter((x) => /\.(m?js|html)$/.test(x))) if (f !== 'fx.js') assert.doesNotMatch(read(f), /function installFx|const installFx/, f);
});
