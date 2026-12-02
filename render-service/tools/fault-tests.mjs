#!/usr/bin/env node
// fault-tests.mjs — REAL-browser fault injection for POST /scenes (the unit tests in test/ use a fake Chromium; this one starts the real service).
// Ported from the old out-of-repo fault_tests.py (per-frame timeout, whole-loop budget, a VRM that will not load) and extended for the pre-deploy fixes
// (S1 page 404, S2 hung ffmpeg + queue release). After every case it checks: job state / error code, jobs/<id> and shm/<id> removed, no child process
// (Chromium, ffmpeg) of the server left, and the start+end `scene-summary` lines in the service log (S4).
//
//   node tools/fault-tests.mjs [case ...]        cases: frame_timeout loop_budget broken_vrm page_404 ffmpeg_hang_queue  (default: all)
//
// It never touches a deployed host: it stages the repo into a temp RENDER_ROOT with tools/stage-host-layout.sh and listens on 127.0.0.1 only.
// What it needs from the machine (it prints exactly what is missing and exits 2 = SKIPPED, not failed):
//   ARONA_FAULT_ASSETS   a directory with vrm/ and audio/ holding the files the scene uses (default scene: examples/duo-landscape.json -> arona_toon3c.vrm, BlueFatFish.vrm, t_a1.wav, t_a2.wav, t_b1.wav)
//   ARONA_FAULT_DEPS     a directory that has node_modules/ (three, @pixiv/three-vrm, playwright-core ...) and dist-multi/ (the player library build); linked into player/ and service/
//   PLAYWRIGHT_BROWSERS_PATH or ARONA_CHROMIUM_PATH   a Chromium for playwright (software GL is fine: slow but works)
//   FFMPEG (optional)    path of ffmpeg (default: ffmpeg on PATH)
//   ARONA_FAULT_SCENE (optional)  another scene json (default examples/duo-landscape.json)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import http from 'node:http';
import { spawn, execFileSync, spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '..');
const ASSETS = process.env.ARONA_FAULT_ASSETS, DEPS = process.env.ARONA_FAULT_DEPS, FFMPEG = process.env.FFMPEG || 'ffmpeg';
const missing = [];
if (!ASSETS || !fs.existsSync(`${ASSETS}/vrm`)) missing.push('ARONA_FAULT_ASSETS (dir with vrm/ and audio/)');
if (!DEPS || !fs.existsSync(`${DEPS}/node_modules`) || !fs.existsSync(`${DEPS}/dist-multi`)) missing.push('ARONA_FAULT_DEPS (dir with node_modules/ and dist-multi/)');
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && !process.env.ARONA_CHROMIUM_PATH) missing.push('PLAYWRIGHT_BROWSERS_PATH or ARONA_CHROMIUM_PATH (a Chromium)');
if (spawnSync(FFMPEG, ['-version']).error) missing.push(`ffmpeg (${FFMPEG} not runnable; set FFMPEG=)`);
if (missing.length) { console.log('fault-tests SKIPPED, missing:\n  - ' + missing.join('\n  - ')); process.exit(2); }
const baseScene = JSON.parse(fs.readFileSync(process.env.ARONA_FAULT_SCENE || `${repo}/examples/duo-landscape.json`, 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arona-fault-')), results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

// the fake ffmpeg: answers -filters; the FIRST encode hangs (records its pid), later encodes run the real ffmpeg
function writeHangOnceFfmpeg(file, marker) {
  fs.writeFileSync(file, `#!/bin/bash\nfor a in "$@"; do [ "$a" = "-filters" ] && exec ${JSON.stringify(FFMPEG)} "$@"; done\nif [ ! -e ${JSON.stringify(marker)} ]; then : > ${JSON.stringify(marker)}; exec sleep 600; fi\nexec ${JSON.stringify(FFMPEG)} "$@"\n`, { mode: 0o755 });
}
function childTree(pid) {   // all descendants of pid (Chromium, ffmpeg, sleep ...)
  let rows; try { rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' }).trim().split('\n').map((l) => { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l); return m && { pid: +m[1], ppid: +m[2], args: m[3] }; }).filter(Boolean); } catch { return []; }
  const out = []; const q = [pid]; while (q.length) { const p = q.shift(); for (const r of rows) if (r.ppid === p) { out.push(r); q.push(r.pid); } } return out;
}

// a GLB that passes the service's header/expression check (so validation accepts it) but has no meshes/nodes: the page's VRM loader must fail on it
function emptyVrm() {
  const json = JSON.stringify({ asset: { version: '2.0' }, extensionsUsed: ['VRMC_vrm'], extensions: { VRMC_vrm: { specVersion: '1.0', meta: { name: 'broken' }, expressions: { preset: { happy: {}, blink: {} } } } } });
  const pad = Buffer.from(json + ' '.repeat((4 - (json.length % 4)) % 4)), hdr = Buffer.alloc(20);
  hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(20 + pad.length, 8); hdr.writeUInt32LE(pad.length, 12); hdr.writeUInt32LE(0x4e4f534a, 16); return Buffer.concat([hdr, pad]);
}

async function withServer(name, idx, { env = {}, stage }, fn) {
  const root = `${tmp}/${name}`, shm = `${tmp}/${name}-shm`, port = 27800 + idx, internal = 28800 + idx, key = crypto.randomBytes(12).toString('hex');
  fs.mkdirSync(`${root}/jobs`, { recursive: true }); fs.mkdirSync(shm, { recursive: true });
  execFileSync('bash', [`${here}/stage-host-layout.sh`, root], { stdio: 'ignore' });
  fs.mkdirSync(`${root}/assets`); for (const k of fs.readdirSync(ASSETS)) fs.symlinkSync(path.resolve(ASSETS, k), `${root}/assets/${k}`);
  if (fs.lstatSync(`${root}/assets/vrm`).isSymbolicLink()) { const real = fs.readlinkSync(`${root}/assets/vrm`); fs.unlinkSync(`${root}/assets/vrm`); fs.mkdirSync(`${root}/assets/vrm`); for (const f of fs.readdirSync(real)) fs.symlinkSync(path.join(real, f), `${root}/assets/vrm/${f}`); }
  fs.symlinkSync(path.resolve(DEPS, 'node_modules'), `${root}/player/node_modules`); fs.symlinkSync(path.resolve(DEPS, 'node_modules'), `${root}/service/node_modules`); fs.symlinkSync(path.resolve(DEPS, 'dist-multi'), `${root}/player/dist-multi`);
  fs.writeFileSync(`${root}/.key`, key, { mode: 0o600 });
  stage?.(root);
  const logf = `${tmp}/${name}.log`, srv = spawn('node', ['service/server.mjs'], { cwd: root, stdio: ['ignore', fs.openSync(logf, 'a'), fs.openSync(logf, 'a')],
    env: { ...process.env, RENDER_ROOT: root, PORT: String(port), INTERNAL_PORT: String(internal), SHM_DIR: shm, SCENES_ALLOW_NO_DRAWTEXT: '1', FFMPEG, ...(typeof env === 'function' ? env(root) : env) } });
  const call = (method, p, body) => new Promise((resolve, reject) => { const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'x-render-key': key, 'content-type': 'application/json' } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null })); }); req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body)); });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await call('GET', '/health')).status === 200) break; } catch {} await sleep(200); }
    const wait = async (id, limitS = 240) => { const t0 = Date.now(); for (;;) { const s = (await call('GET', `/scenes/${id}`)).body; if (s.state === 'done' || s.state === 'error') return { ...s, secs: +((Date.now() - t0) / 1000).toFixed(1) }; if (Date.now() - t0 > limitS * 1000) throw new Error(`scene ${id} still ${s.state} after ${limitS} s`); await sleep(300); } };
    const submit = async (scene) => { const r = await call('POST', '/scenes', scene); if (r.status !== 202) throw new Error(`POST /scenes -> ${r.status} ${JSON.stringify(r.body)}`); return r.body.id; };
    const r = await fn({ call, wait, submit, root, shm, logf, srv });
    await sleep(1500);   // let the runner's finally and the browser exit
    return { ...r, root, shm, logf, leftovers: childTree(srv.pid).map((x) => x.args.slice(0, 60)) };
  } finally { srv.kill('SIGTERM'); await sleep(500); try { srv.kill('SIGKILL'); } catch {} }
}
const summaryLines = (logf) => fs.readFileSync(logf, 'utf8').split('\n').filter((l) => l.includes('scene-summary')).map((l) => JSON.parse(l.slice(l.indexOf('{'))));

