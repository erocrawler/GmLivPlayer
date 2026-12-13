#!/bin/bash
# Rebuild a dual-outfit, full-sleeve model package from (a) the package that was online BEFORE the sleeve change and
# (b) the new-art sleeve sheet, then compare every output file with the recorded sha256 list.
#
# The sleeve sheet (sleeve.png) is NOT in git (artwork; *.png is git-ignored).  What git holds is the method: this script,
# assets/<char>/SLEEVE.sha256 (sha256 of the sheet), SHA256SUMS.* (old / new package), landmarks.json, docs/SLEEVE-REDRAW.md
# (how to draw a new one) and scripts/extract_sleeve_from_bundle.py (how to cut a sleeve out of a shipped package).
#
# Usage: scripts/repro_dual_outfit.sh <char-key> <old-bundle-dir> <work-dir> [--sleeve FILE] [--sums FILE]
#   <char-key>       configs/<key>.json (plana)
#   <old-bundle-dir> PERSON-SUPPLIED INPUT 1: the package that was online before the change.  Its files are listed in
#                    assets/<char>/SHA256SUMS.before-sleeve; only <Name>.moc3 and <Name>.4096/texture_00.png are read, and
#                    both are sha256-checked against that list before anything is built (exit 4 on mismatch)
#   <work-dir>       empty directory for parts/ dist/ verify/ (outside the repository)
#   --sleeve FILE    PERSON-SUPPLIED INPUT 2: the sleeve sheet; default $LIVE2D_ARTIFACTS/sleeve/<key>/sleeve.png with
#                    LIVE2D_ARTIFACTS defaulting to $HOME/arona-repos/artifacts.  Checked against
#                    assets/<char>/SLEEVE.sha256 (Plana ccf4b70f..., Arona 26f85008...); exit 3 on mismatch / missing
#   --sums FILE      expected output list, default assets/<char>/SHA256SUMS.online-20261213 (paths relative to dist/<Name>/)
# Environment: LIVE2D_PY (python with numpy, pillow, opencv, py-moc3; default python3), node >= 18.
# Arona has no list of its pre-change package, so only Plana can be reproduced (the script needs --sums + before list).
set -euo pipefail
KEY=${1:?char key}; BUNDLE=$(cd "${2:?old bundle dir}" && pwd); WORK=${3:?work dir}; shift 3
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(dirname "$HERE")"
SLEEVE="${LIVE2D_ARTIFACTS:-$HOME/arona-repos/artifacts}/sleeve/$KEY/sleeve.png"
SUMS=$ROOT/assets/$KEY/SHA256SUMS.online-20261213
while [ $# -gt 0 ]; do
  case "$1" in
    --sleeve) SLEEVE=${2:?--sleeve FILE}; shift 2;;
    --sums) SUMS=${2:?--sums FILE}; shift 2;;
    *) echo "unknown argument: $1" >&2; exit 2;;
  esac
done
PY=${LIVE2D_PY:-python3}
mkdir -p "$WORK"; WORK=$(cd "$WORK" && pwd)
[ -z "$(ls -A "$WORK")" ] || { echo "work dir must be empty: $WORK" >&2; exit 2; }

echo "== 0. inputs"
[ -f "$SLEEVE" ] || { echo "sleeve sheet missing: $SLEEVE (not in git; see docs/SLEEVE-REDRAW.md / assets/$KEY/SLEEVE.sha256)" >&2; exit 3; }
want=$(cut -d' ' -f1 "$ROOT/assets/$KEY/SLEEVE.sha256"); got=$(sha256sum "$SLEEVE" | cut -d' ' -f1)
[ "$got" = "$want" ] || { echo "sleeve sheet sha256 mismatch: got ${got:0:12} want ${want:0:12} ($SLEEVE)" >&2; exit 3; }
echo "sleeve sheet ok (${got:0:12})"
BEFORE=$ROOT/assets/$KEY/SHA256SUMS.before-sleeve
if [ -f "$BEFORE" ]; then
  while read -r sum rel; do
    case "$rel" in *.moc3|*.4096/texture_00.png)
      g=$(sha256sum "$BUNDLE/$rel" 2>/dev/null | cut -d' ' -f1 || true)
      [ "$g" = "$sum" ] || { echo "old bundle file differs from SHA256SUMS.before-sleeve: $rel" >&2; exit 4; };; esac
  done < "$BEFORE"
  echo "old bundle moc3 + atlas match SHA256SUMS.before-sleeve"
fi
export LIVE2D_CHAR=$KEY LIVE2D_WORK=$WORK LIVE2D_ROOT=$ROOT
read -r NAME PARTS DIST < <("$PY" -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import charcfg as c; print(c.NAME, c.PARTS, c.DIST)' "$HERE")

echo "== 1. parts from the old bundle"
"$PY" -B "$HERE/recover_parts_from_bundle.py" "$BUNDLE" "$PARTS" --model "$NAME" >/dev/null
echo "== 2. pinned landmarks, new-art sleeve, cuff clones"
# The shipped package was built with shoulder_L_pivot = (983, 720); recovering it from the bundle lands on x.5 and rounds
# to 719 with the current numpy, which moves one pivot by 1 px and changes Plana.moc3.  So the landmarks of the shipped
# build are kept in assets/<key>/landmarks.json and replace the recovered file (bboxes are recomputed below anyway).
[ ! -f "$ROOT/assets/$KEY/landmarks.json" ] || cp "$ROOT/assets/$KEY/landmarks.json" "$PARTS/landmarks.json"
cp "$SLEEVE" "$PARTS/sleeve.png"
"$PY" -B "$HERE/prepare_dual_outfit_parts.py"
echo "== 3. sleeve sources, build, QA, motions, config, validation"
"$PY" -B "$HERE/make_full_sleeve_source.py"
"$PY" -B "$HERE/build_live2d.py" > "$WORK/build.log"
"$PY" -B "$HERE/qa_full_sleeve.py" > "$WORK/qa.log"; tail -1 "$WORK/qa.log"
"$PY" -B "$ROOT/motion_lib/compile_motions.py" "$DIST" > "$WORK/motions.log"
"$PY" -B "$HERE/make_config.py" >> "$WORK/motions.log"
"$PY" -B "$ROOT/motion_lib/validate_motions.py" "$DIST" >> "$WORK/motions.log"; tail -1 "$WORK/motions.log"
node "$HERE/verify_purismcore.mjs" > "$WORK/core.log"; tail -3 "$WORK/core.log"
echo "== 4. compare with $SUMS"
cd "$DIST"
bad=0
while read -r sum rel; do
  got=$(sha256sum "$rel" 2>/dev/null | cut -d' ' -f1 || true)
  if [ "$got" = "$sum" ]; then echo "OK   $rel"; else echo "DIFF $rel (expected ${sum:0:12} got ${got:0:12})"; bad=$((bad+1)); fi
done < "$SUMS"
extra=$(find . -type f | sed 's#^\./##' | sort | comm -13 <(awk '{print $2}' "$SUMS" | sort) - | tr '\n' ' ')
[ -z "$extra" ] || echo "NOTE files not in the list: $extra"
echo "files differing: $bad"; exit $((bad>0))
