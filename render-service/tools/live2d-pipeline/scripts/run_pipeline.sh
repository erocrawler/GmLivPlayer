#!/bin/bash
# Builds and verifies from prepared inputs by default, without network or visual QA.
set -euo pipefail

usage() { echo "Usage: $0 [--prepare] [--visual]"; }
prepare=0
visual=0
for arg in "$@"; do
  case "$arg" in
    --prepare) prepare=1 ;;
    --visual) visual=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${LIVE2D_ROOT:-$(dirname "$HERE")}"
PY="${LIVE2D_PY:-python3}"
DIST=$("$PY" -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import charcfg; print(charcfg.DIST)' "$HERE")

if (( prepare )); then
  "$PY" -B "$HERE/prepare_parts.py"
  "$PY" -B "$HERE/check_arm_geometry.py"
fi
# Full-sleeve mode (default for every character): single-sleeve sources, then the build, then the geometry QA.
# make_full_sleeve_source.py does nothing for source="file"; qa_full_sleeve.py exits 0 when the mode is disabled.
"$PY" -B "$HERE/make_full_sleeve_source.py"
"$PY" -B "$HERE/build_live2d.py"
"$PY" -B "$HERE/qa_full_sleeve.py"
"$PY" -B "$ROOT/motion_lib/compile_motions.py" "$DIST"
"$PY" -B "$HERE/make_config.py"
"$PY" -B "$ROOT/motion_lib/validate_motions.py" "$DIST"
node "$HERE/verify_purismcore.mjs"

if (( visual )); then
  "$PY" -B "$HERE/render_pose_sheet.py"
  "$PY" -B "$HERE/render_peaks.py"
  "$PY" -B "$HERE/check_hands.py"
fi
