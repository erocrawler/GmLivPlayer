#!/usr/bin/env python3
"""Offline layer-order acceptance: (1) a forearm lies ON the body in the chest-cross pose, (2) the sweep rest -> cross has no jump.

Software rasteriser (same as elbow_edge_probe.py; PurismCore evaluation, no browser).  For every outfit:
  * frames at s = 0 .. 1 (default 16 steps) of the pose  ArmR/L Shoulder = -s, ArmR/L Elbow = -s  (the chest-cross pose of
    the acceptance stills) are rendered; mean |frame_i - frame_(i-1)| per step is printed and  max / median  is the jump
    ratio.  A layer-order flip between two steps shows up as a spike (limit: JUMP_LIMIT).
  * in the final pose, "forearm over body px" = pixels where the cuff drawables (arm_?_lower*) and the torso drawables are both
    opaque AND the full composite equals the cuff-only colour (cuff is the topmost thing there).  > 0 means a forearm is
    visibly pressed onto the body; a rig whose whole arm is behind the torso prints 0.
Usage: pose_sweep_check.py <bundle dir> <out dir> [--model Plana] [--steps 16] [--outfit-param ParamOutfitCoatDrape]
Writes <out>/<outfit>_sheet.png (frames 0, 1/4, 1/2, 3/4, 1) and prints a JSON summary; exit 1 when a limit is violated and
--fail is given.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import elbow_edge_probe as probe  # noqa: E402

JUMP_LIMIT = 4.0
CROP = (330, 600, 1330, 1560)
TORSO = re.compile(r"^(body_torso|torso_worn|torso_worn_under|torso_under)$")
CUFF = re.compile(r"^arm_[RL]_lower")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("bundle")
    ap.add_argument("out")
    ap.add_argument("--model", default="Plana")
    ap.add_argument("--steps", type=int, default=16)
    ap.add_argument("--outfit-param", default="ParamOutfitCoatDrape")
    ap.add_argument("--fail", action="store_true")
    a = ap.parse_args()
    b = Path(a.bundle)
    tex = np.array(Image.open(next(b.glob("*.4096/texture_00.png"))).convert("RGBA"), dtype=np.float64) / 255.0
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    W, H, bg = 1664, 2496, (30, 40, 60)
    summary, bad = {}, False
    with tempfile.TemporaryDirectory() as td:
        for oname, op in (("main", {}), ("alt", {a.outfit_param: 1} if a.outfit_param else {})):
            frames, last = [], None
            for i in range(a.steps + 1):
                s = i / a.steps
                pose = {**op, "ParamArmRShoulder": -s, "ParamArmLShoulder": -s, "ParamArmRElbow": -s, "ParamArmLElbow": -s}
                dr = probe.dump(b / f"{a.model}.moc3", pose, Path(td) / "d.json")
                frames.append(probe.raster(dr, tex, W, H, CROP, 1, bg, False).astype(np.float64))
                last = dr
            steps = [float(np.abs(frames[i] - frames[i - 1]).mean()) for i in range(1, len(frames))]
            med = float(np.median(steps)) or 1e-9
            ratio = max(steps) / med
            full = frames[-1]
            cuff_a = probe.raster(last, tex, W, H, CROP, 1, (0, 0, 0), True, CUFF)[..., 0] / 255.0
            torso_a = probe.raster(last, tex, W, H, CROP, 1, (0, 0, 0), True, TORSO)[..., 0] / 255.0
            cuff_rgb = probe.raster(last, tex, W, H, CROP, 1, bg, False, CUFF).astype(np.float64)
            both = (cuff_a >= .95) & (torso_a >= .95)
            on_top = both & (np.abs(full - cuff_rgb).max(axis=2) <= 6)
            summary[oname] = {"step_mean_abs_diff": [round(x, 2) for x in steps], "jump_ratio": round(ratio, 2),
                              "forearm_torso_overlap_px": int(both.sum()), "forearm_over_body_px": int(on_top.sum())}
            bad |= ratio > JUMP_LIMIT
            pick = [0, a.steps // 4, a.steps // 2, 3 * a.steps // 4, a.steps]
            Image.fromarray(np.concatenate([frames[k] for k in pick], axis=1).astype(np.uint8)).save(out / f"{oname}_sheet.png")
    print(json.dumps(summary, indent=1))
    return 1 if (bad and a.fail) else 0


if __name__ == "__main__":
    sys.exit(main())
