#!/usr/bin/env python3
"""Cut the sleeve texture(s) out of a FINISHED model package (moc3 + packed atlas), so a new redraw / a new model has
something real to start from when the original `sleeve.png` is not at hand.

What you get (all written under <out>, which must be OUTSIDE the repository: they are third-party artwork):
  <name>.atlas.png   the raw atlas rectangle of the drawable's UV bbox (exactly the texels the player samples; for the
                     sleeve sheet drawables this is the sheet region the mesh uses, see HONEST LIMIT)
  <name>.canvas.png  the same pixels pasted at the drawable's neutral-pose position on the model canvas and cropped to
                     the landmark bbox -- a reference for "where does the sleeve sit relative to shoulder / cuff"
  clean/             every recovered part (full canvas), as scripts/recover_parts_from_bundle.py writes it
  extract.json       per sleeve drawable: uv rect (atlas px), canvas bbox, crop box used, sha256 of every file written

Which drawables: the `full_sleeve.variants` of configs/<char>.json that have source "file" (Plana: arm_R_upper_worn), the
`extra_parts` bound to sleeve_cuff_R (Plana: arm_R_lower_worn), plus the core `arm_R_upper` / `arm_R_lower`; override with --parts a,b,c.  The crop box is assets/<char>/landmarks.json
bboxes[<name>] when that file exists, otherwise the alpha bbox of the recovered part.

HONEST LIMIT (measured 2026-12-13 on the online Plana package vs the original sheet): the atlas rectangle of
`arm_R_upper_worn` is the sheet's upper part almost 1:1 -- same top-left origin, 723x1639 px of the 724x2172 sheet, alpha
identical, RGB identical on 99.0 % of the pixels, mean |dRGB| 0.55/255 over the visible pixels (p99 23: the packer
re-quantises semi-transparent edge texels).  The cuff piece (`arm_R_lower_worn`, a separate drawable with its own atlas
rectangle) holds the rest.  So this is a faithful *reference / seed* for a redraw and proof that a shipped package really
contains a given sleeve, but it is NOT `sleeve.png` byte for byte and the sheet is not re-assembled here.  To rebuild a
package bit-exactly keep `sleeve.png` itself (artifacts dir + assets/<char>/SLEEVE.sha256, see docs/SLEEVE-REDRAW.md).

Usage: extract_sleeve_from_bundle.py <char key> <bundle dir> <out dir> [--parts a,b] [--model NAME]
Needs numpy, pillow, node (PurismCore via dump_drawables.mjs).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import recover_parts_from_bundle as rec  # noqa: E402


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def inside_git_repo(p: Path) -> bool:
    r = subprocess.run(["git", "-C", str(p if p.exists() else p.parent), "rev-parse", "--is-inside-work-tree"],
                       capture_output=True, text=True)
    return r.returncode == 0 and r.stdout.strip() == "true"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("char")
    ap.add_argument("bundle")
    ap.add_argument("out")
    ap.add_argument("--parts", default=None, help="comma separated drawable ids (default: see module doc)")
    ap.add_argument("--model", default=None)
    ap.add_argument("--width", type=int, default=1664)
    ap.add_argument("--height", type=int, default=2496)
    a = ap.parse_args()
    cfg_path = ROOT / "configs" / f"{a.char.lower()}.json"
    if not cfg_path.is_file():
        print(f"extract_sleeve: no config {cfg_path}", file=sys.stderr)
        return 2
    cfg = json.loads(cfg_path.read_text("utf-8"))
    bundle, out = Path(a.bundle).resolve(), Path(a.out).resolve()
    if inside_git_repo(out):
        print(f"extract_sleeve: refuse to write into a git work tree ({out}); artwork must stay out of the repository",
              file=sys.stderr)
        return 2
    if a.parts:
        names = [s for s in a.parts.split(",") if s]
    else:
        fs = cfg.get("full_sleeve", {})
        names = [n for n, v in fs.get("variants", {}).items() if v.get("source") == "file"]
        names += [n for n, v in cfg.get("extra_parts", {}).items() if str(v.get("bind", "")) == "sleeve_cuff_R"]
        names += ["arm_R_upper", "arm_R_lower"]
    moc = next(bundle.glob("*.moc3")) if not a.model else bundle / f"{a.model}.moc3"
    atlas_path = next(bundle.glob("*.4096/texture_00.png"), None) or next(bundle.glob("*.2048/texture_00.png"))
    atlas = Image.open(atlas_path).convert("RGBA")
    S, W, H = atlas.size[0], a.width, a.height
    lm_path = ROOT / "assets" / a.char.lower() / "landmarks.json"
    pinned = json.loads(lm_path.read_text("utf-8")).get("bboxes", {}) if lm_path.is_file() else {}
    out.mkdir(parents=True, exist_ok=True)
    report: dict = {"bundle_moc3_sha256": sha(moc), "atlas_sha256": sha(atlas_path), "parts": {}}
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        neutral = rec.dump(moc, {}, td / "n.json")
        mouth = rec.dump(moc, {"ParamMouthOpenY": 1}, td / "m.json")
        rec.recover_parts(neutral, mouth, atlas, W, H, out)
        by_id = {x["id"]: x for x in neutral["drawables"]}
        for n in names:
            if n not in by_id:
                print(f"extract_sleeve: drawable {n!r} not in this package, skipped", file=sys.stderr)
                continue
            u = np.array(by_id[n]["uv"])
            us, vs = u[0::2], u[1::2]
            x0, x1 = int(round(us.min() * S)), int(round(us.max() * S))
            y0, y1 = int(round((1 - vs.max()) * S)), int(round((1 - vs.min()) * S))
            Image.fromarray(np.array(atlas)[y0:y1, x0:x1]).save(out / f"{n}.atlas.png")
            full = Image.open(out / "clean" / f"{n}.png").convert("RGBA")
            arr = np.array(full)
            ys, xs = np.where(arr[:, :, 3] >= rec.THR)
            alpha_bb = [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]
            box = pinned.get(n) or alpha_bb
            full.crop(tuple(box)).save(out / f"{n}.canvas.png")
            report["parts"][n] = {"atlas_uv_rect": [x0, y0, x1, y1], "alpha_bbox": alpha_bb, "crop_box": box,
                                  "files": {f"{n}.atlas.png": sha(out / f"{n}.atlas.png"),
                                            f"{n}.canvas.png": sha(out / f"{n}.canvas.png")}}
            print(f"{n}: atlas {x0},{y0},{x1},{y1}  crop {box}")
    (out / "extract.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"-> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
