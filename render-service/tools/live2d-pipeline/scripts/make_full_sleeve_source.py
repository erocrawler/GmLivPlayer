#!/usr/bin/env python3
"""Build the single-sleeve source images for full-sleeve mode (source = "composite").

For every sleeve texture (core arm_R_upper plus each extra part with bind "sleeve_R") the character's own upper-arm art
and its forearm art (arm_R_lower) are alpha-composited at their canvas positions (forearm on top, as drawn today) into
parts/sleeves/<name>.png (full canvas size).  The overlap band of the two layers is then repaired: silhouette notches
left by the old feathered join are closed (alpha closing inside the band only) and filled from the neighbouring pixels,
so the continuous mesh has no hole to open up when the elbow bends.

Usage: LIVE2D_CHAR=<key> python3 scripts/make_full_sleeve_source.py
Reads parts/clean/*.png, writes parts/sleeves/*.png and prints the repair numbers.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402
import full_sleeve  # noqa: E402

THR = 12          # alpha threshold used by prepare_parts.alpha_bbox
CLOSE_R = 15      # closing radius (px) for the notch repair
BAND_PAD = 40     # rows added above/below the overlap band


def load(name: str) -> np.ndarray:
    return np.array(Image.open(charcfg.CLEAN / f"{name}.png").convert("RGBA"), dtype=np.uint8)


def over(top: np.ndarray, bottom: np.ndarray) -> np.ndarray:
    a = Image.fromarray(bottom, "RGBA")
    a.alpha_composite(Image.fromarray(top, "RGBA"))
    return np.array(a)


def repair(img: np.ndarray, up: np.ndarray, lo: np.ndarray) -> tuple[np.ndarray, int]:
    both = (up[:, :, 3] >= THR) & (lo[:, :, 3] >= THR)
    rows = np.where(both.any(1))[0]
    if len(rows) == 0:
        return img, 0
    r0, r1 = max(0, rows.min() - BAND_PAD), min(img.shape[0], rows.max() + BAND_PAD)
    solid = (img[:, :, 3] >= THR).astype(np.uint8)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * CLOSE_R + 1, 2 * CLOSE_R + 1))
    closed = cv2.morphologyEx(solid, cv2.MORPH_CLOSE, k)
    add = np.zeros_like(solid)
    add[r0:r1] = (closed[r0:r1] > 0) & (solid[r0:r1] == 0)
    n = int(add.sum())
    if n == 0:
        return img, 0
    rgb = cv2.inpaint(np.ascontiguousarray(img[:, :, :3]), (add * 255).astype(np.uint8), 5, cv2.INPAINT_TELEA)
    out = img.copy()
    out[:, :, :3][add > 0] = rgb[add > 0]
    out[:, :, 3][add > 0] = 255
    return out, n


def trim_fringe(up: np.ndarray, lo: np.ndarray, below_y: float) -> tuple[np.ndarray, int]:
    """Layered source: below the elbow (local y >= below_y) the upper art may not stick out of the forearm art's silhouette.

    The old upper layer ends in a soft cap that sat under the forearm layer at rest; the moment the elbow bends, whatever of
    it lies outside the forearm silhouette hangs below the elbow as a dark translucent plate.  Those pixels are removed
    from the upper layer (alpha = 0); the forearm layer itself is not touched."""
    lm = json.loads(charcfg.LANDMARKS.read_text("utf-8"))
    e = complex(*lm["elbow_R_pivot"]); s_ = complex(*lm["shoulder_R_pivot"]); w = complex(*lm["wrist_R_pivot"])
    v = (w - s_) / abs(w - s_)
    yy, xx = np.mgrid[0:up.shape[0], 0:up.shape[1]]
    ly = (((xx + 1j * yy) - e) * v.conjugate()).real
    kill = (up[:, :, 3] > 0) & (lo[:, :, 3] < THR) & (ly >= below_y)
    out = up.copy()
    out[:, :, 3][kill] = 0
    return out, int(kill.sum())


def main() -> None:
    if not full_sleeve.enabled() or full_sleeve.CFG["source"] == "file":
        print("make_full_sleeve_source: nothing to do (disabled or source=file)")
        return
    out_dir = charcfg.PARTS / "sleeves"
    out_dir.mkdir(parents=True, exist_ok=True)
    lo = load("arm_R_lower")
    for name in full_sleeve.sleeve_texture_names():
        up = load(name)
        img = over(lo, up)
        img, n = repair(img, up, lo) if full_sleeve.CFG.get("repair_notch", True) else (img, 0)
        if full_sleeve.CFG["source"] == "layered":
            # keep the upper art on its own layer: only the notch pixels (new alpha) are added to it
            added = (img[:, :, 3] >= THR) & (over(lo, up)[:, :, 3] < THR)
            keep = up.copy()
            keep[added] = img[added]
            img = keep
            by = full_sleeve.CFG.get("trim_upper_below")
            if by is not None:
                img, nt = trim_fringe(img, lo, float(by))
                print(f"{name}: trimmed {nt} fringe px of the upper layer below local y={by:g}")
        Image.fromarray(img, "RGBA").save(out_dir / f"{name}.png")
        print(f"{name}: composite saved, repaired {n} notch px")


if __name__ == "__main__":
    main()
