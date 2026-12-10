#!/usr/bin/env python3
"""Independent validator for Live2D motion bundles (motions, expressions, model3, config)."""

import argparse
import json
import math
from pathlib import Path
import sys

from moc3 import Moc3

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from motion_lib.rig_contract import conventional_reference  # noqa: E402

EPS = 1e-5
SLOPE_TOL = 0.05
SLOPE_REL_TOL = 0.01


def _finite(v) -> bool:
    return not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v)


def extract_points(curve: dict):
    """Independently parse Segments into keys, counts, and control-point violations."""
    seg = curve["Segments"]
    pts = [(seg[0], seg[1])]
    nseg = 0
    npt = 1
    ctrl_errs = []
    i = 2
    prev_t = seg[0]
    while i < len(seg):
        nseg += 1
        stype = seg[i]
        if stype == 1:
            if i + 7 > len(seg):
                raise ValueError("Truncated type-1 bezier segment")
            c1t, _, c2t, _, t, v = seg[i + 1 : i + 7]
            if not (prev_t - EPS <= c1t <= c2t <= t + EPS):
                ctrl_errs.append(t)
            npt += 3
            pts.append((t, v))
            prev_t = t
            i += 7
        elif stype in (0, 2, 3):
            if i + 3 > len(seg):
                raise ValueError("Truncated linear/stepped segment")
            t, v = seg[i + 1], seg[i + 2]
            npt += 1
            pts.append((t, v))
            prev_t = t
            i += 3
        else:
            raise ValueError(f"Unsupported segment type {stype}")
    return pts, nseg, npt, ctrl_errs


def seam_slopes(curve: dict) -> tuple[float, float]:
    """Compute outgoing slope at start and incoming slope at end."""
    seg = curve["Segments"]
    t0, v0 = seg[0], seg[1]
    if seg[2] in (0, 1) and abs(seg[3] - t0) > 1e-9:
        s_start = (seg[4] - v0) / (seg[3] - t0)
    else:
        s_start = 0.0

    i, prev_t, prev_v = 2, t0, v0
    s_end = 0.0
    while i < len(seg):
        if seg[i] == 1:
            c2t, c2v, t, v = seg[i + 3 : i + 7]
            s_end = (v - c2v) / (t - c2t) if abs(t - c2t) > 1e-9 else 0.0
            i += 7
        else:
            t, v = seg[i + 1], seg[i + 2]
            s_end = ((v - prev_v) / (t - prev_t)) if (seg[i] == 0 and abs(t - prev_t) > 1e-9) else 0.0
            i += 3
        prev_t, prev_v = t, v
    return s_start, s_end


def sample_curve(curve: dict, steps: int = 8) -> list[float]:
    """Evaluate 8 points per Bezier segment independently to catch bulge/overshoot."""
    seg = curve["Segments"]
    vals = [seg[1]]
    i, v0 = 2, seg[1]
    while i < len(seg):
        if seg[i] == 1:
            _, c1v, _, c2v, _, v1 = seg[i + 1 : i + 7]
            for k in range(1, steps + 1):
                u = k / float(steps)
                om = 1.0 - u
                vals.append(om**3 * v0 + 3 * om**2 * u * c1v + 3 * om * u**2 * c2v + u**3 * v1)
            i += 7
        else:
            v1 = seg[i + 2]
            vals.append(v1)
            i += 3
        v0 = v1
    return vals


