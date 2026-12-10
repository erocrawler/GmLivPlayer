#!/usr/bin/env python3
"""Write dist/<Name>/<Name>.config.json (motion + expression alias table consumed by the render service) from the
compiled bundle and configs/<char>.json aliases. Reproduces the shape of the existing Arona.config.json."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402

D = charcfg.DIST
aliases = json.loads(charcfg.ALIASES.read_text("utf-8"))["expressions"]
motions = {}
for f in sorted((D / "motions").glob("*.motion3.json")):
    name = f.name[: -len(".motion3.json")]
    meta = json.loads(f.read_text("utf-8"))["Meta"]
    motions[name] = {"file": f"motions/{f.name}", "loop": bool(meta["Loop"])}
exprs = {alias: {"file": f"expressions/{eid}.exp3.json"} for fn, alias in aliases.items() for eid in [fn[: -len(".exp3.json")]]}
cfg = {"model": charcfg.NAME, "motions": motions, "expressions": dict(sorted(exprs.items())), "outfits": []}
(D / f"{charcfg.NAME}.config.json").write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", "utf-8")
print("wrote", D / f"{charcfg.NAME}.config.json", len(motions), "motions", len(exprs), "expressions")
