// scenes: POST /scenes — a shared VRM scene or composited Live2D actor layers, arona-scene/1.
// Mounted by server.mjs through createScenes(deps); /jobs is untouched. Everything not tied to the server's internals
// lives in scene-plan.mjs / audio-mix.mjs / ./scene-core.mjs and is unit-tested in node.
import fs from 'node:fs'; import crypto from 'node:crypto'; import { execFile } from 'node:child_process';
import { validateScene, buildFramePlan, estimate, SceneValidationError, httpStatusFor, SCENE_LIMITS, CANVAS_PRESETS } from './scene-plan.mjs';
import { vowelTrack as defaultVowelTrack } from './vowel-track.mjs';
import { wavInfo, buildTracks, writeWav } from './audio-mix.mjs';
import { layoutNames, LAYOUTS, SCENE_SCHEMA } from './scene-core.mjs';
import { FILTERS, FILTER_KEYS, FILTER_STRENGTH } from './fx-config.mjs';
import { cameraSummary, CAMERA_VIEW_RANGES, CAMERA_EASES, CAMERA_LIMITS, SPEAKER_DEFAULTS, SPEAKER_RANGES } from './scene-camera.mjs';
import { LOOKAT_DEFAULTS, LOOKAT_RANGES, LOOKAT_RESERVED, buildLookSegments, lineTargets } from './scene-look.mjs';
import { estimateCached, sceneVramMiB } from './vram-estimate.mjs';

// The VRAM gate of a scene = max(the /jobs gate, estimated need + margin). The need is the fixed part once plus every actor's own VRM (file-based estimate, x0.6..x1.5,
// never measured on the 3090); the margin is what /jobs' own 1200 MiB gate leaves over a measured single-VRM run (~456 MiB): Strata/llama can grow by that much.
export const gateMiB = (minMiB, needMiB, marginMiB = 750) => Math.max(minMiB, Math.ceil(needMiB + marginMiB));

/** "HH:MM-HH:MM" in China time (UTC+8) -> {from, to} minutes, or null for '' (no quiet window) */
export function parseQuiet(s) {
  if (!s) return null; const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(s.trim()); if (!m) return null;
  return { from: +m[1] * 60 + +m[2], to: +m[3] * 60 + +m[4], text: s.trim() };
}
/** seconds to wait if `now` (Date) is inside the window, else 0 */
export function quietWait(q, now = new Date()) {
  if (!q) return 0; const cst = (now.getUTCHours() * 60 + now.getUTCMinutes() + 480) % 1440;
  const inside = q.from <= q.to ? cst >= q.from && cst < q.to : cst >= q.from || cst < q.to;
  if (!inside) return 0; const left = ((q.to - cst + 1440) % 1440) * 60 - now.getUTCSeconds(); return Math.max(1, left);
}

