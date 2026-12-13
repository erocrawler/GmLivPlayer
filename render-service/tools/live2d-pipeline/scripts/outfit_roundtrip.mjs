#!/usr/bin/env node
// Offline check of the outfit switch  worn -> draped -> worn  on a built model (PurismCore, no browser, no network).
//   node outfit_roundtrip.mjs <model.moc3> <configs/<key>.json>
// For every outfit in the config (param P, hide [..], show [..]) and for several elbow bends, on ONE model instance:
//   A = default pose (P = 0)      B = same pose with P = 1      C = P back to 0
// Asserts  A: hide parts opaque, show parts hidden;  B: the opposite;  C == A bit for bit (opacities and vertex positions of
// every drawable) - so switching back shows the same (new) sleeve, nothing is left over from the other outfit.
// Also asserts that at least one sleeve drawable (arm_*_upper* / arm_*_lower*) is visible in each state.
// Exit code 0 = OK.  PurismCore: LIVE2D_PURISM_CORE or <repo>/render-service/live2d/Core/purismcore.js.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.resolve(process.env.LIVE2D_PURISM_CORE || path.join(HERE, '..', '..', '..', 'live2d', 'Core', 'purismcore.js'));
const [, , mocPath, cfgPath] = process.argv;
if (!mocPath || !cfgPath) { console.error('usage: outfit_roundtrip.mjs <model.moc3> <configs/key.json>'); process.exit(2); }
if (!fs.existsSync(CORE)) { console.error(`PurismCore not found at ${CORE}; set LIVE2D_PURISM_CORE`); process.exit(2); }
const CFG = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const ctx = { console, setTimeout, clearTimeout, URL, WebAssembly, TextDecoder, TextEncoder, performance, crypto: webcrypto, fetch,
  Uint8Array, Int32Array, Float32Array, ArrayBuffer, DataView, Math, Date, Promise, Error, Object, Array, Number, String, Boolean };
ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync(CORE, 'utf8'), ctx);
await new Promise((r) => setTimeout(r, 400));
const P = ctx.PurismCore;
const buf = fs.readFileSync(mocPath);
const model = P.Model.fromMoc(P.Moc.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
const pr = model.parameters;
const pid = Array.from({ length: pr.count }, (_, i) => pr.ids[i]);
const set = (id, v) => { const i = pid.indexOf(id); assert.ok(i >= 0, `unknown parameter ${id}`); pr.values[i] = v; };
const snap = () => {
  model.update();
  const dr = model.drawables, out = {};
  for (let i = 0; i < dr.count; i++) out[dr.ids[i]] = { op: dr.opacities[i], pos: Array.from(dr.vertexPositions[i]) };
  return out;
};
const sleeve = (id) => /^arm_[RL]_(upper|lower)/.test(id);
const outfits = Object.entries(CFG.outfits || {});
assert.ok(outfits.length, 'config has no outfits: nothing to check');
let checks = 0;
for (const [alias, od] of outfits) {
  for (const bend of [0, 0.5, 0.82, 1, -1]) {
    for (const side of ['R', 'L']) {
      for (const [k, v] of Object.entries(model.__defaults ??= Object.fromEntries(pid.map((id, i) => [id, pr.defaultValues[i]])))) set(k, v);
      set(`ParamArm${side}Elbow`, bend);
      set(od.param, 0); const A = snap();
      set(od.param, 1); const B = snap();
      set(od.param, 0); const C = snap();
      for (const id of od.hide) { assert.equal(A[id].op, 1, `${alias} A hide ${id}`); assert.equal(B[id].op, 0, `${alias} B hide ${id}`); }
      for (const id of od.show) { assert.equal(A[id].op, 0, `${alias} A show ${id}`); assert.equal(B[id].op, 1, `${alias} B show ${id}`); }
      for (const id of Object.keys(A)) {
        assert.equal(C[id].op, A[id].op, `${alias} bend ${bend}${side}: ${id} opacity differs after switching back`);
        assert.deepEqual(C[id].pos, A[id].pos, `${alias} bend ${bend}${side}: ${id} vertices differ after switching back`);
      }
      assert.ok(Object.keys(A).some((id) => sleeve(id) && A[id].op > 0), `${alias}: no sleeve visible in the default outfit`);
      assert.ok(Object.keys(B).some((id) => sleeve(id) && B[id].op > 0), `${alias}: no sleeve visible in the switched outfit`);
      const visA = Object.keys(A).filter((id) => sleeve(id) && A[id].op > 0).sort().join(',');
      if (bend === 0 && side === 'R') console.log(`${alias}: default sleeves [${visA}] -> switched [${Object.keys(B).filter((id) => sleeve(id) && B[id].op > 0).sort().join(',')}] -> back [${Object.keys(C).filter((id) => sleeve(id) && C[id].op > 0).sort().join(',')}]`);
      checks++;
    }
  }
}
console.log(`OK: outfit round trip, ${checks} bend/side combinations, back state identical to the default state`);
