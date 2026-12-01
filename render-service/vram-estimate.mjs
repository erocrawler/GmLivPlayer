// vram-estimate: a no-GPU estimate of what one VRM costs on the GPU, from the file alone (GLB JSON + picture headers).
// textures: w*h*4 bytes * 4/3 (mip chain) per image; geometry: every accessor of every mesh primitive (attributes, indices, morph targets) at its stored size
// (three.js keeps them as GPU buffers as stored; morph targets are packed in a float texture of the same size). Sum = the model-dependent part.
// It is an ESTIMATE (x0.6 .. x1.5): the 3090 has never been asked. Used by /scenes to size the VRAM gate per scene and by tools/vram-estimate.mjs.
import fs from 'node:fs';
function glb(file) { const fd = fs.openSync(file, 'r'), h = Buffer.alloc(20); fs.readSync(fd, h, 0, 20, 0); const jl = h.readUInt32LE(12), jb = Buffer.alloc(jl); fs.readSync(fd, jb, 0, jl, 20); return { fd, json: JSON.parse(jb.toString()), bin: 20 + jl + 8 }; }
function size(fd, off, len) { const b = Buffer.alloc(Math.min(len, 65536)); fs.readSync(fd, b, 0, b.length, off);
  if (b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.readUInt16BE(0) === 0xffd8) for (let i = 2; i + 9 < b.length;) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + b.readUInt16BE(i + 2); }
  return null; }
const CT = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }, NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
export function estimate(file) {
  const { fd, json: j, bin } = glb(file); let tex = 0, imgs = 0, unknown = 0;
  for (const im of j.images || []) { const bv = j.bufferViews[im.bufferView]; const wh = bv && size(fd, bin + (bv.byteOffset || 0), bv.byteLength); if (!wh) { unknown++; continue; } tex += wh[0] * wh[1] * 4 * 4 / 3; imgs++; }
  const acc = new Set(); let verts = 0, targets = 0;
  for (const m of j.meshes || []) for (const p of m.primitives || []) { for (const a of Object.values(p.attributes || {})) acc.add(a); if (p.indices !== undefined) acc.add(p.indices); for (const t of p.targets || []) { targets++; for (const a of Object.values(t)) acc.add(a); } verts += j.accessors[p.attributes.POSITION]?.count || 0; }
  let geo = 0; for (const a of acc) { const x = j.accessors[a]; geo += x.count * CT[x.componentType] * NC[x.type]; }
  fs.closeSync(fd); const MiB = (b) => +(b / 1048576).toFixed(1);
  return { file: file.split('/').pop(), images: imgs, imagesUnread: unknown, vertices: verts, morphTargets: targets, texturesMiB: MiB(tex), geometryMiB: MiB(geo), modelMiB: MiB(tex + geo) };
}

/** peak GPU MiB for a scene: the fixed part (Chromium GPU process, one GL context, the drawing buffer, shader programs) once, plus every actor's own model (the same file twice = twice: each actor loads its own copy) */
export const sceneVramMiB = (modelMiB, fixedMiB = 120) => Math.round(fixedMiB + modelMiB.reduce((s, x) => s + x, 0));
const cache = new Map();
/** estimate of the VRM at `file`, cached by mtime; null when the file cannot be read as a GLB */
export function estimateCached(file) {
  try { const st = fs.statSync(file), c = cache.get(file); if (c && c.mtime === st.mtimeMs) return c.v; const v = estimate(file); cache.set(file, { mtime: st.mtimeMs, v }); return v; } catch { return null; }
}
