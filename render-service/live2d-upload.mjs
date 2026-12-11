// Live2D model bundle upload, validation, metadata, and delete handlers.
// Handles /live2d/<model>:
//   GET    -> JSON metadata & capabilities (no binary assets exposed)
//   PUT    -> raw .zip bundle -> validates zip/moc3/textures/motion3/exp3/config -> atomic install
//   DELETE -> deletes API-uploaded models (refuses pre-placed models with 403)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const L2D_MODEL_MAX = 80 * 1024 * 1024;
export const L2D_MODEL_CAP = 32;
export const L2D_MAX_FILES = 256;
export const L2D_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const L2D_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
export const UPLOADED_MARKER = '.uploaded_model.json';
export const BINARY_EXPR_PARAMS = new Set(['ParamEyeHide', 'ParamEyeCircle', 'ParamEyeHau', 'ParamEyeSmileArc', 'ParamEyeSpiral', 'ParamMouthWobble']);
export const BINARY_LEVELS = [0, 1];
export const GRADED_LEVELS = [0, 0.5, 1];

/** Validate sorted expression weight tiers (in [0, 1], starting at 0, ending at 1, max 5 entries). */
export function normalizeLevels(levels) {
  if (!Array.isArray(levels) || levels.length < 2 || levels.length > 5) {
    throw new Error('expression levels must be an array of 2..5 numbers');
  }
  const out = [];
  for (let i = 0; i < levels.length; i++) {
    const x = levels[i];
    if (!isFiniteNum(x) || x < 0 || x > 1) throw new Error('expression levels must be numbers in [0, 1]');
    if (i > 0 && x <= levels[i - 1]) throw new Error('expression levels must be strictly increasing');
    out.push(x);
  }
  if (out[0] !== 0 || out[out.length - 1] !== 1) throw new Error('expression levels must include 0 and 1');
  return out;
}

/** Infer allowed weight tiers for one `.exp3.json` object (`[0, 1]` binary swap/outfit vs `[0, 0.5, 1]` graded). */
export function inferExprLevels(exp3Obj, isOutfit = false) {
  if (isOutfit) return [...BINARY_LEVELS];
  const params = Array.isArray(exp3Obj?.Parameters) ? exp3Obj.Parameters : [];
  return params.some(p => BINARY_EXPR_PARAMS.has(p?.Id)) ? [...BINARY_LEVELS] : [...GRADED_LEVELS];
}

export const isAllowedWeight = (w, levels) =>
  isFiniteNum(w) && Array.isArray(levels) && levels.some(v => Math.abs(v - w) < 1e-6);

/** Resolve `{ [alias]: number[] }` allowed weight tiers from a model dir and its parsed `config.json`. */
export function resolveExpressionLevels(modelDir, cfg) {
  const outfits = new Set(Array.isArray(cfg?.outfits) ? cfg.outfits : []);
  const root = path.resolve(modelDir);
  const rootSep = root + path.sep;
  const out = {};
  for (const [alias, v] of Object.entries(cfg?.expressions || {})) {
    if (Array.isArray(v?.levels)) {
      try { out[alias] = normalizeLevels(v.levels); continue; } catch {}
    }
    const isOutfit = outfits.has(alias);
    let levels = isOutfit ? [...BINARY_LEVELS] : [...GRADED_LEVELS];
    if (typeof v?.file === 'string') {
      const f = path.resolve(root, v.file);
      if (f.startsWith(rootSep)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
          levels = inferExprLevels(parsed, isOutfit);
        } catch {}
      }
    }
    out[alias] = levels;
  }
  return out;
}

/** Resolve `{ [outfitAlias]: string[] }` motion blocks declared on `config.expressions.<alias>.blocksMotions`. */
export function resolveOutfitMotionGuards(cfg) {
  const outfits = new Set(Array.isArray(cfg?.outfits) ? cfg.outfits : []);
  const out = {};
  for (const alias of outfits) {
    const bm = cfg?.expressions?.[alias]?.blocksMotions;
    if (Array.isArray(bm) && bm.length) {
      out[alias] = bm.filter(m => typeof m === 'string' && m);
    }
  }
  return out;
}

const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const ALIAS_RE = /^[A-Za-z0-9_]{1,40}$/;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const ALLOWED_EXT_RE = /\.(moc3|model3\.json|cdi3\.json|physics3\.json|pose3\.json|userdata3\.json|motion3\.json|exp3\.json|config\.json|png|jpe?g|webp)$/i;
const OUTFIT_PARAM_RE = /clothes|movement|lean/i;
const OUTFIT_NAME_RE = /眼镜|钢盆|帽子|耳环|项链|假发|围巾|眼罩|面具|耳机|发夹|蝴蝶结|耳饰|头饰|\bglasses\b|\bmonocle\b|\bbasin\b|\bhat\b|\bearring\b|\bnecklace\b|\bwig\b|\bscarf\b|\beyepatch\b|\bmask\b|\bheadphone\b|\bhairpin\b|\bbow\b/i;

const isPlainObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (x) => typeof x === 'number' && Number.isFinite(x);

/** Strictly validate a Live2D `.motion3.json` document; throws on error, returns metadata + warnings. */
export function checkMotion3(text, known) {
  let m;
  try { m = JSON.parse(text); } catch { throw new Error('not valid JSON'); }
  if (!isPlainObj(m) || m.Version !== 3) throw new Error('not a motion3.json (Version must be 3)');
  const me = m.Meta;
  if (!isPlainObj(me)) throw new Error('Meta missing');
  if (!isFiniteNum(me.Duration) || me.Duration <= 0 || me.Duration > 120) throw new Error('Meta.Duration must be a number in (0,120]');
  if (!isFiniteNum(me.Fps) || me.Fps <= 0 || me.Fps > 240) throw new Error('Meta.Fps must be a number in (0,240]');
  if (typeof me.Loop !== 'boolean') throw new Error('Meta.Loop must be a boolean');
  if (!Array.isArray(m.Curves) || !m.Curves.length || m.Curves.length > 2000) throw new Error('Curves must be a non-empty array (<=2000)');
  if (me.CurveCount !== m.Curves.length) throw new Error(`Meta.CurveCount (${me.CurveCount}) != Curves.length (${m.Curves.length})`);
  let seg = 0, pt = 0;
  const unknown = new Set();
  m.Curves.forEach((c, ci) => {
    const w = `Curves[${ci}]`;
    if (!c || typeof c !== 'object') throw new Error(`${w}: not an object`);
    if (!['Parameter', 'PartOpacity', 'Model'].includes(c.Target)) throw new Error(`${w}.Target must be Parameter, PartOpacity or Model`);
    if (typeof c.Id !== 'string' || !c.Id || c.Id.length > 128 || /[\u0000-\u001f]/.test(c.Id)) throw new Error(`${w}.Id must be a non-empty string`);
    const S = c.Segments;
    if (!Array.isArray(S) || S.length < 2 || S.length > 200000 || !S.every(isFiniteNum)) throw new Error(`${w}.Segments must be an array of finite numbers (>=2)`);
    pt++;
    let i = 2;
    while (i < S.length) {
      const t = S[i];
      seg++;
      if (t === 1) { if (i + 7 > S.length) throw new Error(`${w}.Segments: truncated bezier segment`); pt += 3; i += 7; }
      else if (t === 0 || t === 2 || t === 3) { if (i + 3 > S.length) throw new Error(`${w}.Segments: truncated segment`); pt += 1; i += 3; }
      else throw new Error(`${w}.Segments: bad segment type ${t}`);
    }
    if (known && c.Target === 'Parameter' && !known.params.has(c.Id)) unknown.add(c.Id);
    if (known && c.Target === 'PartOpacity' && !known.parts.has(c.Id)) unknown.add(`part:${c.Id}`);
  });
  // Cubism loader allocates arrays directly from Meta counters, so totals must match exactly.
  if (me.TotalSegmentCount !== seg) throw new Error(`Meta.TotalSegmentCount (${me.TotalSegmentCount}) != actual ${seg}`);
  if (me.TotalPointCount !== pt) throw new Error(`Meta.TotalPointCount (${me.TotalPointCount}) != actual ${pt}`);
  const warnings = [];
  if (!known) warnings.push('could not read the model\'s .cdi3.json: curve ids not verified');
  if (unknown.size) warnings.push(`curve ids not found in the model (ignored by the renderer): ${[...unknown].slice(0, 20).join(', ')}${unknown.size > 20 ? ' ...' : ''}`);
  return { meta: { duration: me.Duration, fps: me.Fps, loop: me.Loop, curves: m.Curves.length }, warnings };
}

