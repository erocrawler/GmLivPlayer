#!/usr/bin/env python3
"""Unit tests for normalized Live2D rig guardrails (extra_parts & outfits validation)."""
import json
import sys
import unittest
from copy import deepcopy
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
PIPE_ROOT = TESTS_DIR.parent
SCRIPTS_DIR = PIPE_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_live2d  # noqa: E402


def _load_aliases(cfg):
    aliases_path = PIPE_ROOT / cfg["aliases"]
    return list(json.loads(aliases_path.read_text("utf-8"))["expressions"].values())


def _tuple_specs(cfg):
    return [(n, float(do), tuple(g)) for n, do, g in cfg["part_specs"]]


class RigGuardrailsTest(unittest.TestCase):
    def test_repo_configs_pass_validation(self):
        for cname in ("arona", "plana", "synthetic"):
            cfg = json.loads((PIPE_ROOT / "configs" / f"{cname}.json").read_text("utf-8"))
            build_live2d.validate_rig_extensions(
                _tuple_specs(cfg),
                cfg.get("extra_parts", {}),
                cfg.get("outfits", {}),
                _load_aliases(cfg),
            )

    def test_rejects_outfit_param_collision_and_bad_prefix(self):
        cfg = json.loads((PIPE_ROOT / "configs" / "plana.json").read_text("utf-8"))
        specs = _tuple_specs(cfg)
        extras = cfg["extra_parts"]
        aliases = _load_aliases(cfg)

        for bad_param in ("ParamEyeHide", "ParamCustomCoat", "CoatParam"):
            outfits = deepcopy(cfg["outfits"])
            outfits["coatDraped"]["param"] = bad_param
            with self.assertRaises(ValueError, msg=f"expected rejection for {bad_param}"):
                build_live2d.validate_rig_extensions(specs, extras, outfits, aliases)

    def test_rejects_outfit_alias_collision_and_overlap_parts(self):
        cfg = json.loads((PIPE_ROOT / "configs" / "plana.json").read_text("utf-8"))
        specs = _tuple_specs(cfg)
        extras = cfg["extra_parts"]
        aliases = _load_aliases(cfg)

        bad_alias = {"happy": deepcopy(cfg["outfits"]["coatDraped"])}
        with self.assertRaises(ValueError):
            build_live2d.validate_rig_extensions(specs, extras, bad_alias, aliases)

        overlap = deepcopy(cfg["outfits"])
        overlap["coatDraped"]["show"].append("torso_worn")
        with self.assertRaises(ValueError):
            build_live2d.validate_rig_extensions(specs, extras, overlap, aliases)

        two_outfits = deepcopy(cfg["outfits"])
        two_outfits["coatAlt"] = deepcopy(cfg["outfits"]["coatDraped"])
        two_outfits["coatAlt"]["param"] = "ParamOutfitAlt"
        with self.assertRaises(ValueError):
            build_live2d.validate_rig_extensions(specs, extras, two_outfits, aliases)

    def test_rejects_undeclared_extra_part_and_bad_bind(self):
        cfg = json.loads((PIPE_ROOT / "configs" / "plana.json").read_text("utf-8"))
        specs = _tuple_specs(cfg)
        aliases = _load_aliases(cfg)

        missing_extra = deepcopy(cfg["extra_parts"])
        missing_extra.pop("torso_worn")
        with self.assertRaises(ValueError):
            build_live2d.validate_rig_extensions(specs, missing_extra, cfg["outfits"], aliases)

        bad_bind = deepcopy(cfg["extra_parts"])
        bad_bind["torso_worn"]["bind"] = "unknown_deformer"
        with self.assertRaises(ValueError):
            build_live2d.validate_rig_extensions(specs, bad_bind, cfg["outfits"], aliases)

    def test_single_sided_outfit_toggles_and_hand_binds(self):
        cfg = json.loads((PIPE_ROOT / "configs" / "plana.json").read_text("utf-8"))
        specs = _tuple_specs(cfg) + [("glasses", 548.5, (6, 6)), ("held_item", 512.9, (6, 6))]
        aliases = _load_aliases(cfg)
        extras = deepcopy(cfg["extra_parts"])
        extras["glasses"] = {"bind": "head"}
        extras["held_item"] = {"bind": "hand_R"}                 # held props ride the wrist deformer
        outfits = deepcopy(cfg["outfits"])
        outfits["wearGlasses"] = {"param": "ParamOutfitGlasses", "name": "Glasses", "show": ["glasses"], "hide": []}
        outfits["dropProp"] = {"param": "ParamOutfitProp", "name": "No prop", "show": [], "hide": ["held_item"]}
        build_live2d.validate_rig_extensions(specs, extras, outfits, aliases)       # additive and removable toggles are fine

        outfits["empty"] = {"param": "ParamOutfitEmpty", "name": "Empty", "show": [], "hide": []}
        with self.assertRaises(ValueError):                      # an outfit that changes nothing is a config mistake
            build_live2d.validate_rig_extensions(specs, extras, outfits, aliases)


if __name__ == "__main__":
    unittest.main(verbosity=2)
