import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createLive2dModelRoutes, resolveExpressionLevels, resolveOutfitMotionGuards, UPLOADED_MARKER } from '../live2d-upload.mjs';

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const VALID_MOC3 = Buffer.concat([Buffer.from('MOC3\x02\x00\x00\x00', 'ascii'), Buffer.alloc(64)]);

function makeMotion(loop = true, paramId = 'ParamAngleX') {
  return JSON.stringify({
    Version: 3,
    Meta: { Duration: 1.5, Fps: 30, Loop: loop, AreBeziersRestricted: true, CurveCount: 1, TotalSegmentCount: 1, TotalPointCount: 2 },
    Curves: [{ Target: 'Parameter', Id: paramId, Segments: [0, 0, 0, 1.5, 10] }],
  });
}

function makeExp(paramId = 'ParamCheek', val = 1.0) {
  return JSON.stringify({
    Type: 'Live2D Expression',
    FadeInTime: 0.25,
    FadeOutTime: 0.25,
    Parameters: [{ Id: paramId, Value: val, Blend: 'Overwrite' }],
  });
}

function makeCdi(paramIds = ['ParamAngleX', 'ParamCheek']) {
  return JSON.stringify({
    Version: 3,
    Parameters: paramIds.map(id => ({ Id: id, GroupId: 'ParamGroup', Name: id })),
    ParameterGroups: [{ Id: 'ParamGroup', Name: 'All' }],
    Parts: [],
  });
}

function makeZip(entries) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8');
    const dataBuf = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const method = e.method ?? 8;
    const flags = e.flags ?? 0;
    const verMade = e.verMade ?? 0x031e;
    const extAttr = e.extAttr ?? 0;
    const crc = e.crcOverride !== undefined ? e.crcOverride : (zlib.crc32(dataBuf) >>> 0);
    const comp = method === 0 ? dataBuf : zlib.deflateRawSync(dataBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localChunks.push(lh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(verMade, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(extAttr >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function makeMinimalBundleEntries({ model = 'Sample', wrap = '', withConfig = true, model3Name = null, extra = [] } = {}) {
  const p = (rel) => `${wrap}${rel}`;
  const m3File = model3Name || `${model}.model3.json`;
  const entries = [
    {
      name: p(m3File),
      data: JSON.stringify({
        Version: 3,
        FileReferences: {
          Moc: `${model}.moc3`,
          Textures: [`${model}.2048/tex0.png`],
          DisplayInfo: `${model}.cdi3.json`,
        },
      }),
    },
    { name: p(`${model}.moc3`), data: VALID_MOC3 },
    { name: p(`${model}.2048/tex0.png`), data: VALID_PNG, method: 0 },
    { name: p(`${model}.cdi3.json`), data: makeCdi() },
    { name: p('motions/00_idle.motion3.json'), data: makeMotion(true) },
    { name: p('motions/01_wave.motion3.json'), data: makeMotion(true) },
    { name: p('expressions/happy.exp3.json'), data: makeExp() },
    ...extra,
  ];
  if (withConfig) {
    entries.push({
      name: p(`${model}.config.json`),
      data: JSON.stringify({
        model,
        motions: { idle: { file: 'motions/00_idle.motion3.json', loop: true }, wave: { file: 'motions/01_wave.motion3.json', loop: false } },
        expressions: { happy: { file: 'expressions/happy.exp3.json' } },
        outfits: [],
      }),
    });
  }
  return entries;
}

function createHarness(over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'l2d-upload-'));
  const PLAYER = path.join(root, 'player');
  fs.mkdirSync(path.join(PLAYER, 'Resources'), { recursive: true });

  const LIVE2D_CREDIT = { DSGongpi: '模型: DSGongpi (Protected)' };
  const live2dDir = (n) => `${PLAYER}/Resources/${n}`;
  const live2dModelFile = (n) => `${live2dDir(n)}/${n}.model3.json`;
  const live2dConfig = (n) => { try { return JSON.parse(fs.readFileSync(`${live2dDir(n)}/${n}.config.json`, 'utf8')); } catch { return null; } };
  const live2dModels = () => {
    try {
      return fs.readdirSync(`${PLAYER}/Resources`).filter(d => {
        try { return fs.statSync(live2dModelFile(d)).isFile(); } catch { return false; }
      });
    } catch { return []; }
  };
  const creditForLive2d = (id) => {
    if (LIVE2D_CREDIT[id]) return LIVE2D_CREDIT[id];
    const c = live2dConfig(id)?.credit;
    return typeof c === 'string' && c && c.length <= 160 && !/[\u0000-\u001f]/.test(c) ? c : `模型: ${id} (Live2D)`;
  };
  let routes;
  const live2dCaps = (n) => {
    const cfg = live2dConfig(n);
    if (!cfg) return null;
    return {
      uploaded: routes.isUploadedModel(n),
      motions: Object.entries(cfg.motions || {}).map(([alias, v]) => ({ alias, loop: !!v.loop, uploaded: false })),
      expressions: Object.keys(cfg.expressions || {}),
      expressionLevels: resolveExpressionLevels(live2dDir(n), cfg),
      outfits: Array.isArray(cfg.outfits) ? cfg.outfits.slice() : [],
      outfitMotionGuards: resolveOutfitMotionGuards(cfg),
    };
  };
  const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

  routes = createLive2dModelRoutes({
    ROOT: root,
    PLAYER,
    live2dDir,
    live2dModelFile,
    live2dConfig,
    live2dModels,
    live2dCaps,
    creditForLive2d,
    protectedModels: new Set(Object.keys(LIVE2D_CREDIT)),
    isModelBusy: over.isModelBusy || (() => false),
    freeDiskMB: over.freeDiskMB || (() => 9000),
    MIN_DISK_MB: 1500,
    json,
    log: () => {},
    limits: over.limits || {},
  });

  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'live2d' && parts.length === 2) return await routes.route(req, res, u, parts);
    json(res, 404, { error: 'not found' });
  });

  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    root,
    PLAYER,
    live2dDir,
    live2dModels,
    live2dCaps,
    port: srv.address().port,
    close: () => { srv.close(); fs.rmSync(root, { recursive: true, force: true }); },
  })));
}

