#!/usr/bin/env python3
"""Dual-outfit part prep: give every `sleeve_cuff_*` extra part its own clean PNG and landmark bbox.

A character with two outfits (Plana: worn coat / draped coat) shows one set of drawables per outfit.  The cuff piece of
the worn outfit (`arm_R_lower_worn`, bind `sleeve_cuff_R`) re-uses the forearm art of the base outfit, so its clean part
is a byte copy of `clean/arm_<side>_lower.png`.  This script makes that explicit and repeatable:

  * for each extra_parts entry whose bind is sleeve_cuff_R / sleeve_cuff_L: copy clean/arm_<side>_lower.png to
    clean/<name>.png (only if the source exists; existing identical files are left alone);
  * add `bboxes[<name>]` to landmarks.json (alpha >= 12, same rule as recover_parts_from_bundle.alpha_bbox).

Run it after recover_parts_from_bundle.py (or prepare_parts.py) and before make_full_sleeve_source.py / build_live2d.py.
Usage: LIVE2D_CHAR=<key> LIVE2D_WORK=<dir> python3 scripts/prepare_dual_outfit_parts.py
"""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402

THR = 12


def alpha_bbox(path: Path) -> list[int]:
    a = np.array(Image.open(path).convert("RGBA"))
    ys, xs = np.where(a[:, :, 3] >= THR)
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


def main() -> int:
    lm = json.loads(charcfg.LANDMARKS.read_text("utf-8"))
    done = []
    for name, spec in charcfg.EXTRA_PARTS.items():
        bind = str(spec.get("bind", ""))
        if bind not in ("sleeve_cuff_R", "sleeve_cuff_L"):
            continue
        src = charcfg.CLEAN / f"arm_{bind[-1]}_lower.png"
        dst = charcfg.CLEAN / f"{name}.png"
        if not src.is_file():
            raise SystemExit(f"prepare_dual_outfit_parts: missing {src}")
        if not dst.is_file() or dst.read_bytes() != src.read_bytes():
            shutil.copyfile(src, dst)
        lm.setdefault("bboxes", {})[name] = alpha_bbox(dst)
        done.append(name)
    charcfg.LANDMARKS.write_text(json.dumps(lm, indent=2) + "\n", "utf-8")
    print(f"prepare_dual_outfit_parts: {', '.join(done) or 'nothing to do'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
