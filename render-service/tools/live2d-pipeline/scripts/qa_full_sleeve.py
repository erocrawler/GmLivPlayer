#!/usr/bin/env python3
"""Geometry QA for full-sleeve meshes (reads <verify_dir>/full_sleeve/*.npz written by build_live2d.py).

Checks, per sleeve piece and per side:
  1. 111-step sweep, 0..110 degrees one degree at a time (plus the -25 degree key): triangles with area <= 0 (flips),
     and the edge-length ratio (current edge / rest edge) min and max over all triangles and all steps;
  2. seam: the upper piece and the cuff piece of one sleeve share vertices (the cut row, or the whole overlap band of
     the layered source); max position error over all keys (must be 0);
  3. mirror: right and left pieces use the same UVs and the same vertex order; the left mesh is the geometric mirror of the
     right one (residual after removing the constant offset between the two pivot sets), and the triangle winding in
     position space is opposite to the one in UV space exactly as often as it should be (right: s, left: -s, no mixing).

Exit status 1 when a threshold is violated.
Usage: LIVE2D_CHAR=<key> python3 scripts/qa_full_sleeve.py [--dir DIR] [--min-ratio 0.15] [--max-ratio 2.5]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

W_PX = None


def area(p: np.ndarray, ix: np.ndarray) -> np.ndarray:
    a, b, c = p[ix].transpose(1, 0, 2)
    e, g = b - a, c - a
    return e[:, 1] * g[:, 0] - g[:, 1] * e[:, 0]


def edges(p: np.ndarray, ix: np.ndarray):
    a, b, c = p[ix].transpose(1, 0, 2)
    return np.linalg.norm(b - a, axis=1), np.linalg.norm(c - a, axis=1)


def interp(pos: np.ndarray, keys: np.ndarray, k: float) -> np.ndarray:
    j = min(len(keys) - 1, int(np.searchsorted(keys, k, side="right")))
    t = (k - keys[j - 1]) / (keys[j] - keys[j - 1])
    return pos[j - 1] * (1 - t) + pos[j] * t


def sweep(f) -> dict:
    pos, keys, ix = f["pos"], f["keys"], f["idx"]
    solid = f["solid"] if "solid" in f.files else np.ones(len(ix), bool)  # ratios only where the texture has pixels
    base = edges(pos[int(np.argmin(np.abs(keys)))], ix)
    out = {"flips": 0, "lo": 9.0, "hi": 0.0, "flip_at": []}
    rows = {}
    for deg in list(range(111)) + [-25]:
        k = deg / 110 if deg >= 0 else deg / 25
        m = interp(pos, keys, k)
        fl = int((area(m, ix) <= 0).sum())
        a, b = edges(m, ix)
        ratio = np.r_[(a / base[0])[solid], (b / base[1])[solid]]
        out["flips"] = max(out["flips"], fl)
        if fl:
            out["flip_at"].append(deg)
        out["lo"] = min(out["lo"], float(ratio.min()))
        out["hi"] = max(out["hi"], float(ratio.max()))
        if deg in (0, 45, 90, 110):
            rows[deg] = (fl, float(ratio.min()), float(ratio.max()))
    out["rows"] = rows
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=None)
    ap.add_argument("--min-ratio", type=float, default=0.15)
    ap.add_argument("--max-ratio", type=float, default=2.5)
    a = ap.parse_args()
    if a.dir:
        d = Path(a.dir)
    else:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import charcfg
        if not charcfg.CFG.get("full_sleeve", {}).get("enabled", True):
            print("qa_full_sleeve: full_sleeve disabled for this character, nothing to check")
            return 0
        d = charcfg.VERIFY / "full_sleeve"
    files = {p.stem: np.load(p, allow_pickle=False) for p in sorted(d.glob("*.npz"))}
    if not files:
        print(f"qa_full_sleeve: no npz in {d}")
        return 1
    bad = 0
    print(f"{'piece':22s} {'flips':>5s} {'min':>6s} {'max':>6s}   per-degree (flips, min, max) @0/45/90/110")
    for name, f in files.items():
        r = sweep(f)
        flag = r["flips"] > 0 or r["lo"] < a.min_ratio or r["hi"] > a.max_ratio
        bad += flag
        det = "  ".join(f"{k}:({v[0]},{v[1]:.2f},{v[2]:.2f})" for k, v in r["rows"].items())
        print(f"{name:22s} {r['flips']:5d} {r['lo']:6.3f} {r['hi']:6.3f}   {det}{'  <-- FAIL' if flag else ''}"
              + (f" flip_at={r['flip_at'][:6]}" if r["flip_at"] else ""))
    # seams: vertices shared by the upper piece and the cuff piece of one side must coincide for every key
    for name, f in files.items():
        if str(f["zone"]) != "cuff":
            continue
        side = str(f["side"])
        cc = {tuple(c): i for i, c in enumerate(f["coords"].tolist())}
        for uname, u in files.items():
            if str(u["zone"]) != "upper" or str(u["side"]) != side or str(u.get("variant", "")) != str(f.get("variant", "")):
                continue
            uc = {tuple(c): i for i, c in enumerate(u["coords"].tolist())}
            shared = sorted(set(cc) & set(uc))
            if not shared:
                print(f"seam {uname:20s}-{name}: no shared vertices")
                bad += 1
                continue
            err = max(float(np.abs(u["pos"][:, uc[c]] - f["pos"][:, cc[c]]).max()) for c in shared)
            rows = sorted({c[1] for c in shared})
            flag = err > 1e-9
            bad += flag
            print(f"seam {uname:20s}-{name}: shared {len(shared)} pts on rows y={rows[0]:g}..{rows[-1]:g}, max err {err:.3g}"
                  f"{'  <-- FAIL' if flag else ''}")
    # mirror: <name>R vs <name>L
    for name, f in files.items():
        if "_R_" not in name:
            continue
        other = files.get(name.replace("_R_", "_L_"))
        if other is None:
            continue
        same_uv = f["uv"].shape == other["uv"].shape and np.allclose(f["uv"], other["uv"], atol=0)
        same_xy = np.array_equal(f["coords"], other["coords"])
        # winding sign relation between position space and uv space
        def wsign(g):
            ap_ = area(g["pos"][int(np.argmin(np.abs(g["keys"])))], g["idx"])
            au_ = area(g["uv"], g["idx"])
            return np.sign(ap_ * au_)
        sr, sl = wsign(f), wsign(other)
        orient = bool(np.all(sr == sr[0]) and np.all(sl == -sr[0]))
        px, py = f["pos"], other["pos"]
        dx = (px[..., 0] + py[..., 0]); dy = (px[..., 1] - py[..., 1])
        res = float(max(np.abs(dx - np.median(dx)).max(), np.abs(dy - np.median(dy)).max()))
        flag = not (same_uv and same_xy and orient)
        bad += flag
        print(f"mirror {name:20s}: shared UV {same_uv}, same grid {same_xy}, winding R={int(sr[0])} L={int(sl[0])} "
              f"{'ok' if orient else 'MIXED'}, geometric residual {res * 1664:.2f} px (model units x1664, pivots may differ by a px)"
              f"{'  <-- FAIL' if flag else ''}")
    bounds = {}
    for name, f in files.items():
        pts = f["pos"][int(np.argmin(np.abs(f["keys"])))]
        lo, hi = pts.min(axis=0), pts.max(axis=0)
        bounds[name] = dict(minX=float(lo[0]), maxX=float(hi[0]),
                            minY=float(lo[1]), maxY=float(hi[1]))
    (d / "neutral_bounds.json").write_text(json.dumps(bounds), encoding="utf-8")
    print("RESULT:", "FAIL" if bad else "PASS")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
