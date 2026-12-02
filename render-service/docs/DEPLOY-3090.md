# Deploying render-service to the 3090 (vast.ai) — repo layout → host layout

Status: **procedure only; nothing in this document has been executed. Not deployed to the 3090** — `GET /info` having a `scenes` field is the only
proof a host runs this code. Written 2026-12-01 together with `SYNC-2026-12-01.md` (which records what the host runs today); updated 2026-12-02
after the pre-deploy fixes (S1–S5, see "What changed before deploy" below).

## Why the layouts differ

* **Repo**: `render-service/` is flat — `server.mjs`, `render.html`, `fx.js`, `scenes.mjs`, `scene-*.mjs`, `live2d/` …
* **Host** (`RENDER_ROOT`, default `/workspace/plana-render`): Node files in `service/`, everything the headless page loads in
  `player/` (static root: `PLAYER=ROOT+'/player'` in `server.mjs`; the page imports `/scene-core.mjs`, `/dist-multi/vrm.js` …
  as absolute URLs from that root).

`server.mjs` is **unchanged** by the flat layout (no path edits): the flat directory is only the *source* layout. The
mapping is done by `tools/stage-host-layout.sh`, so `service/` and `player/` on the host stay exactly as they are today.

## Mapping table (repo `render-service/` → host `RENDER_ROOT/`)

| repo file | host path | note |
|---|---|---|
| `server.mjs`, `bg3d-config.mjs` | `service/` | |
| `scenes.mjs`, `scene-plan.mjs`, `audio-mix.mjs`, `vram-estimate.mjs` | `service/` | new (POST /scenes) |
| `scene-core.mjs`, `scene-look.mjs` | **`service/` and `player/`** | pure modules used on both sides: `./scene-core.mjs` / `./scene-look.mjs` from service (`scene-plan.mjs`, `scenes.mjs`), `/scene-core.mjs` / `/scene-look.mjs` from the page. Missing in `service/` → the service does not start; missing in `player/` → every scene fails at once with `E_SCENE_PAGE_LOAD` (`/scene-look.mjs (HTTP 404)`) |
| `render.html`, `fx.js`, `render-livliv.html` | `player/` | |
| `render-scene.html`, `scene-motion.mjs`, `scene-clips.mjs`, `scene-room.mjs` | `player/` | new (POST /scenes page) |
| `live2d/render-live2d.html` | `player/render-live2d.html` | live2d is flattened into `player/` on the host |
| `live2d/{Core,Framework,live2d-assets}/` | `player/{Core,Framework,live2d-assets}/` | byte-identical to the host today (see SYNC doc) |
| `import-model.mjs`, `render-client.py`, `job-example*.json`, `supervisor.conf.example`, `README.md` | not deployed | tools / docs (`import-model.mjs` is run on the host only when importing a Live2D model) |
| `test/`, `tools/` (`stage-host-layout.sh`, `test.sh`, `fault-tests.mjs`, `verify_look.py`, `compare_feet.py`, `vram-estimate.mjs`), `examples/`, `docs/` | not deployed | development |

Never in the repo and never touched by a deploy: `assets/`, `jobs/`, `browsers/`, `out-gpu/`, `.key`, `node_modules`,
`player/dist-multi/` (the `vite build` output), `player/characters/*.livliv`, `player/Resources/` (Live2D models), `*.vrm`.

`tools/stage-host-layout.sh <dir>` writes exactly the rows above (everything except the "not deployed" ones) into
`<dir>/service` and `<dir>/player` (copies; `--link` for local dev). Its output line is the checklist: `staged 21 entries … (service/ 8, player/ 9+4)` —
8 files in `service/` (`server.mjs bg3d-config.mjs scenes.mjs scene-plan.mjs audio-mix.mjs vram-estimate.mjs scene-core.mjs scene-look.mjs`), 9 in `player/`
(`render.html fx.js render-livliv.html render-scene.html scene-core.mjs scene-motion.mjs scene-clips.mjs scene-room.mjs scene-look.mjs`) + `render-live2d.html` and
`Core/ Framework/ live2d-assets/`. Cross-check against `git diff --stat 9b2085c..HEAD -- render-service` (2026-12-02: 44 files; the ones above are the deployable subset,
the rest is `docs/ examples/ test/ tools/ README.md`). Against the host (`984f8a8` = the host state) only `server.mjs` changes (+6/−2 lines) among the files the host already had; `render.html`, `fx.js`, `bg3d-config.mjs`, `render-livliv.html` and the Live2D files must be byte-identical.

