#!/usr/bin/env python3
"""Rebuild parts/clean/*.png and parts/landmarks.json from a FINISHED model bundle (moc3 + packed atlas).

Use it when the original part PNGs of a shipped model are gone (they are large and are not kept in git), e.g. to re-run
the pipeline with a new rig (full-sleeve mode) on a model that is already online.

How it works
  * Every drawable of a bundle built by build_live2d.py is a grid mesh whose atlas texels map to canvas pixels by a pure
    translation, so the part image is the atlas rectangle of the mesh's UV bbox pasted at the mesh's neutral-pose bbox
    (neutral pose = PurismCore at default parameters, scripts/dump_drawables.mjs).  mouth_open is squashed at neutral and is
    read with ParamMouthOpenY = 1.
  * landmarks.json uses the formulas of prepare_parts.py (face box, neck / body pivot).  The joint pivots are solved exactly
    from posed dumps: move one joint parameter to its key, find the pivot e that satisfies q = e + R(p - e) (+ the 0.008
    shoulder lift) for the vertices of the child drawable (error < 1e-4 px).

Usage:
  recover_parts_from_bundle.py <bundle dir> <out parts dir> [--model NAME] [--width 1664 --height 2496]
Result: <out>/clean/<drawable>.png (full canvas, RGBA), <out>/landmarks.json, <out>/recon_info.json.
Check afterwards with scripts/compare_bundles.py (rebuilt vs original bundle).  Needs numpy, pillow, node.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
THR = 12  # alpha threshold of prepare_parts.alpha_bbox


def dump(moc: Path, params: dict | None, out: Path) -> dict:
    env = dict(os.environ, PARAMS=json.dumps(params or {}))
    subprocess.run(["node", str(HERE / "dump_drawables.mjs"), str(moc), str(out)], check=True, env=env,
                   stdout=subprocess.DEVNULL)
    return json.loads(out.read_text())


def recover_parts(neutral: dict, mouth: dict, atlas: Image.Image, W: int, H: int, out: Path) -> dict:
    S = atlas.size[0]
    clean = out / "clean"
    clean.mkdir(parents=True, exist_ok=True)
    alt = {x["id"]: x for x in mouth["drawables"]}
    info = {}
    for x in neutral["drawables"]:
        if x["id"] == "mouth_open":
            x = alt[x["id"]]
        p, u = np.array(x["pos"]), np.array(x["uv"])
        xs, ys, us, vs = p[0::2], p[1::2], u[0::2], u[1::2]
        px0, px1 = xs.min() * W + W / 2, xs.max() * W + W / 2
        py0, py1 = H / 2 - ys.max() * W, H / 2 - ys.min() * W
        ax0, ay0 = us.min() * S, (1 - vs.max()) * S
        w, h = int(round((us.max() - us.min()) * S)), int(round((vs.max() - vs.min()) * S))
        if abs(w - round(px1 - px0)) > 1 or abs(h - round(py1 - py0)) > 1:
            print(f"warn: {x['id']}: atlas rect {w}x{h} vs mesh bbox {round(px1 - px0)}x{round(py1 - py0)}", file=sys.stderr)
        crop = atlas.crop((int(round(ax0)), int(round(ay0)), int(round(ax0)) + w, int(round(ay0)) + h))
        canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        canvas.paste(crop, (int(round(px0)), int(round(py0))))
        canvas.save(clean / f"{x['id']}.png")
        info[x["id"]] = {"box": [int(round(px0)), int(round(py0)), int(round(px0)) + w, int(round(py0)) + h], "ro": x["ro"]}
    (out / "recon_info.json").write_text(json.dumps(info, indent=1))
    return info


def fit_pivot(neutral: dict, posed: dict, part: str, angle_deg: float, lift_px: float, W: int, H: int):
    n = {x["id"]: np.array(x["pos"]).reshape(-1, 2) for x in neutral["drawables"]}
    q = {x["id"]: np.array(x["pos"]).reshape(-1, 2) for x in posed["drawables"]}

    def px(a):
        return np.c_[a[:, 0] * W + W / 2, H / 2 - a[:, 1] * W]

    p, qq = px(n[part]), px(q[part])
    best = None
    for a in (angle_deg, -angle_deg):  # sign convention differs per side; the right one has the smaller residual
        t = np.radians(a)
        R = np.array([[np.cos(t), -np.sin(t)], [np.sin(t), np.cos(t)]])
        A = np.tile(np.eye(2) - R, (len(p), 1))
        b = (qq - p @ R.T - np.array([0.0, -lift_px])).reshape(-1)
        e = np.linalg.lstsq(A, b, rcond=None)[0]
        res = float(np.abs(A @ e - b).max())
        if best is None or res < best[1]:
            best = (e, res)
    return [int(round(best[0][0])), int(round(best[0][1]))], best[1]


def alpha_bbox(a: np.ndarray) -> list[int]:
    ys, xs = np.where(a[:, :, 3] >= THR)
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("bundle")
    ap.add_argument("out")
    ap.add_argument("--model", default=None, help="model name (default: the only *.moc3 in the bundle)")
    ap.add_argument("--width", type=int, default=1664)
    ap.add_argument("--height", type=int, default=2496)
    a = ap.parse_args()
    bundle, out = Path(a.bundle), Path(a.out)
    moc = next(bundle.glob("*.moc3")) if not a.model else bundle / f"{a.model}.moc3"
    atlas_path = next(bundle.glob("*.4096/texture_00.png"), None) or next(bundle.glob("*.2048/texture_00.png"))
    W, H = a.width, a.height
    atlas = Image.open(atlas_path).convert("RGBA")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        neutral = dump(moc, {}, td / "n.json")
        mouth = dump(moc, {"ParamMouthOpenY": 1}, td / "m.json")
        recover_parts(neutral, mouth, atlas, W, H, out)
        lm: dict = {"canvas": [W, H]}
        face = alpha_bbox(np.array(Image.open(out / "clean" / "head_face.png")))
        fcx, fcy = int(round((face[0] + face[2]) / 2)), int(round((face[1] + face[3]) / 2))
        body = alpha_bbox(np.array(Image.open(out / "clean" / "body_torso.png")))
        lm.update({"face_cx": fcx, "face_cy": fcy, "neck_pivot": [fcx, int(round(face[3] - 10))],
                   "body_pivot": [fcx, int(round(body[1] + 0.45 * (body[3] - body[1])))]})
        for side, sgn in (("R", 1), ("L", -1)):
            for joint, key, part, ang, lift in (("shoulder", f"ParamArm{side}Shoulder", f"arm_{side}_upper", 95, 0.008 * W),
                                                ("elbow", f"ParamArm{side}Elbow", f"arm_{side}_lower", 110, 0.0),
                                                ("wrist", f"ParamHand{side}Wrist", f"hand_{side}_open", 30, 0.0)):
                posed = dump(moc, {key: 1}, td / "p.json")
                piv, res = fit_pivot(neutral, posed, part, ang, lift, W, H)
                lm[f"{joint}_{side}_pivot"] = piv
                print(f"{joint}_{side}_pivot = {piv}  (fit residual {res:.1e} px)")
        bb = {}
        for p in sorted((out / "clean").glob("*.png")):
            bb[p.stem] = alpha_bbox(np.array(Image.open(p)))
        lm.update({"bboxes": bb, "neck_top_y": body[1], "chin_y": face[3]})
        (out / "landmarks.json").write_text(json.dumps(lm, indent=2) + "\n")
    print(f"{len(bb)} parts -> {out / 'clean'}; landmarks -> {out / 'landmarks.json'}")


if __name__ == "__main__":
    main()
