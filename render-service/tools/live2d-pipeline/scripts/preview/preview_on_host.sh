#!/bin/bash
# Render the sleeve acceptance set (8 s video + stills + bright-background stills) of a rebuilt bundle on a host that has the
# Live2D layer player and Chromium (the render host).  Nothing here touches the running render service.
#
#   RENDER_SSH="-p <port> root@<host>"  RIG=/path/to/rig-dir  scripts/preview/preview_on_host.sh <bundle-dist-dir> <Model> <tag> [novideo]
#
# <bundle-dist-dir> = the directory that contains <Model>/<Model>.moc3 and <Model>/<Model>.4096/texture_00.png (a build's dist/).
# RIG must contain  service/node_modules/playwright-core,  player/ (render-live2d-layer.html + assets)  and  fixed.js  (the
# player core bundle with the vertex scale hack described in docs/FULL-SLEEVE.md "Preview rig").  Results land in ./preview-<tag>/.
set -euo pipefail
: "${RENDER_SSH:?set RENDER_SSH to the ssh arguments of the render host}"
: "${RIG:?set RIG to the rig directory on the host}"
DIST=$1; MODEL=$2; TAG=$3; NOVIDEO=${4:-}
[[ "$TAG" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]] || { echo "invalid preview tag" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PK=$(mktemp -d)
cp "$HERE/render_preview.cjs" "$PK/"; cp "$HERE/stills_sleeve.json" "$PK/stills.json"; cp "$HERE/stills_bright.json" "$PK/"
tar czf "$PK/in.tgz" -C "$DIST" "$MODEL/$MODEL.moc3" "$MODEL/$MODEL.4096" -C "$PK" render_preview.cjs stills.json stills_bright.json
# shellcheck disable=SC2086
scp -q ${RENDER_SSH/-p /-P } "$PK/in.tgz" "${RENDER_SSH##* }:$RIG/$TAG.tgz" 2>/dev/null || scp -q "$PK/in.tgz" "${RENDER_SSH##* }:$RIG/$TAG.tgz"
# shellcheck disable=SC2086
ssh $RENDER_SSH bash -s "$RIG" "$TAG" "$MODEL" "$NOVIDEO" <<'REMOTE'
set -e
RIG=$1; TAG=$2; MODEL=$3; NOVIDEO=$4
. /opt/nvm/nvm.sh 2>/dev/null || true
cd "$RIG"; mkdir -- "$TAG"; cd -- "$TAG"
ln -sfn ../service service; ln -sfn ../player player; ln -sfn ../fixed.js fixed.js
mkdir dist; tar xzf "../$TAG.tgz" -C dist --wildcards "$MODEL/*"; tar xzf "../$TAG.tgz" render_preview.cjs stills.json stills_bright.json
export MODEL DIST=dist
MODE=stills OUT=stills node render_preview.cjs
BG='#fff1a8' MODE=stills OUT=stills_bright STILLS=stills_bright.json node render_preview.cjs
if [ -z "$NOVIDEO" ]; then
  MODE=video OUT=frames node render_preview.cjs
  ffmpeg -nostdin -loglevel error -y -framerate 24 -i frames/%03d.jpg -pix_fmt yuv420p -c:v libx264 -crf 16 -movflags +faststart video.mp4
  tar czf "../$TAG-out.tgz" video.mp4 stills stills_bright
else
  tar czf "../$TAG-out.tgz" stills stills_bright
fi
REMOTE
mkdir -p "preview-$TAG"
# shellcheck disable=SC2086
scp -q ${RENDER_SSH/-p /-P } "${RENDER_SSH##* }:$RIG/$TAG-out.tgz" "preview-$TAG/" && tar xzf "preview-$TAG/$TAG-out.tgz" -C "preview-$TAG"
echo "preview-$TAG/: $(ls "preview-$TAG" | tr '\n' ' ')"