function call(h, method, p, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: h.port, method, path: p }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function assertNoLeftoverStaging(h) {
  const rootEntries = fs.readdirSync(h.root).filter(f => f.startsWith('.l2d-'));
  const resEntries = fs.readdirSync(path.join(h.PLAYER, 'Resources')).filter(f => f.startsWith('.'));
  assert.deepEqual(rootEntries, [], `stray staging dirs in ROOT: ${rootEntries}`);
  assert.deepEqual(resEntries, [], `stray dotfiles in Resources: ${resEntries}`);
}

test('upload valid bundle with config.json, inspect via GET, overwrite with ?overwrite=1, then delete', async () => {
  const h = await createHarness();
  try {
    const zip = makeZip(makeMinimalBundleEntries({ model: 'Hero', extra: [{ name: 'old_extra.exp3.json', data: makeExp() }] }));
    const r1 = await call(h, 'PUT', '/live2d/Hero', zip);
    assert.equal(r1.status, 200);
    assert.equal(r1.body.ok, true);
    assert.equal(r1.body.model, 'Hero');
    assert.equal(r1.body.overwritten, false);
    assert.equal(r1.body.generatedConfig, false);
    assert.equal(r1.body.motions, 2);
    assert.equal(r1.body.expressions, 1);
    assert.deepEqual(r1.body.warnings, []);
    assert.equal(r1.body.uploadedModelsCount, 1);
    assert.ok(h.live2dModels().includes('Hero'));
    assert.equal(fs.existsSync(path.join(h.live2dDir('Hero'), 'old_extra.exp3.json')), true);

    const g1 = await call(h, 'GET', '/live2d/Hero');
    assert.equal(g1.status, 200);
    assert.equal(g1.body.uploaded, true);
    assert.equal(g1.body.credit, '模型: Hero (Live2D)');
    assert.equal(g1.body.motions.length, 2);

    // Second PUT without overwrite -> 409
    const rDup = await call(h, 'PUT', '/live2d/Hero', zip);
    assert.equal(rDup.status, 409);

    // Overwrite without old_extra -> old file removed atomically
    const zip2 = makeZip(makeMinimalBundleEntries({ model: 'Hero' }));
    const rOw = await call(h, 'PUT', '/live2d/Hero?overwrite=1', zip2);
    assert.equal(rOw.status, 200);
    assert.equal(rOw.body.overwritten, true);
    assert.equal(fs.existsSync(path.join(h.live2dDir('Hero'), 'old_extra.exp3.json')), false);

    // Delete uploaded model -> 200, then GET -> 404
    const d1 = await call(h, 'DELETE', '/live2d/Hero');
    assert.equal(d1.status, 200);
    assert.equal(d1.body.deleted, true);
    assert.equal(d1.body.uploadedModelsCount, 0);
    assert.equal((await call(h, 'GET', '/live2d/Hero')).status, 404);
    assertNoLeftoverStaging(h);
  } finally { h.close(); }
});