/** Strictly validate a Live2D `.exp3.json` expression document; throws on error. */
export function checkExp3(text, known) {
  let m;
  try { m = JSON.parse(text); } catch { throw new Error('not valid JSON'); }
  if (!isPlainObj(m) || m.Type !== 'Live2D Expression') throw new Error('not an exp3.json (Type must be "Live2D Expression")');
  if (m.FadeInTime !== undefined && (!isFiniteNum(m.FadeInTime) || m.FadeInTime < 0)) throw new Error('FadeInTime must be a non-negative finite number');
  if (m.FadeOutTime !== undefined && (!isFiniteNum(m.FadeOutTime) || m.FadeOutTime < 0)) throw new Error('FadeOutTime must be a non-negative finite number');
  if (!Array.isArray(m.Parameters) || m.Parameters.length > 500) throw new Error('Parameters must be an array (<=500)');
  const unknown = new Set();
  m.Parameters.forEach((p, idx) => {
    const w = `Parameters[${idx}]`;
    if (!isPlainObj(p)) throw new Error(`${w}: not an object`);
    if (typeof p.Id !== 'string' || !p.Id || p.Id.length > 128 || /[\u0000-\u001f]/.test(p.Id)) throw new Error(`${w}.Id must be a non-empty string`);
    if (!isFiniteNum(p.Value)) throw new Error(`${w}.Value must be a finite number`);
    if (p.Blend !== undefined && !['Add', 'Multiply', 'Overwrite'].includes(p.Blend)) throw new Error(`${w}.Blend must be Add, Multiply or Overwrite`);
    if (known && !known.params.has(p.Id)) unknown.add(p.Id);
  });
  const warnings = [];
  if (unknown.size) warnings.push(`expression parameter ids not found in the model: ${[...unknown].slice(0, 20).join(', ')}${unknown.size > 20 ? ' ...' : ''}`);
  return { paramsCount: m.Parameters.length, warnings };
}

function validateSafeRelPath(raw, label = 'path') {
  if (typeof raw !== 'string' || !raw) throw new Error(`missing ${label}`);
  const norm = raw.replace(/\\/g, '/');
  if (CTRL_RE.test(norm)) throw new Error(`invalid control characters in ${label}: ${norm}`);
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) throw new Error(`absolute paths are not allowed (${norm})`);
  const isDir = norm.endsWith('/');
  const trimmed = isDir ? norm.slice(0, -1) : norm;
  if (!trimmed) throw new Error(`invalid empty ${label}`);
  const segs = trimmed.split('/');
  if (segs.some(s => !s || s === '.' || s === '..')) throw new Error(`unsafe path segments in ${label}: ${norm}`);
  return { norm, trimmed, segs, isDir };
}

/** Extract a `.zip` Buffer strictly in memory without invoking external processes or writing to disk. */
export function extractZipSafe(buf, limits = {}) {
  const maxFiles = limits.maxFiles ?? L2D_MAX_FILES;
  const maxFileBytes = limits.maxFileBytes ?? L2D_MAX_FILE_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? L2D_MAX_TOTAL_BYTES;
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('not a valid zip archive');

  let eocdOffset = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('not a valid zip archive (missing end of central directory)');

  const diskNum = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const cdEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== cdEntries) throw new Error('multi-disk zip archives are not supported');
  if (cdEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error('zip64 archives are not supported');
  if (cdOffset + cdSize > eocdOffset) throw new Error('corrupt zip central directory bounds');

  const files = new Map();
  let pos = cdOffset;
  let totalBytes = 0;

  for (let idx = 0; idx < cdEntries; idx++) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('corrupt zip central directory header');
    const verMade = buf.readUInt16LE(pos + 4);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttr = buf.readUInt32LE(pos + 38);
    const lhOffset = buf.readUInt32LE(pos + 42);

    const entryEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (entryEnd > cdOffset + cdSize) throw new Error('truncated zip central directory entry');
    if (flags & 1) throw new Error('encrypted zip entries are not supported');
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || lhOffset === 0xffffffff) throw new Error('zip64 entries are not supported');
    if (((verMade >> 8) === 3 || (verMade >> 8) === 19) && ((extAttr >>> 16) & 0o170000) === 0o120000) throw new Error('symlinks are not allowed in zip');

    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos = entryEnd;

    const { norm, segs, isDir } = validateSafeRelPath(rawName, 'zip entry');
    if (isDir) continue;
    if (segs[0] === '__MACOSX' || segs.at(-1) === '.DS_Store' || segs.at(-1) === 'Thumbs.db') continue;
    if (segs.some(s => s.startsWith('.'))) throw new Error(`hidden files/dotfiles are not allowed in zip (${norm})`);
    if (norm.length > 200 || segs.length > 6) throw new Error(`zip entry path too long or deeply nested (${norm})`);

    if (files.size >= maxFiles) throw new Error(`too many files in zip (max ${maxFiles})`);
    if (uncompSize > maxFileBytes) throw new Error(`file exceeds per-file size limit (${norm})`);
    if (totalBytes + uncompSize > maxTotalBytes) throw new Error(`uncompressed zip size exceeds total limit (${maxTotalBytes} bytes)`);

    if (lhOffset + 30 > cdOffset || buf.readUInt32LE(lhOffset) !== 0x04034b50) throw new Error(`corrupt local file header (${norm})`);
    const lhNameLen = buf.readUInt16LE(lhOffset + 26);
    const lhExtraLen = buf.readUInt16LE(lhOffset + 28);
    const dataStart = lhOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) throw new Error(`corrupt compressed payload bounds (${norm})`);

    const compSlice = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      if (compSize !== uncompSize) throw new Error(`stored size mismatch (${norm})`);
      data = Buffer.from(compSlice);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(compSlice, { maxOutputLength: Math.min(maxFileBytes, maxTotalBytes - totalBytes) });
      } catch (e) {
        throw new Error(`failed to inflate ${norm}: ${e.message}`);
      }
    } else {
      throw new Error(`unsupported zip compression method ${method} (${norm})`);
    }

    if (data.length !== uncompSize) throw new Error(`uncompressed size mismatch (${norm})`);
    if ((zlib.crc32(data) >>> 0) !== crc) throw new Error(`CRC32 checksum mismatch (${norm})`);
    if (files.has(norm)) throw new Error(`duplicate zip entry: ${norm}`);

    files.set(norm, data);
    totalBytes += data.length;
  }

  if (pos !== cdOffset + cdSize) throw new Error('corrupt central directory size');
  if (!files.size) throw new Error('zip archive contains no usable model files');
  return files;
}

