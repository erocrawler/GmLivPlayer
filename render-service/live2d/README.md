# Live2D player (M4)

Static, self-contained player page for the render service's `live2d` job
type. Served from the service's PLAYER dir as `render-live2d.html`.

- `render-live2d.html` + `live2d-assets/` — built from
  `live2d-dsgongpi/m1-demo` (`render.ts` + `hybrid.ts` + the Cubism Web
  Framework, bundled by Vite). Regenerate with:
  `cd live2d-dsgongpi && node pack-service.mjs`
  (build config: `m1-demo/vite.config.service.mts`).
- `Core/purismcore.js` — PurismCore (MIT), the open Cubism Core
  re-implementation. The official `live2dcubismcore.min.js` is proprietary
  and is deliberately NOT here (the page defaults to `?core=purism`).
- `Framework/Shaders/` — Cubism Web Framework shaders (Live2D Open
  Software License), loaded at runtime by the page.

Models are NOT in this repo. They are pre-placed on the render host at
`PLAYER/Resources/<model>/` (model3.json + moc3 + textures + config).
See the render-service README for the `live2d` job format.

## Multi-actor Live2D scenes

`render-live2d-scene.html` is the frame-stepped page for Live2D-only
`/scenes` jobs. It implements the same `initScene`, `stepScene` and
`disposeScene` page contract as the VRM scene renderer. The new page and
its JavaScript are source files, not new generated bundles.

- Each actor is one same-origin `render-live2d-layer.html` iframe and one
  PurismCore WebGL2 context. The adapter runs the existing single-character
  bundle inside that iframe and clears the actor's output framebuffer to
  transparent; it does not change the mask buffers. Reusing that bundle
  preserves its motion, expression, physics, draw order and masking behavior.
  The single-actor `/jobs` page is unchanged.
- All actors are advanced each frame using the same `dt` and independent
  speech envelopes, including when they are out of shot. The compositor
  draws the unencoded actor canvases, background and nameplates. Camera
  shots use a scene-space pan and zoom; no 3D projection or video upscaling
  of an encoded wide shot is involved. On load the compositor estimates
  model scale and origin from the neutral visible silhouette. Focus uses
  an upper-body point in that layout, not a tracked bone.
- Per-model WebGL contexts isolate the clipping state but consume more
  memory than a shared renderer would. The portable source project for the
  original bundle is still unavailable in this checkout. This implementation
  does not require that project, but it does depend on the current bundle's
  frame-step API. Check WebGL load, transparent pixels and switching
  between two real models when replacing the bundle. Keep `/jobs` intact.
- This is 2D composition only: no 3D room, orbit, lens or post-processing
  filter. Gaze is a small overlay on optional horizontal head/eye parameters,
  not skeletal tracking; authored yaw conventions can differ by model.