test('wrapped zip without config.json auto-generates config, renames model3, preserves camelCase names, and tags outfits', async () => {
  const h = await createHarness();
  try {
    const entries = [
      {
        name: 'WrapDir/SourceName.model3.json',
        data: JSON.stringify({
          Version: 3,
          FileReferences: {
            Moc: 'SourceName.moc3',
            Textures: ['tex/atlas.png'],
            DisplayInfo: 'SourceName.cdi3.json',
            Expressions: [
              { Name: 'starEyes', File: 'expressions/star_eyes.exp3.json' },
              { Name: 'glasses', File: 'expressions/glasses_toggle.exp3.json' },
            ],
          },
        }),
      },
      { name: 'WrapDir/SourceName.moc3', data: VALID_MOC3 },
      { name: 'WrapDir/tex/atlas.png', data: VALID_PNG },
      {
        name: 'WrapDir/SourceName.cdi3.json',
        data: JSON.stringify({
          Version: 3,
          Parameters: [
            { Id: 'ParamAngleX', Name: 'Angle X' },
            { Id: 'ParamStar', Name: 'Star' },
            { Id: 'key10', Name: '黑框眼镜' },
          ],
          Parts: [],
        }),
      },
      { name: 'WrapDir/motions/00_idle.motion3.json', data: makeMotion(true) },
      { name: 'WrapDir/motions/01_wave.motion3.json', data: makeMotion(true) },
      { name: 'WrapDir/expressions/star_eyes.exp3.json', data: makeExp('ParamStar', 1) },
      { name: 'WrapDir/expressions/glasses_toggle.exp3.json', data: makeExp('key10', 1) },
      // macOS junk files should be ignored cleanly
      { name: '__MACOSX/._junk', data: 'junk' },
      { name: 'WrapDir/.DS_Store', data: 'junk' },
    ];
    const r = await call(h, 'PUT', '/live2d/TargetName', makeZip(entries));
    assert.equal(r.status, 200);
    assert.equal(r.body.generatedConfig, true);
    assert.equal(r.body.outfits, 1);

    const g = await call(h, 'GET', '/live2d/TargetName');
    assert.equal(g.status, 200);
    assert.deepEqual(g.body.motions, [
      { alias: 'idle', loop: true, uploaded: false },
      { alias: 'wave', loop: false, uploaded: false },
    ]);
    assert.deepEqual(g.body.expressions, ['glasses', 'starEyes']);
    assert.deepEqual(g.body.outfits, ['glasses']);
    assert.deepEqual(g.body.expressionLevels, { glasses: [0, 1], starEyes: [0, 0.5, 1] });
    assert.equal(fs.existsSync(path.join(h.live2dDir('TargetName'), 'TargetName.model3.json')), true);
    assertNoLeftoverStaging(h);
  } finally { h.close(); }
});

test('protection policy: pre-placed DSGongpi and unmarked ManualChar return 403 on PUT/DELETE', async () => {
  const h = await createHarness();
  try {
    for (const name of ['DSGongpi', 'ManualChar']) {
      const d = h.live2dDir(name);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, `${name}.model3.json`), JSON.stringify({ Version: 3, FileReferences: { Moc: `${name}.moc3`, Textures: ['t.png'] } }));
      fs.writeFileSync(path.join(d, `${name}.config.json`), JSON.stringify({ model: name, motions: {}, expressions: {}, outfits: [] }));
    }
    const zip = makeZip(makeMinimalBundleEntries({ model: 'DSGongpi' }));
    assert.equal((await call(h, 'GET', '/live2d/DSGongpi')).status, 200);
    assert.equal((await call(h, 'GET', '/live2d/DSGongpi')).body.uploaded, false);
    assert.equal((await call(h, 'PUT', '/live2d/DSGongpi?overwrite=1', zip)).status, 403);
    assert.equal((await call(h, 'DELETE', '/live2d/DSGongpi')).status, 403);

    const zip2 = makeZip(makeMinimalBundleEntries({ model: 'ManualChar' }));
    assert.equal((await call(h, 'GET', '/live2d/ManualChar')).body.uploaded, false);
    assert.equal((await call(h, 'PUT', '/live2d/ManualChar?overwrite=1', zip2)).status, 403);
    assert.equal((await call(h, 'DELETE', '/live2d/ManualChar')).status, 403);
    assertNoLeftoverStaging(h);
  } finally { h.close(); }
});

