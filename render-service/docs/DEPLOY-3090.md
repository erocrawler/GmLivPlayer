# Deploying render-service to the 3090 (vast.ai) — repo layout → host layout

Status: **procedure only; nothing in this document has been executed.** Written 2026-12-01 together with
`SYNC-2026-12-01.md` (which records what the host runs today).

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
| `scene-core.mjs`, `scene-look.mjs` | **`service/` and `player/`** | pure modules used on both sides: `./scene-core.mjs` from service, `/scene-core.mjs` from the page |
| `render.html`, `fx.js`, `render-livliv.html` | `player/` | |
| `render-scene.html`, `scene-motion.mjs`, `scene-clips.mjs`, `scene-room.mjs` | `player/` | new (POST /scenes page) |
| `live2d/render-live2d.html` | `player/render-live2d.html` | live2d is flattened into `player/` on the host |
| `live2d/{Core,Framework,live2d-assets}/` | `player/{Core,Framework,live2d-assets}/` | byte-identical to the host today (see SYNC doc) |
| `import-model.mjs`, `render-client.py`, `job-example*.json`, `supervisor.conf.example`, `README.md` | not deployed | tools / docs (`import-model.mjs` is run on the host only when importing a Live2D model) |
| `test/`, `tools/`, `examples/`, `docs/` | not deployed | development |

Never in the repo and never touched by a deploy: `assets/`, `jobs/`, `browsers/`, `out-gpu/`, `.key`, `node_modules`,
`player/dist-multi/` (the `vite build` output), `player/characters/*.livliv`, `player/Resources/` (Live2D models), `*.vrm`.

`tools/stage-host-layout.sh <dir>` writes exactly the rows above (everything except the "not deployed" ones) into
`<dir>/service` and `<dir>/player` (copies; `--link` for local dev).

## supervisor / ROOT

**No change needed.** The running program is `…/node /workspace/plana-render/service/server.mjs`, `directory=…/service`, env
`PORT=27662`, `INTERNAL_PORT=18190`, `PLAYWRIGHT_BROWSERS_PATH=/workspace/plana-render/browsers`; `RENDER_ROOT` is unset and the
default is already `/workspace/plana-render`. The new code reads the same env (`SCENES_*` variables are optional, with defaults;
see `docs/scenes.md` §7). Do not set `SHM_DIR`/`FFMPEG` unless intended.

## Steps (when duo says go)

1. **Stage locally** (nothing leaves the machine yet):
   `tools/stage-host-layout.sh /tmp/arona-stage && for f in /tmp/arona-stage/service/*.mjs; do node --check $f; done`
   and the unit tests: `node --test "test/*.test.mjs"` (71 expected).
2. **Drift guard on the host (read-only)**: `md5sum service/server.mjs player/render.html player/fx.js service/bg3d-config.mjs`
   must be `449de6db…`, `02f17dbe…`, `e6f28997…`, `400ada9e…` (the state recorded in SYNC-2026-12-01.md). If any differs, **stop**:
   the host moved on after this sync — re-sync first, do not overwrite.
3. **Preflight**: `GET /info` → `running:false`, `queued:0`; `df -h /workspace` (≥ 1500 MB free, the service's own gate);
   not during 08:55–09:30 Beijing time (`SCENES_QUIET`); a restart kills the job in flight.
4. **Dry run**: `rsync -avcni --include='*.mjs' --exclude='*' /tmp/arona-stage/service/ root@HOST:/workspace/plana-render/service/`
   (and the same for `player/` with `--include='*.mjs' --include='*.html' --include='fx.js'`). Expect **only** the new scene files
   and `server.mjs` to show up as changed. Anything else = stop and look.
5. **Backup**: `cp -a service/server.mjs service/server.mjs.bak-before-scenes-$(date +%Y%m%dT%H%M%S)` (same convention as the
   existing `.bak-before-*` files).
6. **Copy**: new files first (only referenced by the new `server.mjs`), then `server.mjs` as `server-new.mjs`; on the host
   `…/node --check service/server-new.mjs && mv service/server-new.mjs service/server.mjs`.
7. **Restart** `supervisorctl restart arona-render` (~5 s; other services untouched).
8. **Verify**: `supervisorctl status` RUNNING; `GET /info` 200 with `scenes` and unchanged old fields; a 2 s `/jobs` renders;
   `POST /scenes/validate` with `examples/duo-lookat.json` → 200; then one short real `/scenes` (solo, 3 s) and look at a frame.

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

* `node --test "test/*.test.mjs"`: 71 tests, 71 pass (identical count/result to the pre-move tree).
* Host layout staged from the flat repo → real `POST /scenes` with `examples/duo-lookat.json`: done, 145 frames, 6.008 s,
  1280×720 h264 + AAC. Same scene on the original two-directory tree vs the staged flat tree (idle off, 640×360): 70/72
  decoded frames bit-identical, PSNR avg 71 dB / min 52 dB.
* Old `/jobs` contract, previous host `server.mjs` (449de6db) vs the new one, same assets: `/info` common keys equal (only
  `scenes` added), 13 invalid-body replies and 3 unknown routes identical, a real job 26/26 decoded frames identical.
