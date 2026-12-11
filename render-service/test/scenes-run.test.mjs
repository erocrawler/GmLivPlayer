// runScene() under failure, with a FAKE Chromium (no GPU, no browser): what happens to the shared queue, the disk and the logs when the page or ffmpeg misbehaves.
// The real-browser counterpart is tools/fault-tests.mjs (npm-free: `node tools/fault-tests.mjs`, see docs/AGENT-GUIDE.md / README "Tests").
import test from 'node:test'; import assert from 'node:assert/strict'; import { EventEmitter } from 'node:events'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createScenes } from '../scenes.mjs';
import { writeWav } from '../audio-mix.mjs';
import { serverFns, tone } from './helpers.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-run-')); for (const d of ['vrm', 'audio', 'bg']) fs.mkdirSync(`${root}/assets/${d}`, { recursive: true });
const fns = serverFns(); writeWav(`${root}/assets/audio/a1.wav`, tone(24000, 1.0, 220), 24000); writeWav(`${root}/assets/audio/b1.wav`, tone(24000, 0.6, 330), 24000);
for (const n of ['x.vrm', 'y.vrm']) fs.writeFileSync(`${root}/assets/vrm/${n}`, 'not read: vrmCaps/modelMiB are faked');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// a script that stands in for ffmpeg: answers `-filters`, and otherwise records its pid and hangs (or exits 1 / succeeds)
function fakeFfmpeg(name, mode) {
  const f = `${root}/${name}.sh`, pidf = `${root}/${name}.pid`;
  fs.writeFileSync(f, `#!/bin/bash\nfor a in "$@"; do [ "$a" = "-filters" ] && { echo " ... drawtext  V->V  Draw text"; exit 0; }; done\necho $$ > ${pidf}\n${mode === 'hang' ? 'exec sleep 600' : mode === 'fail' ? 'echo boom >&2; exit 1' : 'for last; do :; done; echo mp4 > "$last"'}\n`, { mode: 0o755 });
  return { bin: f, pid: () => (fs.existsSync(pidf) ? +fs.readFileSync(pidf, 'utf8') : null) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// a fake playwright: chromium.launch() -> browser -> page. `page` behaviour is given by hooks; every call is recorded.
export function fakeChromium(hooks = {}) {
  const state = { launched: 0, closed: 0, frames: 0, pages: [] };
  const chromium = { launch: async () => { state.launched++;
    const page = new EventEmitter(); state.pages.push(page);
    page.goto = async (url) => { await hooks.onGoto?.(page, url); };
    page.waitForFunction = (fn) => (hooks.onWait ? hooks.onWait(page) : Promise.resolve());   // default: the page is ready at once
    page.evaluate = async (fn, arg) => { const src = String(fn);
      if (src.includes('window.err')) return hooks.pageErr ?? null;
      if (src.includes('initScene')) return hooks.onInit ? hooks.onInit(page, arg) : { actors: [], room: null };
      if (src.includes('renderer()')) return 'fake-gl';
      if (src.includes('stepScene')) { state.frames++; return hooks.onStep ? hooks.onStep(page, arg) : {}; }
      if (src.includes('disposeScene')) return { geometries: 0 };
      return null; };
    page.context = () => ({ newCDPSession: async () => ({ send: async () => ({ data: Buffer.from('jpg').toString('base64') }) }) });
    return { newPage: async () => page, close: async () => { state.closed++; if (hooks.closeHangs) await new Promise(() => {}); }, process: () => hooks.proc };
  } };
  return { chromium, state };
}

// build a scenes instance + a validated job (through POST /scenes' own validator: a real job.scene)
export async function makeJob({ chromium, env = {}, log = () => {}, freeVramMiB = () => 5000, scene = {} } = {}) {
  const jobs = new Map(), queue = [];
  const json = (res, code, obj) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
  const caps = { expressions: ['smile', 'happy'], actions: ['nod', 'shake', 'tilt', 'hop', 'shy'] };
  const d = { ASSETS: `${root}/assets`, PLAYER: `${root}/player`, JOBS: `${root}/jobs`, SHM: `${root}/shm`, INTERNAL: 0, jobs, queue, pump() {}, json, log, readWav: fns.readWav, envelope: fns.envelope, freeVramMiB, freeDiskMB: () => 9000, freeShmMB: () => 9000,
    chromium, FONT: '', vrmModels: () => [], vrmCaps: () => caps, vrmCredit: () => null, safeName: (n) => /^[A-Za-z0-9_.-]{1,80}$/.test(n),
    MIN_VRAM_MIB: 1200, MIN_DISK_MB: 1500, MIN_SHM_MB: 1000, MAX_PIXELS: 2.2e6, MAX_FRAMES: 1800, modelMiB: (v) => ({ 'x.vrm': 380, 'y.vrm': 123 })[v], env: { SCENES_QUIET: '', ...env } };
  const scenes = createScenes(d);
  const body = { schema: 'arona-scene/1', canvas: { width: 320, height: 180, fps: 12 }, pre: 0.2, post: 0.2, actors: [{ id: 'a', vrm: 'x.vrm' }, { id: 'b', vrm: 'y.vrm' }],
    timeline: [{ speaker: 'a', audio: 'a1.wav' }, { speaker: 'b', audio: 'b1.wav' }], ...scene };
  const v = (await import('../scene-plan.mjs')).validateScene(body, scenes.ctx);
  const job = { id: 'job' + Math.random().toString(16).slice(2, 10), state: 'running', scene: v.scene, warnings: v.warnings, created: Date.now(), frames: v.scene.frames, videoSec: v.scene.videoSec };
  jobs.set(job.id, job);
  return { scenes, job, dirs: { job: `${root}/jobs/${job.id}`, shm: `${root}/shm/${job.id}` } };
}
const settle = (p) => p.then(() => null, (e) => e);

// ---------------------------------------------------------------- S2: ffmpeg cannot hold the queue
test('S2: a hung ffmpeg is killed after SCENE_FFMPEG_TIMEOUT_S: E_SCENE_TIMEOUT, process gone, browser closed, disk clean, and runScene RETURNS (the queue moves on)', async () => {
  const ff = fakeFfmpeg('ff-hang', 'hang'), { chromium, state } = fakeChromium();
  const { scenes, job, dirs } = await makeJob({ chromium, env: { FFMPEG: ff.bin, SCENE_FFMPEG_TIMEOUT_S: '0.6' } });
  const t0 = Date.now(), e = await settle(scenes.runScene(job)), took = Date.now() - t0;
  assert.ok(e, 'must reject'); assert.equal(e.code, 'E_SCENE_TIMEOUT'); assert.match(e.message, /ffmpeg.*timed out after 0\.6 s/); assert.equal(job.errorCode, 'E_SCENE_TIMEOUT');
  assert.ok(took < 5000, `returned in ${took} ms, not after the 600 s sleep`);
  assert.ok(state.frames > 0, 'it did render frames first'); assert.equal(state.closed, 1, 'browser closed');
  const pid = ff.pid(); assert.ok(pid, 'the fake ffmpeg started'); await new Promise((r) => setTimeout(r, 100)); assert.equal(alive(pid), false, 'ffmpeg was SIGKILLed');
  assert.equal(fs.existsSync(dirs.job), false, 'jobs/<id> removed'); assert.equal(fs.existsSync(dirs.shm), false, 'shm/<id> removed');
});
test('S2: a failing ffmpeg still reports its stderr (not a timeout); a good one finishes', async () => {
  let r = await makeJob({ chromium: fakeChromium().chromium, env: { FFMPEG: fakeFfmpeg('ff-fail', 'fail').bin } });
  let e = await settle(r.scenes.runScene(r.job)); assert.ok(e); assert.notEqual(e.code, 'E_SCENE_TIMEOUT'); assert.match(e.message, /boom/);
  r = await makeJob({ chromium: fakeChromium().chromium, env: { FFMPEG: fakeFfmpeg('ff-ok', 'ok').bin } });
  e = await settle(r.scenes.runScene(r.job)); assert.equal(e, null); assert.ok(r.job.bytes > 0); assert.ok(fs.existsSync(`${r.dirs.job}/video.mp4`)); assert.equal(fs.existsSync(r.dirs.shm), false);
});
test('S2: a browser that never closes is abandoned after SCENE_CLOSE_TIMEOUT_MS (and killed through browser.process()); the runner still returns', async () => {
  let killed = null; const proc = { kill: (sig) => { killed = sig; } };
  const { chromium, state } = fakeChromium({ closeHangs: true, proc }), ff = fakeFfmpeg('ff-ok2', 'ok');
  const { scenes, job } = await makeJob({ chromium, env: { FFMPEG: ff.bin, SCENE_CLOSE_TIMEOUT_MS: '300' } });
  const t0 = Date.now(), e = await settle(scenes.runScene(job)); assert.equal(e, null); assert.ok(Date.now() - t0 < 4000); assert.equal(state.closed, 1); assert.equal(killed, 'SIGKILL');
});

// ---------------------------------------------------------------- S1: a page that cannot load fails at once, not after the 180 s load timeout
const ORIGIN = 'http://127.0.0.1:0';   // INTERNAL = 0 in this harness
const res = (url, status) => ({ status: () => status, url: () => url });
const never = () => new Promise(() => {});
async function failsFast(hooks, code, re, { env = {} } = {}) {
  const { chromium, state } = fakeChromium({ onWait: never, ...hooks }), ff = fakeFfmpeg('ff-ok-s1', 'ok');
  const { scenes, job, dirs } = await makeJob({ chromium, env: { FFMPEG: ff.bin, ...env } });
  const t0 = Date.now(), e = await settle(scenes.runScene(job)), took = Date.now() - t0;
  assert.ok(e, 'must reject'); assert.equal(e.code, code); assert.match(e.message, re); assert.equal(job.errorCode, code); assert.ok(took < 3000, `failed in ${took} ms (the load timeout is 180000)`);
  assert.equal(state.closed, 1, 'browser closed'); assert.equal(fs.existsSync(dirs.job), false); assert.equal(fs.existsSync(dirs.shm), false);
  return { e, state };
}
test('S1: a page module that 404s (the real-world repro: scene-look.mjs missing) -> E_SCENE_PAGE_LOAD at once, naming the file', async () => {
  await failsFast({ onGoto: (p) => { p.emit('response', res(`${ORIGIN}/render-scene.html?w=320`, 200)); p.emit('response', res(`${ORIGIN}/scene-look.mjs`, 404)); } }, 'E_SCENE_PAGE_LOAD', /\/scene-look\.mjs \(HTTP 404\)/);
});
test('S1: a failed request on our origin, a pageerror while loading, and a Chromium crash all end the run at once', async () => {
  await failsFast({ onGoto: (p) => p.emit('requestfailed', { url: () => `${ORIGIN}/dist-multi/vrm.js`, failure: () => ({ errorText: 'net::ERR_CONNECTION_REFUSED' }) }) }, 'E_SCENE_PAGE_LOAD', /dist-multi\/vrm\.js.*ERR_CONNECTION_REFUSED/);
  await failsFast({ onGoto: (p) => p.emit('pageerror', new Error('SyntaxError: boom')) }, 'E_SCENE_PAGE_LOAD', /page error while loading: SyntaxError: boom/);
  await failsFast({ onGoto: (p) => p.emit('crash') }, 'E_SCENE_PAGE_CRASH', /crashed/);
});
test('S1: a page that dies in the middle of the frame loop (crash) is not waited for frame after frame', async () => {
  let n = 0; const { state } = await failsFast({ onWait: undefined, onStep: (p) => { if (++n === 3) { p.emit('crash'); return never(); } return {}; } }, 'E_SCENE_PAGE_CRASH', /crashed/, { env: { SCENE_FRAME_TIMEOUT_MS: '1500' } });
  assert.ok(state.frames <= 3);
});
test('S1: noise that must NOT fail a scene: favicon 404, another origin, 200/304 answers, a pageerror after the page reported ready', async () => {
  const { chromium } = fakeChromium({ onGoto: (p) => { p.emit('response', res(`${ORIGIN}/favicon.ico`, 404)); p.emit('response', res('https://elsewhere.example/x.js', 404)); p.emit('response', res(`${ORIGIN}/scene-core.mjs`, 304)); p.emit('requestfailed', { url: () => 'https://elsewhere.example/y', failure: () => null }); },
    onInit: (p) => ({ actors: [], room: null }), onStep: (p) => { p.emit('pageerror', new Error('late and harmless')); return {}; } });
  const { scenes, job } = await makeJob({ chromium, env: { FFMPEG: fakeFfmpeg('ff-ok-s1b', 'ok').bin } });
  assert.equal(await settle(scenes.runScene(job)), null); assert.ok(job.bytes > 0);
});

// ---------------------------------------------------------------- S4: one structured summary line at the start and one at the end
const summaries = (lines) => lines.filter((l) => l[0] === 'scene-summary').map((l) => JSON.parse(l[1]));
test('S4: a good run logs start+end summaries (id, actors, frames, renderer, VRAM gate verdict, free VRAM before/after, seconds, result)', async () => {
  const lines = [], vrams = [4000, 3900]; const { chromium } = fakeChromium({ onInit: () => ({ actors: [], room: null }) });
  const { scenes, job } = await makeJob({ chromium, log: (...a) => lines.push(a), freeVramMiB: () => vrams.shift() ?? 3900, env: { FFMPEG: fakeFfmpeg('ff-ok-s4', 'ok').bin } });
  assert.equal(await settle(scenes.runScene(job)), null);
  const [s, e, ...more] = summaries(lines); assert.equal(more.length, 0); assert.equal(s.ev, 'start'); assert.equal(e.ev, 'end'); assert.equal(s.id, job.id); assert.equal(e.id, job.id);
  assert.equal(s.actors, 2); assert.equal(s.frames, job.frames); assert.equal(s.vramGate, 'pass'); assert.equal(s.vramNeedMiB, 623); assert.equal(s.vramGateMiB, 1373); assert.equal(s.freeVramBeforeMiB, 4000); assert.equal(s.renderer, null);
  assert.equal(e.renderer, 'fake-gl'); assert.equal(e.freeVramBeforeMiB, 4000); assert.equal(e.freeVramAfterMiB, 3900); assert.equal(e.result, 'ok'); assert.equal(e.code, null); assert.ok(e.elapsedSec >= 0 && e.bytes > 0 && e.renderSec >= 0);
});
test('S4: a failed run still logs its end line with result=error and the code; no GPU -> free VRAM is "n/a", gate verdict "n/a"; a low-VRAM refusal shows verdict "fail"', async () => {
  let lines = []; let r = await makeJob({ chromium: fakeChromium({ onGoto: (p) => p.emit('response', res(`${ORIGIN}/scene-look.mjs`, 404)), onWait: never }).chromium, log: (...a) => lines.push(a), freeVramMiB: () => -1 });
  assert.ok(await settle(r.scenes.runScene(r.job))); let [s, e] = summaries(lines); assert.equal(s.vramGate, 'n/a'); assert.equal(s.freeVramBeforeMiB, 'n/a'); assert.equal(e.freeVramAfterMiB, 'n/a'); assert.equal(e.result, 'error'); assert.equal(e.code, 'E_SCENE_PAGE_LOAD');
  lines = []; r = await makeJob({ chromium: fakeChromium().chromium, log: (...a) => lines.push(a), freeVramMiB: () => 1000 });
  assert.equal((await settle(r.scenes.runScene(r.job))).code, 'E_SCENE_RESOURCE'); [s, e] = summaries(lines); assert.equal(s.vramGate, 'fail'); assert.equal(s.freeVramBeforeMiB, 1000); assert.equal(e.code, 'E_SCENE_RESOURCE');
});