test('busy guard blocks PUT overwrite and DELETE with 409', async () => {
  let busy = false;
  const h = await createHarness({ isModelBusy: (m) => busy && m === 'BusyBot' });
  try {
    const zip = makeZip(makeMinimalBundleEntries({ model: 'BusyBot' }));
    assert.equal((await call(h, 'PUT', '/live2d/BusyBot', zip)).status, 200);
    busy = true;
    assert.equal((await call(h, 'PUT', '/live2d/BusyBot?overwrite=1', zip)).status, 409);
    assert.equal((await call(h, 'DELETE', '/live2d/BusyBot')).status, 409);
    assert.ok(h.live2dModels().includes('BusyBot'));
  } finally { h.close(); }
});

test('security, zip safety, validation, disk, and cap rejections leave zero stray files', async () => {
  let fakeDisk = 9000;
  const h = await createHarness({
    freeDiskMB: () => fakeDisk,
    limits: { maxZipBytes: 1024 * 1024, maxModels: 1 },
  });
  try {
    const badZips = [
      ['path traversal', makeZip([...makeMinimalBundleEntries({ model: 'Bad' }), { name: '../escape.png', data: VALID_PNG }])],
      ['absolute path', makeZip([...makeMinimalBundleEntries({ model: 'Bad' }), { name: '/etc/passwd.png', data: VALID_PNG }])],
      ['dotfile spoofing', makeZip([...makeMinimalBundleEntries({ model: 'Bad' }), { name: UPLOADED_MARKER, data: '{}' }])],
      ['unix symlink', makeZip([...makeMinimalBundleEntries({ model: 'Bad' }), { name: 'evil.png', data: '/etc/passwd', extAttr: 0o120777 << 16 }])],
      ['disallowed ext html', makeZip([...makeMinimalBundleEntries({ model: 'Bad' }), { name: 'evil.html', data: '<script>' }])],
      ['disallowed ext js', makeZip([...makeMinimalBundleEntries({ model: 'Bad' }), { name: 'evil.js', data: 'alert(1)' }])],
      ['bad moc3 magic', makeZip(makeMinimalBundleEntries({ model: 'Bad' }).map(e => e.name.endsWith('.moc3') ? { ...e, data: Buffer.alloc(128, 65) } : e))],
      ['fake png texture', makeZip(makeMinimalBundleEntries({ model: 'Bad' }).map(e => e.name.endsWith('.png') ? { ...e, data: Buffer.from('not a png!') } : e))],
      ['bad motion3 point count', makeZip(makeMinimalBundleEntries({ model: 'Bad' }).map(e => e.name.includes('00_idle') ? { ...e, data: makeMotion().replace('"TotalPointCount":2', '"TotalPointCount":99') } : e))],
      ['bad exp3 type', makeZip(makeMinimalBundleEntries({ model: 'Bad' }).map(e => e.name.endsWith('.exp3.json') ? { ...e, data: JSON.stringify({ Type: 'Wrong', Parameters: [] }) } : e))],
      ['bad config alias', makeZip(makeMinimalBundleEntries({ model: 'Bad' }).map(e => e.name.endsWith('.config.json') ? { ...e, data: JSON.stringify({ model: 'Bad', motions: { 'bad-alias!': { file: 'motions/00_idle.motion3.json', loop: true } }, expressions: {}, outfits: [] }) } : e))],
      ['corrupt crc32', makeZip(makeMinimalBundleEntries({ model: 'Bad' }).map((e, i) => i === 0 ? { ...e, crcOverride: 0x12345678 } : e))],
    ];

    for (const [label, z] of badZips) {
      const r = await call(h, 'PUT', '/live2d/BadModel', z);
      assert.equal(r.status, 400, `${label}: expected 400, got ${r.status} ${JSON.stringify(r.body)}`);
    }

    assert.equal((await call(h, 'PUT', '/live2d/-bad', Buffer.from('x'))).status, 400);
    assert.equal((await call(h, 'PUT', '/live2d/bad.name', Buffer.from('x'))).status, 400);
    assert.equal((await call(h, 'PUT', '/live2d/Ok', Buffer.alloc(0))).status, 400);
    assert.equal((await call(h, 'PUT', '/live2d/Ok', Buffer.from('not a zip at all 1234567890'))).status, 400);

    // Size limit -> 413
    assert.equal((await call(h, 'PUT', '/live2d/Big', Buffer.alloc(1024 * 1024 + 10))).status, 413);

    // Low disk -> 507
    fakeDisk = 1000;
    const validZip = makeZip(makeMinimalBundleEntries({ model: 'Cap1' }));
    assert.equal((await call(h, 'PUT', '/live2d/Cap1', validZip)).status, 507);
    fakeDisk = 9000;

    // Upload cap (maxModels=1) -> 1st succeeds, 2nd -> 409
    assert.equal((await call(h, 'PUT', '/live2d/Cap1', validZip)).status, 200);
    assert.equal((await call(h, 'PUT', '/live2d/Cap2', validZip)).status, 409);

    assertNoLeftoverStaging(h);
  } finally { h.close(); }
});

