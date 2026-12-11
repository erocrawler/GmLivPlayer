#!/usr/bin/env python3
"""Write dist/<Name>/<Name>.config.json (motion + expression alias table consumed by the render service) from the
compiled bundle and configs/<char>.json aliases. Reproduces the shape of the existing Arona.config.json."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402

BINARY_EXPR_PARAMS = {
    "ParamEyeHide",
    "ParamEyeCircle",
    "ParamEyeHau",
    "ParamEyeSmileArc",
    "ParamEyeSpiral",
    "ParamMouthWobble",
}

D = charcfg.DIST
aliases = json.loads(charcfg.ALIASES.read_text("utf-8"))["expressions"]
motions = {}
for f in sorted((D / "motions").glob("*.motion3.json")):
    name = f.name[: -len(".motion3.json")]
    meta = json.loads(f.read_text("utf-8"))["Meta"]
    motions[name] = {"file": f"motions/{f.name}", "loop": bool(meta["Loop"])}
# Outfit expressions (configs/<char>.json "outfits"): binary [0, 1], listed in "outfits". build_live2d.py only writes
# the exp3 (and the parameter) when the outfit's parts exist, so the alias is added only if its file is there.
outfits = []
for alias in charcfg.OUTFITS:
    if (D / "expressions" / f"{alias}.exp3.json").is_file():
        aliases = {**aliases, f"{alias}.exp3.json": alias}
        outfits.append(alias)
exprs = {}
for fn, alias in aliases.items():
    eid = fn[: -len(".exp3.json")]
    exp_path = D / "expressions" / f"{eid}.exp3.json"
    params = set()
    if exp_path.is_file():
        params = {p.get("Id") for p in json.loads(exp_path.read_text("utf-8")).get("Parameters", [])}
    levels = [0, 1] if (alias in outfits or (params & BINARY_EXPR_PARAMS)) else [0, 0.5, 1]
    entry = {"file": f"expressions/{eid}.exp3.json", "levels": levels}
    if alias in outfits:
        blocked = [m for m in charcfg.OUTFITS.get(alias, {}).get("blocks_motions", []) if m in motions]
        if blocked:
            entry["blocksMotions"] = blocked
    exprs[alias] = entry
cfg = {"model": charcfg.NAME, "motions": motions, "expressions": dict(sorted(exprs.items())), "outfits": outfits}
(D / f"{charcfg.NAME}.config.json").write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", "utf-8")
print("wrote", D / f"{charcfg.NAME}.config.json", len(motions), "motions", len(exprs), "expressions")
