"""Per-character pipeline configuration (Arona / Plana / ...).

Environment
  LIVE2D_CHAR  character key = configs/<key>.json (default: arona)
  LIVE2D_ROOT  where configs/, scripts/, motion_lib/ live (default: parent of scripts/, derived from this file)
  LIVE2D_WORK  where the *data* lives: parts_dir / dist_dir / verify_dir of the config are resolved against it
               (default: LIVE2D_ROOT). Point it outside the repository for real characters: the parts and the built
               model are third-party artwork and must never be committed.
"""
import json
import os
from pathlib import Path

ROOT = Path(os.environ.get("LIVE2D_ROOT", Path(__file__).resolve().parent.parent)).resolve()
WORK = Path(os.environ.get("LIVE2D_WORK", ROOT)).resolve()
CHAR = os.environ.get("LIVE2D_CHAR", "arona").lower()
_cfg_path = ROOT / "configs" / f"{CHAR}.json"
if not _cfg_path.is_file():
    raise SystemExit(f"charcfg: no config for LIVE2D_CHAR={CHAR!r}: {_cfg_path} not found "
                     f"(available: {', '.join(sorted(p.stem for p in (ROOT / 'configs').glob('*.json')))})")
CFG = json.loads(_cfg_path.read_text("utf-8"))

NAME = CFG["name"]
PARTS = WORK / CFG["parts_dir"]
CLEAN = PARTS / "clean"
LANDMARKS = PARTS / "landmarks.json"
DIST = WORK / CFG["dist_dir"]
VERIFY = WORK / CFG["verify_dir"]
ALIASES = ROOT / CFG["aliases"]
PART_SPECS = [(n, float(do), tuple(g)) for n, do, g in CFG["part_specs"]]
HAS_HEADBAND = bool(CFG.get("accessories", {}).get("headband_ribbon", False))

TUNING = CFG.get("tuning", {})
EXTRA_PARTS = CFG.get("extra_parts", {})
# Outfits (binary drawable swaps): alias -> {"param": ParamId, "name": display, "hide": [parts], "show": [parts]}.
# Each outfit becomes an extra model parameter (0 = default look) and an Overwrite expression <alias>.exp3.json.
OUTFITS = CFG.get("outfits", {})