function hasValidTextureMagic(relPath, buf) {
  const ext = path.posix.extname(relPath).toLowerCase();
  if (ext === '.png') {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.webp') {
    return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

function deriveAlias(stem) {
  let base = stem;
  const m = stem.match(/^(\d+)[_\-\s]+(.+)$/);
  if (m) base = m[2].trim() ? m[2] : m[1];
  const sanitize = s => s.replace(/[^\w]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  return sanitize(base.toLowerCase()) || sanitize(stem.toLowerCase()) || 'item';
}

function validateAndBuildConfig(model, files, existingKey, model3, cdiNames) {
  if (existingKey) {
    if (existingKey.includes('/')) throw new Error(`config.json must sit at bundle root (${existingKey})`);
    const rawText = files.get(existingKey).toString('utf8');
    files.delete(existingKey);
    let cfg;
    try { cfg = JSON.parse(rawText); } catch { throw new Error(`${existingKey} is not valid JSON`); }
    if (!isPlainObj(cfg)) throw new Error(`${existingKey} must be a JSON object`);
    const allowedTop = new Set(['model', 'motions', 'expressions', 'outfits', 'credit']);
    for (const k of Object.keys(cfg)) if (!allowedTop.has(k)) throw new Error(`unknown config key "${k}"`);

    const motions = {};
    if (cfg.motions !== undefined) {
      if (!isPlainObj(cfg.motions)) throw new Error('config.motions must be an object');
      const entries = Object.entries(cfg.motions);
      if (entries.length > 64) throw new Error('config.motions exceeds 64 entries');
      for (const [alias, v] of entries) {
        if (!ALIAS_RE.test(alias)) throw new Error(`bad motion alias in config "${alias}"`);
        if (!isPlainObj(v)) throw new Error(`config.motions.${alias} must be an object`);
        for (const vk of Object.keys(v)) if (vk !== 'file' && vk !== 'loop') throw new Error(`unknown key "${vk}" in config.motions.${alias}`);
        const { trimmed: rel } = validateSafeRelPath(v.file, `config.motions.${alias}.file`);
        if (!/\.motion3\.json$/i.test(rel) || !files.has(rel)) throw new Error(`config.motions.${alias}.file not found in bundle: ${rel}`);
        if (typeof v.loop !== 'boolean') throw new Error(`config.motions.${alias}.loop must be boolean`);
        motions[alias] = { file: rel, loop: v.loop };
      }
    }

    const expressions = {};
    if (cfg.expressions !== undefined) {
      if (!isPlainObj(cfg.expressions)) throw new Error('config.expressions must be an object');
      const entries = Object.entries(cfg.expressions);
      if (entries.length > 128) throw new Error('config.expressions exceeds 128 entries');
      for (const [alias, v] of entries) {
        if (!ALIAS_RE.test(alias)) throw new Error(`bad expression alias in config "${alias}"`);
        if (!isPlainObj(v)) throw new Error(`config.expressions.${alias} must be an object`);
        for (const vk of Object.keys(v)) if (vk !== 'file' && vk !== 'levels' && vk !== 'blocksMotions') throw new Error(`unknown key "${vk}" in config.expressions.${alias}`);
        const { trimmed: rel } = validateSafeRelPath(v.file, `config.expressions.${alias}.file`);
        if (!/\.exp3\.json$/i.test(rel) || !files.has(rel)) throw new Error(`config.expressions.${alias}.file not found in bundle: ${rel}`);
        let explicitLevels;
        if (v.levels !== undefined) {
          try { explicitLevels = normalizeLevels(v.levels); }
          catch (e) { throw new Error(`config.expressions.${alias}.levels: ${e.message}`); }
        }
        let blocksMotions;
        if (v.blocksMotions !== undefined) {
          if (!Array.isArray(v.blocksMotions)) throw new Error(`config.expressions.${alias}.blocksMotions must be an array`);
          const seenBm = new Set();
          blocksMotions = [];
          for (const m of v.blocksMotions) {
            if (typeof m !== 'string' || !Object.hasOwn(motions, m)) {
              throw new Error(`config.expressions.${alias}.blocksMotions unknown motion "${m}"`);
            }
            if (!seenBm.has(m)) { seenBm.add(m); blocksMotions.push(m); }
          }
        }
        expressions[alias] = {
          file: rel,
          ...(explicitLevels ? { levels: explicitLevels } : {}),
          ...(blocksMotions ? { blocksMotions } : {}),
        };
      }
    }

    const outfits = [];
    if (cfg.outfits !== undefined) {
      if (!Array.isArray(cfg.outfits)) throw new Error('config.outfits must be an array');
      for (const o of cfg.outfits) {
        if (typeof o !== 'string' || !Object.hasOwn(expressions, o)) throw new Error(`config.outfits entry "${o}" is not in config.expressions`);
        if (!outfits.includes(o)) outfits.push(o);
      }
    }

    for (const [alias, v] of Object.entries(expressions)) {
      if (v.blocksMotions !== undefined && !outfits.includes(alias)) {
        throw new Error(`config.expressions.${alias}.blocksMotions is only allowed on outfit expressions`);
      }
    }

    for (const [alias, v] of Object.entries(expressions)) {
      if (v.levels) continue;
      let parsed = null;
      try { parsed = JSON.parse(files.get(v.file).toString('utf8')); } catch {}
      v.levels = inferExprLevels(parsed, outfits.includes(alias));
    }

    let credit;
    if (cfg.credit !== undefined && cfg.credit !== null) {
      if (typeof cfg.credit !== 'string' || cfg.credit.length > 160 || /[\u0000-\u001f]/.test(cfg.credit)) {
        throw new Error('config.credit must be a string (<=160 chars, no control chars)');
      }
      if (cfg.credit) credit = cfg.credit;
    }
    return { config: { model, motions, expressions, outfits, ...(credit ? { credit } : {}) }, generatedConfig: false };
  }

  // No bundled .config.json -> auto-generate matching import-model.mjs rules.
  const refs = model3.FileReferences || {};
  const exprRefNames = new Map();
  if (Array.isArray(refs.Expressions)) {
    for (const e of refs.Expressions) {
      if (isPlainObj(e) && typeof e.File === 'string' && typeof e.Name === 'string' && ALIAS_RE.test(e.Name)) {
        try { exprRefNames.set(validateSafeRelPath(e.File, 'model3 expression').trimmed, e.Name); } catch {}
      }
    }
  }

  const dedupe = (base, used) => {
    let a = base, n = 2;
    while (used.has(a)) a = `${base}_${n++}`;
    used.add(a);
    return a;
  };

  const motionKeys = [...files.keys()].filter(k => /\.motion3\.json$/i.test(k)).sort();
  if (motionKeys.length > 64) throw new Error('too many motion3.json files (max 64)');
  const usedMotions = new Set();
  const motions = {};
  for (const rel of motionKeys) {
    const stem = path.posix.basename(rel).replace(/\.motion3\.json$/i, '');
    const alias = dedupe(deriveAlias(stem), usedMotions);
    motions[alias] = { file: rel, loop: /^idle(_.*)?$/i.test(alias) };
  }

  const exprKeys = [...files.keys()].filter(k => /\.exp3\.json$/i.test(k)).sort();
  if (exprKeys.length > 128) throw new Error('too many exp3.json files (max 128)');
  const usedExprs = new Set();
  const expressions = {};
  for (const rel of exprKeys) {
    const stem = path.posix.basename(rel).replace(/\.exp3\.json$/i, '');
    const preferred = exprRefNames.get(rel) || deriveAlias(stem);
    const alias = dedupe(preferred, usedExprs);
    expressions[alias] = { file: rel };
  }

  const outfits = Object.entries(expressions).filter(([, v]) => {
    try {
      const d = JSON.parse(files.get(v.file).toString('utf8'));
      return (d.Parameters || []).some(p => OUTFIT_PARAM_RE.test(p.Id || '') || OUTFIT_NAME_RE.test(cdiNames[p.Id] || ''));
    } catch { return false; }
  }).map(([alias]) => alias).sort();

  for (const [alias, v] of Object.entries(expressions)) {
    let parsed = null;
    try { parsed = JSON.parse(files.get(v.file).toString('utf8')); } catch {}
    v.levels = inferExprLevels(parsed, outfits.includes(alias));
  }

  return { config: { model, motions, expressions, outfits }, generatedConfig: true };
}

/** Validate a zipped Live2D bundle and normalize `<model>.model3.json` + `<model>.config.json`. */
export function validateAndPrepareLive2dBundle(model, zipBuf, limits = {}) {
  if (!MODEL_NAME_RE.test(model)) throw new Error('bad model name');
  const rawFiles = extractZipSafe(zipBuf, limits);

  // Strip a single wrapping root folder if present (common when zipping a directory).
  const rawKeys = [...rawFiles.keys()];
  let files = rawFiles;
  if (rawKeys.length && rawKeys.every(k => k.includes('/'))) {
    const rootPrefix = rawKeys[0].slice(0, rawKeys[0].indexOf('/') + 1);
    if (rawKeys.every(k => k.startsWith(rootPrefix))) {
      files = new Map();
      for (const [k, v] of rawFiles) {
        const rel = k.slice(rootPrefix.length);
        if (!rel || files.has(rel)) throw new Error(`invalid wrapped path (${k})`);
        files.set(rel, v);
      }
    }
  }

  for (const k of files.keys()) {
    if (!ALLOWED_EXT_RE.test(k)) throw new Error(`disallowed file type in Live2D bundle: ${k}`);
  }

  const model3Keys = [...files.keys()].filter(k => /\.model3\.json$/i.test(k));
  if (model3Keys.length !== 1) throw new Error(`expected exactly 1 .model3.json file, found ${model3Keys.length}`);
  const origModel3Key = model3Keys[0];
  if (origModel3Key.includes('/')) throw new Error(`.model3.json must sit at bundle root (${origModel3Key})`);

  let model3;
  try { model3 = JSON.parse(files.get(origModel3Key).toString('utf8')); } catch { throw new Error(`${origModel3Key} is not valid JSON`); }
  if (!isPlainObj(model3) || model3.Version !== 3 || !isPlainObj(model3.FileReferences)) {
    throw new Error('invalid model3.json (Version 3 and FileReferences required)');
  }
  const refs = model3.FileReferences;

  const { trimmed: mocRel } = validateSafeRelPath(refs.Moc, 'FileReferences.Moc');
  if (!/\.moc3$/i.test(mocRel) || !files.has(mocRel)) throw new Error(`moc3 file missing from bundle: ${mocRel}`);
  const mocBuf = files.get(mocRel);
  if (mocBuf.length < 64 || mocBuf.subarray(0, 4).toString('ascii') !== 'MOC3') throw new Error(`invalid .moc3 file header (${mocRel})`);

  if (!Array.isArray(refs.Textures) || !refs.Textures.length || refs.Textures.length > 16) {
    throw new Error('FileReferences.Textures must be a non-empty array (<=16)');
  }
  for (const tex of refs.Textures) {
    const { trimmed: texRel } = validateSafeRelPath(tex, 'FileReferences.Textures entry');
    const texBuf = files.get(texRel);
    if (!texBuf) throw new Error(`texture missing from bundle: ${texRel}`);
    if (!hasValidTextureMagic(texRel, texBuf)) throw new Error(`invalid image header for texture: ${texRel}`);
  }

  let known = null;
  let cdiNames = {};
  for (const optKey of ['Physics', 'DisplayInfo', 'Pose', 'UserData']) {
    if (refs[optKey] === undefined || refs[optKey] === null) continue;
    const { trimmed: rel } = validateSafeRelPath(refs[optKey], `FileReferences.${optKey}`);
    if (!files.has(rel)) throw new Error(`referenced ${optKey} missing from bundle: ${rel}`);
    let parsed;
    try { parsed = JSON.parse(files.get(rel).toString('utf8')); } catch { throw new Error(`${rel} is not valid JSON`); }
    if (!isPlainObj(parsed)) throw new Error(`${rel} must be a JSON object`);
    if (optKey === 'DisplayInfo') {
      known = {
        params: new Set((parsed.Parameters || []).map(p => p?.Id).filter(Boolean)),
        parts: new Set((parsed.Parts || []).map(p => p?.Id).filter(Boolean)),
      };
      for (const p of parsed.Parameters || []) if (p?.Id && p?.Name) cdiNames[p.Id] = p.Name;
    }
  }

  const targetModel3Key = `${model}.model3.json`;
  if (origModel3Key !== targetModel3Key) {
    const m3Buf = files.get(origModel3Key);
    files.delete(origModel3Key);
    files.set(targetModel3Key, m3Buf);
  }

  const warnings = [];
  if (!known) warnings.push('no .cdi3.json DisplayInfo in bundle: parameter ids not verified');
  for (const [k, buf] of files) {
    if (/\.motion3\.json$/i.test(k)) {
      let chk;
      try { chk = checkMotion3(buf.toString('utf8'), known); } catch (e) { throw new Error(`${k}: ${e.message}`); }
      for (const w of chk.warnings) {
        if (!known && w.startsWith('could not read the model\'s .cdi3.json')) continue;
        warnings.push(`${k}: ${w}`);
      }
    } else if (/\.exp3\.json$/i.test(k)) {
      let chk;
      try { chk = checkExp3(buf.toString('utf8'), known); } catch (e) { throw new Error(`${k}: ${e.message}`); }
      for (const w of chk.warnings) {
        if (!known && w.startsWith('could not read the model\'s .cdi3.json')) continue;
        warnings.push(`${k}: ${w}`);
      }
    }
  }

  const cfgKeys = [...files.keys()].filter(k => /\.config\.json$/i.test(k));
  if (cfgKeys.length > 1) throw new Error(`expected at most 1 .config.json file, found ${cfgKeys.length}`);
  const { config, generatedConfig } = validateAndBuildConfig(model, files, cfgKeys[0] || null, model3, cdiNames);
  files.set(`${model}.config.json`, Buffer.from(JSON.stringify(config, null, 2) + '\n', 'utf8'));

  let totalUncompressedBytes = 0;
  for (const buf of files.values()) totalUncompressedBytes += buf.length;

  return {
    files,
    config,
    generatedConfig,
    warnings,
    stats: {
      fileCount: files.size,
      totalUncompressedBytes,
      motions: Object.keys(config.motions).length,
      expressions: Object.keys(config.expressions).length,
      outfits: config.outfits.length,
    },
  };
}

/** Build `/live2d/<model>` GET / PUT / DELETE router backed by `PLAYER/Resources/`. */
export function createLive2dModelRoutes(deps) {
  const {
    ROOT, PLAYER, live2dDir, live2dModels, live2dCaps, creditForLive2d,
    protectedModels = new Set(), isModelBusy = () => false,
    freeDiskMB, MIN_DISK_MB, json, log = () => {}, limits = {},
  } = deps;
  const maxZipBytes = limits.maxZipBytes ?? L2D_MODEL_MAX;
  const maxModels = limits.maxModels ?? L2D_MODEL_CAP;

  function readUploadedMeta(model) {
    if (protectedModels.has(model)) return null;
    try {
      const o = JSON.parse(fs.readFileSync(path.join(live2dDir(model), UPLOADED_MARKER), 'utf8'));
      return isPlainObj(o) ? o : null;
    } catch { return null; }
  }
  const isUploadedModel = (model) => readUploadedMeta(model) !== null;
  const uploadedModelCount = () => live2dModels().filter(isUploadedModel).length;

  function removeDirAtomic(dirPath, tag) {
    const trash = path.join(ROOT, `.l2d-${tag}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    fs.renameSync(dirPath, trash);
    try { fs.rmSync(trash, { recursive: true, force: true }); } catch (e) { log('l2d cleanup warning', String(e)); }
  }

  async function readRawBody(req) {
    const chunks = [];
    let n = 0, over = false;
    for await (const c of req) {
      n += c.length;
      if (n > maxZipBytes) {
        over = true;
        chunks.length = 0;
        if (n > maxZipBytes + 16e6) { req.destroy(); break; }
      } else if (!over) chunks.push(c);
    }
    return { over, body: over ? null : Buffer.concat(chunks) };
  }

  async function route(req, res, u, parts) {
    if (parts[0] !== 'live2d' || parts.length !== 2) return false;
    const model = parts[1];
    if (!MODEL_NAME_RE.test(model)) { json(res, 400, { error: 'bad model name' }); return true; }
    const m = req.method;
    if (!['GET', 'PUT', 'DELETE'].includes(m)) { json(res, 405, { error: 'method not allowed' }); return true; }

    if (m === 'GET') {
      if (!live2dModels().includes(model)) { json(res, 404, { error: 'unknown live2d model' }); return true; }
      const meta = readUploadedMeta(model);
      const caps = live2dCaps(model) || { motions: [], expressions: [], outfits: [] };
      json(res, 200, {
        model,
        uploaded: meta !== null,
        ...(meta ? { uploadedAt: meta.uploadedAt, bytes: meta.bytes, sha256: meta.sha256, fileCount: meta.fileCount } : {}),
        credit: creditForLive2d(model),
        ...caps,
      });
      return true;
    }

    const dest = live2dDir(model);
    if (m === 'DELETE') {
      if (!live2dModels().includes(model) && !fs.existsSync(dest)) { json(res, 404, { error: 'unknown live2d model' }); return true; }
      if (!isUploadedModel(model)) { json(res, 403, { error: 'pre-placed model (not uploaded through the API): refusing to delete' }); return true; }
      if (isModelBusy(model)) { json(res, 409, { error: 'model is currently in use by a running or queued job; retry when idle' }); return true; }
      removeDirAtomic(dest, `del-${model}`);
      log('l2d model deleted', model);
      json(res, 200, { ok: true, model, deleted: true, uploadedModelsCount: uploadedModelCount() });
      return true;
    }

    // PUT
    const { over, body } = await readRawBody(req);
    if (over) { json(res, 413, { error: `model bundle too large (max ${maxZipBytes} bytes)` }); return true; }
    if (!body.length) { json(res, 400, { error: 'empty body (send a .zip archive as the raw request body)' }); return true; }
    if (freeDiskMB() < MIN_DISK_MB) { json(res, 507, { error: 'disk low' }); return true; }
    if (isModelBusy(model)) { json(res, 409, { error: 'model is currently in use by a running or queued job; retry when idle' }); return true; }

    const exists = fs.existsSync(dest);
    const mine = exists && isUploadedModel(model);
    const ow = /^(1|true|yes)$/i.test(u.searchParams.get('overwrite') || '');
    if (exists && !mine) { json(res, 403, { error: 'pre-placed model (not uploaded through the API): refusing to overwrite' }); return true; }
    if (exists && mine && !ow) { json(res, 409, { error: 'model already exists (send overwrite=1 to replace it)' }); return true; }
    if (!exists && uploadedModelCount() >= maxModels) { json(res, 409, { error: `upload cap reached (${maxModels} uploaded models); delete one first` }); return true; }

    let prepared;
    try { prepared = validateAndPrepareLive2dBundle(model, body, limits); }
    catch (e) { json(res, 400, { error: 'model rejected: ' + String(e.message || e) }); return true; }

    const sha256 = crypto.createHash('sha256').update(body).digest('hex');
    const stageDir = path.join(ROOT, `.l2d-stage-${model}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    const meta = {
      model,
      uploadedAt: new Date().toISOString(),
      bytes: body.length,
      sha256,
      fileCount: prepared.stats.fileCount,
      motions: prepared.stats.motions,
      expressions: prepared.stats.expressions,
      outfits: prepared.stats.outfits,
      generatedConfig: prepared.generatedConfig,
    };

    try {
      fs.mkdirSync(stageDir, { recursive: true, mode: 0o755 });
      for (const [rel, data] of prepared.files) {
        const out = path.join(stageDir, rel);
        fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o755 });
        fs.writeFileSync(out, data, { mode: 0o644 });
      }
      fs.writeFileSync(path.join(stageDir, UPLOADED_MARKER), JSON.stringify(meta, null, 2) + '\n', { mode: 0o644 });

      if (isModelBusy(model)) { json(res, 409, { error: 'model is currently in use by a running or queued job; retry when idle' }); return true; }

      fs.mkdirSync(path.join(PLAYER, 'Resources'), { recursive: true, mode: 0o755 });
      if (fs.existsSync(dest)) {
        const backupDir = path.join(ROOT, `.l2d-old-${model}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
        fs.renameSync(dest, backupDir);
        try {
          fs.renameSync(stageDir, dest);
        } catch (e) {
          try { fs.renameSync(backupDir, dest); } catch {}
          throw e;
        }
        try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (e) { log('l2d old backup cleanup warning', String(e)); }
      } else {
        fs.renameSync(stageDir, dest);
      }

      log('l2d model uploaded', model, body.length, 'bytes', exists ? '(overwrite)' : '');
      json(res, 200, {
        ok: true,
        model,
        overwritten: exists,
        generatedConfig: prepared.generatedConfig,
        bytes: body.length,
        sha256,
        fileCount: prepared.stats.fileCount,
        motions: prepared.stats.motions,
        expressions: prepared.stats.expressions,
        outfits: prepared.stats.outfits,
        warnings: prepared.warnings,
        uploadedModelsCount: uploadedModelCount(),
      });
      return true;
    } catch (e) {
      log('l2d model upload failed', model, String(e));
      json(res, 500, { error: 'model upload failed: ' + String(e.message || e) });
      return true;
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  return { route, isUploadedModel, readUploadedMeta, uploadedModelCount };
}
