#!/usr/bin/env python3
"""Pixel diff of the sleeve between two packaged models (new vs reference) at the same pose, sleeve drawables only.

Use it for the acceptance rule "the new sleeve must be aligned with the original full-body art": render the reference
(the shipped model before the change, or the original art placed at the same canvas position) and the rebuilt model with
exactly the same parameters, then compare where both are opaque.
  * resampled sleeve (same pixels, only re-meshed): large areas near zero, mean |d| of a few levels
  * redrawn sleeve: the fold highlights / creases run differently, |d| is large over the whole sleeve and the signed
    difference shows paired +/- bands along every crease.  Look at the picture, not only the numbers.

Usage: sleeve_pixel_diff.py <new bundle> <reference bundle> <out dir> [--model Plana] [--side R] [--pose '{"ParamArmRElbow":0}']
         [--only-new REGEX] [--only-ref REGEX] [--crop x0,y0,x1,y1]
Defaults compare drawables ^arm_<side>_ in both bundles.  Prints JSON with: both_opaque_px, mean_abs_diff (0-255, RGB, over
the pixels where both alpha >= .95), frac_within_8 / frac_within_24 (share of those pixels with max-channel diff <= 8 / 24),
only_new_px / only_ref_px (silhouette mismatch).  Writes new.png, ref.png, diff.png (abs diff x4), signed.png.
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


def render(bundle: Path, model: str, params: dict, crop, only, W: int, H: int):
    tex = np.array(Image.open(next(bundle.glob("*.4096/texture_00.png"))).convert("RGBA"), dtype=np.float64) / 255.0
    with tempfile.TemporaryDirectory() as td:
        dr = probe.dump(bundle / f"{model}.moc3", params, Path(td) / "d.json")
    rgb = probe.raster(dr, tex, W, H, crop, 1, (0, 0, 0), False, only).astype(np.float64)
    al = probe.raster(dr, tex, W, H, crop, 1, (0, 0, 0), True, only)[..., 0].astype(np.float64) / 255.0
    # raster() composites over bg; with black bg and alpha known, un-premultiply for colour comparison
    col = np.where(al[..., None] > 1e-3, rgb / np.maximum(al[..., None], 1e-3), 0)
    return np.clip(col, 0, 255), al


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("new")
    ap.add_argument("ref")
    ap.add_argument("out")
    ap.add_argument("--model", default="Plana")
    ap.add_argument("--side", default="R")
    ap.add_argument("--pose", default="{}")
    ap.add_argument("--only-new", default=None)
    ap.add_argument("--only-ref", default=None)
    ap.add_argument("--crop", default="380,640,780,1460")
    ap.add_argument("--width", type=int, default=1664)
    ap.add_argument("--height", type=int, default=2496)
    a = ap.parse_args()
    crop = [int(x) for x in a.crop.split(",")]
    pose = json.loads(a.pose)
    pn = {**pose, **json.loads(a.pose)}
    on = re.compile(a.only_new or f"^arm_{a.side}_")
    orf = re.compile(a.only_ref or f"^arm_{a.side}_")
    cn, an = render(Path(a.new), a.model, pn, crop, on, a.width, a.height)
    cr, ar = render(Path(a.ref), a.model, pn, crop, orf, a.width, a.height)
    both = (an >= .95) & (ar >= .95)
    d = np.abs(cn - cr)
    dm = d.max(axis=2)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    bg = np.array([30, 40, 60])
    Image.fromarray(np.where(an[..., None] > .05, cn, bg).astype(np.uint8)).save(out / "new.png")
    Image.fromarray(np.where(ar[..., None] > .05, cr, bg).astype(np.uint8)).save(out / "ref.png")
    Image.fromarray(np.clip(np.where(both[..., None], d * 4, 0), 0, 255).astype(np.uint8)).save(out / "diff.png")
    sg = np.clip((cn.mean(axis=2) - cr.mean(axis=2)) * 3 + 128, 0, 255)
    Image.fromarray(np.where(both, sg, 0).astype(np.uint8)).save(out / "signed.png")
    n = int(both.sum())
    print(json.dumps({
        "both_opaque_px": n,
        "mean_abs_diff": round(float(d[both].mean()), 2) if n else None,
        "frac_within_8": round(float((dm[both] <= 8).mean()), 4) if n else None,
        "frac_within_24": round(float((dm[both] <= 24).mean()), 4) if n else None,
        "only_new_px": int(((an >= .95) & (ar < .05)).sum()),
        "only_ref_px": int(((ar >= .95) & (an < .05)).sum()),
    }, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