def validate_model_dir(model_dir: Path, hold_end_names: set[str] | None = None) -> tuple[list[str], list[str]]:
    """Run all schema, physics, seam, overshoot, and idle-separation checks."""
    hold_end_names = {"look_left", "look_right"} if hold_end_names is None else hold_end_names
    errors: list[str] = []
    warnings: list[str] = []

    model3_files = sorted(model_dir.glob("*.model3.json"))
    if len(model3_files) != 1:
        return [f"Expected 1 *.model3.json in {model_dir}, found {len(model3_files)}"], warnings
    model3_path = model3_files[0]
    stem = model3_path.name[:-len(".model3.json")]
    model3 = json.loads(model3_path.read_text("utf-8"))
    refs = model3.get("FileReferences", {})

    # Read cdi3 and moc3
    cdi_ids: set[str] | None = None
    di = refs.get("DisplayInfo")
    cdi_path = model_dir / di if di else next(model_dir.glob("*.cdi3.json"), None)
    if cdi_path and cdi_path.is_file():
        cdi = json.loads(cdi_path.read_text("utf-8"))
        cdi_ids = {p["Id"] for p in cdi.get("Parameters", []) if p.get("Id")}

    moc_rel = refs.get("Moc")
    moc_path = model_dir / moc_rel if moc_rel else next(model_dir.glob("*.moc3"), None)
    moc_ids: set[str] | None = None
    param_refs: dict[str, tuple[float, tuple[float, float]]] = {}
    if moc_path and moc_path.is_file():
        moc = Moc3.from_file(moc_path)
        moc_ids = set(moc["parameter.ids"])
        for pid, lo, hi, vdef in zip(
            moc["parameter.ids"],
            moc["parameter.min_values"],
            moc["parameter.max_values"],
            moc["parameter.default_values"],
        ):
            param_refs[pid] = (float(vdef), (float(lo), float(hi)))

    # Physics outputs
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

    # Protected auto-driven groups (EyeBlink & LipSync)
    protected_idle = {"ParamMouthOpenY", "ParamEyeLOpen", "ParamEyeROpen"}
    for grp in model3.get("Groups", []):
        if grp.get("Name") in ("EyeBlink", "LipSync"):
            protected_idle.update(grp.get("Ids", []))

    # Validate motions registered in model3.json
    motions_map = refs.get("Motions", {})
    if not isinstance(motions_map, dict) or not motions_map:
        errors.append("model3.json FileReferences.Motions is missing or empty")
        return errors, warnings

    idle_param_ids: set[str] = set()
    motion_param_sets: dict[str, set[str]] = {}
    seen_motion_files: dict[str, Path] = {}

    for group_name, entries in motions_map.items():
        if not isinstance(entries, list):
            errors.append(f"Motions.{group_name}: expected list")
            continue
        for entry in entries:
            rel_file = entry.get("File")
            if not isinstance(rel_file, str) or not rel_file:
                errors.append(f"Motions.{group_name}: missing File")
                continue
            mpath = model_dir / rel_file
            mstem = mpath.name[:-len(".motion3.json")] if mpath.name.endswith(".motion3.json") else mpath.stem
            seen_motion_files[mstem] = mpath
            if not mpath.is_file():
                errors.append(f"{rel_file}: referenced in model3.json but does not exist")
                continue

            try:
                mdata = json.loads(mpath.read_text("utf-8"))
            except Exception as exc:
                errors.append(f"{rel_file}: invalid JSON ({exc})")
                continue

            if mdata.get("Version") != 3:
                errors.append(f"{rel_file}: Version must be 3")
                continue
            meta = mdata.get("Meta")
            if not isinstance(meta, dict):
                errors.append(f"{rel_file}: Meta missing")
                continue
            dur = meta.get("Duration")
            fps = meta.get("Fps")
            loop = meta.get("Loop")
            if not _finite(dur) or not (0.0 < dur <= 120.0):
                errors.append(f"{rel_file}: invalid Duration {dur}")
            if not _finite(fps) or not (0.0 < fps <= 240.0):
                errors.append(f"{rel_file}: invalid Fps {fps}")
            if not isinstance(loop, bool):
                errors.append(f"{rel_file}: Loop must be boolean")

            curves = mdata.get("Curves")
            if not isinstance(curves, list) or not (1 <= len(curves) <= 2000):
                errors.append(f"{rel_file}: Curves must have 1..2000 entries")
                continue

            total_segs = 0
            total_pts = 0
            c_ids: set[str] = set()
            is_idle = group_name == "Idle" or mstem == "idle" or mstem.startswith("idle_")
            is_hold = mstem in hold_end_names

            for ci, c in enumerate(curves):
                target = c.get("Target")
                pid = c.get("Id")
                segs = c.get("Segments")
                if target not in ("Parameter", "PartOpacity", "Model"):
                    errors.append(f"{rel_file} Curves[{ci}]: bad Target {target}")
                    continue
                if not isinstance(segs, list) or len(segs) < 2 or not all(_finite(x) for x in segs):
                    errors.append(f"{rel_file} {pid}: invalid Segments")
                    continue
                try:
                    pts, nseg, npt, ctrl_errs = extract_points(c)
                except ValueError as exc:
                    errors.append(f"{rel_file} {pid}: {exc}")
                    continue

                total_segs += nseg
                total_pts += npt
                for ct in ctrl_errs:
                    errors.append(f"{rel_file}:{pid}: bezier control point outside segment near t={ct}")

                times = [t for t, _ in pts]
                if times != sorted(times):
                    errors.append(f"{rel_file}:{pid}: keyframe times not monotonic")
                if abs(times[0]) > EPS:
                    errors.append(f"{rel_file}:{pid}: must start at t=0 (got {times[0]})")
                if _finite(dur) and abs(times[-1] - dur) > EPS:
                    errors.append(f"{rel_file}:{pid}: last key t={times[-1]} != Duration {dur}")

                if target != "Parameter":
                    continue
                c_ids.add(pid)

                if cdi_ids is not None and pid not in cdi_ids:
                    errors.append(f"{rel_file}:{pid}: parameter missing in cdi3.json")
                if moc_ids is not None and pid not in moc_ids:
                    errors.append(f"{rel_file}:{pid}: parameter missing in moc3")
                if pid in physics_outputs:
                    errors.append(f"{rel_file}:{pid}: drives a physics output parameter")

                if is_idle and pid in protected_idle:
                    errors.append(f"{rel_file}:{pid}: idle motion must not drive EyeBlink/LipSync parameter")

                ref = param_refs.get(pid) or conventional_reference(pid)
                if ref is None:
                    errors.append(f"{rel_file}:{pid}: no moc3 or conventional range")
                    continue
                vdef, (lo, hi) = ref

                for t, v in pts:
                    if not (lo - EPS <= v <= hi + EPS):
                        errors.append(f"{rel_file}:{pid}: key ({t}, {v}) outside [{lo}, {hi}]")
                for sv in sample_curve(c, steps=8):
                    if not (lo - 1e-3 <= sv <= hi + 1e-3):
                        errors.append(f"{rel_file}:{pid}: sampled Bezier value {sv:.4f} bulges outside [{lo}, {hi}]")
                        break

                if loop:
                    if abs(pts[-1][1] - pts[0][1]) > EPS:
                        errors.append(f"{rel_file}:{pid}: loop seam jump {pts[0][1]} != {pts[-1][1]}")
                    s0, s1 = seam_slopes(c)
                    tol = SLOPE_TOL + SLOPE_REL_TOL * max(abs(s0), abs(s1))
                    if abs(s0 - s1) > tol:
                        errors.append(f"{rel_file}:{pid}: loop seam slope jerk {s0:.4f}/s != {s1:.4f}/s")
                else:
                    if abs(pts[0][1] - vdef) > EPS:
                        errors.append(f"{rel_file}:{pid}: one-shot start {pts[0][1]} != default {vdef}")
                    if not is_hold and abs(pts[-1][1] - vdef) > EPS:
                        errors.append(f"{rel_file}:{pid}: one-shot end {pts[-1][1]} != default {vdef}")

            for k, actual in (("CurveCount", len(curves)), ("TotalSegmentCount", total_segs), ("TotalPointCount", total_pts)):
                if meta.get(k) != actual:
                    errors.append(f"{rel_file}: Meta.{k}={meta.get(k)} != actual {actual}")

            motion_param_sets[mstem] = c_ids
            if is_idle:
                idle_param_ids.update(c_ids)

            print(f"checked {rel_file:34s} group={group_name:6s} curves={len(curves):2d} segs={total_segs:3d} pts={total_pts:3d} loop={loop}")

    # Verify arm-only actions have ZERO overlap with idle parameters (for the player's N() hold-map safety)
    for arm_name in ("hand_wave", "hand_wave_left", "pointing", "pointing_left"):
        if arm_name in motion_param_sets:
            overlap = sorted(motion_param_sets[arm_name] & idle_param_ids)
            if overlap:
                errors.append(f"{arm_name}: shares parameters with idle ({', '.join(overlap)}), which would freeze idle in the player")

    # Validate expressions in model3.json
    for exp in refs.get("Expressions", []):
        ename = exp.get("Name")
        efile = exp.get("File")
        if not ename or not efile:
            errors.append(f"Expression entry missing Name or File: {exp}")
            continue
        epath = model_dir / efile
        if not epath.is_file():
            errors.append(f"{efile}: missing expression file")
            continue
        edata = json.loads(epath.read_text("utf-8"))
        if edata.get("Type") != "Live2D Expression" or not isinstance(edata.get("Parameters"), list):
            errors.append(f"{efile}: invalid expression schema")
            continue
        for p in edata["Parameters"]:
            pid = p.get("Id")
            val = p.get("Value")
            blend = p.get("Blend", "Add")
            if cdi_ids is not None and pid not in cdi_ids:
                errors.append(f"{efile}:{pid}: parameter missing in cdi3.json")
            if moc_ids is not None and pid not in moc_ids:
                errors.append(f"{efile}:{pid}: parameter missing in moc3")
            if pid in physics_outputs:
                errors.append(f"{efile}:{pid}: expression drives physics output")
            if not _finite(val) or blend not in ("Add", "Multiply", "Overwrite"):
                errors.append(f"{efile}:{pid}: invalid Value={val} or Blend={blend}")
                continue
            ref = param_refs.get(pid) or conventional_reference(pid)
            if ref is not None:
                vdef, (lo, hi) = ref
                res = vdef + val if blend == "Add" else vdef * val if blend == "Multiply" else val
                if not (lo - EPS <= res <= hi + EPS):
                    errors.append(f"{efile}:{pid}: {blend} from default {vdef} gives {res}, outside [{lo}, {hi}]")
        print(f"checked {efile:34s} params={len(edata['Parameters'])}")

    # Validate <Model>.config.json if present
    cfg_path = model_dir / f"{stem}.config.json"
    if cfg_path.is_file():
        cfg = json.loads(cfg_path.read_text("utf-8"))
        for alias, info in cfg.get("motions", {}).items():
            f = model_dir / info.get("file", "")
            if not f.is_file():
                errors.append(f"{cfg_path.name}: missing motion file {info.get('file')}")
            want_loop = alias == "idle" or alias.startswith("idle_")
            if bool(info.get("loop")) != want_loop:
                errors.append(f"{cfg_path.name}: motion {alias!r} has loop={info.get('loop')}, expected {want_loop}")
        for alias, info in cfg.get("expressions", {}).items():
            f = model_dir / info.get("file", "")
            if not f.is_file():
                errors.append(f"{cfg_path.name}: missing expression file {info.get('file')}")
        print(f"checked {cfg_path.name:34s} motions={len(cfg.get('motions', {}))} expressions={len(cfg.get('expressions', {}))}")

    return errors, warnings


def main():
    ap = argparse.ArgumentParser(description="Validate a compiled Live2D model's motions and expressions.")
    ap.add_argument("model_dir", type=Path, help="Path to model bundle directory (e.g. dist/Arona)")
    ap.add_argument("--hold-end", default="look_left,look_right", help="Comma-separated one-shot motion stems allowed to hold non-default end poses")
    args = ap.parse_args()

    holds = {s.strip() for s in args.hold_end.split(",") if s.strip()}
    errors, warnings = validate_model_dir(args.model_dir.resolve(), holds)
    for w in warnings:
        print("WARN:", w)
    if errors:
        print("\n".join(f"ERROR: {e}" for e in errors))
        print(f"NG: {len(errors)} violation(s)")
        sys.exit(1)
    print("OK: all validation checks passed.")


if __name__ == "__main__":
    main()