test('real normalized model bundle uploads cleanly with exact counts and zero warnings', async (t) => {
  // Needs a real, already normalized bundle on disk (never committed to git): LIVE2D_TEST_BUNDLE=<dir of one model>.
  const aronaDir = process.env.LIVE2D_TEST_BUNDLE;
  if (!aronaDir || !fs.existsSync(aronaDir)) { t.skip('set LIVE2D_TEST_BUNDLE=<dir of a normalized Live2D bundle> to run'); return; }

  const entries = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) {
        entries.push({ name: path.relative(aronaDir, p).split(path.sep).join('/'), data: fs.readFileSync(p) });
      }
    }
  };
  walk(aronaDir);

  const h = await createHarness();
  try {
    const r = await call(h, 'PUT', '/live2d/Arona', makeZip(entries));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.generatedConfig, false);
    assert.equal(r.body.motions, Object.keys(JSON.parse(fs.readFileSync(path.join(aronaDir, "Arona.config.json"), "utf8")).motions).length);
    assert.equal(r.body.expressions, 20);
    assert.equal(r.body.outfits, 0);
    assert.deepEqual(r.body.warnings, []);
    assert.equal(h.live2dCaps('Arona').uploaded, true);
    assertNoLeftoverStaging(h);
  } finally { h.close(); }
});

test('expressionLevels infer binary [0,1] vs graded [0,0.5,1], preserve valid explicit levels, and reject bad config.levels', async () => {
  const h = await createHarness();
  try {
    const entries = [
      {
        name: 'TierBot.model3.json',
        data: JSON.stringify({
          Version: 3,
          FileReferences: { Moc: 'TierBot.moc3', Textures: ['tex.png'], DisplayInfo: 'TierBot.cdi3.json' },
        }),
      },
      { name: 'TierBot.moc3', data: VALID_MOC3 },
      { name: 'tex.png', data: VALID_PNG },
      { name: 'TierBot.cdi3.json', data: makeCdi(['ParamAngleX', 'ParamEyeHide', 'ParamEyeHau', 'ParamEyeRelaxed', 'Clothes1']) },
      { name: 'motions/idle.motion3.json', data: makeMotion(true) },
      { name: 'expressions/hauEyes.exp3.json', data: makeExp('ParamEyeHau', 1) },
      { name: 'expressions/relaxed.exp3.json', data: makeExp('ParamEyeRelaxed', 1) },
      { name: 'expressions/coat.exp3.json', data: makeExp('Clothes1', 1) },
      {
        name: 'TierBot.config.json',
        data: JSON.stringify({
          model: 'TierBot',
          motions: { idle: { file: 'motions/idle.motion3.json', loop: true } },
          expressions: {
            hauEyes: { file: 'expressions/hauEyes.exp3.json' },
            relaxed: { file: 'expressions/relaxed.exp3.json', levels: [0, 0.5, 1] },
            coat: { file: 'expressions/coat.exp3.json' },
          },
          outfits: ['coat'],
        }),
      },
    ];
    const r = await call(h, 'PUT', '/live2d/TierBot', makeZip(entries));
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const g = await call(h, 'GET', '/live2d/TierBot');
    assert.equal(g.status, 200);
    assert.deepEqual(g.body.expressionLevels, {
      hauEyes: [0, 1],
      relaxed: [0, 0.5, 1],
      coat: [0, 1],
    });

    for (const badLevels of [[0.2, 0.8], [0, 1.5], [0, 0.8, 0.4, 1], [0, 0.5, 0.5, 1]]) {
      const badEntries = entries.map(e => !e.name.endsWith('.config.json') ? e : {
        ...e,
        data: JSON.stringify({
          model: 'TierBot',
          motions: { idle: { file: 'motions/idle.motion3.json', loop: true } },
          expressions: { relaxed: { file: 'expressions/relaxed.exp3.json', levels: badLevels } },
          outfits: [],
        }),
      });
      const br = await call(h, 'PUT', '/live2d/TierBot?overwrite=1', makeZip(badEntries));
      assert.equal(br.status, 400, `expected 400 for levels ${JSON.stringify(badLevels)}`);
    }
    assertNoLeftoverStaging(h);
  } finally { h.close(); }
});

