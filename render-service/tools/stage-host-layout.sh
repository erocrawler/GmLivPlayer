#!/bin/bash
# stage-host-layout.sh <dest-dir> [--link]
#
# render-service/ in this repo is FLAT (server.mjs, render.html, fx.js, scene-*.mjs ... side by side). The render host
# (RENDER_ROOT, default /workspace/plana-render) is not: Node files live in service/, everything the headless page loads
# lives in player/ (the static root, PLAYER=ROOT+'/player' in server.mjs). This script builds that host layout from the
# repo so it can be rsync'ed, diffed against the host, or run locally. It writes ONLY the code files; never assets/,
# jobs/, browsers/, .key, node_modules or dist-multi (those stay on the host / are linked in by the caller).
#
#   --link   symlink instead of copy (local dev: edit in the repo, run from <dest-dir>)
#
# scene-core.mjs, scene-look.mjs and scene-camera.mjs are pure modules used by BOTH sides: the page imports them as /scene-core.mjs (player/),
# scene-plan.mjs / scenes.mjs import them as ./scene-core.mjs (service/) — so they are staged into both directories.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="${1:?usage: stage-host-layout.sh <dest-dir> [--link]}"; mode="${2:-}"
service=(server.mjs vowel-track.mjs live2d-upload.mjs bg3d-config.mjs scenes.mjs scene-plan.mjs scene-live2d-camera.mjs audio-mix.mjs vram-estimate.mjs fx-config.mjs scene-core.mjs scene-look.mjs scene-camera.mjs)
player=(render.html fx.js render-livliv.html render-scene.html scene-core.mjs scene-motion.mjs scene-clips.mjs scene-room.mjs scene-look.mjs scene-camera.mjs)
# live2d/ is flattened into player/ on the host: live2d/render-live2d.html -> player/render-live2d.html, live2d/{Core,Framework,live2d-assets}/ -> player/…
mkdir -p "$dest/service" "$dest/player"
put() { # src dst
  rm -rf "$2"; mkdir -p "$(dirname "$2")"
  if [ "$mode" = "--link" ]; then ln -s "$1" "$2"; else cp -a "$1" "$2"; fi
}
for f in "${service[@]}"; do put "$here/$f" "$dest/service/$f"; done
for f in "${player[@]}"; do put "$here/$f" "$dest/player/$f"; done
live2dPages=(render-live2d.html render-live2d-scene.html render-live2d-scene.mjs render-live2d-layer.html render-live2d-layer.mjs blink-envelope.mjs live-gaze.mjs idle-director.mjs)
for f in "${live2dPages[@]}"; do put "$here/live2d/$f" "$dest/player/$f"; done
for d in Core Framework live2d-assets; do put "$here/live2d/$d" "$dest/player/$d"; done
echo "staged $(( ${#service[@]} + ${#player[@]} + ${#live2dPages[@]} + 3 )) entries into $dest (service/ ${#service[@]}, player/ ${#player[@]}+${#live2dPages[@]}+3)"
