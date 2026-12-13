"""Full-sleeve mode: one continuous sleeve surface per arm, bound to shoulder / elbow / wrist.

The old layout drew every sleeve as two stacked parts (upper + lower), each rigid under its own deformer, so the elbow had
a hard seam, the inner side of the fold flipped triangles, and the layer switch between "behind the torso" and "in front
of the torso" showed up as a diagonal cut across the chest.  Full-sleeve mode replaces that with

  * ONE sleeve texture per outfit variant (composited from the character's own upper+lower sleeve art, or supplied as a
    file cut from the full-body reference);
  * ONE grid mesh over that texture, 10 px cells in the sleeve's own (x across, y along the arm) frame, bound to the
    shoulder deformer.  The elbow bend lives in the mesh keyforms (param ParamArm{R,L}Elbow, keys -1 -0.5 0 1/12 .. 1):
    a rigid shoulder side (y <= -h), a rigid forearm side (y >= h) rotating about the elbow, and a circular-arc blend in
    between with an inner-side soft limit and an outer-tip support so the fold keeps its volume and never flips;
  * the mesh is cut at local y = split_y into an "upper" piece (shoulder .. just above the cuff, drawn behind the torso)
    and a "cuff" piece (drawn over the hand).  Both pieces share the vertices of the cut row exactly (seam error 0);
  * the left arm is the geometric mirror of the right one (own pivots, reversed triangle winding) and re-uses the right
    sleeve's UVs, so both sides always carry the same texture.

Config (configs/<char>.json, optional section "full_sleeve"; absent = defaults below, composite source):

  enabled        true            false = legacy stacked sleeves
  source         "composite"     "composite": alpha_composite(<upper>, arm_R_lower) per variant (make_full_sleeve_source.py),
                                              cut into upper piece / cuff piece at split_y
                                 "layered":   keep the character's own two art layers (upper art with the join notch
                                              repaired, forearm art arm_R_lower with its baked fade-in) but deform both with the
                                              same field; upper rows y < upper_end, cuff rows y >= cuff_start (they overlap,
                                              empty cells are dropped by the alpha window).  Use it when the layers cross-fade in
                                              front of / behind the torso (forearm folded across the chest).
                                 "file":      parts_dir/<file> (cut from the full-body reference); then "frame" is needed
  file           "sleeve.png"    (source=file) image, relative to parts_dir
  frame          {"mode":"landmarks"}  sleeve texture <-> canvas map; or {"origin":[x,y],"rot":[a,b],"scale":[sx,sy]}
                                 texture px = origin + (a+bi) * (x*sx + i*y*sy)
  h              160             half length of the elbow blend zone (local y in [-h, h])
  split_y        180             local y of the cut between upper piece and cuff piece (source composite / file)
  upper_end, cuff_start          (source layered) row limits of the two pieces, local y
  repair_notch   true            close the silhouette notch left where the old upper layer ends (make_full_sleeve_source.py)
  trim_upper_below  null         (source layered) local y below which the upper layer may not stick out of the forearm
                                 art's silhouette; null = off (make_full_sleeve_source.py trim_fringe)
  y_range        [-400, 430]     local y span of the mesh (10 px cells);  x_range [-150, 150]
  window         30              a cell is kept when the texture has alpha within +-window px
  inner_soft     [-38, 40]       [knee, scale]: x < knee is squeezed by knee + scale*tanh((x-knee)/scale)
  inner_soft_ramp_deg 0          0 = limiter always on (also at rest); >0 = it fades in linearly up to this bend angle,
                                 and only inside the blend zone (weight cos^2(pi*y/2h)), so the rest pose keeps the
                                 art's own silhouette and the rigid forearm/cuff is never squeezed
  support_x      [-83, 133]      [x at the inner edge, width] for the outer-tip support (u = (x - x0) / width)
  profile        {"adj":[[y..],[v..]],"offset":[[y..],[v..]]}   optional silhouette fit: x' = x*adj(y) + offset(y)
                                 (piecewise linear, own knots for each curve)
  draw_order     {"upper": 508, "cuff": 514, "torso": 516}   (left arm: +1 on upper and cuff)
                                 torso > cuff: the whole arm is behind the torso (no layer-switch seam anywhere, but a
                                 forearm folded in front of the chest is hidden); torso < cuff (e.g. 510): the upper piece is
                                 behind the torso, the cuff piece in front - put split_y in a row band where the sleeve does
                                 not overlap the torso art (make_full_sleeve_source.py prints the overlap table)
  elbow_deg      [110, 25]       bend at key +1 / key -1 (degrees)
  stub_parts     [..]            part images replaced by a 4x4 stub in the atlas (their art is not used any more);
                                 empty = automatic (arm_L_*, arm_R_lower unless layered, sleeve_L twins);
  stub_unused    true            false = keep every part image in the atlas (byte-compatible with the first Arona build)

Extra parts (config "extra_parts") with  "bind": "sleeve_R" / "sleeve_L"  are additional upper pieces for outfit variants:
  {"bind": "sleeve_R", "texture": "arm_R_upper_worn", "draw_order": 508.5}   (left twin: "bind": "sleeve_L", same texture)
"""
from __future__ import annotations