export function createScenes(d) {
  const { ASSETS, PLAYER, JOBS, SHM, INTERNAL, jobs, queue, pump, json, log, readWav, envelope, vowelTrack = defaultVowelTrack, freeVramMiB, freeDiskMB, freeShmMB, chromium, FONT, vrmModels, vrmCaps, vrmCredit, safeName,
    MIN_VRAM_MIB, MIN_DISK_MB, MIN_SHM_MB, MAX_PIXELS, MAX_FRAMES } = d;
  const env = d.env || process.env;
  const quiet = parseQuiet(env.SCENES_QUIET || '');   // OFF by default (duo 2026-12-02: the only client is Arona); an explicit SCENES_QUIET="HH:MM-HH:MM" (China time) turns the window on
  const frameTimeoutMs = +(env.SCENE_FRAME_TIMEOUT_MS || 30000), loadTimeoutMs = +(env.SCENE_LOAD_TIMEOUT_MS || 180000);
  const totalTimeoutMs = (frames) => Math.max(+(env.SCENE_TOTAL_TIMEOUT_MIN_S ?? 300) * 1000, frames * +(env.SCENE_TOTAL_MS_PER_FRAME ?? 4000));   // whole frame loop: at least 5 min, else 4 s a frame
  const maxActors = Math.min(SCENE_LIMITS.maxActors, +(env.SCENES_MAX_ACTORS || SCENE_LIMITS.maxActors));
  const FIXED = +(env.SCENES_VRAM_FIXED_MIB ?? 120), MARGIN = +(env.SCENES_VRAM_MARGIN_MIB ?? 750);
  const modelMiB = d.modelMiB || ((vrm) => estimateCached(`${ASSETS}/vrm/${vrm}`)?.modelMiB ?? 400);   // an unreadable file counts as a big one
  const live2dMiB = d.live2dMiB || (() => 192); // conservative per actor including the atlas and a separate rendering context
  const estimateModel = (vrm, live2d) => live2d ? live2dMiB(live2d) : modelMiB(vrm);
  const roomMiB = (scene) => {
    const { bg3d, config, lights } = scene.background;
    if (!bg3d) return 0;
    const model = estimateCached(`${ASSETS}/bg3d/${bg3d}`);
    const shadow = config.shadow || {}, mapSize = shadow.mapSize ?? 4096;
    const casters = (lights || []).filter(l => l.type === 'directional' || l.type === 'spot').length;
    const maps = shadow.enabled === false ? 0 : casters * mapSize ** 2 * (shadow.type === 'VSM' ? 16 : 8);
    const ss = config.supersample ?? 1, buffer = scene.canvas.width * scene.canvas.height * (ss ** 2 - 1) * 16;
    return Math.ceil(128 + (model?.modelMiB ?? 200) + (maps + buffer) / 2**20);
  };
  const vramFor = (scene) => {
    const room = roomMiB(scene), models = scene.actors.map((a) => estimateModel(a.vrm, a.live2d)), need = sceneVramMiB(models, FIXED + room);
    return { need, gate: gateMiB(MIN_VRAM_MIB, need, MARGIN), room };
  };
  const ctx = {
    vrmCaps: (n) => { try { return fs.existsSync(`${ASSETS}/vrm/${n}`) ? vrmCaps(`${ASSETS}/vrm/${n}`) : null; } catch { return null; } },
    live2dCaps: d.live2dCaps,
    hasBg: (n) => fs.existsSync(`${ASSETS}/bg/${n}`),
    audioInfo: (n) => (fs.existsSync(`${ASSETS}/audio/${n}`) ? wavInfo(`${ASSETS}/audio/${n}`) : null),
    safeName, roomCaps: d.roomCaps, hasAnimation: d.hasAnimation, limits: { maxFrames: MAX_FRAMES, maxPixels: MAX_PIXELS, maxActors },
  };
  const err = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

  function info() {
    return { schema: SCENE_SCHEMA, enabled: true, backends: d.live2dCaps ? ['vrm', 'live2d'] : ['vrm'], maxActors, maxLines: SCENE_LIMITS.maxLines, maxFrames: MAX_FRAMES, maxPixels: MAX_PIXELS,
      layouts: Object.fromEntries(layoutNames().map((n) => [n, { slots: { landscape: LAYOUTS[n].landscape.length, portrait: LAYOUTS[n].portrait.length }, doc: LAYOUTS[n].doc }])),
      canvasPresets: CANVAS_PRESETS, overlap: 'unsupported',
      camera: { modes: ['fixed', 'speaker'], roomOnly: 'every camera view / move needs background.bg3d; a flat layout has one fixed camera', view: 'a room view name (<room>.bg.json views) or {x,y,zoom,pitch,yaw,lens}',
        ranges: Object.fromEntries(Object.entries(CAMERA_VIEW_RANGES).map(([k, [lo, hi]]) => [k, { min: lo, max: hi }])), viewTimeline: { maxKeys: CAMERA_LIMITS.maxKeys, keys: ['t', 'view', 'lens', 'focus', 'follow', 'dur', 'ease'], default: 'dur 0 = a cut (as /jobs viewTimeline)', maxDurSec: CAMERA_LIMITS.maxDur, eases: CAMERA_EASES, defaultEase: 'inout' },
        focus: 'actor id: frame that actor the way the room views frame the stand point; the camera is lowered to that actor\'s own head height (the tallest in the scene is the reference), so a shorter model is not cut off', focusHeight: 'auto (default: follow the actor\'s head height) | off (the legacy fixed height) | metres', follow: 'actor id or {actor, amount 0..1}: the camera goes along with the actor\'s move (as /jobs follow); the actor needs a move',
        speaker: { defaults: SPEAKER_DEFAULTS, ranges: Object.fromEntries(Object.entries(SPEAKER_RANGES).map(([k, [lo, hi]]) => [k, { min: lo, max: hi }])), keys: ['shot', 'lens', 'dur', 'ease', 'lead', 'minShot', 'outro'], outro: ['hold', 'wide'] } }, backgrounds: ['color', 'image', 'bg3d'],
      ...(d.live2dCaps && { live2d: { maxActors: Math.min(2, maxActors), modelField: 'live2d', backgrounds: ['color', 'image'], filter: false,
        vrmModelMiB: 192, expressionLevels: 'see live2dModels.<model>.expressionLevels for allowed weights per expression ([0, 1] or [0, 0.5, 1])',
        outfitMotionGuards: 'see live2dModels.<model>.outfitMotionGuards for outfits paired with motions that may clip',
        camera2d: { modes: ['speaker', 'keys'], zoom: [1, 3], outro: 'wide | hold', keys: ['t', 'focus', 'zoom', 'dur'] } } }),
      filter: { presets: FILTERS, keys: FILTER_KEYS, strength: { min: FILTER_STRENGTH[0], max: FILTER_STRENGTH[1], default: 1, doc: 'each strength is a multiplier of the preset: 1 = preset, 0 = that effect off; the same fx.js and the same names as /jobs filter' }, applies: ['flat backgrounds (CSS blur/grade of the backdrop + bloom/outline on the figures)', 'bg3d rooms (HDR grade, depth of field, sky)'], nameplates: 'drawn over the picture, not filtered' }, actorCues: ['move', 'actions', 'animations', 'lookAt'],
      lookAt: { default: 'off (no lookAt block = the figures keep their own forward)', modes: ['auto', 'off', '<actor id>'], to: 'timeline[].to = an actor id or "camera"', reserved: LOOKAT_RESERVED, defaults: LOOKAT_DEFAULTS,
        ranges: Object.fromEntries(Object.entries(LOOKAT_RANGES).map(([k, [d, lo, hi]]) => [k, { default: d, min: lo, max: hi }])) }, quiet: quiet ? [quiet.text + ' CST'] : [],
      vram: { minMiB: MIN_VRAM_MIB, fixedMiB: FIXED, marginMiB: MARGIN, formula: 'gate = max(minMiB, fixedMiB + sum(model MiB of every actor, a repeated file counts again) + optional shared room MiB + marginMiB); VRM model MiB from the file (estimate, x0.6..x1.5); Live2D uses a per-actor allowance',
        modelMiB: Object.fromEntries(vrmModels().map((f) => [f, estimateCached(`${ASSETS}/vrm/${f}`)?.modelMiB ?? null])) },
      endpoints: ['POST /scenes', 'POST /scenes/validate', 'GET /scenes/<id>', 'GET /scenes/<id>/video.mp4'] };
  }

  const modelField = a => a.live2d ? { live2d: a.live2d } : { vrm: a.vrm };
  const pub = (j) => ({ id: j.id, kind: 'scene', state: j.state, progress: j.progress ?? 0, frames: j.frames, videoSec: j.videoSec, renderSec: j.renderSec, renderer: j.renderer, bytes: j.bytes,
    bg3d: j.scene?.background.bg3d, room: j.init?.room, filter: j.scene?.filter || undefined, fxInfo: j.fxInfo, backend: j.scene?.backend || 'vrm', actors: j.scene?.actors.map((a) => ({ id: a.id, ...modelField(a) })), credit: j.credit || undefined, warnings: j.warnings?.length ? j.warnings : undefined, error: j.error, code: j.errorCode, textures: j.disposeInfo });
  // what /scenes/validate shows for lookAt: each line's resolved target and each actor's gaze changes (t in scene seconds; null = facing its own forward)
  const lookView = (scene) => {
    const segs = buildLookSegments(scene), to = lineTargets(scene);
    return { lines: scene.timeline.map((l, i) => ({ id: l.id, speaker: l.speaker, to: scene.actors.find((a) => a.id === l.speaker).look ? to[i] : null })),
      actors: Object.fromEntries(scene.actors.filter((a) => a.look).map((a) => [a.id, { ...a.look, gaze: segs[a.id].map((x) => ({ t: Number.isFinite(x.t) ? +x.t.toFixed(3) : null, target: x.target })) }])) };
  };
  const planView = (scene) => {
    const { room, gate } = vramFor(scene);
    return { ...estimate(scene, { modelMiB: estimateModel, fixedMiB: FIXED + room }), ...(scene.background.bg3d && { bg3d: scene.background.bg3d, roomMiB: room }), vramGateMiB: gate,
      canvas: scene.canvas, layout: scene.layout, backend: scene.backend || 'vrm', actors: scene.actors.map((a) => ({ id: a.id, ...modelField(a), place: a.place })),
      timeline: scene.timeline.map((l) => ({ id: l.id, speaker: l.speaker, start: +l.start.toFixed(3), end: +l.end.toFixed(3), ...(l.to && { to: l.to }) })), speechSec: +scene.speechDur.toFixed(3),
      ...(scene.filter && { filter: scene.filter }),
      ...(scene.camera2d && { camera2d: scene.camera2d }),
      ...(scene.camera && { camera: cameraSummary(scene.camera, scene.camera.mode) }),
      ...(scene.actors.some((a) => a.look) && { lookAt: lookView(scene) }) };
  };

  async function readBody(req, res) { let body = ''; for await (const c of req) { body += c; if (body.length > 1e6) { json(res, 413, { error: 'body too large', code: 'E_SCENE_SCHEMA' }); return null; } } return body; }
  const fail = (res, e) => {
    if (e instanceof SceneValidationError) return json(res, httpStatusFor(e.code), { error: e.message, code: e.code, path: e.path, errors: e.errors, warnings: e.warnings });
    return json(res, httpStatusFor(e.code), { error: String(e.message || e), code: e.code || 'E_SCENE_SCHEMA' });
  };

  async function route(req, res, u, parts) {
    if (parts[0] !== 'scenes') return false;
    if (req.method === 'POST' && (parts.length === 1 || (parts.length === 2 && parts[1] === 'validate'))) {
      const body = await readBody(req, res); if (body === null) return true;
      let parsed; try { parsed = JSON.parse(body || '{}'); } catch (e) { fail(res, err('E_SCENE_SCHEMA', 'body is not valid JSON')); return true; }
      let v; try { v = validateScene(parsed, ctx); } catch (e) { fail(res, e); return true; }
      if (parts.length === 2) { json(res, 200, { ok: true, warnings: v.warnings, plan: planView(v.scene) }); return true; }
      const wait = quietWait(quiet);
      if (wait) { res.setHeader('retry-after', String(wait)); json(res, 503, { error: `scene rendering is paused during ${quiet.text} CST (SCENES_QUIET)`, code: 'E_SCENE_QUIET_WINDOW', retryAfter: wait }); return true; }
      const n = v.scene.actors.length, vram = freeVramMiB(), vf = vramFor(v.scene);
      if (vram >= 0 && vram < vf.gate) { json(res, 507, { error: `insufficient free VRAM: ${vram} MiB (this ${n}-actor scene needs about ${vf.need} MiB and the gate is ${vf.gate})`, code: 'E_SCENE_RESOURCE' }); return true; }
      if (freeDiskMB() < MIN_DISK_MB) { json(res, 507, { error: `insufficient free disk: ${freeDiskMB()} MB (need ${MIN_DISK_MB})`, code: 'E_SCENE_RESOURCE' }); return true; }
      if (queue.length >= 5) { json(res, 429, { error: 'queue full', code: 'E_SCENE_BUSY' }); return true; }
      const job = { id: crypto.randomBytes(6).toString('hex'), state: 'queued', scene: v.scene, warnings: v.warnings, created: Date.now(), frames: v.scene.frames, videoSec: v.scene.videoSec };
      jobs.set(job.id, job); queue.push(job); pump();
      json(res, 202, { ...pub(job), plan: planView(v.scene) }); return true;
    }
    if (parts.length >= 2 && req.method === 'GET') {
      const job = jobs.get(parts[1]); if (!job || !job.scene) { json(res, 404, { error: 'no such scene', code: 'E_SCENE_SCHEMA' }); return true; }
      if (parts.length === 2) { json(res, 200, pub(job)); return true; }
      if (parts[2] === 'video.mp4' && parts.length === 3) { const f = `${JOBS}/${job.id}/video.mp4`; if (job.state !== 'done' || !fs.existsSync(f)) { json(res, 409, { error: 'not ready' }); return true; }
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(f).size }); fs.createReadStream(f).pipe(res); return true; }
    }
    json(res, 404, { error: 'not found' }); return true;
  }

  // ---- running a scene ----
  const withTimeout = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(err('E_SCENE_TIMEOUT', `${what} timed out after ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(t)); };
  const launchOptions = () => ({ ...(env.ARONA_CHROMIUM_PATH ? { executablePath: env.ARONA_CHROMIUM_PATH } : {}),
    args: env.ARONA_CHROMIUM_ARGS ? env.ARONA_CHROMIUM_ARGS.split(/\s+/).filter(Boolean) : ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-gpu-sandbox'] });
  // ffmpeg (the final encode, the -filters probe) must not be able to hold the shared queue for ever: a hard timeout, then SIGKILL, then E_SCENE_TIMEOUT (the runner's finally cleans up and pump() moves on).
  // Default 300 s: measured on a 4-core ARM box, libx264 crf 20 encodes 600 frames of 1280x720 in 7.4 s (~80 fps); the largest accepted scene (1800 frames, 2.2 MP) is then ~1 min, so 300 s is ~5x headroom for a busy host
  // while still bounded. Tune with SCENE_FFMPEG_TIMEOUT_S (seconds, may be fractional).
  const ffmpegTimeoutMs = Math.round(+(env.SCENE_FFMPEG_TIMEOUT_S || 300) * 1000), closeTimeoutMs = +(env.SCENE_CLOSE_TIMEOUT_MS || 15000);
  const run = (cmd, args, timeoutMs = ffmpegTimeoutMs) => new Promise((resolve, reject) => execFile(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 24, timeout: timeoutMs, killSignal: 'SIGKILL' }, (e, so, se) =>
    (e ? reject(e.killed && !e.code ? err('E_SCENE_TIMEOUT', `ffmpeg timed out after ${+(timeoutMs / 1000).toFixed(1)} s and was killed`) : new Error(`${cmd}: ${String(se || e.message).slice(-300)}`)) : resolve(so))));

  // S1: the render page is ours (static files from PLAYER, served on 127.0.0.1:INTERNAL). When one of its files is missing (404), a request fails, the page throws while loading or Chromium crashes,
  // waiting for window.sceneReady would only end at the 180 s load timeout while the shared queue stands still. The guard turns those events into an immediate E_SCENE_PAGE_LOAD / E_SCENE_PAGE_CRASH:
  // every wait of the run is raced against it. Only OUR origin counts (a stray favicon request or a third-party URL must not fail a scene); pageerror is fatal only until the page reports ready.
  const guardPage = (page, origin, id) => {
    let kill; const dead = new Promise((_, rej) => { kill = rej; }); dead.catch(() => {}); let loading = true;
    const ours = (u) => typeof u === 'string' && u.startsWith(origin + '/') && !/\/favicon\.ico(\?|$)/.test(u), rel = (u) => u.slice(origin.length).slice(0, 120);
    page.on('response', (r) => { const st = r.status(); if (st >= 400 && ours(r.url())) kill(err('E_SCENE_PAGE_LOAD', `the render page could not load ${rel(r.url())} (HTTP ${st})`)); });
    page.on('requestfailed', (q) => { if (ours(q.url())) kill(err('E_SCENE_PAGE_LOAD', `the render page could not load ${rel(q.url())} (${q.failure?.()?.errorText || 'request failed'})`)); });
    page.on('pageerror', (e) => { log('scene', id, 'pageerror', String(e).slice(0, 300)); if (loading) kill(err('E_SCENE_PAGE_LOAD', 'page error while loading: ' + String(e?.message || e).slice(0, 200))); });
    page.on('crash', () => kill(err('E_SCENE_PAGE_CRASH', 'the render page (Chromium tab) crashed')));
    return { race: (p) => Promise.race([p, dead]), ready: () => { loading = false; } };
  };

  let drawtextOk = null;
  const hasDrawtext = async () => { if (drawtextOk === null) drawtextOk = /\bdrawtext\b/.test(await run(env.FFMPEG || 'ffmpeg', ['-hide_banner', '-filters'], Math.min(ffmpegTimeoutMs, 20000)).catch(() => '')); return drawtextOk; };

  async function runScene(job) {
    const sc = job.scene, isL2d = sc.backend === 'live2d', W = sc.canvas.width, H = sc.canvas.height, fps = sc.canvas.fps, n = sc.actors.length;
    const dir = `${JOBS}/${job.id}`, fr = `${SHM}/${job.id}`; fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(fr, { recursive: true });
    let browser = null, ok = false;
    // S4: one structured line when a scene starts and one when it ends (ok or not): grep 'scene-summary' in the service log. freeVramMiB is n/a without nvidia-smi (the gate is then not applied).
    const t00 = Date.now(), vram = freeVramMiB(), vg = vramFor(sc), na = (v) => (v >= 0 ? v : 'n/a'), verdict = vram < 0 ? 'n/a' : vram >= vg.gate ? 'pass' : 'fail';
    const summary = (ev, extra = {}) => log('scene-summary', JSON.stringify({ ev, id: job.id, actors: n, frames: job.frames, fps, size: `${W}x${H}`, renderer: job.renderer ?? null, vramNeedMiB: vg.need, vramGateMiB: vg.gate, vramGate: verdict, freeVramBeforeMiB: na(vram), ...extra }));
    summary('start');
    try {
      if (vram >= 0 && vram < vg.gate) throw err('E_SCENE_RESOURCE', `insufficient free VRAM: ${vram} MiB (need ${vg.gate})`);
      const disk = freeDiskMB(); if (disk < MIN_DISK_MB) throw err('E_SCENE_RESOURCE', `insufficient free disk: ${disk} MB (need ${MIN_DISK_MB})`);
      const shm = freeShmMB(); if (shm < MIN_SHM_MB) throw err('E_SCENE_RESOURCE', `insufficient free /dev/shm: ${shm} MB (need ${MIN_SHM_MB})`);
      // 1. audio: every line's samples onto its speaker's track and the mix; each speaker's mouth envelope comes from its own track
      const lines = sc.timeline.map((l) => { if (!l.audio) return { speaker: l.speaker, start: l.start }; const w = readWav(`${ASSETS}/audio/${l.audio}`); return { speaker: l.speaker, start: l.start, x: w.x, rate: w.rate }; });
      const T = buildTracks(lines, sc.actors.map((a) => a.id), sc.speechDur + 0.05), envs = {}, vowels = {};
      for (const a of sc.actors) {
        envs[a.id] = envelope({ x: T.tracks[a.id], rate: T.rate });
        vowels[a.id] = vowelTrack({ x: T.tracks[a.id], rate: T.rate }, envs[a.id]);
      }
      const mixPath = `${fr}/mix.wav`; writeWav(mixPath, T.mix, T.rate);
      job.warnings = [...(job.warnings || [])];
      const plan = buildFramePlan(sc, envs, vowels), frames = plan.frames; job.frames = frames; job.videoSec = sc.videoSec;
      // 2. the page
      const q = new URLSearchParams({ w: W, h: H }); if (sc.background.image) q.set('bg', `/assets/bg/${sc.background.image}`); else if (sc.background.color) q.set('bgc', sc.background.color);
      browser = await chromium.launch(launchOptions());
      const page = await browser.newPage({ viewport: { width: W, height: H } }); const cdp = await page.context().newCDPSession(page);
      const guard = guardPage(page, `http://127.0.0.1:${INTERNAL}`, job.id);
      await guard.race(page.goto(`http://127.0.0.1:${INTERNAL}/${isL2d ? 'render-live2d-scene.html' : 'render-scene.html'}?${q}`, { waitUntil: 'domcontentloaded' }));
      await guard.race(page.waitForFunction(() => window.sceneReady || window.err, null, { timeout: loadTimeoutMs }));
      const pe = await guard.race(page.evaluate(() => window.err)); if (pe) throw err('E_SCENE_LAYER_FAILED', 'page: ' + pe);
      const { bg3d, config } = sc.background;
      const spec = { firstT: plan.frame(0).t, debugMotion: !!env.SCENES_FRAMELOG,
        actors: sc.actors.map((a) => ({ id: a.id, name: a.name, ...(isL2d ? { live2d: a.live2d } : { url: `/assets/vrm/${a.vrm}` }), idle: a.idle, place: a.place, move: a.move, animations: a.animations, look: a.look || null })),
        highlight: sc.highlight, nameplate: sc.nameplate, pre: sc.pre, ...(sc.camera2d && { camera2d: sc.camera2d }), ...(sc.filter && { filter: sc.filter }),
        ...(bg3d && { room: { url: `/assets/bg3d/${bg3d}`, config, view: sc.view } }), ...(sc.camera && { camera: { base: sc.camera.base, keys: sc.camera.keys, ...(sc.camera.focusHeight !== undefined && { focusHeight: sc.camera.focusHeight }) } }) };
      const init = await guard.race(withTimeout(page.evaluate((s) => window.initScene(s), spec), loadTimeoutMs, 'loading the scene')); guard.ready();
      job.renderer = await page.evaluate(() => window.renderer()); job.init = init;
      // 3. frames, with a clock for the whole loop and one for each frame (a hung page.evaluate must not hold the runner for ever)
      const t0 = Date.now(), deadline = t0 + totalTimeoutMs(frames), logFrames = env.SCENES_FRAMELOG ? [] : null;
      for (let i = 0; i < frames; i++) {
        if (Date.now() > deadline) throw err('E_SCENE_TIMEOUT', `scene exceeded its ${Math.round(totalTimeoutMs(frames) / 1000)} s budget at frame ${i}/${frames}`);
        const f = plan.frame(i);
        const applied = await guard.race(withTimeout(page.evaluate((p) => window.stepScene(p), { t: f.t, dt: 1 / fps, actors: f.actors, speaker: f.speaker }), frameTimeoutMs, `frame ${i} (step)`));
        const r = await guard.race(withTimeout(cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }), frameTimeoutMs, `frame ${i} (screenshot)`));
        fs.writeFileSync(`${fr}/${String(i).padStart(5, '0')}.jpg`, Buffer.from(r.data, 'base64')); job.progress = +((i + 1) / frames).toFixed(3);
        if (logFrames) logFrames.push({ i, t: +f.t.toFixed(4), speaker: f.speaker, sent: Object.fromEntries(Object.entries(f.actors).map(([id, a]) => [id, { mouth: +a.mouth.toFixed(4), hl: +a.hl.toFixed(4), ...(a.look && { look: a.look }) }])), applied });
      }
      job.renderSec = +((Date.now() - t0) / 1000).toFixed(1);
      if (logFrames) fs.writeFileSync(`${dir}/frames.jsonl`, logFrames.map((x) => JSON.stringify(x)).join('\n') + '\n');
      if (sc.filter) job.fxInfo = await page.evaluate(() => window.fxInfo || null).catch(() => null);
      job.disposeInfo = await withTimeout(page.evaluate(() => window.disposeScene()), 20000, 'disposing the scene').catch((e) => ({ error: String(e.message || e) }));
      // 4. one soundtrack, credit burnt in as /jobs does
      const credits = [...new Set([...sc.actors.map((a) => isL2d ? d.live2dCredit?.(a.live2d) : vrmCredit(a.vrm)), config?.credit].filter(Boolean))]; job.credit = credits.join(' | ') || undefined;
      const out = `${dir}/video.mp4`, total = sc.videoSec, ff = ['-v', 'error', '-y', '-framerate', String(fps), '-i', `${fr}/%05d.jpg`, '-i', mixPath];
      let vf = null;
      if (isL2d && job.credit && !FONT && !env.SCENES_ALLOW_NO_DRAWTEXT)
        throw err('E_SCENE_RESOURCE', 'no font available for the required Live2D model credit');
      if (job.credit && FONT && !(await hasDrawtext())) {   // the credit is a licence condition: never dropped silently
        if (!env.SCENES_ALLOW_NO_DRAWTEXT) throw err('E_SCENE_RESOURCE', 'ffmpeg has no drawtext filter, so the model credit cannot be burnt in (dev only: SCENES_ALLOW_NO_DRAWTEXT=1)');
        job.warnings.push({ code: 'E_SCENE_CREDIT_SKIPPED', path: 'credit', message: 'dev run: ffmpeg without drawtext, credit not burnt in' }); job.credit = undefined; }
      if (job.credit && FONT) { const tf = `${fr}/credit.txt`; fs.writeFileSync(tf, job.credit); const base = Math.max(10, Math.round(Math.min(W, H) / 36)); const units = [...job.credit].reduce((m, ch) => m + (ch.codePointAt(0) > 0x2e80 ? 1 : 0.55), 0); const fs_ = Math.max(9, Math.min(base, Math.floor((W * 0.94) / Math.max(units, 1))));
        vf = `drawtext=fontfile=${FONT}:textfile=${tf}:fontcolor=white@0.92:fontsize=${fs_}:x=${Math.round(fs_ * 0.8)}:y=h-th-${Math.round(fs_ * 0.8)}:box=1:boxcolor=black@0.5:boxborderw=${Math.round(fs_ * 0.4)}`; }
      const dly = Math.round(sc.pre * 1000);
      ff.push('-filter_complex', `${vf ? `[0:v]${vf}[v];` : ''}[1:a]adelay=${dly}|${dly},apad[a]`, '-map', vf ? '[v]' : '0:v', '-map', '[a]', '-c:a', 'aac', '-b:a', '128k');
      ff.push('-t', total.toFixed(3), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', out);
      await run(env.FFMPEG || 'ffmpeg', ff);
      job.bytes = fs.statSync(out).size; ok = true;
    } catch (e) { job.errorCode = e.code || 'E_SCENE_LAYER_FAILED'; throw e; }
    finally {
      if (browser) await withTimeout(browser.close(), closeTimeoutMs, 'closing the browser').catch(() => { try { browser.process?.()?.kill('SIGKILL'); } catch {} });   // a browser that will not close must not hold the queue either
      fs.rmSync(fr, { recursive: true, force: true });
      if (!ok) fs.rmSync(dir, { recursive: true, force: true });   // a failed scene leaves nothing on the root disk
      summary('end', { freeVramAfterMiB: na(freeVramMiB()), elapsedSec: +((Date.now() - t00) / 1000).toFixed(1), renderSec: job.renderSec ?? null, result: ok ? 'ok' : 'error', code: ok ? null : job.errorCode || 'E_SCENE_LAYER_FAILED', ...(ok ? { bytes: job.bytes } : {}) });
    }
  }
  return { route, info, runScene, ctx, quiet };
}
