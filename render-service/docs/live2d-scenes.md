# Flat Live2D scenes

Use the existing `POST /scenes` pipeline for one or two Live2D actors, sharing a scene clock, mix and queue. Check `scenes.backends`
and `live2dModels` in `GET /info`. The [example](../scene-example-live2d-duo.json) uses Arona and Plana if installed locally; the
models are not distributed with this repo. Replace their names and the motion/expression aliases with those reported by your service.
Use `POST /scenes/validate` first, then `POST /scenes`. Poll `GET /scenes/<id>` and retrieve `GET /scenes/<id>/video.mp4`.

The example is silent: replace each line's `duration` with `audio` naming a previously uploaded 16-bit PCM WAV. Do not give both.
Each line feeds only its actor's mouth envelope. Motions and expressions use the model's own config, not the VRM aliases.
Actor-level `actions: [{t,name}]` and per-line `action` are both accepted; use `look_front` at the appropriate time if the installed
model supports it and a motion leaves the pose turned. The backend needs each model's base idle loop, so `idle:false` is rejected.
Use the usual scene layout, solid or image background, nameplates, highlighting and supported Live2D head/eye parameters for look-at.
The `filter`, room `camera`, `background.bg3d`, VRM animations/actor moves, and mixed VRM/Live2D scenes are not supported.

## Close-ups

- No `camera2d`: fixed wide shot.
- `"camera2d": {"mode":"speaker","zoom":2,"dur":0,"outro":"wide"}`: wide lead-in, cut to the speaker on each change,
  return wide after the final line. Same-speaker lines keep the previous shot. `outro:"hold"` keeps the last close-up.
- `"camera2d": {"keys":[{"t":0,"focus":"a","zoom":2},{"t":3,"focus":"b","zoom":2,"dur":0.35},{"t":6,"focus":null}]}`:
  hand-directed shots. `focus:null` is wide. Time is relative to the first audio, like the actor cues. Zoom range 1–3, transition
  duration 0–3 s, default 0 (cut). Keys are strictly ordered and transitions cannot overlap. Use `plan.camera2d` from validation
  to inspect all resolved timings before rendering.
- Leave some `post` time if you want a visible wide outro. Preview non-default framing with the specific model, especially for
  oversized accessories or gestures. Nameplates are omitted from shots in which they would be clipped.

## Implementation and limits

The new scene entry and layer adapter live in [live2d/](../live2d/). Each actor has its own same-origin, off-screen player canvas
and WebGL context, so textures, parameters and clip masks stay isolated. A compositor frames those live transparent layers;
it does not enlarge already-encoded footage. The renderer drives both contexts once per frame from the same render timestamp.
The single-actor job page is unchanged. The multi-actor page uses the checked-in player bundle through its existing frame API;
no external `m1-demo` checkout is required. This is not a single-WebGL-context implementation.
Use `tools/stage-host-layout.sh` to stage all the new page and service files together; no asset is copied by that script.