## supervisor / ROOT

**No change needed.** The running program is `…/node /workspace/plana-render/service/server.mjs`, `directory=…/service`, env
`PORT=27662`, `INTERNAL_PORT=18190`, `PLAYWRIGHT_BROWSERS_PATH=/workspace/plana-render/browsers`; `RENDER_ROOT` is unset and the
default is already `/workspace/plana-render`. The new code reads the same env (`SCENES_*` variables are optional, with defaults;
see `docs/scenes.md` §7). Do not set `SHM_DIR`/`FFMPEG` unless intended.

## Steps (when duo says go)

1. **Stage locally** (nothing leaves the machine yet):
   `tools/stage-host-layout.sh /tmp/arona-stage && for f in /tmp/arona-stage/service/*.mjs; do node --check $f; done`
   and the tests: `bash tools/test.sh` (unit tests, **83 expected**, ~3 s). Optional, needs a Chromium + ffmpeg + the player's `node_modules`/`dist-multi`:
   `bash tools/test.sh --fault` (real-browser fault injection, 5 cases; prints what is missing and exits 2 if the machine cannot run it).
2. **Drift guard on the host (read-only)**: `md5sum service/server.mjs player/render.html player/fx.js service/bg3d-config.mjs`
   must be `449de6db…`, `02f17dbe…`, `e6f28997…`, `400ada9e…` (the state recorded in SYNC-2026-12-01.md). If any differs, **stop**:
   the host moved on after this sync — re-sync first, do not overwrite.
