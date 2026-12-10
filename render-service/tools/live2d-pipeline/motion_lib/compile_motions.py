#!/usr/bin/env python3
"""Model-agnostic normalized Live2D motion compiler.

Reads normalized [-1, +1] templates from motion_lib/packs/<pack>.py (or a .py path),
maps values onto exact parameter bounds read from the target model's .moc3 (falling back
to rig_contract.conventional_reference), skips parameters missing or driven by .physics3.json,
builds 30 fps cubic Bezier .motion3.json curves, and registers them in <Model>.model3.json.
"""

import argparse
import glob
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import sys

from moc3 import Moc3

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from motion_lib.rig_contract import conventional_reference  # noqa: E402

FPS = 30.0


def _finite(val) -> bool:
    return not isinstance(val, bool) and isinstance(val, (int, float)) and math.isfinite(val)


def snap(t: float) -> float:
    """Snap a keyframe timestamp to the 30 fps grid."""
    return round(round(t * FPS) / FPS, 4)


def periodic_slopes(keys: list[tuple[float, float]]) -> list[float]:
    """Monotone-cubic PCHIP slopes for a closed loop curve (end value == start value)."""
    h = [t1 - t0 for (t0, _), (t1, _) in zip(keys, keys[1:])]
    d = [(v1 - v0) / dt for ((_, v0), (_, v1)), dt in zip(zip(keys, keys[1:]), h)]

    def slope(h_prev: float, d_prev: float, h_next: float, d_next: float) -> float:
        if d_prev * d_next <= 0.0:
            return 0.0
        w1 = 2.0 * h_next + h_prev
        w2 = h_next + 2.0 * h_prev
        return (w1 + w2) / (w1 / d_prev + w2 / d_next)

    m = [0.0] * len(keys)
    for i in range(1, len(keys) - 1):
        m[i] = slope(h[i - 1], d[i - 1], h[i], d[i])
    m[0] = m[-1] = slope(h[-1], d[-1], h[0], d[0])
    return m


def smooth_slopes(keys: list[tuple[float, float]]) -> list[float]:
    """Monotone-cubic PCHIP slopes for an open curve (flat ends, no overshoot)."""
    m = periodic_slopes(keys)
    m[0] = 0.0
    m[-1] = 0.0
    return m


def build_curve(pid: str, keys: list[tuple[float, float]], loop: bool = False, smooth: bool = False) -> dict:
    """Build a Cubism v3 type-1 Bezier Parameter curve."""
    keys = [(snap(t), round(float(v), 4)) for t, v in keys]
    if loop:
        if abs(keys[0][1] - keys[-1][1]) > 1e-4:
            raise ValueError(f"Loop curve {pid} must end on its start value ({keys[0][1]} != {keys[-1][1]})")
        keys[-1] = (keys[-1][0], keys[0][1])
        slopes = periodic_slopes(keys)
    elif smooth and len(keys) > 2:
        slopes = smooth_slopes(keys)
    else:
        slopes = [0.0] * len(keys)

    seg: list[float] = [keys[0][0], keys[0][1]]
    for (t0, v0), (t1, v1), m0, m1 in zip(keys, keys[1:], slopes, slopes[1:]):
        dt = (t1 - t0) / 3.0
        c1t = round(t0 + dt, 4)
        c2t = round(t1 - dt, 4)
        c1v = round(v0 + m0 * (c1t - t0), 5) if m0 else v0
        c2v = round(v1 - m1 * (t1 - c2t), 5) if m1 else v1
        seg.extend([1, c1t, c1v, c2t, c2v, t1, v1])
    return {"Target": "Parameter", "Id": pid, "Segments": seg}


def build_motion(duration: float, curves: list[dict], loop: bool = False) -> dict:
    """Assemble a Cubism v3 motion3.json dict with exact Meta counts."""
    duration = snap(duration)
    total_seg = 0
    total_pt = 0
    for c in curves:
        s = c["Segments"]
        total_pt += 1
        i = 2
        while i < len(s):
            t = s[i]
            total_seg += 1
            if t == 1:
                total_pt += 3
                i += 7
            else:
                total_pt += 1
                i += 3
    return {
        "Version": 3,
        "Meta": {
            "Duration": float(duration),
            "Fps": FPS,
            "Loop": bool(loop),
            "AreBeziersRestricted": True,
            "CurveCount": len(curves),
            "TotalSegmentCount": total_seg,
            "TotalPointCount": total_pt,
            "UserDataCount": 0,
            "TotalUserDataSize": 0,
        },
        "Curves": curves,
    }


def template_curve(pid: str, keys, loop: bool = False, smooth: bool = False) -> dict:
    return {"id": pid, "keys": list(keys), "loop": bool(loop), "smooth": bool(smooth)}