test('blocksMotions validates outfit-only + known motions and exposes outfitMotionGuards', async () => {
  const h = await createHarness();
  try {
    const baseEntries = [
      {
        name: 'GuardBot.model3.json',
        data: JSON.stringify({
          Version: 3,
          FileReferences: { Moc: 'GuardBot.moc3', Textures: ['tex.png'], DisplayInfo: 'GuardBot.cdi3.json' },
        }),
      },
      { name: 'GuardBot.moc3', data: VALID_MOC3 },
      { name: 'tex.png', data: VALID_PNG },
      { name: 'GuardBot.cdi3.json', data: makeCdi(['ParamAngleX', 'ParamOutfitCoatDrape', 'ParamEyeStar']) },
      { name: 'motions/idle.motion3.json', data: makeMotion(true) },
      { name: 'motions/hand_wave.motion3.json', data: makeMotion(false) },
      { name: 'expressions/coatDraped.exp3.json', data: makeExp('ParamOutfitCoatDrape', 1) },
      { name: 'expressions/starEyes.exp3.json', data: makeExp('ParamEyeStar', 1) },
    ];
    const withCfg = cfg => [
      ...baseEntries,
      { name: 'GuardBot.config.json', data: JSON.stringify(cfg) },
    ];

    const ok = await call(h, 'PUT', '/live2d/GuardBot', makeZip(withCfg({
      model: 'GuardBot',
      motions: {
        idle: { file: 'motions/idle.motion3.json', loop: true },
        hand_wave: { file: 'motions/hand_wave.motion3.json', loop: false },
      },
      expressions: {
        coatDraped: { file: 'expressions/coatDraped.exp3.json', blocksMotions: ['hand_wave'] },
        starEyes: { file: 'expressions/starEyes.exp3.json' },
      },
      outfits: ['coatDraped'],
    })));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const g = await call(h, 'GET', '/live2d/GuardBot');
    assert.equal(g.status, 200);
    assert.deepEqual(g.body.outfitMotionGuards, { coatDraped: ['hand_wave'] });

    // Non-outfit expression with blocksMotions -> 400
    const nonOutfit = await call(h, 'PUT', '/live2d/GuardBot?overwrite=1', makeZip(withCfg({
      model: 'GuardBot',
      motions: {
        idle: { file: 'motions/idle.motion3.json', loop: true },
        hand_wave: { file: 'motions/hand_wave.motion3.json', loop: false },
      },
      expressions: {
        coatDraped: { file: 'expressions/coatDraped.exp3.json' },
        starEyes: { file: 'expressions/starEyes.exp3.json', blocksMotions: ['hand_wave'] },
      },
      outfits: ['coatDraped'],
    })));
    assert.equal(nonOutfit.status, 400);

    // Unknown motion in blocksMotions -> 400
    const unknownMotion = await call(h, 'PUT', '/live2d/GuardBot?overwrite=1', makeZip(withCfg({
      model: 'GuardBot',
      motions: { idle: { file: 'motions/idle.motion3.json', loop: true } },
      expressions: {
        coatDraped: { file: 'expressions/coatDraped.exp3.json', blocksMotions: ['missing_wave'] },
      },
      outfits: ['coatDraped'],
    })));
    assert.equal(unknownMotion.status, 400);
    assertNoLeftoverStaging(h);
  } finally { h.close(); }
});