3. **Preflight**: `GET /info` → `running:false`, `queued:0`; `df -h /workspace` (≥ 1500 MB free, the service's own gate);
   confirm `running:false queued:0` right before the restart — a restart kills the job in flight. (There is no quiet window: `SCENES_QUIET` defaults to off.)
4. **Dry run**: `rsync -avcni --include='*.mjs' --exclude='*' /tmp/arona-stage/service/ root@HOST:/workspace/plana-render/service/`
   (and the same for `player/` with `--include='*.mjs' --include='*.html' --include='fx.js'`). Expect **only** the new scene files
   and `server.mjs` to show up as changed. Anything else = stop and look.
5. **Backup**: `cp -a service/server.mjs service/server.mjs.bak-before-scenes-$(date +%Y%m%dT%H%M%S)` (same convention as the
   existing `.bak-before-*` files).
6. **Copy**: new files first (only referenced by the new `server.mjs`), then `server.mjs` as `server-new.mjs`; on the host
   `…/node --check service/server-new.mjs && mv service/server-new.mjs service/server.mjs`.
7. **Restart** `supervisorctl restart arona-render` (~5 s; other services untouched).
8. **Verify**: `supervisorctl status` RUNNING; `GET /info` 200 with `scenes` and unchanged old fields; a 2 s `/jobs` renders;
   `POST /scenes/validate` with `examples/duo-lookat.json` → 200; then one short real `/scenes` (solo, 3 s) and look at a frame; in the service log the run has a
   `scene-summary` start line and end line (`result:"ok"`, `freeVramBeforeMiB`/`freeVramAfterMiB` are real numbers on the 3090, `n/a` only when `nvidia-smi` is unreadable).

## New environment variables and codes since the first draft (2026-12-02)

All optional; with none set the behaviour below is the default.

| env | default | meaning |
|---|---|---|
| `SCENES_QUIET` | **empty = off** (duo decision 2026-12-02) | set `HH:MM-HH:MM` (China time) only if a pause window is wanted; then `POST /scenes` inside it answers 503 `E_SCENE_QUIET_WINDOW`; `/info.scenes.quiet` lists it |
| `SCENE_FFMPEG_TIMEOUT_S` | `300` | hard limit for the final ffmpeg encode (SIGKILL, then `E_SCENE_TIMEOUT` "ffmpeg timed out"). Why 300: on a 4-core ARM box libx264 crf20 encodes 600 frames of 1280×720 in 7.4 s, so the largest accepted scene (1800 frames, 2.2 MP) is ≈ 1 min — about 5× headroom while still bounded. May be fractional |
| `SCENE_CLOSE_TIMEOUT_MS` | `15000` | how long to wait for `browser.close()` before the Chromium process is SIGKILLed (so a stuck close cannot hold the queue) |
| existing: `SCENE_FRAME_TIMEOUT_MS` 30000, `SCENE_LOAD_TIMEOUT_MS` 180000, `SCENE_TOTAL_TIMEOUT_MIN_S` 300, `SCENE_TOTAL_MS_PER_FRAME` 4000, `SCENES_MAX_ACTORS` 4, `SCENES_VRAM_FIXED_MIB` 120, `SCENES_VRAM_MARGIN_MIB` 750 | | unchanged |

New job error codes (task state `error`): `E_SCENE_PAGE_LOAD` (a page file 404s / a same-origin request fails / the page throws while loading — fails within seconds, the message names the
file), `E_SCENE_PAGE_CRASH` (the Chromium tab crashed). New validation behaviour (`E_SCENE_SCHEMA`, HTTP 400): `canvas.fps` must be a whole number; `actors[].pos.face` ∈ left/right/camera,
`actors[].pos.plate` ∈ above/below. New log lines: `scene-summary {json}` at the start and end of every scene (grep it in the supervisor log of `arona-render`).

## What changed before deploy (local commits after `2576c1b`, nothing pushed)

S1 page-load guard (a missing page module now fails in ~2 s instead of after 181 s — measured), S2 ffmpeg/browser-close timeouts (queue is released), S3 stricter validation
(`pos.face`, `pos.plate`, integer `fps`), S4 `scene-summary` log lines, S5 `tools/test.sh` + `tools/fault-tests.mjs`, then the quiet window off by default. `server.mjs` was **not** touched by any of them.

## Disk and VRAM

* Disk: code ≈ 0.2 MB (+ ≈ 0.06 MB for the server.mjs backup). Output videos land in `jobs/` (0.1–0.3 MB per video second at 720p);
  frames/mix in `/dev/shm` (≤ ≈ 270 MB for the biggest scene, removed when the job ends). The service refuses new work under
  `MIN_DISK_MB` (1500) — the root disk of the instance is the tight one, not the code.
* VRAM: `/scenes` gates per actor from the model files (`vram-estimate.mjs`, labelled an estimate); the 3090 is shared with
  llama/strata, so a 4-actor scene can answer 507 while the GPU is busy — that is the gate working, not a bug. Check
  `GET /info → scenes.vram` before a big scene. `/jobs` behaviour is unchanged (verified byte-for-byte in software GL, see below).

## Rollback

`mv service/server.mjs.bak-before-scenes-<ts> service/server.mjs && supervisorctl restart arona-render`. The new files can stay
(unreferenced by the old `server.mjs`) or be removed. `/jobs` behaves identically before and after.

## What was verified locally (2026-12-01, software GL / llvmpipe, nothing on the 3090)

* `node --test "test/*.test.mjs"`: 71 tests, 71 pass (identical count/result to the pre-move tree) — **2026-12-02 after S1–S5 and the quiet default: 83 tests, 83 pass**;
  `tools/fault-tests.mjs` against the real service with software GL: 5/5 cases (frame timeout, loop budget, unloadable VRM, missing page module → 2.1 s, hung ffmpeg → killed, next scene renders).
* Host layout staged from the flat repo → real `POST /scenes` with `examples/duo-lookat.json`: done, 145 frames, 6.008 s,
  1280×720 h264 + AAC. Same scene on the original two-directory tree vs the staged flat tree (idle off, 640×360): 70/72
  decoded frames bit-identical, PSNR avg 71 dB / min 52 dB.
* Old `/jobs` contract, previous host `server.mjs` (449de6db) vs the new one, same assets: `/info` common keys equal (only
  `scenes` added), 13 invalid-body replies and 3 unknown routes identical, a real job 26/26 decoded frames identical.
