#!/bin/bash
# Re-splice the Banana-redrawn hands (parts*/hands_v2/gen/*) into full-canvas hand parts. Usage: refit_hands.sh arona|plana
# gen_R_* were generated on the right-arm crop; the left side is the horizontally flipped crop spliced onto the left arm.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY=${LIVE2D_PY:-python3}
if [[ "${1:-}" != arona && "${1:-}" != plana ]]; then echo "usage: $0 arona|plana" >&2; exit 2; fi
export LIVE2D_CHAR="$1"
cfg() { "$PY" -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import charcfg; print(getattr(charcfg, sys.argv[2]))' "$HERE" "$1"; }
D="$(cfg PARTS)/hands_v2"
case "$LIVE2D_CHAR" in
 arona) SRC="$(cfg CLEAN)"; OLD_R="$SRC/hand_R_open.png"; OLD_L="$SRC/hand_L_open.png"; LOW_R="$SRC/arm_R_lower.png"; LOW_L="$SRC/arm_L_lower.png"
        BOX_R=(330 1100 730 1500); BOX_L=(934 1100 1334 1500); SL=blue ;;
 plana) SRC="$(cfg WORK)/work_hands"; OLD_R="$SRC/hand_open_R.png"; OLD_L="$SRC/hand_open_L.png"; LOW_R="$SRC/arm_lower_R.png"; LOW_L="$SRC/arm_lower_L.png"
        BOX_R=(295 1130 695 1530); BOX_L=(969 1130 1369 1530); SL=dark ;;
esac
G=$D/gen
"$PY" -B - "$G" <<'P'
import sys
from PIL import Image
g=sys.argv[1]
for n in ("gen_R_palm_fix1","gen_R_point_1","in_R_open_green"):
    Image.open(f"{g}/{n}.png").convert("RGB").transpose(Image.FLIP_LEFT_RIGHT).save(f"{g}/{n.replace('_R_','_L_')}.png")
P
for pair in palm_fix1:palm point_1:point; do src=${pair%%:*}; k=${pair##*:}
  "$PY" -B "$HERE/fit_hand.py" "$G/gen_R_$src.png" "$G/in_R_open_green.png" "$D/hand_R_$k.png" --old-hand "$OLD_R" --lower "$LOW_R" --box "${BOX_R[@]}" --sleeve "$SL" --no-register
  "$PY" -B "$HERE/fit_hand.py" "$G/gen_L_$src.png" "$G/in_L_open_green.png" "$D/hand_L_$k.png" --old-hand "$OLD_L" --lower "$LOW_L" --box "${BOX_L[@]}" --sleeve "$SL" --no-register
done
