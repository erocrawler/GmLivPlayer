#!/usr/bin/env python3
"""Offline tests for full-sleeve mode (scripts/full_sleeve.py, make_full_sleeve_source.py, qa_full_sleeve.py).

No character art is needed: a synthetic sleeve (a straight band along the shoulder-elbow-wrist line) is rasterised in
memory, meshed with the production code, swept through 0..110 degrees and checked for
  * flips (triangle area <= 0) and edge-length ratios (111 steps),
  * shared seam vertices between the upper piece and the cuff piece (error exactly 0),
  * left = geometric mirror of right, same UVs, opposite winding.
Needs numpy + pillow + opencv (requirements.txt); run:  python -m unittest tests/test_full_sleeve.py
"""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

os.environ["LIVE2D_CHAR"] = "synthetic"  # composite source, default parameters
TESTS_DIR = Path(__file__).resolve().parent
PIPE_ROOT = TESTS_DIR.parent
sys.path.insert(0, str(PIPE_ROOT / "scripts"))

import numpy as np  # noqa: E402

import full_sleeve  # noqa: E402
import make_full_sleeve_source as mfs  # noqa: E402
import qa_full_sleeve as qa  # noqa: E402

W, H, ATLAS = 832, 1248, 2048
MARKS = {  # right arm hangs to the viewer's left, the left arm is its exact mirror about x = W/2
    "shoulder_R_pivot": [300, 300], "elbow_R_pivot": [262, 520], "wrist_R_pivot": [214, 742],
    "shoulder_L_pivot": [W - 300, 300], "elbow_L_pivot": [W - 262, 520], "wrist_L_pivot": [W - 214, 742],
}


def _px_to_model(px, py):
    return (px - W * 0.5) / W, (H * 0.5 - py) / W


def _chain(side):
    sx, sy = _px_to_model(*MARKS[f"shoulder_{side}_pivot"])
    return {"sh_ox": sx, "sh_oy": sy, "def_sh": 0}


def _sleeve_canvas(half_width=44.0, y0=-360, y1=360):
    """RGBA canvas (H, W, 4) with a band along the right arm; colour encodes the local coordinates (for UV checks)."""
    e = complex(*MARKS["elbow_R_pivot"])
    s = complex(*MARKS["shoulder_R_pivot"])
    w = complex(*MARKS["wrist_R_pivot"])
    v = (w - s) / abs(w - s)
    yy, xx = np.mgrid[0:H, 0:W]
    z = (xx + 1j * yy) - e
    ly = (z * v.conjugate()).real
    lx = (z * (-1j * v).conjugate()).real
    inside = (abs(lx) <= half_width) & (ly >= y0) & (ly <= y1)
    img = np.zeros((H, W, 4), np.uint8)
    img[..., 0] = np.clip(128 + lx * 2, 0, 255)
    img[..., 1] = np.clip(128 + ly * 0.3, 0, 255)
    img[..., 2] = 90
    img[..., 3] = np.where(inside, 255, 0)
    return img


def _placement(img):
    ys, xs = np.where(img[..., 3] >= 12)
    x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    return {"atlas_xy": (16, 16), "canvas_box": (x0, y0, x1, y1), "patch": img[y0:y1, x0:x1].copy()}


class _Builder:
    def __init__(self):
        self.meshes = []

    def add_art_mesh(self, name, part, deformer, uvs, idx, param_keys, keyforms, **kw):
        self.meshes.append((name, uvs, idx, param_keys, keyforms))