import cmath
import json
import math
import os
from pathlib import Path

import numpy as np
from PIL import Image

import charcfg

DEFAULTS = {
    "enabled": True,
    "source": "composite",
    "file": "sleeve.png",
    "frame": {"mode": "landmarks"},
    "h": 160.0,
    "split_y": 180.0,
    "upper_end": 10000.0,
    "cuff_start": -10000.0,
    "y_range": [-400, 430],
    "x_range": [-150, 150],
    "window": 30,
    "inner_soft": [-38.0, 40.0],
    "inner_soft_ramp_deg": 0.0,
    "support_x": [-83.0, 133.0],
    "profile": None,
    "draw_order": {"upper": 508.0, "cuff": 514.0, "torso": 516.0},
    "elbow_deg": [110.0, 25.0],
    "stub_parts": [],
    "stub_unused": True,
    "skip_pieces": [],
    "trim_upper_below": None,
    "repair_notch": True,
}

CFG = {**DEFAULTS, **charcfg.CFG.get("full_sleeve", {})}
# Debug hook: LIVE2D_FULL_SLEEVE_OVERRIDE='{"skip_pieces":["cuff"],"inner_soft":[-999,1]}' merges into the config for
# one run (used to switch a layer off and re-render when hunting an artefact).  Never set it for a release build.
CFG.update(json.loads(os.environ.get("LIVE2D_FULL_SLEEVE_OVERRIDE", "{}")))
STEP = 10  # grid cell in local px
KEYS = [-1.0, -0.5] + [i / 12 for i in range(13)]


def px_to_model(px: float, py: float, W: int, H: int) -> tuple[float, float]:
    """Canvas pixel (top-left origin, y down) -> model units (centre origin, y up, canvas width = 1); same as build_live2d."""
    return (px - W * 0.5) / float(W), (H * 0.5 - py) / float(W)


def enabled() -> bool:
    return bool(CFG["enabled"])


def torso_order() -> float:
    return float(CFG["draw_order"]["torso"])


def torso_over_arms() -> bool:
    """True = the torso is drawn after the cuff piece (whole arm behind the body, Arona); False = the torso keeps its
    legacy place between the upper piece and the hands (forearm/cuff in front, Plana)."""
    return enabled() and torso_order() > float(CFG["draw_order"]["cuff"])


def sleeve_texture_names() -> list[str]:
    """Parts whose atlas image is a full sleeve: the core upper part plus every sleeve_R extra."""
    names = ["arm_R_upper"]
    for n, spec in charcfg.EXTRA_PARTS.items():
        if spec.get("bind") == "sleeve_R":
            names.append(n)
    return names


def texture_config(name: str) -> dict:
    """Per-atlas-sleeve overrides; upper and cuff use the same deformation settings."""
    return {**CFG, **CFG.get("variants", {}).get(name, {})}


def cuff_texture_name() -> str:
    """Atlas region used by both cuffs; layered sources retain their forearm art."""
    return "arm_R_lower" if CFG["source"] == "layered" else "arm_R_upper"


