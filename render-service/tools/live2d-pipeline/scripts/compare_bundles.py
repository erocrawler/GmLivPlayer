#!/usr/bin/env python3
"""Compare two Live2D bundles by what PurismCore renders: per-drawable vertex positions in several parameter poses.

Usage: compare_bundles.py <bundle A> <bundle B> [--tol 3.0]
Prints the worst per-drawable position difference in canvas pixels for each pose; exit 1 above --tol.  Used to check that
a bundle rebuilt from recovered parts (scripts/recover_parts_from_bundle.py) still matches the shipped one, and to see
exactly which drawables a rig change moved.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
POSES = [
    {},
    {"ParamArmRShoulder": 1}, {"ParamArmLShoulder": 1}, {"ParamArmRShoulder": -1},
    {"ParamArmRShoulder": 0.66, "ParamArmRElbow": 1, "ParamHandRWrist": 0.2},
    {"ParamArmLShoulder": 0.5, "ParamArmLElbow": 0.6, "ParamAngleX": 20, "ParamBodyAngleZ": 8, "ParamBreath": 1},
]


def dump(moc: Path, pose: dict, out: Path) -> dict:
    import os
    subprocess.run(["node", str(HERE / "dump_drawables.mjs"), str(moc), str(out)], check=True,
                   env=dict(os.environ, PARAMS=json.dumps(pose)), stdout=subprocess.DEVNULL)
    return {x["id"]: np.array(x["pos"]) for x in json.loads(out.read_text())["drawables"]}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("a")
    ap.add_argument("b")
    ap.add_argument("--tol", type=float, default=3.0)
    ap.add_argument("--width", type=int, default=1664)
    a = ap.parse_args()
    ma, mb = (next(Path(p).glob("*.moc3")) for p in (a.a, a.b))
    worst_all = 0.0
    with tempfile.TemporaryDirectory() as td:
        for pose in POSES:
            A, B = dump(ma, pose, Path(td) / "a.json"), dump(mb, pose, Path(td) / "b.json")
            diffs = {}
            for k in A:
                if k not in B or A[k].shape != B[k].shape:
                    diffs[k] = float("inf")
                else:
                    diffs[k] = float(np.abs(A[k] - B[k]).max() * a.width)
            k, w = max(diffs.items(), key=lambda kv: kv[1])
            worst_all = max(worst_all, w)
            print(f"{json.dumps(pose):95s} worst {w:6.2f} px ({k}); drawables > 1 px: "
                  f"{sorted(n for n, d in diffs.items() if d > 1.0)[:8]}")
    print("RESULT:", "PASS" if worst_all <= a.tol else "FAIL", f"(max {worst_all:.2f} px, tolerance {a.tol})")
    return 0 if worst_all <= a.tol else 1


if __name__ == "__main__":
    sys.exit(main())
