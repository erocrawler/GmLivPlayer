#!/usr/bin/env python3
"""Offline tests for the dual-outfit archive: prepare_dual_outfit_parts.py, pinned assets, repro driver, round-trip checker.

No character art is committed.  The new-art sleeve sheets live outside the repository ($LIVE2D_ARTIFACTS/sleeve/<char>/);
only their sha256 is pinned (assets/<char>/SLEEVE.sha256) and, when the artifact is present, checked (sha256, RGBA, size).  Run:  python -m unittest tests/test_dual_outfit.py   (numpy + pillow)
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

PIPE = Path(__file__).resolve().parent.parent
SCRIPTS = PIPE / "scripts"

# sha256 of the sleeve art (kept outside git) (what the online Plana package of 2026-12-13 was built from)
PLANA_SLEEVE_SHA = "ccf4b70faf42e408453b588755afdc1f85d82e2fed37c70a6dce5091632ef21a"
ARONA_SLEEVE_SHA = "26f850087ef2fe0493dbbf0441d536289fe48e6012e77de583858025bb7c0bc2"


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


class PrepareDualOutfitParts(unittest.TestCase):
    def test_cuff_parts_are_clones_of_the_forearm_and_get_a_bbox(self):
        with tempfile.TemporaryDirectory() as td:
            root, work = Path(td) / "root", Path(td) / "work"
            (root / "configs").mkdir(parents=True)
            (root / "configs" / "dual.json").write_text(json.dumps({
                "name": "Dual", "parts_dir": "parts", "dist_dir": "dist", "verify_dir": "verify", "aliases": "a.json",
                "part_specs": [],
                "extra_parts": {"arm_R_lower_worn": {"bind": "sleeve_cuff_R", "texture": "arm_R_upper_worn"},
                                "arm_L_lower_worn": {"bind": "sleeve_cuff_L", "texture": "arm_R_upper_worn"},
                                "torso_worn": {"bind": "body"}},
            }))
            clean = work / "parts" / "clean"
            clean.mkdir(parents=True)
            for side, box in (("R", (10, 20, 30, 50)), ("L", (60, 20, 80, 50))):
                a = np.zeros((100, 100, 4), np.uint8)
                a[box[1]:box[3], box[0]:box[2]] = (20, 20, 20, 255)
                a[5, 5] = (255, 0, 0, 5)  # below the alpha threshold: must not widen the bbox
                Image.fromarray(a).save(clean / f"arm_{side}_lower.png")
            (work / "parts" / "landmarks.json").write_text(json.dumps({"canvas": [100, 100], "bboxes": {"x": [0, 0, 1, 1]}}))
            env = dict(os.environ, LIVE2D_ROOT=str(root), LIVE2D_WORK=str(work), LIVE2D_CHAR="dual")
            for _ in range(2):  # idempotent
                r = subprocess.run([sys.executable, "-B", str(SCRIPTS / "prepare_dual_outfit_parts.py")], env=env, capture_output=True, text=True)
                self.assertEqual(r.returncode, 0, r.stderr)
            for side in "RL":
                self.assertEqual((clean / f"arm_{side}_lower_worn.png").read_bytes(), (clean / f"arm_{side}_lower.png").read_bytes())
            lm = json.loads((work / "parts" / "landmarks.json").read_text())
            self.assertEqual(lm["bboxes"]["arm_R_lower_worn"], [10, 20, 30, 50])
            self.assertEqual(lm["bboxes"]["arm_L_lower_worn"], [60, 20, 80, 50])
            self.assertEqual(lm["bboxes"]["x"], [0, 0, 1, 1])  # existing entries untouched
            self.assertFalse((clean / "torso_worn.png").exists())

    def test_missing_forearm_is_a_clear_error(self):
        with tempfile.TemporaryDirectory() as td:
            root, work = Path(td) / "root", Path(td) / "work"
            (root / "configs").mkdir(parents=True)
            (root / "configs" / "dual.json").write_text(json.dumps({
                "name": "Dual", "parts_dir": "parts", "dist_dir": "dist", "verify_dir": "verify", "aliases": "a.json",
                "part_specs": [], "extra_parts": {"arm_R_lower_worn": {"bind": "sleeve_cuff_R"}}}))
            (work / "parts" / "clean").mkdir(parents=True)
            (work / "parts" / "landmarks.json").write_text("{}")
            env = dict(os.environ, LIVE2D_ROOT=str(root), LIVE2D_WORK=str(work), LIVE2D_CHAR="dual")
            r = subprocess.run([sys.executable, "-B", str(SCRIPTS / "prepare_dual_outfit_parts.py")], env=env, capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("missing", r.stderr + r.stdout)


class PinnedAssets(unittest.TestCase):
    def test_sleeve_art_is_not_in_git_but_its_identity_is_pinned(self):
        for char, want in (("plana", PLANA_SLEEVE_SHA), ("arona", ARONA_SLEEVE_SHA)):
            self.assertFalse((PIPE / "assets" / char / "sleeve.png").is_file() and self._tracked(PIPE / "assets" / char / "sleeve.png"),
                             "sleeve.png must not be committed (artwork; method only)")
            self.assertEqual((PIPE / "assets" / char / "SLEEVE.sha256").read_text().strip(), f"{want}  sleeve.png")
        r = subprocess.run(["git", "check-ignore", "-q", "--no-index", str(PIPE / "assets/plana/sleeve.png")], cwd=PIPE)
        if shutil.which("git") and r.returncode in (0, 1):
            self.assertEqual(r.returncode, 0, "*.png must stay git-ignored (no !assets/*/sleeve.png exception)")

    @staticmethod
    def _tracked(p: Path) -> bool:
        r = subprocess.run(["git", "ls-files", "--error-unmatch", str(p)], cwd=PIPE, capture_output=True)
        return r.returncode == 0

    def test_sleeve_artifact_identity_when_present(self):
        base = Path(os.environ.get("LIVE2D_ARTIFACTS", Path.home() / "arona-repos" / "artifacts")) / "sleeve"
        for char, want, size in (("plana", PLANA_SLEEVE_SHA, (724, 2172)), ("arona", ARONA_SLEEVE_SHA, (724, 2172))):
            p = base / char / "sleeve.png"
            if not p.is_file():
                self.skipTest(f"artifact not present: {p}")
            self.assertEqual(sha(p), want, f"{p} changed: the online package can no longer be rebuilt from it")
            with Image.open(p) as im:
                self.assertEqual((im.mode, im.size), ("RGBA", size))

    def test_plana_pinned_landmarks_and_sums(self):
        lm = json.loads((PIPE / "assets/plana/landmarks.json").read_text())
        self.assertEqual(lm["shoulder_L_pivot"], [983, 720])  # recovery rounds this to 719; the shipped build used 720
        for n in ("arm_R_lower_worn", "arm_L_lower_worn"):
            self.assertIn(n, lm["bboxes"])
        sums = (PIPE / "assets/plana/SHA256SUMS.online-20261213").read_text().split("\n")
        files = {l.split("  ", 1)[1] for l in sums if l.strip()}
        self.assertEqual(len(files), 36)
        for need in ("Plana.moc3", "Plana.4096/texture_00.png", "Plana.model3.json", "Plana.config.json", "expressions/coatDraped.exp3.json"):
            self.assertIn(need, files)
        self.assertEqual(len([f for f in files if f.startswith("motions/")]), 9)
        self.assertEqual(len([f for f in files if f.startswith("expressions/")]), 21)

    def test_plana_config_declares_both_outfits(self):
        cfg = json.loads((PIPE / "configs/plana.json").read_text())
        od = cfg["outfits"]["coatDraped"]
        for n in ("arm_R_lower_worn", "arm_L_lower_worn", "arm_R_upper_worn", "arm_L_upper_worn"):
            self.assertIn(n, od["hide"])
        for n in ("arm_R_lower", "arm_L_lower", "arm_R_upper", "arm_L_upper"):
            self.assertIn(n, od["show"])
        v = cfg["full_sleeve"]["variants"]["arm_R_upper_worn"]
        self.assertEqual((v["source"], v["file"], v["h"], v["split_y"]), ("file", "sleeve.png", 230, 160))


class Scripts(unittest.TestCase):
    def test_repro_script_is_valid_bash_and_refuses_a_dirty_work_dir(self):
        s = SCRIPTS / "repro_dual_outfit.sh"
        self.assertEqual(subprocess.run(["bash", "-n", str(s)]).returncode, 0)
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "bundle").mkdir()
            (Path(td) / "w").mkdir()
            (Path(td) / "w" / "x").write_text("")
            r = subprocess.run(["bash", str(s), "plana", str(Path(td) / "bundle"), str(Path(td) / "w")], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
            self.assertIn("must be empty", r.stderr)

    def test_repro_script_refuses_a_missing_or_wrong_sleeve(self):
        s = SCRIPTS / "repro_dual_outfit.sh"
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "bundle").mkdir()
            bad = Path(td) / "x.png"
            bad.write_bytes(b"not the sleeve")
            for extra, msg in (([], "sleeve sheet missing"), (["--sleeve", str(bad)], "sha256 mismatch")):
                env = dict(os.environ, LIVE2D_ARTIFACTS=str(Path(td) / "none"))
                r = subprocess.run(["bash", str(s), "plana", str(Path(td) / "bundle"), str(Path(td) / f"w{len(extra)}"), *extra],
                                   capture_output=True, text=True, env=env)
                self.assertEqual(r.returncode, 3, r.stderr)
                self.assertIn(msg, r.stderr)

    def test_extract_script_refuses_to_write_inside_the_repo(self):
        if subprocess.run(["git", "rev-parse", "--is-inside-work-tree"], cwd=PIPE, capture_output=True).returncode != 0:
            self.skipTest("not inside a git work tree (archive export)")
        r = subprocess.run([sys.executable, "-B", str(SCRIPTS / "extract_sleeve_from_bundle.py"), "plana", str(PIPE), str(PIPE / "tmp_out")],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("refuse", r.stderr)
        self.assertFalse((PIPE / "tmp_out").exists())

    @unittest.skipUnless(shutil.which("node"), "node needed")
    def test_roundtrip_checker_usage_error(self):
        r = subprocess.run(["node", str(SCRIPTS / "outfit_roundtrip.mjs")], capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("usage", r.stderr)

    def test_no_absolute_home_paths_in_new_files(self):
        for f in ("prepare_dual_outfit_parts.py", "repro_dual_outfit.sh", "outfit_roundtrip.mjs", "elbow_edge_probe.py",
                  "sleeve_pixel_diff.py", "smoke_outfit_switch.py", "extract_sleeve_from_bundle.py"):
            self.assertNotIn("/home/", (SCRIPTS / f).read_text(), f)


if __name__ == "__main__":
    unittest.main()