def join(items: list, parts_dir: Path) -> None:
    """Swap the packed arm images for the sleeve sources and stub the parts that are not used any more.

    items: [(name, rgba ndarray, bbox)] as built by build_live2d.main(); modified in place.
    """
    if not enabled():
        return
    src_dir = parts_dir / "sleeves"
    for name in sleeve_texture_names():
        idx = next(i for i, it in enumerate(items) if it[0] == name)
        cfg = texture_config(name)
        if cfg["source"] == "file":
            img = Image.open(parts_dir / cfg["file"]).convert("RGBA")
        else:
            p = src_dir / f"{name}.png"
            if not p.is_file():
                raise SystemExit(f"full_sleeve: {p} missing - run scripts/make_full_sleeve_source.py first")
            img = Image.open(p).convert("RGBA")
        items[idx] = (name, np.array(img), list(img.getbbox()))
    if not CFG["stub_unused"]:
        return
    stub = np.zeros((4, 4, 4), dtype=np.uint8)
    used = set(sleeve_texture_names())
    drop = list(CFG["stub_parts"])
    if not drop:
        drop = [n for n in ("arm_R_lower", "arm_L_upper", "arm_L_lower") if n not in used]
        if CFG["source"] == "layered":
            drop.remove("arm_R_lower")
        drop += [n for n, s in charcfg.EXTRA_PARTS.items() if s.get("bind") in ("sleeve_L", "sleeve_cuff_R", "sleeve_cuff_L")]
    for name in drop:
        for i, it in enumerate(items):
            if it[0] == name:
                items[i] = (name, stub, [0, 0, 4, 4])


def _frame(marks: dict, cfg: dict):
    fr = cfg["frame"]
    if fr.get("mode") == "landmarks":
        s = complex(*marks["shoulder_R_pivot"]); w = complex(*marks["wrist_R_pivot"]); e = complex(*marks["elbow_R_pivot"])
        v = (w - s) / abs(w - s)
        return e, -1j * v, 1.0, 1.0
    return complex(*fr["origin"]), complex(*fr["rot"]), float(fr["scale"][0]), float(fr["scale"][1])