const CASES = {
  async frame_timeout(i) {   // a page.evaluate that is too slow for SCENE_FRAME_TIMEOUT_MS -> E_SCENE_TIMEOUT, nothing left behind
    return withServer('frame_timeout', i, { env: { SCENE_FRAME_TIMEOUT_MS: '30' } }, async (c) => { const id = await c.submit(baseScene); return { ids: [id], jobs: [await c.wait(id)], expect: [{ state: 'error', code: 'E_SCENE_TIMEOUT' }] }; });
  },
  async loop_budget(i) {     // the whole-loop budget (0 s floor + 0.3 s a frame) is exceeded -> E_SCENE_TIMEOUT
    return withServer('loop_budget', i, { env: { SCENE_TOTAL_TIMEOUT_MIN_S: '0', SCENE_TOTAL_MS_PER_FRAME: '300' } }, async (c) => { const id = await c.submit(baseScene); return { ids: [id], jobs: [await c.wait(id)], expect: [{ state: 'error', code: 'E_SCENE_TIMEOUT' }] }; });
  },
  async broken_vrm(i) {      // a VRM that passes validation but cannot be loaded by the page -> the run fails (E_SCENE_LAYER_FAILED / E_SCENE_PAGE_LOAD), clean
    return withServer('broken_vrm', i, { stage: (root) => fs.writeFileSync(`${root}/assets/vrm/broken.vrm`, emptyVrm()) }, async (c) => {
      const sc = { ...baseScene, actors: [baseScene.actors[0], { ...baseScene.actors[1], vrm: 'broken.vrm' }] }, r = await c.call('POST', '/scenes', sc);
      if (r.status !== 202) return { ids: [], jobs: [{ state: 'rejected-at-validation', code: r.body.code }], expect: [{ state: 'rejected-at-validation', codeIn: ['E_SCENE_ACTOR_MODEL'] }] };
      return { ids: [r.body.id], jobs: [await c.wait(r.body.id)], expect: [{ state: 'error', codeIn: ['E_SCENE_LAYER_FAILED', 'E_SCENE_PAGE_LOAD'] }] }; });
  },
  async page_404(i) {        // S1: a module of the render page is missing -> fails within seconds (it used to take the whole 180 s), E_SCENE_PAGE_LOAD names the file
    return withServer('page_404', i, { stage: (root) => fs.rmSync(`${root}/player/scene-look.mjs`) }, async (c) => { const id = await c.submit(baseScene), j = await c.wait(id, 60);
      return { ids: [id], jobs: [j], expect: [{ state: 'error', code: 'E_SCENE_PAGE_LOAD', maxSecs: 30, messageHas: 'scene-look.mjs' }] }; });
  },
  async ffmpeg_hang_queue(i) {   // S2: the first ffmpeg encode hangs -> killed after SCENE_FFMPEG_TIMEOUT_S, E_SCENE_TIMEOUT; the scene queued BEHIND it then runs to the end (queue released)
    return withServer('ffmpeg_hang_queue', i, { stage: (root) => writeHangOnceFfmpeg(`${root}/hang-once.sh`, `${root}/hang.marker`), env: (root) => ({ FFMPEG: `${root}/hang-once.sh`, SCENE_FFMPEG_TIMEOUT_S: '4' }) }, async (c) => {
      const a = await c.submit(baseScene), b = await c.submit(baseScene), ja = await c.wait(a), jb = await c.wait(b);
      return { ids: [a, b], jobs: [ja, jb], expect: [{ state: 'error', code: 'E_SCENE_TIMEOUT', messageHas: 'ffmpeg timed out' }, { state: 'done' }] }; });
  },
};

