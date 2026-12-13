#!/usr/bin/env node
// Dump every drawable of a .moc3 (positions, uvs, indices, opacity, render order) and the parameter table as seen by
// PurismCore for one parameter pose.
//   node dump_drawables.mjs <model.moc3> <out.json> [params-json]
// params-json: '{"ParamArmRElbow":1,"ParamAngleX":20}' (also readable from env PARAMS).  Positions are model units
// (canvas width = 1.0, y up): px = x * W + W/2, py = H/2 - y * W.
// PurismCore: LIVE2D_PURISM_CORE or <repo>/render-service/live2d/Core/purismcore.js.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.resolve(process.env.LIVE2D_PURISM_CORE || path.join(HERE, '..', '..', '..', 'live2d', 'Core', 'purismcore.js'));
const [, , mocPath, outPath, paramsArg] = process.argv;
if (!mocPath || !outPath) { console.error('usage: dump_drawables.mjs <model.moc3> <out.json> [params-json]'); process.exit(2); }
if (!fs.existsSync(CORE)) { console.error(`PurismCore not found at ${CORE}; set LIVE2D_PURISM_CORE`); process.exit(2); }
const ctx = { console, setTimeout, clearTimeout, URL, WebAssembly, TextDecoder, TextEncoder, performance, crypto: webcrypto, fetch,
  Uint8Array, Int32Array, Float32Array, ArrayBuffer, DataView, Math, Date, Promise, Error, Object, Array, Number, String, Boolean };
ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync(CORE, 'utf8'), ctx);
await new Promise((r) => setTimeout(r, 400));
const P = ctx.PurismCore;
const buf = fs.readFileSync(mocPath);
const model = P.Model.fromMoc(P.Moc.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
const pr = model.parameters;
const ids = Array.from({ length: pr.count }, (_, i) => pr.ids[i]);
for (const [k, v] of Object.entries(JSON.parse(paramsArg || process.env.PARAMS || '{}'))) {
  const i = ids.indexOf(k);
  if (i < 0) { console.error(`unknown parameter ${k}`); process.exit(2); }
  pr.values[i] = v;
}
model.update();
const dr = model.drawables;
const out = { params: ids.map((id, i) => ({ id, def: pr.defaultValues[i], min: pr.minimumValues[i], max: pr.maximumValues[i] })), drawables: [] };
for (let i = 0; i < dr.count; i++) {
  out.drawables.push({ id: dr.ids[i], ro: model.renderOrders[i], op: dr.opacities[i], pos: Array.from(dr.vertexPositions[i]),
    uv: Array.from(dr.vertexUvs[i]), idx: Array.from(dr.indices[i]), masks: Array.from(dr.masks[i]) });
}
fs.writeFileSync(outPath, JSON.stringify(out));
