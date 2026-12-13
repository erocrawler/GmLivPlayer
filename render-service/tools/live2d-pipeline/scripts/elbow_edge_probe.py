#!/usr/bin/env python3
"""Elbow dark-edge probe: same camera, 0 deg vs bent elbow, colour on a bright background plus pure alpha.

Why: a dark sliver on the outer side of a bent elbow has three possible causes and they look alike in a normal render.
  * baked shadow in the texture that the deformation drags along  -> soft gradient edge, also present (fainter) at 0 deg
  * mask / mesh remnant or a duplicated layer                      -> straight or polygonal edge, visible in the alpha image
  * layer-order problem                                            -> goes away on a bright background only if it is not see-through
This script software-rasterises the packaged model (PurismCore evaluation via dump_drawables.mjs, no browser, no GPU, no
network, nothing on the render host) so the check is repeatable offline.  Blend modes and clipping masks are ignored; the
sleeve drawables use neither.

Usage: elbow_edge_probe.py <bundle dir with <Name>.moc3 + <Name>.4096/texture_00.png> <out dir> [--model Plana]
         [--side R] [--outfit-param ParamOutfitCoatDrape] [--bend 0.82] [--crop x0,y0,x1,y1] [--scale 2] [--only REGEX]
Writes <out>/<outfit>_<0|bend>_{rgb,alpha}.png, a side-by-side sheet.png and prints numbers per outfit:
  dark px   = pixels in the crop with alpha > .2 and luma < 70/255 (sleeve cloth is mid-blue/black-coat: compare 0 deg vs bent)
  edge px   = alpha in (.05,.95)  (soft transition pixels)
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent


def dump(moc: Path, params: dict, out: Path) -> dict:
    env = dict(os.environ, PARAMS=json.dumps(params))
    subprocess.run(["node", str(HERE / "dump_drawables.mjs"), str(moc), str(out)], check=True, env=env, stdout=subprocess.DEVNULL)
    return json.loads(out.read_text())


def raster(dr: dict, tex: np.ndarray, W: int, H: int, crop, scale: int, bg, alpha_only: bool, only=None) -> np.ndarray:
    x0, y0, x1, y1 = crop
    cw, ch = (x1 - x0) * scale, (y1 - y0) * scale
    buf = np.zeros((ch, cw, 4), np.float64)            # premultiplied RGBA
    th, tw = tex.shape[:2]
    for d in sorted(dr["drawables"], key=lambda d: d["ro"]):
        if d["op"] <= 1e-4 or (only is not None and not only.search(d["id"])):
            continue
        pos = np.array(d["pos"]).reshape(-1, 2)
        px = ((pos[:, 0] * W + W / 2) - x0) * scale
        py = ((H / 2 - pos[:, 1] * W) - y0) * scale
        uv = np.array(d["uv"]).reshape(-1, 2)
        us, vs = uv[:, 0] * (tw - 1), (1 - uv[:, 1]) * (th - 1)
        idx = np.array(d["idx"]).reshape(-1, 3)
        for a, b, c in idx:
            xa, xb, xc = px[a], px[b], px[c]
            ya, yb, yc = py[a], py[b], py[c]
            bx0, bx1 = max(0, int(np.floor(min(xa, xb, xc)))), min(cw - 1, int(np.ceil(max(xa, xb, xc))))
            by0, by1 = max(0, int(np.floor(min(ya, yb, yc)))), min(ch - 1, int(np.ceil(max(ya, yb, yc))))
            if bx1 < bx0 or by1 < by0:
                continue
            den = (yb - yc) * (xa - xc) + (xc - xb) * (ya - yc)
            if abs(den) < 1e-9:
                continue
            gx, gy = np.meshgrid(np.arange(bx0, bx1 + 1) + .5, np.arange(by0, by1 + 1) + .5)
            l1 = ((yb - yc) * (gx - xc) + (xc - xb) * (gy - yc)) / den
            l2 = ((yc - ya) * (gx - xc) + (xa - xc) * (gy - yc)) / den
            l3 = 1 - l1 - l2
            m = (l1 >= -1e-6) & (l2 >= -1e-6) & (l3 >= -1e-6)
            if not m.any():
                continue
            u = np.clip(l1 * us[a] + l2 * us[b] + l3 * us[c], 0, tw - 1)
            v = np.clip(l1 * vs[a] + l2 * vs[b] + l3 * vs[c], 0, th - 1)
            ui, vi = np.rint(u).astype(int), np.rint(v).astype(int)
            t = tex[vi, ui] * d["op"]                   # straight-alpha texel -> premult below
            sa = t[..., 3]
            src = np.concatenate([t[..., :3] * sa[..., None], sa[..., None]], axis=-1)
            reg = buf[by0:by1 + 1, bx0:bx1 + 1]
            res = src + reg * (1 - sa[..., None])
            reg[m] = res[m]
    a = buf[..., 3:4]
    if alpha_only:
        return (np.repeat(a, 3, axis=2) * 255).astype(np.uint8)
    rgb = buf[..., :3] + (1 - a) * np.array(bg)[None, None, :] / 255.0
    return (np.clip(rgb, 0, 1) * 255).astype(np.uint8)


def stats(rgb_on_bg: np.ndarray, alpha: np.ndarray) -> dict:
    a = alpha[..., 0] / 255.0
    luma = 0.299 * rgb_on_bg[..., 0] + 0.587 * rgb_on_bg[..., 1] + 0.114 * rgb_on_bg[..., 2]
    return {"dark_px": int(((a > .2) & (luma < 70)).sum()), "edge_px": int(((a > .05) & (a < .95)).sum()),
            "solid_px": int((a >= .95).sum())}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("bundle")
    ap.add_argument("out")
    ap.add_argument("--model", default="Plana")
    ap.add_argument("--side", default="R", choices=["R", "L"])
    ap.add_argument("--outfit-param", default="ParamOutfitCoatDrape", help="'' = single outfit")
    ap.add_argument("--bend", type=float, default=0.82)
    ap.add_argument("--crop", default="330,820,800,1330", help="canvas px x0,y0,x1,y1 (default: Plana right elbow, outer side left)")
    ap.add_argument("--scale", type=int, default=2)
    ap.add_argument("--only", default=None, help="regex on drawable ids: draw only these (e.g. '^arm_R_' = the sleeve alone, so alpha is the sleeve silhouette)")
    ap.add_argument("--width", type=int, default=1664)
    ap.add_argument("--height", type=int, default=2496)
    a = ap.parse_args()
    b = Path(a.bundle)
    moc = b / f"{a.model}.moc3"
    tex = np.array(Image.open(next(b.glob("*.4096/texture_00.png"))).convert("RGBA"), dtype=np.float64) / 255.0
    crop = [int(x) for x in a.crop.split(",")]
    only = re.compile(a.only) if a.only else None
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    outfits = [("main", {})] + ([("alt", {a.outfit_param: 1})] if a.outfit_param else [])
    sheet_rows, report = [], {}
    with tempfile.TemporaryDirectory() as td:
        for oname, op in outfits:
            row = []
            for bname, bend in (("0", 0.0), ("bend", a.bend)):
                dr = dump(moc, {**op, f"ParamArm{a.side}Elbow": bend}, Path(td) / "d.json")
                rgb = raster(dr, tex, a.width, a.height, crop, a.scale, (255, 241, 168), False, only)
                al = raster(dr, tex, a.width, a.height, crop, a.scale, (0, 0, 0), True, only)
                Image.fromarray(rgb).save(out / f"{oname}_{bname}_rgb.png")
                Image.fromarray(al).save(out / f"{oname}_{bname}_alpha.png")
                report[f"{oname}_{bname}"] = stats(rgb, al)
                row += [rgb, al]
            sheet_rows.append(np.concatenate(row, axis=1))
    Image.fromarray(np.concatenate(sheet_rows, axis=0)).save(out / "sheet.png")
    print(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