class FullSleeveGeometry(unittest.TestCase):
    cfg_backup = None

    def setUp(self):
        self.cfg_backup = dict(full_sleeve.CFG)
        full_sleeve.CFG.clear()
        full_sleeve.CFG.update(full_sleeve.DEFAULTS)

    def tearDown(self):
        full_sleeve.CFG.clear()
        full_sleeve.CFG.update(self.cfg_backup)

    def _build(self, out: Path, upper_img=None, cuff_img=None, **cfg):
        full_sleeve.CFG.update(cfg)
        upper = _placement(upper_img if upper_img is not None else _sleeve_canvas())
        cuff = _placement(cuff_img) if cuff_img is not None else upper
        mb = _Builder()
        for side in ("R", "L"):
            ch = _chain(side)
            full_sleeve.rig(mb, 0, ch, upper, ATLAS, W, H, MARKS, "upper", side, save_dir=out)
            full_sleeve.rig(mb, 0, ch, cuff, ATLAS, W, H, MARKS, "cuff", side, save_dir=out)
        return mb

    def _qa(self, d: Path):
        buf = io.StringIO()
        old = sys.argv
        sys.argv = ["qa_full_sleeve.py", "--dir", str(d)]
        try:
            with contextlib.redirect_stdout(buf):
                rc = qa.main()
        finally:
            sys.argv = old
        return rc, buf.getvalue()

    def test_composite_sweep_seam_mirror(self):
        with tempfile.TemporaryDirectory() as td:
            mb = self._build(Path(td), source="composite", split_y=180)
            self.assertEqual([m[0] for m in mb.meshes], ["arm_R_upper", "arm_R_lower", "arm_L_upper", "arm_L_lower"])
            rc, out = self._qa(Path(td))
            self.assertEqual(rc, 0, out)
            self.assertIn("RESULT: PASS", out)
            self.assertIn("max err 0", out)  # seam error is exactly 0
            for n in ("arm_R_upper", "arm_R_lower"):
                f = np.load(Path(td) / f"{n}.npz")
                r = qa.sweep(f)
                self.assertEqual(r["flips"], 0)
                self.assertGreaterEqual(r["lo"], 0.15)
                self.assertLessEqual(r["hi"], 2.5)

    def test_sweep_covers_111_steps_and_detects_a_flip(self):
        with tempfile.TemporaryDirectory() as td:
            self._build(Path(td), source="composite", split_y=180)
            f = dict(np.load(Path(td) / "arm_R_upper.npz"))
            class _F(dict):
                files = property(lambda self: list(self))
            good = qa.sweep(_F(f))
            self.assertEqual(good["flips"], 0)
            # mirror one vertex through its neighbours at the 110 degree key: a guaranteed fold-over
            bad = _F(f)
            pos = bad["pos"].copy()
            tri = bad["idx"][len(bad["idx"]) // 2]
            pos[-1, tri[0]] = pos[-1, tri[1]] * 2 - pos[-1, tri[2]]
            bad["pos"] = pos
            self.assertGreater(qa.sweep(bad)["flips"], 0)

    def test_left_is_the_mirror_of_right(self):
        with tempfile.TemporaryDirectory() as td:
            self._build(Path(td), source="composite", split_y=180)
            for n in ("upper", "lower"):
                r = np.load(Path(td) / f"arm_R_{n}.npz")
                l = np.load(Path(td) / f"arm_L_{n}.npz")
                self.assertTrue(np.array_equal(r["coords"], l["coords"]))
                self.assertTrue(np.array_equal(r["uv"], l["uv"]))          # the left arm re-uses the right sleeve's UVs
                self.assertLess(np.abs(r["pos"][..., 0] + l["pos"][..., 0]).max(), 1e-9)   # x mirrored
                self.assertLess(np.abs(r["pos"][..., 1] - l["pos"][..., 1]).max(), 1e-9)   # y identical
                # triangle winding: position space vs UV space has opposite orientation on the two sides
                def sign(g):
                    ap = qa.area(g["pos"][int(np.argmin(np.abs(g["keys"])))], g["idx"])
                    au = qa.area(g["uv"], g["idx"])
                    return np.sign(ap * au)
                sr, sl = sign(r), sign(l)
                self.assertTrue(np.all(sr == sr[0]) and np.all(sl == -sr[0]))

    def test_layered_source_shares_every_overlap_vertex(self):
        with tempfile.TemporaryDirectory() as td:
            upper = _sleeve_canvas(y0=-360, y1=130)    # upper art ends past the elbow
            cuff = _sleeve_canvas(y0=-60, y1=360)      # forearm art starts above it
            self._build(Path(td), upper_img=upper, cuff_img=cuff, source="layered", h=200, inner_soft_ramp_deg=110)
            rc, out = self._qa(Path(td))
            self.assertEqual(rc, 0, out)
            self.assertIn("seam arm_R_upper", out)
            self.assertIn("max err 0", out)

    def test_ramped_inner_limiter_keeps_the_rest_pose_exact(self):
        with tempfile.TemporaryDirectory() as td:
            self._build(Path(td), source="composite", split_y=220, h=200, inner_soft=[-20.0, 20.0], inner_soft_ramp_deg=110.0)
            f = np.load(Path(td) / "arm_R_upper.npz")
            keys = f["keys"].tolist()
            rest = f["pos"][keys.index(0.0)]
            # rest pose = the rigid layout e + v*y + n*x for every vertex (no squeeze at 0 degrees)
            e = complex(*MARKS["elbow_R_pivot"]); s = complex(*MARKS["shoulder_R_pivot"]); w = complex(*MARKS["wrist_R_pivot"])
            v = (w - s) / abs(w - s); n = -1j * v
            ch = _chain("R")
            for (x, y), p in list(zip(f["coords"].tolist(), rest))[::17]:
                z = e + v * y + n * x
                mx, my = _px_to_model(z.real, z.imag)
                self.assertAlmostEqual(p[0], mx - ch["sh_ox"], places=9)
                self.assertAlmostEqual(p[1], my - ch["sh_oy"], places=9)
            rc, out = self._qa(Path(td))
            self.assertEqual(rc, 0, out)


class SourceRepair(unittest.TestCase):
    def test_notch_between_upper_and_forearm_is_closed_inside_the_band_only(self):
        up = np.zeros((200, 120, 4), np.uint8)
        lo = np.zeros((200, 120, 4), np.uint8)
        up[10:110, 30:90] = (80, 80, 90, 255)
        lo[90:190, 30:90] = (70, 70, 80, 255)
        up[90:110, 80:90] = 0          # a notch on the right silhouette where the two layers meet
        lo[90:110, 80:90] = 0
        comp = mfs.over(lo, up)
        fixed, n = mfs.repair(comp, up, lo)
        self.assertGreater(n, 0)
        notch = (slice(90, 110), slice(80, 90))
        self.assertGreater(int((fixed[notch][..., 3] == 255).sum()), int((comp[notch][..., 3] == 255).sum()))  # notch (partly) filled
        self.assertEqual(int((fixed[notch][..., 3] > 0).sum()) - int((comp[notch][..., 3] > 0).sum()), n)  # and only there
        self.assertTrue((fixed[0:5] == comp[0:5]).all())            # nothing outside the overlap band is touched
        self.assertTrue((fixed[195:] == comp[195:]).all())

    def test_composite_keeps_forearm_on_top(self):
        up = np.zeros((10, 10, 4), np.uint8); lo = up.copy()
        up[..., :] = (10, 20, 30, 255); lo[..., :] = (200, 100, 50, 255)
        self.assertEqual(tuple(mfs.over(lo, up)[5, 5]), (200, 100, 50, 255))


class Configs(unittest.TestCase):
    def _cfg(self, name):
        return json.loads((PIPE_ROOT / "configs" / f"{name}.json").read_text("utf-8"))

    def test_layered_cuff_uses_forearm_art(self):
        old = full_sleeve.CFG["source"]
        try:
            for source, expected in (("layered", "arm_R_lower"),
                                     ("composite", "arm_R_upper"), ("file", "arm_R_upper")):
                full_sleeve.CFG["source"] = source
                self.assertEqual(full_sleeve.cuff_texture_name(), expected)
        finally:
            full_sleeve.CFG["source"] = old

    def test_shipped_character_configs(self):
        arona, plana = self._cfg("arona"), self._cfg("plana")
        fa, fp = arona["full_sleeve"], plana["full_sleeve"]
        self.assertEqual(fa["source"], "file")
        self.assertGreater(fa["draw_order"]["torso"], fa["draw_order"]["cuff"])      # whole arm behind the torso
        self.assertEqual(fp["source"], "layered")
        self.assertLess(fp["draw_order"]["torso"], fp["draw_order"]["cuff"])         # forearm in front: folded-arm poses
        binds = {n: s["bind"] for n, s in plana["extra_parts"].items() if s["bind"].startswith("sleeve_")}
        self.assertEqual(binds, {"arm_R_upper_worn": "sleeve_R", "arm_L_upper_worn": "sleeve_L",
                                 "arm_R_lower_worn": "sleeve_cuff_R", "arm_L_lower_worn": "sleeve_cuff_L"})
        for side in "RL":
            self.assertEqual(plana["extra_parts"][f"arm_{side}_lower_worn"]["texture"], "arm_R_upper_worn")
            self.assertIn(f"arm_{side}_lower_worn", plana["outfits"]["coatDraped"]["hide"])
            self.assertIn(f"arm_{side}_lower", plana["outfits"]["coatDraped"]["show"])
        self.assertEqual(plana["full_sleeve"]["variants"]["arm_R_upper_worn"]["source"], "file")
        for n in ("arm_R_upper_worn", "arm_L_upper_worn"):
            self.assertEqual(plana["extra_parts"][n]["texture"], "arm_R_upper_worn")  # the left twin uses the right art

    def test_join_stubs_the_art_that_is_no_longer_used(self):
        saved = dict(full_sleeve.CFG)
        try:
            full_sleeve.CFG.clear(); full_sleeve.CFG.update(full_sleeve.DEFAULTS)
            with tempfile.TemporaryDirectory() as td:
                d = Path(td); (d / "sleeves").mkdir()
                from PIL import Image
                Image.fromarray(np.full((40, 40, 4), 255, np.uint8)).save(d / "sleeves" / "arm_R_upper.png")
                big = np.zeros((40, 40, 4), np.uint8)
                items = [(n, big, [0, 0, 40, 40]) for n in ("arm_R_upper", "arm_L_upper", "arm_R_lower", "arm_L_lower", "head_face")]
                full_sleeve.join(items, d)
                got = {n: a.shape[:2] for n, a, _ in items}
                self.assertEqual(got["arm_R_upper"], (40, 40))
                self.assertEqual(got["arm_L_upper"], (4, 4))
                self.assertEqual(got["arm_L_lower"], (4, 4))
                self.assertEqual(got["head_face"], (40, 40))
        finally:
            full_sleeve.CFG.clear(); full_sleeve.CFG.update(saved)


if __name__ == "__main__":
    unittest.main()
