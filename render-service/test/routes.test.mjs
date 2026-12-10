import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createScenes, parseQuiet, quietWait, gateMiB } from '../scenes.mjs';
import { writeWav } from '../audio-mix.mjs';
import { serverFns, tone } from './helpers.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-routes-')); for (const d of ['vrm', 'audio', 'bg']) fs.mkdirSync(`${root}/assets/${d}`, { recursive: true });
const fns = serverFns(); writeWav(`${root}/assets/audio/a1.wav`, tone(24000, 1.5, 220), 24000); writeWav(`${root}/assets/audio/b1.wav`, tone(24000, 1.0, 330), 24000);
// minimal GLB (VRM 1.0 JSON chunk only) so the real vrmCaps path can read its expressions
const glbJson = JSON.stringify({ asset: { version: '2.0' }, extensions: { VRMC_vrm: { meta: { name: 't' }, expressions: { preset: { happy: {}, blink: {} } } } } });
const pad = Buffer.from(glbJson + ' '.repeat((4 - (glbJson.length % 4)) % 4)); const hdr = Buffer.alloc(20); hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(20 + pad.length, 8); hdr.writeUInt32LE(pad.length, 12); hdr.writeUInt32LE(0x4e4f534a, 16);
for (const n of ['x.vrm', 'y.vrm', 'z.vrm', 'w.vrm']) fs.writeFileSync(`${root}/assets/vrm/${n}`, Buffer.concat([hdr, pad]));
const vrmCaps = (f) => { const j = JSON.parse(pad.toString()); return j && { expressions: ['smile', 'happy'], actions: ['nod', 'shake', 'tilt', 'hop', 'shy'] }; };