// ---- run ----
const want = process.argv.slice(2), names = want.length ? want : Object.keys(CASES); let bad = 0;
for (const n of names) if (!CASES[n]) { console.log(`unknown case ${n}; have: ${Object.keys(CASES).join(' ')}`); process.exit(2); }
for (const [k, n] of names.entries()) {
  const t0 = Date.now(), fails = []; let r;
  try { r = await CASES[n](k); } catch (e) { console.log(`FAIL ${n}: ${e.stack || e}`); bad++; continue; }
  r.jobs.forEach((j, x) => { const e = r.expect[x] || {};
    if (e.state && j.state !== e.state) fails.push(`job ${x}: state ${j.state}, want ${e.state} (${j.code} ${j.error ?? ''})`);
    if (e.code && j.code !== e.code) fails.push(`job ${x}: code ${j.code}, want ${e.code}`);
    if (e.codeIn && !e.codeIn.includes(j.code)) fails.push(`job ${x}: code ${j.code}, want one of ${e.codeIn}`);
    if (e.messageHas && !String(j.error).includes(e.messageHas)) fails.push(`job ${x}: error text "${j.error}" lacks "${e.messageHas}"`);
    if (e.maxSecs && j.secs > e.maxSecs) fails.push(`job ${x}: took ${j.secs} s (> ${e.maxSecs} s)`); });
  for (const [x, id] of r.ids.entries()) { const j = r.jobs[x];
    if (j.state === 'error' && fs.existsSync(`${r.root}/jobs/${id}`)) fails.push(`jobs/${id} left behind after an error`);
    if (fs.existsSync(`${r.shm}/${id}`)) fails.push(`shm/${id} left behind`); }
  if (r.leftovers.length) fails.push(`child processes left after the run: ${r.leftovers.join(' | ')}`);
  const sums = summaryLines(r.logf); for (const id of r.ids) { const ev = sums.filter((x) => x.id === id).map((x) => x.ev).join(','); if (ev !== 'start,end') fails.push(`scene-summary lines for ${id}: "${ev}", want "start,end"`); }
  console.log(`${fails.length ? 'FAIL' : 'ok  '} ${n} (${((Date.now() - t0) / 1000).toFixed(0)} s): ${r.jobs.map((j) => `${j.state}${j.code ? '/' + j.code : ''}${j.secs ? ' ' + j.secs + 's' : ''}`).join(', ')}`);
  for (const f of fails) console.log('       - ' + f);
  if (fails.length) bad++;
}
console.log(bad ? `fault-tests: ${bad} case(s) FAILED` : `fault-tests: all ${names.length} case(s) passed`); process.exit(bad ? 1 : 0);