def build_sleeve(side: str, zone: str, ch: dict, marks: dict, pl: dict, size: int, W: int, H: int, cfg=None):
    """Grid, UVs, triangles and per-key positions of one sleeve piece (zone 'upper' or 'cuff') for one side.

    Positions are model-space offsets from the shoulder pivot (what the shoulder deformer expects)."""
    cfg = CFG if cfg is None else cfg
    m = 1 if side == "R" else -1
    e = complex(*marks["elbow_" + side + "_pivot"])
    s = complex(*marks["shoulder_" + side + "_pivot"])
    w = complex(*marks["wrist_" + side + "_pivot"])
    v = (w - s) / abs(w - s)
    n = -1j * v * m
    h = float(cfg["h"])
    knee, ssc = cfg["inner_soft"]
    sx0, sw = cfg["support_x"]

    def bend(z, t):
        x, y = z
        t *= m
        r = cmath.exp(1j * t)
        if y >= h:
            return e + (v * y + n * x) * r
        if y <= -h or not t:
            return e + v * y + n * x
        phi = t * (y + h) / (2 * h)
        f = cmath.exp(1j * phi)
        # the outer tip keeps its neutral radius, the inner side is allowed to compress
        u = min(1, max(0, (x - sx0) / sw))
        hold = u * (2 - u) * math.cos(math.pi * y / (2 * h)) ** 2
        support = n * cmath.exp(1j * t / 2) * h * m * math.tan(t / 4) * hold
        return support + e + v * (-h + h / math.tan(t / 2) * (f - 1) / 1j) + n * x * f

    ax, ay = pl["atlas_xy"]
    x0, y0, x1, y1 = pl["canvas_box"]
    alpha = pl["patch"][:, :, 3]
    org, rot, ssx, ssy = _frame(marks, cfg)
    win = int(cfg["window"])
    grid, uv, idx, coords, solid = {}, [], [], [], []

    def sprite(x, y):
        # one continuous source parametrized in its own longitudinal frame (shared by both sides)
        return org + rot * complex(x * ssx, y * ssy)

    def vid(x, y):
        if (x, y) not in grid:
            p = sprite(x, y)
            grid[x, y] = len(uv)
            coords.append((x, y))
            uv.append(((ax + max(0, min(x1 - x0 - 1, p.real - x0))) / size,
                       1 - (ay + max(0, min(y1 - y0 - 1, p.imag - y0))) / size))
        return grid[x, y]

    ylo, yhi = cfg["y_range"]
    xlo, xhi = cfg["x_range"]
    split = float(cfg["split_y"])
    for y in range(int(ylo), int(yhi), STEP):
        if cfg["source"] == "layered":
            if (y >= float(cfg["upper_end"])) if zone == "upper" else (y < float(cfg["cuff_start"])):
                continue
        elif (y < split) != (zone == "upper"):
            continue
        for x in range(int(xlo), int(xhi), STEP):
            p = sprite(x + 5, y + 5)
            i = round(p.imag - y0)
            j = round(p.real - x0)
            if i < 0 or j < 0 or i >= y1 - y0 or j >= x1 - x0:
                continue
            if not alpha[max(0, i - win):i + win + 1, max(0, j - win):j + win + 1].any():
                continue
            a, b, c, d = vid(x, y), vid(x + STEP, y), vid(x, y + STEP), vid(x + STEP, y + STEP)
            idx.extend([a, b, c, b, d, c] if m == 1 else [a, c, b, b, c, d])
            ci, cj = max(0, i - STEP // 2), max(0, j - STEP // 2)
            solid.extend([bool((alpha[ci:i + STEP // 2 + 1, cj:j + STEP // 2 + 1] >= 12).any())] * 2)

    prof = cfg["profile"]
    ek = cfg["elbow_deg"]
    ramp = float(cfg["inner_soft_ramp_deg"])
    kfs = []
    for k in KEYS:
        out = []
        for x, y in coords:
            xx = x
            if prof:
                xx = x * float(np.interp(y, *prof["adj"])) + float(np.interp(y, *prof["offset"]))
            deg = k * (ek[0] if k >= 0 else ek[1])
            if xx < knee:
                soft = knee + ssc * math.tanh((xx - knee) / ssc)
                # ramp = 0: static limiter (also at rest); ramp > 0: the limiter fades in with the bend angle so the
                # rest pose keeps the original silhouette
                if not ramp:
                    xx = soft
                else:  # only inside the blend zone, weighted like the outer-tip support
                    zw = math.cos(math.pi * y / (2 * h)) ** 2 if abs(y) < h else 0.0
                    xx = xx + min(1.0, abs(deg) / ramp) * zw * (soft - xx)
            p = bend((xx, y), math.radians(deg))
            u_, v_ = px_to_model(p.real, p.imag, W, H)
            out.append((u_ - ch["sh_ox"], v_ - ch["sh_oy"]))
        kfs.append(out)
    return coords, uv, idx, kfs, solid


def cuff_texture() -> str:
    """Part whose atlas image textures the cuff piece."""
    return "arm_R_lower" if CFG["source"] == "layered" else "arm_R_upper"


def rig(mb, part, ch, pl, size, W, H, marks, zone="upper", side="R", name=None, do=None, save_dir: Path | None = None, variant=None):
    """Emit one sleeve piece into the MocBuilder; save_dir (optional) receives <name>.npz for scripts/qa_full_sleeve.py."""
    cfg = texture_config(variant)
    if zone in cfg["skip_pieces"]:
        return
    coords, uv, idx, kfs, solid = build_sleeve(side, zone, ch, marks, pl, size, W, H, cfg)
    base = float(cfg["draw_order"][zone]) + (1.0 if side == "L" else 0.0) if do is None else float(do)
    name = name or f"arm_{side}_" + ("upper" if zone == "upper" else "lower")
    mb.add_art_mesh(name, part, ch["def_sh"], uv, idx, [(f"ParamArm{side}Elbow", KEYS)], [(1.0, base, k) for k in kfs])
    if save_dir is not None:
        save_dir.mkdir(parents=True, exist_ok=True)
        np.savez(save_dir / f"{name}.npz", pos=np.array([[list(p) for p in k] for k in kfs]), keys=KEYS,
                 idx=np.array(idx).reshape(-1, 3), coords=coords, uv=np.array(uv), solid=np.array(solid), side=side, zone=zone,
                 split=float(cfg["split_y"]), variant=variant or "")