def template_motion(duration: float, curves: list[dict], loop: bool = False) -> dict:
    return {"duration": float(duration), "curves": curves, "loop": bool(loop)}


def load_pack(pack_spec: str):
    """Load a normalized motion pack by pack name or file path."""
    cand = Path(pack_spec)
    if cand.is_file():
        pack_path = cand
        mod_name = f"motion_pack_{cand.stem}"
    else:
        pack_path = Path(__file__).resolve().parent / "packs" / f"{pack_spec}.py"
        if not pack_path.is_file():
            raise FileNotFoundError(f"Motion pack not found: {pack_spec} ({pack_path})")
        mod_name = f"motion_pack_{pack_spec}"

    spec = importlib.util.spec_from_file_location(mod_name, str(pack_path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    res = mod.define(template_curve, template_motion)
    if not isinstance(res, (tuple, list)) or len(res) not in (2, 3):
        raise ValueError(f"Pack {pack_spec}: define() must return (MOTIONS, MANIFEST[, EXPRESSIONS])")
    return res[0], res[1]


def load_model_metadata(model_dir: Path):
    """Read model3.json, .moc3 parameter ranges, .cdi3.json IDs, and .physics3.json outputs."""
    model3_files = sorted(model_dir.glob("*.model3.json"))
    if len(model3_files) != 1:
        raise RuntimeError(f"Expected 1 *.model3.json in {model_dir}, found {len(model3_files)}")
    model3_path = model3_files[0]
    model3 = json.loads(model3_path.read_text("utf-8"))
    refs = model3.get("FileReferences", {})

    # Valid parameter IDs from .cdi3.json and/or .moc3
    cdi_ids: set[str] | None = None
    di = refs.get("DisplayInfo")
    cdi_path = model_dir / di if di else (next(model_dir.glob("*.cdi3.json"), None))
    if cdi_path and cdi_path.is_file():
        cdi = json.loads(cdi_path.read_text("utf-8"))
        cdi_ids = {p["Id"] for p in cdi.get("Parameters", []) if p.get("Id")}

    param_refs: dict[str, tuple[float, tuple[float, float]]] = {}
    moc_rel = refs.get("Moc")
    moc_path = model_dir / moc_rel if moc_rel else next(model_dir.glob("*.moc3"), None)
    moc_ids: set[str] = set()
    if moc_path and moc_path.is_file():
        moc = Moc3.from_file(moc_path)
        ids = list(moc["parameter.ids"])
        mins = list(moc["parameter.min_values"])
        maxs = list(moc["parameter.max_values"])
        defs = list(moc["parameter.default_values"])
        for pid, lo, hi, vdef in zip(ids, mins, maxs, defs):
            moc_ids.add(pid)
            param_refs[pid] = (float(vdef), (float(lo), float(hi)))

    known_ids = cdi_ids if cdi_ids is not None else moc_ids
    if cdi_ids is not None and moc_ids:
        known_ids = cdi_ids & moc_ids

    physics_outputs: set[str] = set()
    phys_rel = refs.get("Physics")
    phys_files = [model_dir / phys_rel] if phys_rel else sorted(model_dir.glob("*.physics3.json"))
    for pf in phys_files:
        if pf and pf.is_file():
            pdata = json.loads(pf.read_text("utf-8"))
            for setting in pdata.get("PhysicsSettings", []):
                for out in setting.get("Output", []):
                    dest_id = out.get("Destination", {}).get("Id")
                    if dest_id:
                        physics_outputs.add(dest_id)

    return model3_path, model3, known_ids, param_refs, physics_outputs


def compile_pack(
    model_dir: Path,
    pack_spec: str = "core_basics",
    scale: float = 1.0,
    only: set[str] | None = None,
    exclude: set[str] | None = None,
    remap: dict[str, str] | None = None,
) -> list[Path]:
    """Compile normalized pack templates into <model_dir>/motions/ and register in model3.json."""
    if not _finite(scale) or not -1.0 <= scale <= 1.0:
        raise ValueError(f"--scale must be in [-1, 1], got {scale}")
    remap = remap or {}

    model3_path, model3, known_ids, param_refs, physics_outputs = load_model_metadata(model_dir)
    templates, manifest = load_pack(pack_spec)

    # Parse manifest entries (4-tuple or 5-tuple with metadata dict)
    parsed_manifest = []
    for entry in manifest:
        if len(entry) == 4:
            name, label, fin, fout = entry
            meta_opts = {}
        elif len(entry) == 5:
            name, label, fin, fout, meta_opts = entry
        else:
            raise ValueError(f"Manifest entry must have 4 or 5 elements: {entry}")
        parsed_manifest.append((name, label, float(fin), float(fout), dict(meta_opts)))

    motions_dir = model_dir / "motions"
    motions_dir.mkdir(parents=True, exist_ok=True)

    written: list[Path] = []
    grouped: dict[str, list[dict]] = {"Idle": [], "Action": []}

    for name, label, fin, fout, meta_opts in parsed_manifest:
        if only is not None and name not in only:
            continue
        if exclude is not None and name in exclude:
            continue
        if name not in templates:
            raise ValueError(f"Manifest motion {name!r} missing from templates")

        tpl = templates[name]
        duration = float(tpl["duration"])
        loop = bool(tpl["loop"])
        curves_out: list[dict] = []
        used_ids: set[str] = set()

        for c in tpl["curves"]:
            src_id = c["id"]
            dst_id = remap.get(src_id, src_id)
            if dst_id is None or dst_id == "":
                print(f"[{name}] skip {src_id} (remapped to none)")
                continue
            if dst_id not in known_ids:
                print(f"[{name}] skip {src_id} -> {dst_id} (missing from model)")
                continue
            if dst_id in physics_outputs:
                print(f"[{name}] skip {src_id} -> {dst_id} (physics output)")
                continue
            if dst_id in used_ids:
                raise ValueError(f"[{name}] duplicate target parameter {dst_id}")

            ref = param_refs.get(dst_id) or conventional_reference(dst_id)
            if ref is None:
                print(f"[{name}] skip {src_id} -> {dst_id} (no parameter range)")
                continue

            rest, (lo, hi) = ref
            mapped_keys: list[tuple[float, float]] = []
            for t, v in c["keys"]:
                if not _finite(t) or not _finite(v) or not -1.0 <= v <= 1.0:
                    raise ValueError(f"[{name}:{src_id}] normalized key ({t}, {v}) out of [-1, 1]")
                nv = v * scale
                raw_v = rest + nv * ((hi - rest) if nv >= 0.0 else (rest - lo))
                clamped_v = max(lo, min(hi, raw_v))
                mapped_keys.append((float(t), clamped_v))

            curves_out.append(build_curve(dst_id, mapped_keys, loop=bool(c["loop"]), smooth=bool(c["smooth"])))
            used_ids.add(dst_id)

        if not curves_out:
            raise ValueError(f"[{name}] no usable parameters for target model")

        mdata = build_motion(duration, curves_out, loop=loop)
        out_path = motions_dir / f"{name}.motion3.json"
        out_path.write_text(json.dumps(mdata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        written.append(out_path)

        group = meta_opts.get("group") or ("Idle" if loop else "Action")
        grouped.setdefault(group, []).append({
            "File": f"motions/{name}.motion3.json",
            "Name": label,
            "FadeInTime": fin,
            "FadeOutTime": fout,
        })
        meta = mdata["Meta"]
        print(
            f"wrote {out_path.name:24s} group={group:6s} loop={str(loop):5s} "
            f"dur={meta['Duration']}s curves={meta['CurveCount']} segs={meta['TotalSegmentCount']}"
        )

    # Register cleanly in model3.json preserving Moc, Textures, Physics, DisplayInfo, Expressions
    fr = model3.setdefault("FileReferences", {})
    existing_motions = fr.get("Motions") if isinstance(fr.get("Motions"), dict) else {}
    for gname, entries in grouped.items():
        if entries:
            existing_motions[gname] = entries
    fr["Motions"] = existing_motions
    model3_path.write_text(json.dumps(model3, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Registered {', '.join(f'{k}:{len(v)}' for k, v in grouped.items() if v)} into {model3_path.name}")
    return written


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="Compile normalized motion packs onto a Live2D model bundle.")
    ap.add_argument("model_dir", type=Path, help="Path to model bundle directory containing *.model3.json")
    ap.add_argument("--pack", default="core_basics", help="Normalized motion pack name or path (default: core_basics)")
    ap.add_argument("--scale", type=float, default=1.0, help="Global amplitude multiplier in [-1, 1] (default: 1.0)")
    ap.add_argument("--only", default="", help="Comma-separated subset of motion names to compile")
    ap.add_argument("--exclude", default="", help="Comma-separated motion names to skip")
    ap.add_argument("--remap", action="append", default=[], help="Parameter override SRC=DST (or SRC= to skip)")
    return ap.parse_args(argv)


def main():
    args = parse_args()
    only = {s.strip() for s in args.only.split(",") if s.strip()} if args.only else None
    exclude = {s.strip() for s in args.exclude.split(",") if s.strip()} if args.exclude else None
    remap: dict[str, str] = {}
    for item in args.remap:
        if "=" not in item:
            raise SystemExit(f"Invalid --remap {item!r}, expected SRC=DST")
        src, dst = item.split("=", 1)
        remap[src.strip()] = dst.strip()

    compile_pack(
        model_dir=args.model_dir.resolve(),
        pack_spec=args.pack,
        scale=args.scale,
        only=only,
        exclude=exclude,
        remap=remap,
    )


if __name__ == "__main__":
    main()