function harness(over = {}) {
  const jobs = new Map(), queue = []; let pumped = 0;
  const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const d = { ASSETS: `${root}/assets`, PLAYER: `${root}/player`, JOBS: `${root}/jobs`, SHM: `${root}/shm`, INTERNAL: 0, jobs, queue, pump: () => { pumped++; }, json, log() {}, readWav: fns.readWav, envelope: fns.envelope,
    freeVramMiB: () => 5000, freeDiskMB: () => 9000, freeShmMB: () => 9000, chromium: null, FONT: '', vrmModels: () => [], vrmCaps, vrmCredit: () => null, safeName: (n) => /^[A-Za-z0-9_.-]{1,80}$/.test(n) && !n.startsWith('.'),
    MIN_VRAM_MIB: 1200, MIN_DISK_MB: 1500, MIN_SHM_MB: 1000, MAX_PIXELS: 2.2e6, MAX_FRAMES: 1800, modelMiB: (v) => ({ 'x.vrm': 380, 'y.vrm': 123, 'z.vrm': 238, 'w.vrm': 380 })[v], env: { SCENES_QUIET: '' }, ...over };
  const scenes = createScenes(d);
  const srv = http.createServer(async (req, res) => { const u = new URL(req.url, 'http://x'), parts = u.pathname.split('/').filter(Boolean); if (await scenes.route(req, res, u, parts)) return; json(res, 404, { error: 'not found' }); });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ scenes, jobs, queue, get pumped() { return pumped; }, port: srv.address().port, close: () => srv.close() })));
}
const call = (h, method, p, body) => new Promise((resolve, reject) => { const req = http.request({ host: '127.0.0.1', port: h.port, method, path: p, headers: { 'content-type': 'application/json' } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b ? JSON.parse(b) : null })); }); req.on('error', reject); if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body)); req.end(); });
const scene = (e = {}) => ({ schema: 'arona-scene/1', canvas: { width: 640, height: 360, fps: 12 }, actors: [{ id: 'a', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }], timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav' }], ...e });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('POST /scenes/validate: 200 with the plan; 400 with code/path/errors for a bad scene; nothing is queued', async () => {
  const h = await harness(); try {
    const ok = await call(h, 'POST', '/scenes/validate', scene()); assert.equal(ok.status, 200); assert.equal(ok.body.ok, true); assert.equal(ok.body.plan.actors.length, 2); assert.ok(ok.body.plan.frames > 0); assert.equal(ok.body.plan.timeline[1].speaker, 'b');
    const bad = await call(h, 'POST', '/scenes/validate', scene({ timeline: [{ speaker: 'zz', audio: 'a1.wav' }] })); assert.equal(bad.status, 400); assert.equal(bad.body.code, 'E_SCENE_LINE_SPEAKER'); assert.equal(bad.body.path, 'timeline[0].speaker'); assert.ok(Array.isArray(bad.body.errors));
    const junk = await call(h, 'POST', '/scenes/validate', '{nope'); assert.equal(junk.status, 400); assert.equal(junk.body.code, 'E_SCENE_SCHEMA');
    assert.equal(h.queue.length, 0); assert.equal(h.pumped, 0);
  } finally { h.close(); }
});
test('POST /scenes: 202 queues one job and pumps; a bad body is 400 and queues nothing; GET status and 404s', async () => {
  const h = await harness(); try {
    const r = await call(h, 'POST', '/scenes', scene()); assert.equal(r.status, 202); assert.equal(r.body.kind, 'scene'); assert.equal(r.body.state, 'queued'); assert.equal(h.queue.length, 1); assert.equal(h.pumped, 1); assert.ok(h.jobs.get(r.body.id).scene);
    const g = await call(h, 'GET', `/scenes/${r.body.id}`); assert.equal(g.status, 200); assert.equal(g.body.id, r.body.id); assert.deepEqual(g.body.actors.map((a) => a.vrm), ['x.vrm', 'y.vrm']);
    assert.equal((await call(h, 'GET', `/scenes/${r.body.id}/video.mp4`)).status, 409);
    assert.equal((await call(h, 'GET', '/scenes/nope')).status, 404);
    h.jobs.set('plain', { id: 'plain', state: 'done', params: {} }); assert.equal((await call(h, 'GET', '/scenes/plain')).status, 404, 'a /jobs job is not a scene');
    assert.equal((await call(h, 'POST', '/scenes', scene({ canvas: { width: 2048, height: 1500 } }))).body.code, 'E_SCENE_PIXELS'); assert.equal(h.queue.length, 1);
    assert.equal((await call(h, 'DELETE', '/scenes/x')).status, 404);
  } finally { h.close(); }
});
test('POST /scenes: queue full is 429 E_SCENE_BUSY, low VRAM/disk is 507 E_SCENE_RESOURCE (the VRAM gate follows the actors\' own models)', async () => {
  let h = await harness(); try { for (let i = 0; i < 5; i++) h.queue.push({}); const r = await call(h, 'POST', '/scenes', scene()); assert.equal(r.status, 429); assert.equal(r.body.code, 'E_SCENE_BUSY'); } finally { h.close(); }
  // need = 120 fixed + 380 (x) + 123 (y) = 623 -> gate max(1200, 623 + 750) = 1373
  h = await harness({ freeVramMiB: () => 1350 }); try {
    const r = await call(h, 'POST', '/scenes', scene()); assert.equal(r.status, 507); assert.equal(r.body.code, 'E_SCENE_RESOURCE'); assert.match(r.body.error, /needs about 623 MiB and the gate is 1373/);
    const one = await call(h, 'POST', '/scenes', { ...scene(), actors: [{ id: 'a', vrm: 'x.vrm' }], timeline: [{ speaker: 'a', audio: 'a1.wav' }] }); assert.equal(one.status, 202, 'one actor: 500 + 750 -> the 1200 floor');
    const two = await call(h, 'POST', '/scenes', { ...scene(), actors: [{ id: 'a', vrm: 'y.vrm' }, { id: 'b', vrm: 'y.vrm' }] }); assert.equal(two.status, 202, 'two light actors: 120 + 246 + 750 = 1116 -> floor 1200');
    assert.equal((await call(h, 'POST', '/scenes/validate', scene())).status, 200, 'validate never refuses for resources');
    assert.equal((await call(h, 'POST', '/scenes/validate', scene())).body.plan.vramGateMiB, 1373);
  } finally { h.close(); }
  h = await harness({ freeVramMiB: () => 1900 }); try {
    const quad = { ...scene(), actors: ['x', 'y', 'z', 'w'].map((v, i) => ({ id: 'a' + i, vrm: v + '.vrm' })), timeline: ['a0', 'a1', 'a2', 'a3'].map((s) => ({ speaker: s, audio: 'a1.wav' })) };
    const r = await call(h, 'POST', '/scenes', quad); assert.equal(r.status, 507, '4 actors: 120 + 380 + 123 + 238 + 380 = 1241 + 750 = 1991 > 1900'); assert.match(r.body.error, /needs about 1241/);
  } finally { h.close(); }
  h = await harness({ freeDiskMB: () => 1400 }); try { const r = await call(h, 'POST', '/scenes', scene()); assert.equal(r.status, 507); assert.equal(r.body.code, 'E_SCENE_RESOURCE'); } finally { h.close(); }
  h = await harness({ freeVramMiB: () => -1 }); try { assert.equal((await call(h, 'POST', '/scenes', scene())).status, 202, 'no nvidia-smi (-1) does not block, as in /jobs'); } finally { h.close(); }
  assert.equal(gateMiB(1200, 500), 1250); assert.equal(gateMiB(1200, 100), 1200); assert.equal(gateMiB(1200, 1241), 1991); assert.equal(gateMiB(1200, 500, 0), 1200);
});
test('quiet window: 08:55-09:30 China time answers 503 E_SCENE_QUIET_WINDOW with Retry-After; validate still works; outside the window it passes', () => {
  const q = parseQuiet('08:55-09:30'); assert.deepEqual([q.from, q.to], [535, 570]);
  const at = (hhmmCst) => { const [h, m] = hhmmCst.split(':').map(Number); return new Date(Date.UTC(2026, 11, 1, (h + 24 - 8) % 24, m, 0)); };
  assert.equal(quietWait(q, at('08:54')), 0); assert.equal(quietWait(q, at('08:55')), 35 * 60); assert.equal(quietWait(q, at('09:00')), 30 * 60); assert.equal(quietWait(q, at('09:29')), 60); assert.equal(quietWait(q, at('09:30')), 0);
  assert.equal(quietWait(null, at('09:00')), 0); assert.equal(parseQuiet(''), null); assert.equal(parseQuiet('nonsense'), null);
  const wrap = parseQuiet('23:30-00:30'); assert.ok(quietWait(wrap, at('23:45')) > 0); assert.ok(quietWait(wrap, at('00:10')) > 0); assert.equal(quietWait(wrap, at('12:00')), 0);
});
test('quiet window is OFF by default (no SCENES_QUIET): /info lists none and POST /scenes is never 503; an explicit value turns it on', async () => {
  const off = await harness({ env: {} }); try { assert.equal(off.scenes.quiet, null); assert.deepEqual(off.scenes.info().quiet, []); const r = await call(off, 'POST', '/scenes', scene()); assert.equal(r.status, 202); } finally { off.close(); }
  const on = await harness({ env: { SCENES_QUIET: '08:55-09:30' } }); try { assert.deepEqual(on.scenes.info().quiet, ['08:55-09:30 CST']); } finally { on.close(); }
});
test('quiet window through the route (uses the clock: forced via a window that covers every minute)', async () => {
  const h = await harness({ env: { SCENES_QUIET: '00:00-23:59' } }); try {
    const r = await call(h, 'POST', '/scenes', scene()); assert.equal(r.status, 503); assert.equal(r.body.code, 'E_SCENE_QUIET_WINDOW'); assert.ok(+r.headers['retry-after'] > 0); assert.equal(h.queue.length, 0);
    assert.equal((await call(h, 'POST', '/scenes/validate', scene())).status, 200);
  } finally { h.close(); }
});
test('/info block: schema, vrm only, 4 actors, layouts, overlap unsupported; SCENES_MAX_ACTORS caps it', async () => {
  const h = await harness(); const i = h.scenes.info(); h.close();
  assert.equal(i.schema, 'arona-scene/1'); assert.deepEqual(i.backends, ['vrm']); assert.equal(i.maxActors, 4); assert.deepEqual(Object.keys(i.layouts), ['solo', 'duo-lr', 'trio', 'quad', 'custom']); assert.equal(i.overlap, 'unsupported'); assert.equal(i.vram.minMiB, 1200); assert.equal(i.vram.marginMiB, 750); assert.match(i.vram.formula, /sum\(model MiB/); assert.deepEqual(i.canvasPresets.landscape, { width: 1280, height: 720 });
  const h2 = await harness({ env: { SCENES_QUIET: '', SCENES_MAX_ACTORS: '2' } }); assert.equal(h2.scenes.info().maxActors, 2); assert.equal((await call(h2, 'POST', '/scenes/validate', { ...scene(), actors: ['a', 'b', 'c'].map((id, k) => ({ id, vrm: ['x', 'y', 'z'][k] + '.vrm' })) })).body.code, 'E_SCENE_ACTOR_COUNT'); h2.close();
});

// ---- camera + filter surface (validate summary, /info) ----
const roomCaps = (f) => (f === 'room.glb' ? { glb: { camera: {}, lights: [] }, config: { views: { wide: { zoom: 1 }, face: { y: 0.03, zoom: 3.2, lens: 3 } } } } : null);
test('POST /scenes/validate with a moving camera returns plan.camera (keys, number of picture changes); a static camera / no camera adds nothing; E_SCENE_CAMERA_* are 400 with a path', async () => {
  const h = await harness({ roomCaps }); try {
    const room = (camera, e = {}) => scene({ background: { bg3d: 'room.glb' }, camera, ...e });
    const ok = await call(h, 'POST', '/scenes/validate', room({ view: 'wide', viewTimeline: [{ t: 0.5, view: 'face', focus: 'a', dur: 0.4 }, { t: 2, view: 'wide', focus: null }] })); assert.equal(ok.status, 200);
    const c = ok.body.plan.camera; assert.equal(c.dynamic, true); assert.equal(c.switches, 2); assert.equal(c.cuts, 1); assert.equal(c.transitions, 1); assert.equal(c.keys[0].focus, 'a'); assert.equal(c.keys[0].view.lens, 3); assert.equal(c.keys[0].dur, 0.4); assert.equal(c.keys[1].cut, true); assert.equal(c.base.zoom, 1);
    const sp = await call(h, 'POST', '/scenes/validate', room({ mode: 'speaker', speaker: { outro: 'wide' } })); assert.equal(sp.status, 200); assert.equal(sp.body.plan.camera.mode, 'speaker'); assert.deepEqual(sp.body.plan.camera.keys.slice(0, 2).map((k) => k.focus), ['a', 'b']); assert.ok(sp.body.plan.camera.keys.every((k) => k.auto));
    assert.equal((await call(h, 'POST', '/scenes/validate', room({ view: 'face' }))).body.plan.camera, undefined, 'a fixed view has no camera plan, so old plans are unchanged');
    assert.equal((await call(h, 'POST', '/scenes/validate', scene())).body.plan.camera, undefined);
    const bad = await call(h, 'POST', '/scenes/validate', room({ viewTimeline: [{ t: 1, dur: 3, view: 'face' }, { t: 2, view: 'wide' }] })); assert.equal(bad.status, 400); assert.equal(bad.body.code, 'E_SCENE_CAMERA_TIME'); assert.equal(bad.body.path, 'camera.viewTimeline');
    const b2 = await call(h, 'POST', '/scenes/validate', room({ follow: 'nobody' })); assert.equal(b2.body.code, 'E_SCENE_CAMERA_TARGET'); assert.equal(b2.body.path, 'camera.follow');
    const b3 = await call(h, 'POST', '/scenes/validate', room({ lens: 9 })); assert.equal(b3.body.code, 'E_SCENE_CAMERA_RANGE'); assert.equal(b3.body.path, 'camera.lens');
    assert.equal(h.queue.length, 0);
  } finally { h.close(); }
});
test('POST /scenes/validate with a filter echoes it; a bad one is E_SCENE_FILTER; /info.scenes lists the camera and filter capabilities', async () => {
  const h = await harness({ roomCaps }); try {
    const ok = await call(h, 'POST', '/scenes/validate', scene({ filter: { bloom: 0.5 } })); assert.equal(ok.status, 200); assert.deepEqual(ok.body.plan.filter, { preset: 'blue-night', bloom: 0.5 });
    assert.equal((await call(h, 'POST', '/scenes/validate', scene())).body.plan.filter, undefined);
    const bad = await call(h, 'POST', '/scenes/validate', scene({ filter: { bloom: 9 } })); assert.equal(bad.status, 400); assert.equal(bad.body.code, 'E_SCENE_FILTER'); assert.equal(bad.body.path, 'filter.bloom');
    const info = h.scenes.info(); assert.deepEqual(info.camera.modes, ['fixed', 'speaker']); assert.equal(info.camera.ranges.zoom.max, 5); assert.equal(info.camera.viewTimeline.maxKeys, 100); assert.deepEqual(info.camera.viewTimeline.eases, ['linear', 'in', 'out', 'inout']);
    assert.deepEqual(info.filter.presets, ['blue-night']); assert.ok(info.filter.keys.includes('dofRange')); assert.equal(info.filter.strength.max, 2); assert.equal(info.camera.speaker.defaults.minShot, 0.8);
  } finally { h.close(); }
});

test('Live2D opts into /info discovery, queues distinct models and exposes flat-camera keys', async () => {
  const h = await harness({ live2dCaps: n => n === 'Arona' || n === 'Plana' ? { motions: [{ alias: 'nod' }], expressions: ['happy'] } : null });
  try {
    assert.deepEqual(h.scenes.info().backends, ['vrm', 'live2d']);
    const body = scene({ actors: [{ id: 'a', live2d: 'Arona' }, { id: 'b', live2d: 'Plana' }], camera2d: { mode: 'speaker' } });
    const v = await call(h, 'POST', '/scenes/validate', body);
    assert.equal(v.status, 200);
    assert.equal(v.body.plan.backend, 'live2d');
    assert.deepEqual(v.body.plan.camera2d.keys.map(k => k.focus), ['a', 'b', null]);
    assert.equal(v.body.plan.vramGateMiB, 1254);
    const r = await call(h, 'POST', '/scenes', body);
    assert.equal(r.status, 202);
    assert.deepEqual(r.body.actors, body.actors);
    assert.equal(h.jobs.get(r.body.id).scene.backend, 'live2d');
  } finally { h.close(); }
});
