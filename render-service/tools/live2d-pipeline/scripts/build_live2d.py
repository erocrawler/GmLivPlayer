#!/usr/bin/env python3
"""Pack 2K RGBA parts into a texture atlas and compile a full-rigged 48-layer Arona.moc3 bundle."""

import json
import math
import re
from pathlib import Path
import sys
import cv2
import numpy as np
from PIL import Image
from moc3 import Moc3, MocVersion, CountIdx, SECTION_LAYOUT

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402
import full_sleeve  # noqa: E402
import face_perspective  # noqa: E402
ROOT = charcfg.ROOT
NAME = charcfg.NAME
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from motion_lib.packs.core_expressions import EXPRESSIONS  # noqa: E402
from motion_lib.rig_contract import STANDARD_PARAM_MAP, STANDARD_PARAMS  # noqa: E402

PARTS_CLEAN = charcfg.CLEAN
LANDMARKS_PATH = charcfg.LANDMARKS
DIST = charcfg.DIST
SLEEVE_QA = charcfg.VERIFY / "full_sleeve"  # per-piece npz for scripts/qa_full_sleeve.py
STEP_KEYS = [0.0, 0.24, 0.26, 1.0]
GRADED_KEYS = [0.0, 0.5, 1.0]
OUTFIT_KEYS = [0.0, 0.49, 0.51, 1.0]

CORE_PARTS: frozenset[str] = frozenset({
    "back_hair", "halo", "arm_R_upper", "arm_L_upper", "body_torso",
    "hand_R_open", "hand_R_point", "hand_R_palm", "hand_L_open", "hand_L_point", "hand_L_palm",
    "arm_R_lower", "arm_L_lower", "head_face", "blush", "cheek_puff", "nose",
    "eye_L_sclera", "eye_R_sclera", "eye_L_iris", "eye_R_iris", "eye_L_star", "eye_R_star",
    "eye_L_tears_sad", "eye_R_tears_sad", "eye_L_tears_cry", "eye_R_tears_cry",
    "eye_L_lashes", "eye_R_lashes", "eye_L_relaxed", "eye_R_relaxed",
    "eye_L_jitome", "eye_R_jitome", "eye_L_circle", "eye_R_circle",
    "eye_L_smile_arc", "eye_R_smile_arc", "eye_L_hau", "eye_R_hau",
    "eye_L_spiral", "eye_R_spiral", "mouth_closed", "mouth_wobble", "mouth_open",
    "brow_L", "brow_R", "fx_gloom", "front_hair", "fx_sweat", "headband_ribbon",
})
ALLOWED_EXTRA_BINDS: frozenset[str] = frozenset({
    "body", "head", "arm_R_upper", "arm_L_upper", "arm_R_lower", "arm_L_lower", "hand_R", "hand_L", "jacket_lapel",
    "sleeve_R", "sleeve_L", "sleeve_cuff_R", "sleeve_cuff_L",
})
OUTFIT_ALIAS_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,39}$")
OUTFIT_PARAM_RE = re.compile(r"^ParamOutfit[A-Z][A-Za-z0-9_]*$")


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def validate_rig_extensions(part_specs, extra_parts, outfits, base_expr_aliases=()) -> None:
    """Validate character extra_parts and outfits against the invariant 46-param / 50-part core contract."""
    part_names = {n for n, _, _ in part_specs}
    extra_parts = extra_parts or {}
    outfits = outfits or {}
    base_aliases = set(base_expr_aliases)

    if not isinstance(extra_parts, dict):
        raise ValueError("extra_parts must be an object mapping part name -> binding spec")
    undeclared = sorted(p for p in (part_names - CORE_PARTS) if p not in extra_parts)
    if undeclared:
        raise ValueError(f"Non-core part_specs must be declared in extra_parts (missing: {', '.join(undeclared)})")

    for name, spec in extra_parts.items():
        if name in CORE_PARTS:
            raise ValueError(f"extra_parts cannot override core part {name!r}")
        if name not in part_names:
            raise ValueError(f"extra_parts.{name} is not present in part_specs")
        if not isinstance(spec, dict):
            raise ValueError(f"extra_parts.{name} must be an object")
        bind = spec.get("bind")
        if bind not in ALLOWED_EXTRA_BINDS:
            raise ValueError(f"extra_parts.{name}.bind={bind!r} must be one of {sorted(ALLOWED_EXTRA_BINDS)}")
        if "xpad_px" in spec and (not _is_num(spec["xpad_px"]) or spec["xpad_px"] < 0):
            raise ValueError(f"extra_parts.{name}.xpad_px must be a non-negative number")
        if bind == "jacket_lapel":
            if not _is_num(spec.get("follow")):
                raise ValueError(f"extra_parts.{name}.follow must be numeric for jacket_lapel")
            for k in ("hx", "vy"):
                pair = spec.get(k)
                if not (isinstance(pair, (list, tuple)) and len(pair) == 2 and all(_is_num(x) for x in pair) and pair[0] < pair[1]):
                    raise ValueError(f"extra_parts.{name}.{k} must be a 2-element increasing [lo, hi] list")

    if not isinstance(outfits, dict):
        raise ValueError("outfits must be an object mapping alias -> outfit spec")
    used_params = set()
    gated_parts = {}
    for alias, od in outfits.items():
        if not isinstance(alias, str) or not OUTFIT_ALIAS_RE.match(alias):
            raise ValueError(f"outfits alias {alias!r} must match {OUTFIT_ALIAS_RE.pattern}")
        if alias in base_aliases:
            raise ValueError(f"outfits alias {alias!r} collides with a base expression alias")
        if not isinstance(od, dict):
            raise ValueError(f"outfits.{alias} must be an object")
        param = od.get("param")
        if not isinstance(param, str) or not OUTFIT_PARAM_RE.match(param):
            raise ValueError(f"outfits.{alias}.param={param!r} must match {OUTFIT_PARAM_RE.pattern}")
        if param in STANDARD_PARAM_MAP:
            raise ValueError(f"outfits.{alias}.param={param!r} collides with STANDARD_PARAM_MAP")
        if param in used_params:
            raise ValueError(f"duplicate outfit parameter {param!r}")
        used_params.add(param)
        show = od.get("show")
        hide = od.get("hide")
        show = [] if show is None else show
        hide = [] if hide is None else hide
        if not isinstance(show, list) or not all(isinstance(p, str) for p in show):
            raise ValueError(f"outfits.{alias}.show must be a list of part names")
        if not isinstance(hide, list) or not all(isinstance(p, str) for p in hide):
            raise ValueError(f"outfits.{alias}.hide must be a list of part names")
        if not show and not hide:
            raise ValueError(f"outfits.{alias} needs a non-empty show or hide list (additive toggles use only show, removable defaults only hide)")
        overlap = set(show) & set(hide)
        if overlap:
            raise ValueError(f"outfits.{alias} has parts in both show and hide: {sorted(overlap)}")
        for p in show + hide:
            if p not in part_names:
                raise ValueError(f"outfits.{alias} references unknown part {p!r} not in part_specs")
            if p in gated_parts:
                raise ValueError(f"part {p!r} cannot be gated by multiple outfits ({gated_parts[p]} and {alias})")
            gated_parts[p] = alias
        if "blocks_motions" in od:
            bm = od["blocks_motions"]
            if not isinstance(bm, list) or not all(isinstance(m, str) and m.strip() for m in bm):
                raise ValueError(f"outfits.{alias}.blocks_motions must be a list of non-empty motion aliases")

# Strict back-to-front draw order (50 base core drawables + optional charcfg.extra_parts)
PART_SPECS = charcfg.PART_SPECS  # from configs/<char>.json (strict back-to-front draw order)


def bleed_rgb_edges(rgba: np.ndarray, iters: int = 3) -> np.ndarray:
    """Extend RGB colors into zero-alpha pixels to eliminate bilinear dark fringes."""
    out = rgba.copy()
    a = out[:, :, 3]
    rgb = out[:, :, :3].astype(np.float32)
    valid = a > 16
    for _ in range(iters):
        if valid.all():
            break
        sum_rgb = np.zeros_like(rgb)
        cnt = np.zeros(a.shape, dtype=np.float32)
        for dy, dx in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]:
            shifted_v = np.roll(valid, shift=(dy, dx), axis=(0, 1))
            shifted_c = np.roll(rgb, shift=(dy, dx), axis=(0, 1))
            if dy > 0:
                shifted_v[:dy, :] = False
            elif dy < 0:
                shifted_v[dy:, :] = False
            if dx > 0:
                shifted_v[:, :dx] = False
            elif dx < 0:
                shifted_v[:, dx:] = False
            mask = shifted_v & (~valid)
            sum_rgb[mask] += shifted_c[mask]
            cnt[mask] += 1.0
        fill = cnt > 0
        rgb[fill] = sum_rgb[fill] / cnt[fill, None]
        valid = valid | fill
    out[:, :, :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    return out


def pack_atlas(items: list[tuple[str, np.ndarray, list[int]]]) -> tuple[np.ndarray, dict, int]:
    """Pack cropped RGBA patches into 2048x2048 or 4096x4096."""
    pad = 4
    gutter = 14
    cropped = []
    for name, arr, bbox in items:
        x0, y0, x1, y1 = bbox
        x0p = max(0, x0 - pad)
        y0p = max(0, y0 - pad)
        x1p = min(arr.shape[1], x1 + pad)
        y1p = min(arr.shape[0], y1 + pad)
        patch = bleed_rgb_edges(arr[y0p:y1p, x0p:x1p].copy(), iters=3)
        cropped.append((name, patch, (x0p, y0p, x1p, y1p)))

    cropped.sort(key=lambda t: t[1].shape[0], reverse=True)

    for size in (2048, 4096):
        atlas = np.zeros((size, size, 4), dtype=np.uint8)
        placements = {}
        x, y, shelf_h = gutter, gutter, 0
        ok = True
        for name, patch, cbox in cropped:
            ph, pw = patch.shape[:2]
            if x + pw + gutter > size:
                x = gutter
                y += shelf_h + gutter
                shelf_h = 0
            if y + ph + gutter > size:
                ok = False
                break
            atlas[y : y + ph, x : x + pw] = patch
            placements[name] = {
                "atlas_xy": (x, y),
                "patch_wh": (pw, ph),
                "canvas_box": cbox,
                "patch": patch,
            }
            x += pw + gutter
            shelf_h = max(shelf_h, ph)
        if ok:
            return atlas, placements, size

    raise RuntimeError("Parts did not fit even in 4096x4096 atlas")


def px_to_model(px: float, py: float, W: int, H: int) -> tuple[float, float]:
    """Convert pixel coords (top-left, y down) to Cubism model coords (center, y up, width=1)."""
    return (px - W * 0.5) / float(W), (H * 0.5 - py) / float(W)


def build_clipped_grid_mesh(
    patch: np.ndarray,
    canvas_box: tuple[int, int, int, int],
    atlas_xy: tuple[int, int],
    atlas_size: int,
    W: int,
    H: int,
    nx: int,
    ny: int,
):
    """Build a triangulated grid mesh keeping only cells touching the dilated alpha mask."""
    x0, y0, x1, y1 = canvas_box
    pw, ph = x1 - x0, y1 - y0
    ax, ay = atlas_xy
    alpha = patch[:, :, 3]

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    dil = cv2.dilate((alpha >= 8).astype(np.uint8), kernel)

    xs = np.linspace(0, pw, nx + 1)
    ys = np.linspace(0, ph, ny + 1)

    active_cells = []
    for r in range(ny):
        ry0 = max(0, int(math.floor(ys[r])) - 1)
        ry1 = min(ph, int(math.ceil(ys[r + 1])) + 1)
        for c in range(nx):
            cx0 = max(0, int(math.floor(xs[c])) - 1)
            cx1 = min(pw, int(math.ceil(xs[c + 1])) + 1)
            if dil[ry0:ry1, cx0:cx1].any():
                active_cells.append((r, c))

    if not active_cells:
        active_cells = [(r, c) for r in range(ny) for c in range(nx)]

    vert_map = {}
    verts_model = []
    verts_uv = []
    indices = []

    def get_vid(r: int, c: int) -> int:
        key = (r, c)
        if key in vert_map:
            return vert_map[key]
        lx = float(xs[c])
        ly = float(ys[r])
        px = x0 + lx
        py = y0 + ly
        mx, my = px_to_model(px, py, W, H)
        u = (ax + lx) / float(atlas_size)
        v = 1.0 - (ay + ly) / float(atlas_size)
        vid = len(verts_model)
        vert_map[key] = vid
        verts_model.append((mx, my))
        verts_uv.append((u, v))
        return vid

    for r, c in active_cells:
        v00 = get_vid(r, c)
        v10 = get_vid(r, c + 1)
        v01 = get_vid(r + 1, c)
        v11 = get_vid(r + 1, c + 1)
        indices.extend([v00, v10, v01, v10, v11, v01])

    return verts_model, verts_uv, indices


def make_warp_grid(x0: float, y0: float, x1: float, y1: float, rows: int, cols: int) -> np.ndarray:
    """Create (rows+1)*(cols+1) warp grid vertices row-major from bottom-left to top-right."""
    pts = []
    for r in range(rows + 1):
        t = r / float(rows)
        y = y0 + t * (y1 - y0)
        for c in range(cols + 1):
            s = c / float(cols)
            x = x0 + s * (x1 - x0)
            pts.append([x, y, s, t])
    return np.array(pts, dtype=np.float64)


def normalize_to_warp(pts: list[tuple[float, float]], bounds: tuple[float, float, float, float]) -> list[tuple[float, float]]:
    x0, y0, x1, y1 = bounds
    dx = max(x1 - x0, 1e-6)
    dy = max(y1 - y0, 1e-6)
    return [((x - x0) / dx, (y - y0) / dy) for x, y in pts]


def shift_points(pts: list[tuple[float, float]], ox: float, oy: float) -> list[tuple[float, float]]:
    """Express world-space points relative to a parent RotationDeformer origin (ox, oy)."""
    return [(x - ox, y - oy) for x, y in pts]


class MocBuilder:
    """High-level builder that serializes clean Live2D hierarchy into py-moc3."""

    def __init__(self, W: int, H: int):
        self.W = W
        self.H = H
        self.parts = []
        self.params = []
        self.param_idx = {}
        self.deformers = []
        self.deformer_idx = {}
        self.warp_deformers = []
        self.rot_deformers = []
        self.art_meshes = []
        self.art_mesh_idx = {}

        self.bands = [[]]
        self.band_map = {(): 0}
        self.bindings = []

    def add_parameter(self, pid: str, vmin: float, vmax: float, vdef: float, repeat: bool = False, dec: int = 2) -> int:
        idx = len(self.params)
        self.param_idx[pid] = idx
        self.params.append({
            "id": pid,
            "min": float(vmin),
            "max": float(vmax),
            "default": float(vdef),
            "repeat": bool(repeat),
            "dec": int(dec),
            "binding_indices": [],
        })
        return idx

    def get_band(self, param_keys: list[tuple[str, list[float]]]) -> int:
        norm = tuple((pid, tuple(float(v) for v in ks)) for pid, ks in param_keys)
        if norm in self.band_map:
            return self.band_map[norm]
        bind_ids = []
        for pid, ks in norm:
            pidx = self.param_idx[pid]
            bidx = len(self.bindings)
            self.bindings.append((pidx, list(ks)))
            self.params[pidx]["binding_indices"].append(bidx)
            bind_ids.append(bidx)
        band_id = len(self.bands)
        self.bands.append(bind_ids)
        self.band_map[norm] = band_id
        return band_id

    def add_part(self, pid: str, parent_part: int = -1, draw_order: float = 500.0) -> int:
        idx = len(self.parts)
        self.parts.append({"id": pid, "parent": parent_part, "draw_order": float(draw_order)})
        return idx

    def add_rotation_deformer(
        self,
        did: str,
        parent_part: int,
        parent_deformer: int,
        param_keys: list[tuple[str, list[float]]],
        keyforms: list[dict],
        base_angle: float = 0.0,
    ) -> int:
        didx = len(self.deformers)
        sidx = len(self.rot_deformers)
        band_id = self.get_band(param_keys)
        self.rot_deformers.append({
            "band_id": band_id,
            "base_angle": float(base_angle),
            "keyforms": keyforms,
        })
        self.deformers.append({
            "id": did,
            "type": 1,
            "spec": sidx,
            "parent_part": parent_part,
            "parent_deformer": parent_deformer,
            "band_id": band_id,
        })
        self.deformer_idx[did] = didx
        return didx

    def add_warp_deformer(
        self,
        did: str,
        parent_part: int,
        parent_deformer: int,
        rows: int,
        cols: int,
        param_keys: list[tuple[str, list[float]]],
        keyforms: list[tuple[float, list[tuple[float, float]]]],
    ) -> int:
        didx = len(self.deformers)
        sidx = len(self.warp_deformers)
        band_id = self.get_band(param_keys)
        self.warp_deformers.append({
            "band_id": band_id,
            "rows": int(rows),
            "cols": int(cols),
            "vert_count": (rows + 1) * (cols + 1),
            "keyforms": keyforms,
        })
        self.deformers.append({
            "id": did,
            "type": 0,
            "spec": sidx,
            "parent_part": parent_part,
            "parent_deformer": parent_deformer,
            "band_id": band_id,
        })
        self.deformer_idx[did] = didx
        return didx

    def add_art_mesh(
        self,
        aid: str,
        parent_part: int,
        parent_deformer: int,
        uvs: list[tuple[float, float]],
        indices: list[int],
        param_keys: list[tuple[str, list[float]]],
        keyforms: list[tuple[float, float, list[tuple[float, float]]]],
        masks: list[str] | None = None,
        tex_idx: int = 0,
        flags: int = 4,
    ) -> int:
        aidx = len(self.art_meshes)
        gate = getattr(self, "outfit_gates", {}).get(aid)
        if gate is not None:
            # Outfit swap: the outfit parameter is appended as the LAST (slowest-varying) key dimension, stepped at 0.5
            # so a fading-in outfit expression swaps the layers at once instead of cross-fading two half-transparent
            # outfits. ops = opacity factor per outfit key.
            gpid, shown_when_on = gate
            ops = [0.0, 0.0, 1.0, 1.0] if shown_when_on else [1.0, 1.0, 0.0, 0.0]
            param_keys = list(param_keys) + [(gpid, OUTFIT_KEYS)]
            keyforms = [(kf[0] * op, kf[1], kf[2]) for op in ops for kf in keyforms]
        band_id = self.get_band(param_keys)
        self.art_meshes.append({
            "id": aid,
            "parent_part": parent_part,
            "parent_deformer": parent_deformer,
            "band_id": band_id,
            "uvs": uvs,
            "indices": indices,
            "vert_count": len(uvs),
            "keyforms": keyforms,
            "mask_names": masks or [],
            "tex_idx": tex_idx,
            "flags": flags,
        })
        self.art_mesh_idx[aid] = aidx
        return aidx

    def compile(self) -> Moc3:
        moc = Moc3()
        moc.header.version = MocVersion.V3_03
        moc.header.endian = 0
        moc.canvas.pixels_per_unit = float(self.W)
        moc.canvas.origin_x = self.W * 0.5
        moc.canvas.origin_y = self.H * 0.5
        moc.canvas.canvas_width = float(self.W)
        moc.canvas.canvas_height = float(self.H)
        moc.canvas.canvas_flag = 1

        for e in SECTION_LAYOUT:
            if e.elem_type != "runtime":
                moc[e.name] = []

        moc["part.ids"] = [p["id"] for p in self.parts]
        moc["part.keyform_binding_band_indices"] = [0] * len(self.parts)
        moc["part.keyform_begin_indices"] = list(range(len(self.parts)))
        moc["part.keyform_counts"] = [1] * len(self.parts)
        moc["part.visibles"] = [True] * len(self.parts)
        moc["part.enables"] = [True] * len(self.parts)
        moc["part.parent_part_indices"] = [p["parent"] for p in self.parts]
        moc["part_keyform.draw_orders"] = [p["draw_order"] for p in self.parts]

        old_to_new_bind = {}
        kb_keys_begin = []
        kb_keys_counts = []
        keys_values = []
        param_kb_begin = []
        param_kb_counts = []

        for _, p in enumerate(self.params):
            b_list = p["binding_indices"]
            if not b_list:
                param_kb_begin.append(-1)
                param_kb_counts.append(0)
            else:
                param_kb_begin.append(len(kb_keys_begin))
                param_kb_counts.append(len(b_list))
                for old_bidx in b_list:
                    _, kvals = self.bindings[old_bidx]
                    new_bidx = len(kb_keys_begin)
                    old_to_new_bind[old_bidx] = new_bidx
                    kb_keys_begin.append(len(keys_values))
                    kb_keys_counts.append(len(kvals))
                    keys_values.extend(kvals)

        moc["parameter.ids"] = [p["id"] for p in self.params]
        moc["parameter.max_values"] = [p["max"] for p in self.params]
        moc["parameter.min_values"] = [p["min"] for p in self.params]
        moc["parameter.default_values"] = [p["default"] for p in self.params]
        moc["parameter.repeats"] = [p["repeat"] for p in self.params]
        moc["parameter.decimal_places"] = [p["dec"] for p in self.params]
        moc["parameter.keyform_binding_begin_indices"] = param_kb_begin
        moc["parameter.keyform_binding_counts"] = param_kb_counts

        moc["keyform_binding.keys_begin_indices"] = kb_keys_begin
        moc["keyform_binding.keys_counts"] = kb_keys_counts
        moc["keys.values"] = keys_values

        band_begin = []
        band_counts = []
        bind_indices = []
        for b in self.bands:
            band_begin.append(len(bind_indices))
            band_counts.append(len(b))
            for old_bidx in b:
                bind_indices.append(old_to_new_bind[old_bidx])
        moc["keyform_binding_band.begin_indices"] = band_begin
        moc["keyform_binding_band.counts"] = band_counts
        moc["keyform_binding_index.indices"] = bind_indices

        moc["deformer.ids"] = [d["id"] for d in self.deformers]
        moc["deformer.keyform_binding_band_indices"] = [d["band_id"] for d in self.deformers]
        moc["deformer.visibles"] = [True] * len(self.deformers)
        moc["deformer.enables"] = [True] * len(self.deformers)
        moc["deformer.parent_part_indices"] = [d["parent_part"] for d in self.deformers]
        moc["deformer.parent_deformer_indices"] = [d["parent_deformer"] for d in self.deformers]
        moc["deformer.types"] = [d["type"] for d in self.deformers]
        moc["deformer.specific_indices"] = [d["spec"] for d in self.deformers]

        kf_pos_xys = []

        wd_band, wd_kf_b, wd_kf_c, wd_vc, wd_rows, wd_cols = [], [], [], [], [], []
        wdkf_op, wdkf_pos_b = [], []
        for wd in self.warp_deformers:
            wd_band.append(wd["band_id"])
            wd_kf_b.append(len(wdkf_op))
            wd_kf_c.append(len(wd["keyforms"]))
            wd_vc.append(wd["vert_count"])
            wd_rows.append(wd["rows"])
            wd_cols.append(wd["cols"])
            for op, pts in wd["keyforms"]:
                assert len(pts) == wd["vert_count"], f"Expected {wd['vert_count']} warp pts, got {len(pts)}"
                wdkf_op.append(float(op))
                wdkf_pos_b.append(len(kf_pos_xys))
                for x, y in pts:
                    kf_pos_xys.extend([float(x), float(y)])

        moc["warp_deformer.keyform_binding_band_indices"] = wd_band
        moc["warp_deformer.keyform_begin_indices"] = wd_kf_b
        moc["warp_deformer.keyform_counts"] = wd_kf_c
        moc["warp_deformer.vertex_counts"] = wd_vc
        moc["warp_deformer.rows"] = wd_rows
        moc["warp_deformer.cols"] = wd_cols
        moc["warp_deformer_keyform.opacities"] = wdkf_op
        moc["warp_deformer_keyform.keyform_position_begin_indices"] = wdkf_pos_b
        moc["additional.quad_transforms"] = [False] * len(self.warp_deformers)

        rd_band, rd_kf_b, rd_kf_c, rd_base = [], [], [], []
        rdkf_op, rdkf_ang, rdkf_ox, rdkf_oy, rdkf_sc, rdkf_rx, rdkf_ry = [], [], [], [], [], [], []
        for rd in self.rot_deformers:
            rd_band.append(rd["band_id"])
            rd_kf_b.append(len(rdkf_op))
            rd_kf_c.append(len(rd["keyforms"]))
            rd_base.append(rd["base_angle"])
            for kf in rd["keyforms"]:
                rdkf_op.append(float(kf.get("opacity", 1.0)))
                rdkf_ang.append(float(kf.get("angle", 0.0)))
                rdkf_ox.append(float(kf.get("ox", 0.0)))
                rdkf_oy.append(float(kf.get("oy", 0.0)))
                rdkf_sc.append(float(kf.get("scale", 1.0)))
                rdkf_rx.append(bool(kf.get("reflect_x", False)))
                rdkf_ry.append(bool(kf.get("reflect_y", False)))

        moc["rotation_deformer.keyform_binding_band_indices"] = rd_band
        moc["rotation_deformer.keyform_begin_indices"] = rd_kf_b
        moc["rotation_deformer.keyform_counts"] = rd_kf_c
        moc["rotation_deformer.base_angles"] = rd_base
        moc["rotation_deformer_keyform.opacities"] = rdkf_op
        moc["rotation_deformer_keyform.angles"] = rdkf_ang
        moc["rotation_deformer_keyform.origin_xs"] = rdkf_ox
        moc["rotation_deformer_keyform.origin_ys"] = rdkf_oy
        moc["rotation_deformer_keyform.scales"] = rdkf_sc
        moc["rotation_deformer_keyform.reflect_xs"] = rdkf_rx
        moc["rotation_deformer_keyform.reflect_ys"] = rdkf_ry

        am_ids, am_band, am_kfb, am_kfc, am_vis, am_en = [], [], [], [], [], []
        am_ppart, am_pdef, am_tex, am_flags = [], [], [], []
        am_vc_swapped, am_uvb, am_idxb, am_ic_swapped, am_mb, am_mc = [], [], [], [], [], []
        amkf_op, amkf_do, amkf_posb = [], [], []
        uv_xys = []
        pos_indices = []
        draw_masks = []
        min_do, max_do = 1000, 0

        for am in self.art_meshes:
            am_ids.append(am["id"])
            am_band.append(am["band_id"])
            am_kfb.append(len(amkf_op))
            am_kfc.append(len(am["keyforms"]))
            am_vis.append(True)
            am_en.append(True)
            am_ppart.append(am["parent_part"])
            am_pdef.append(am["parent_deformer"])
            am_tex.append(am["tex_idx"])
            am_flags.append(am["flags"])
            am_vc_swapped.append(am["vert_count"])
            am_uvb.append(len(uv_xys))
            am_idxb.append(len(pos_indices))
            am_ic_swapped.append(len(am["indices"]))
            am_mb.append(len(draw_masks))
            am_mc.append(len(am["mask_names"]))

            for u, v in am["uvs"]:
                uv_xys.extend([float(u), float(v)])
            pos_indices.extend(am["indices"])
            for mn in am["mask_names"]:
                draw_masks.append(self.art_mesh_idx[mn])

            for op, do, pts in am["keyforms"]:
                assert len(pts) == am["vert_count"], f"{am['id']}: expected {am['vert_count']} verts, got {len(pts)}"
                amkf_op.append(float(op))
                amkf_do.append(float(do))
                min_do = min(min_do, int(round(do)))
                max_do = max(max_do, int(round(do)))
                amkf_posb.append(len(kf_pos_xys))
                for x, y in pts:
                    kf_pos_xys.extend([float(x), float(y)])

        moc["art_mesh.ids"] = am_ids
        moc["art_mesh.keyform_binding_band_indices"] = am_band
        moc["art_mesh.keyform_begin_indices"] = am_kfb
        moc["art_mesh.keyform_counts"] = am_kfc
        moc["art_mesh.visibles"] = am_vis
        moc["art_mesh.enables"] = am_en
        moc["art_mesh.parent_part_indices"] = am_ppart
        moc["art_mesh.parent_deformer_indices"] = am_pdef
        moc["art_mesh.texture_indices"] = am_tex
        moc["art_mesh.drawable_flags"] = am_flags
        moc["art_mesh.position_index_counts"] = am_vc_swapped
        moc["art_mesh.uv_begin_indices"] = am_uvb
        moc["art_mesh.position_index_begin_indices"] = am_idxb
        moc["art_mesh.vertex_counts"] = am_ic_swapped
        moc["art_mesh.mask_begin_indices"] = am_mb
        moc["art_mesh.mask_counts"] = am_mc

        moc["art_mesh_keyform.opacities"] = amkf_op
        moc["art_mesh_keyform.draw_orders"] = amkf_do
        moc["art_mesh_keyform.keyform_position_begin_indices"] = amkf_posb

        moc["keyform_position.xys"] = kf_pos_xys
        moc["uv.xys"] = uv_xys
        moc["position_index.indices"] = pos_indices
        moc["drawable_mask.art_mesh_indices"] = draw_masks

        n_am = len(self.art_meshes)
        moc["draw_order_group.object_begin_indices"] = [0]
        moc["draw_order_group.object_counts"] = [n_am]
        moc["draw_order_group.object_total_counts"] = [n_am]
        moc["draw_order_group.min_draw_orders"] = [min_do]
        moc["draw_order_group.max_draw_orders"] = [max_do]
        moc["draw_order_group_object.types"] = [0] * n_am
        sorted_am = sorted(range(n_am), key=lambda idx: self.art_meshes[idx]["keyforms"][0][1])
        moc["draw_order_group_object.indices"] = sorted_am
        moc["draw_order_group_object.group_indices"] = [-1] * n_am

        counts = [0] * 23
        counts[CountIdx.PARTS] = len(self.parts)
        counts[CountIdx.DEFORMERS] = len(self.deformers)
        counts[CountIdx.WARP_DEFORMERS] = len(self.warp_deformers)
        counts[CountIdx.ROTATION_DEFORMERS] = len(self.rot_deformers)
        counts[CountIdx.ART_MESHES] = len(self.art_meshes)
        counts[CountIdx.PARAMETERS] = len(self.params)
        counts[CountIdx.PART_KEYFORMS] = len(self.parts)
        counts[CountIdx.WARP_DEFORMER_KEYFORMS] = len(wdkf_op)
        counts[CountIdx.ROTATION_DEFORMER_KEYFORMS] = len(rdkf_op)
        counts[CountIdx.ART_MESH_KEYFORMS] = len(amkf_op)
        counts[CountIdx.KEYFORM_POSITIONS] = len(kf_pos_xys)
        counts[CountIdx.KEYFORM_BINDING_INDICES] = len(bind_indices)
        counts[CountIdx.KEYFORM_BINDING_BANDS] = len(self.bands)
        counts[CountIdx.KEYFORM_BINDINGS] = len(kb_keys_begin)
        counts[CountIdx.KEYS] = len(keys_values)
        counts[CountIdx.UVS] = len(uv_xys)
        counts[CountIdx.POSITION_INDICES] = len(pos_indices)
        counts[CountIdx.DRAWABLE_MASKS] = len(draw_masks)
        counts[CountIdx.DRAW_ORDER_GROUPS] = 1
        counts[CountIdx.DRAW_ORDER_GROUP_OBJECTS] = n_am
        moc.counts = counts

        return moc


def box_to_model_bounds(box: list[int], W: int, H: int, pad_px: float = 20.0) -> tuple[float, float, float, float]:
    x0, y0, x1, y1 = box
    mx0, my1 = px_to_model(x0 - pad_px, y0 - pad_px, W, H)
    mx1, my0 = px_to_model(x1 + pad_px, y1 + pad_px, W, H)
    return (mx0, my0, mx1, my1)


def main():
    base_aliases = json.loads(charcfg.ALIASES.read_text("utf-8"))["expressions"].values()
    validate_rig_extensions(PART_SPECS, charcfg.EXTRA_PARTS, charcfg.OUTFITS, base_aliases)

    landmarks = json.loads(LANDMARKS_PATH.read_text("utf-8"))
    W, H = landmarks["canvas"]
    face_cx = float(landmarks["face_cx"])
    bboxes = landmarks["bboxes"]

    perspective = face_perspective.enabled(charcfg.TUNING)
    face_width = (bboxes["head_face"][2] - bboxes["head_face"][0]) / W

    raw_items = []
    for name, _, _ in PART_SPECS:
        arr = np.array(Image.open(PARTS_CLEAN / f"{name}.png").convert("RGBA"), dtype=np.uint8)
        raw_items.append((name, arr, bboxes[name]))

    full_sleeve.join(raw_items, charcfg.PARTS)
    atlas, placements, atlas_size = pack_atlas(raw_items)
    tex_dir = DIST / f"{NAME}.{atlas_size}"
    tex_dir.mkdir(parents=True, exist_ok=True)
    tex_rel = f"{NAME}.{atlas_size}/texture_00.png"
    Image.fromarray(atlas, "RGBA").save(tex_dir / "texture_00.png", "PNG")
    print(f"Packed {len(placements)} parts into {tex_rel} ({atlas_size}x{atlas_size})")

    meshes = {}
    for name, do, (nx, ny) in PART_SPECS:
        pl = placements[name]
        verts_m, verts_uv, idxs = build_clipped_grid_mesh(
            pl["patch"], pl["canvas_box"], pl["atlas_xy"], atlas_size, W, H, nx, ny
        )
        meshes[name] = {"do": do, "verts": verts_m, "uvs": verts_uv, "indices": idxs}

    mb = MocBuilder(W, H)

    # Register all 46 standard parameters from rig_contract
    cdi_names = {}
    for pid, vmin, vmax, vdef, _, disp in STANDARD_PARAMS:
        mb.add_parameter(pid, vmin, vmax, vdef)
        cdi_names[pid] = disp
    # Outfit parameters (only for characters whose config declares outfits AND has their parts) - appended after the
    # standard contract, so the standard parameter order is unchanged.
    mb.outfit_gates = {}
    part_names = {n for n, _, _ in PART_SPECS}
    active_outfits = {}
    for alias, od in charcfg.OUTFITS.items():
        if not all(n in part_names for n in od.get("show", [])):
            continue
        mb.add_parameter(od["param"], 0.0, 1.0, 0.0)
        cdi_names[od["param"]] = od.get("name", od["param"])
        for n in od.get("hide", []):
            mb.outfit_gates[n] = (od["param"], False)
        for n in od.get("show", []):
            mb.outfit_gates[n] = (od["param"], True)
        active_outfits[alias] = od

    part_body = mb.add_part("PartBody", -1, 510.0)
    part_arms = mb.add_part("PartArms", part_body, 512.0)
    part_head = mb.add_part("PartHead", -1, 520.0)
    part_eyes = mb.add_part("PartEyes", part_head, 535.0)
    part_mouth = mb.add_part("PartMouth", part_head, 542.0)
    part_hair = mb.add_part("PartHair", part_head, 555.0)

    body_pivot_m = px_to_model(*landmarks["body_pivot"], W, H)
    neck_pivot_m = px_to_model(*landmarks["neck_pivot"], W, H)
    face_cx_m, face_cy_m = px_to_model(face_cx, landmarks["face_cy"], W, H)
    body_ox = body_pivot_m[0]
    body_oy = body_pivot_m[1] - 0.15
    neck_ox, neck_oy = neck_pivot_m

    # 1. Root Body RotationDeformer
    def_body_rot = mb.add_rotation_deformer(
        "Def_BodyRot",
        part_body,
        -1,
        [("ParamBodyAngleZ", [-10.0, 0.0, 10.0])],
        [
            {"opacity": 1.0, "angle": 5.0, "ox": body_ox, "oy": body_oy, "scale": 1.0},
            {"opacity": 1.0, "angle": 0.0, "ox": body_ox, "oy": body_oy, "scale": 1.0},
            {"opacity": 1.0, "angle": -5.0, "ox": body_ox, "oy": body_oy, "scale": 1.0},
        ],
    )

    # Body warp covers the torso plus extra body/jacket_lapel parts that ride on it so all share one
    # lattice and breathe/sway coherently.
    _bw_box = list(bboxes["body_torso"])
    for ename, espec in charcfg.EXTRA_PARTS.items():
        if espec["bind"] in ("body", "jacket_lapel") and ename in bboxes:
            _eb = bboxes[ename]
            _bw_box = [min(_bw_box[0], _eb[0]), min(_bw_box[1], _eb[1]), max(_bw_box[2], _eb[2]), max(_bw_box[3], _eb[3])]
    bw_bounds = box_to_model_bounds(_bw_box, W, H, pad_px=40.0)
    bw_dx = max(bw_bounds[2] - bw_bounds[0], 1e-6)
    bw_dy = max(bw_bounds[3] - bw_bounds[1], 1e-6)
    # body_warp_delta() keeps using bw_bounds/bw_dx/bw_dy above. When lapel/extra parts swing outside
    # that box, widen the lattice itself (bw_lat_bounds) in x by xpad_px while preserving bilinear delta math.
    bw_lat_bounds = bw_bounds
    _xpad_px = max(
        (float(s.get("xpad_px", 0.0)) for s in charcfg.EXTRA_PARTS.values() if s["bind"] in ("body", "jacket_lapel")),
        default=0.0,
    )
    if _xpad_px > 0.0:
        _xpad = _xpad_px / W
        bw_lat_bounds = (bw_bounds[0] - _xpad, bw_bounds[1], bw_bounds[2] + _xpad, bw_bounds[3])

    def body_warp_delta(x: float, y: float, bx: float, by: float, br: float) -> tuple[float, float]:
        s = (x - bw_bounds[0]) / bw_dx
        t = (y - bw_bounds[1]) / bw_dy
        upper_w = max(0.0, (t - 0.15) / 0.85) ** 1.2
        chest_w = math.exp(-((t - 0.72) / 0.16) ** 2)
        ax_norm = bx / 10.0
        ay_norm = by / 10.0
        dx = (
            ax_norm * 0.022 * upper_w
            + ax_norm * (x - body_ox) * 0.04 * upper_w
            + br * 0.008 * chest_w * (s - 0.5)
        )
        dy = (
            br * (0.011 * chest_w + 0.004 * upper_w)
            + ay_norm * 0.014 * upper_w
        )
        return dx, dy

    # 2. Body WarpDeformer
    bw_rows, bw_cols = 6, 4
    bw_grid = make_warp_grid(*bw_lat_bounds, bw_rows, bw_cols)
    bw_kfs = []
    for br in (0.0, 1.0):
        for by in (-10.0, 0.0, 10.0):
            for bx in (-10.0, 0.0, 10.0):
                pts = []
                for x, y, _, _ in bw_grid:
                    dx, dy = body_warp_delta(x, y, bx, by, br)
                    pts.append((x + dx - body_ox, y + dy - body_oy))
                bw_kfs.append((1.0, pts))

    def_body_warp = mb.add_warp_deformer(
        "Def_BodyWarp",
        part_body,
        def_body_rot,
        bw_rows,
        bw_cols,
        [
            ("ParamBodyAngleX", [-10.0, 0.0, 10.0]),
            ("ParamBodyAngleY", [-10.0, 0.0, 10.0]),
            ("ParamBreath", [0.0, 1.0]),
        ],
        bw_kfs,
    )

    # 3. Head RotationDeformer
    hr_kfs = []
    for br in (0.0, 1.0):
        for by in (-10.0, 0.0, 10.0):
            for bx in (-10.0, 0.0, 10.0):
                dx_n, dy_n = body_warp_delta(neck_ox, neck_oy, bx, by, br)
                for az in (-30.0, 0.0, 30.0):
                    hr_kfs.append({
                        "opacity": 1.0,
                        "angle": -az * 0.85,
                        "ox": (neck_ox - body_ox) + dx_n,
                        "oy": (neck_oy - body_oy) + dy_n,
                        "scale": 1.0,
                    })

    def_head_rot = mb.add_rotation_deformer(
        "Def_HeadRot",
        part_head,
        def_body_rot,
        [
            ("ParamAngleZ", [-30.0, 0.0, 30.0]),
            ("ParamBodyAngleX", [-10.0, 0.0, 10.0]),
            ("ParamBodyAngleY", [-10.0, 0.0, 10.0]),
            ("ParamBreath", [0.0, 1.0]),
        ],
        hr_kfs,
    )

    def make_head_turn_warp(did: str, part_idx: int, box: list[int], rows: int, cols: int, depth: float, pad: float = 45.0):
        bounds = box_to_model_bounds(box, W, H, pad_px=pad)
        grid = make_warp_grid(*bounds, rows, cols)
        kfs = []
        for ay in (-30.0, 0.0, 30.0):
            for ax in (-30.0, 0.0, 30.0):
                nx_a = ax / 30.0
                ny_a = ay / 30.0
                pts = []
                for x, y, s, t in grid:
                    rx = x - face_cx_m
                    ry = y - face_cy_m
                    bell_x = math.exp(-((s - 0.5) / 0.55) ** 2)
                    bell_y = math.exp(-((t - 0.5) / 0.65) ** 2)
                    crown_lock = min(1.0, max(0.0, (0.78 - t) / 0.35)) if depth > 0 else 1.0
                    dx = nx_a * (0.022 * depth * (0.45 + 0.55 * crown_lock) + 0.026 * bell_x)
                    dx -= nx_a * rx * (0.06 if (rx * nx_a) > 0 else 0.025) * abs(nx_a)
                    if perspective and did in ("Def_FrontHairTurn", "Def_BackHairTurn", "Def_HeadbandTurn"):
                        dx += face_width * face_perspective.hair_shift(nx_a, depth, crown_lock)
                    dy = ny_a * (0.018 * depth + 0.024 * bell_y) + abs(nx_a) * 0.003 * (0.5 - abs(s - 0.5))
                    dy -= ny_a * ry * 0.04 * abs(ny_a)
                    pts.append((x + dx - neck_ox, y + dy - neck_oy))
                kfs.append((1.0, pts))
        didx = mb.add_warp_deformer(
            did,
            part_idx,
            def_head_rot,
            rows,
            cols,
            [("ParamAngleX", [-30.0, 0.0, 30.0]), ("ParamAngleY", [-30.0, 0.0, 30.0])],
            kfs,
        )
        return didx, bounds

    # 3b. Hierarchical Articulated Arm Chains
    arm_chains = {}
    for side, sign in (("R", -1.0), ("L", 1.0)):
        sh_ox, sh_oy = px_to_model(*landmarks[f"shoulder_{side}_pivot"], W, H)
        el_ox, el_oy = px_to_model(*landmarks[f"elbow_{side}_pivot"], W, H)
        wr_ox, wr_oy = px_to_model(*landmarks[f"wrist_{side}_pivot"], W, H)

        sh_pid = f"ParamArm{side}Shoulder"
        el_pid = f"ParamArm{side}Elbow"
        wr_pid = f"ParamHand{side}Wrist"
        fm_pid = f"ParamHand{side}Form"

        sh_kfs = []
        sh_angles = {-1.0: sign * (-15.0), 0.0: 0.0, 1.0: sign * 95.0}
        for br in (0.0, 1.0):
            for by in (-10.0, 0.0, 10.0):
                for bx in (-10.0, 0.0, 10.0):
                    dx_s, dy_s = body_warp_delta(sh_ox, sh_oy, bx, by, br)
                    for arm_s in (-1.0, 0.0, 1.0):
                        sh_kfs.append({
                            "opacity": 1.0,
                            "angle": sh_angles[arm_s],
                            "ox": (sh_ox - body_ox) + dx_s,
                            "oy": (sh_oy - body_oy) + dy_s + 0.008 * max(0.0, arm_s),
                            "scale": 1.0,
                        })

        def_sh = mb.add_rotation_deformer(
            f"Def_Arm{side}Shoulder",
            part_arms,
            def_body_rot,
            [
                (sh_pid, [-1.0, 0.0, 1.0]),
                ("ParamBodyAngleX", [-10.0, 0.0, 10.0]),
                ("ParamBodyAngleY", [-10.0, 0.0, 10.0]),
                ("ParamBreath", [0.0, 1.0]),
            ],
            sh_kfs,
        )

        el_kfs = [
            {"opacity": 1.0, "angle": sign * (-25.0), "ox": el_ox - sh_ox, "oy": el_oy - sh_oy, "scale": 1.0},
            {"opacity": 1.0, "angle": 0.0, "ox": el_ox - sh_ox, "oy": el_oy - sh_oy, "scale": 1.0},
            {"opacity": 1.0, "angle": sign * 110.0, "ox": el_ox - sh_ox, "oy": el_oy - sh_oy, "scale": 1.0},
        ]
        def_el = mb.add_rotation_deformer(
            f"Def_Arm{side}Elbow",
            part_arms,
            def_sh,
            [(el_pid, [-1.0, 0.0, 1.0])],
            el_kfs,
        )

        wr_kfs = [
            {"opacity": 1.0, "angle": sign * (-30.0), "ox": wr_ox - el_ox, "oy": wr_oy - el_oy, "scale": 1.0},
            {"opacity": 1.0, "angle": 0.0, "ox": wr_ox - el_ox, "oy": wr_oy - el_oy, "scale": 1.0},
            {"opacity": 1.0, "angle": sign * 30.0, "ox": wr_ox - el_ox, "oy": wr_oy - el_oy, "scale": 1.0},
        ]
        def_wr = mb.add_rotation_deformer(
            f"Def_Hand{side}Wrist",
            part_arms,
            def_el,
            [(wr_pid, [-1.0, 0.0, 1.0])],
            wr_kfs,
        )

        arm_chains[side] = {
            "sh_ox": sh_ox, "sh_oy": sh_oy, "def_sh": def_sh,
            "el_ox": el_ox, "el_oy": el_oy, "def_el": def_el,
            "wr_ox": wr_ox, "wr_oy": wr_oy, "def_wr": def_wr,
            "fm_pid": fm_pid,
        }

    # --- Register ArtMeshes in strict back-to-front draw order ---

    # 4a. Back Hair (do=500)
    def_back_turn, bh_bounds = make_head_turn_warp("Def_BackHairTurn", part_hair, bboxes["back_hair"], 4, 4, depth=-0.35)
    bh_local = make_warp_grid(0.0, 0.0, 1.0, 1.0, 4, 4)
    bh_sway_kfs = []
    for hb in (-1.0, 0.0, 1.0):
        pts = []
        for x, y, _, t in bh_local:
            tip_w = max(0.0, (0.68 - t) / 0.68) ** 1.5
            pts.append((x + hb * 0.12 * tip_w, y + abs(hb) * 0.02 * tip_w))
        bh_sway_kfs.append((1.0, pts))
    def_back_sway = mb.add_warp_deformer(
        "Def_BackHairSway",
        part_hair,
        def_back_turn,
        4,
        4,
        [("ParamHairBack", [-1.0, 0.0, 1.0])],
        bh_sway_kfs,
    )
    mb.add_art_mesh(
        "back_hair",
        part_hair,
        def_back_sway,
        meshes["back_hair"]["uvs"],
        meshes["back_hair"]["indices"],
        [],
        [(1.0, meshes["back_hair"]["do"], normalize_to_warp(meshes["back_hair"]["verts"], bh_bounds))],
    )

    # 4b. Halo (do=505) - optional: characters without a halo skip it
    if "halo" in meshes:
        def_halo_turn, halo_bounds = make_head_turn_warp("Def_HaloTurn", part_head, bboxes["halo"], 2, 2, depth=-0.10, pad=30.0)
        hl_local = make_warp_grid(0.0, 0.0, 1.0, 1.0, 2, 2)
        hl_kfs = [
            (1.0, [(x + hf * 0.015, y + hf * 0.10) for x, y, _, _ in hl_local])
            for hf in (-1.0, 0.0, 1.0)
        ]
        def_halo_float = mb.add_warp_deformer(
            "Def_HaloFloat",
            part_head,
            def_halo_turn,
            2,
            2,
            [("ParamHaloFloat", [-1.0, 0.0, 1.0])],
            hl_kfs,
        )
        mb.add_art_mesh(
            "halo",
            part_head,
            def_halo_float,
            meshes["halo"]["uvs"],
            meshes["halo"]["indices"],
            [],
            [(1.0, meshes["halo"]["do"], normalize_to_warp(meshes["halo"]["verts"], halo_bounds))],
        )

    # Data-driven character extra_parts declared in configs/<char>.json. Core meshes are created in ascending draw
    # order and the Core ranks drawables by creation order within one draw-order integer, so each extra part is
    # emitted (flushed) right before the first core mesh with a higher draw order (_flush_extras(upto)).
    def _smooth(u: float) -> float:
        u = min(1.0, max(0.0, u))
        return u * u * (3.0 - 2.0 * u)

    def _emit_extra(ename):
        espec = charcfg.EXTRA_PARTS[ename]
        bind = espec["bind"]
        if bind == "body":
            mb.add_art_mesh(
                ename,
                part_body,
                def_body_warp,
                meshes[ename]["uvs"],
                meshes[ename]["indices"],
                [],
                [(1.0, meshes[ename]["do"], normalize_to_warp(meshes[ename]["verts"], bw_lat_bounds))],
            )
        elif bind in ("sleeve_R", "sleeve_L", "sleeve_cuff_R", "sleeve_cuff_L"):
            # outfit variant of the full sleeve (upper piece); the left twin re-uses the right sleeve's texture
            side = bind[-1]
            texture = espec.get("texture", ename)
            zone = "cuff" if bind.startswith("sleeve_cuff_") else "upper"
            variant = texture if texture in full_sleeve.CFG.get("variants", {}) else None
            full_sleeve.rig(mb, part_arms, arm_chains[side], placements[texture], atlas_size, W, H,
                            landmarks, zone, side, name=ename, do=meshes[ename]["do"], save_dir=SLEEVE_QA, variant=variant)
        elif bind in ("arm_R_upper", "arm_L_upper"):
            side = "R" if bind == "arm_R_upper" else "L"
            ch = arm_chains[side]
            mb.add_art_mesh(
                ename,
                part_arms,
                ch["def_sh"],
                meshes[ename]["uvs"],
                meshes[ename]["indices"],
                [],
                [(1.0, meshes[ename]["do"], shift_points(meshes[ename]["verts"], ch["sh_ox"], ch["sh_oy"]))],
            )
        elif bind in ("arm_R_lower", "arm_L_lower"):
            side = "R" if bind == "arm_R_lower" else "L"
            ch = arm_chains[side]
            mb.add_art_mesh(
                ename,
                part_arms,
                ch["def_el"],
                meshes[ename]["uvs"],
                meshes[ename]["indices"],
                [],
                [(1.0, meshes[ename]["do"], shift_points(meshes[ename]["verts"], ch["el_ox"], ch["el_oy"]))],
            )
        elif bind in ("hand_R", "hand_L"):
            # held props: ride the wrist deformer like the hand sprites do
            ch = arm_chains[bind[-1]]
            mb.add_art_mesh(
                ename,
                part_arms,
                ch["def_wr"],
                meshes[ename]["uvs"],
                meshes[ename]["indices"],
                [],
                [(1.0, meshes[ename]["do"], shift_points(meshes[ename]["verts"], ch["wr_ox"], ch["wr_oy"]))],
            )
        elif bind == "head":
            def_ex_head, ex_bounds = make_head_turn_warp(
                f"Def_Extra_{ename}",
                part_head,
                bboxes[ename],
                2,
                2,
                depth=float(espec.get("depth", 0.35)),
                pad=float(espec.get("pad_px", 35.0)),
            )
            mb.add_art_mesh(
                ename,
                part_head,
                def_ex_head,
                meshes[ename]["uvs"],
                meshes[ename]["indices"],
                [],
                [(1.0, meshes[ename]["do"], normalize_to_warp(meshes[ename]["verts"], ex_bounds))],
            )
        elif bind == "jacket_lapel":
            follow = float(espec.get("follow", 0.45))
            hx0, hx1 = float(espec["hx"][0]), float(espec["hx"][1])
            vy0, vy1 = float(espec["vy"][0]), float(espec["vy"][1])
            jf_verts = meshes[ename]["verts"]
            cx_px = float(landmarks["neck_pivot"][0])

            def jacket_weight(px: float, py: float) -> tuple[str, float]:
                side = "R" if px < cx_px else "L"
                d = abs(px - cx_px)
                hx = _smooth((d - hx0) / (hx1 - hx0))
                vy = _smooth((vy1 - py) / (vy1 - vy0))
                return side, follow * hx * vy

            jf_w = []
            for mx, my in jf_verts:
                px = mx * W + W * 0.5
                py = H * 0.5 - my * W
                jf_w.append(jacket_weight(px, py))

            sh_keys = [-1.0, 0.0, 0.5, 1.0]
            jf_kfs = []
            for l_s in sh_keys:
                for r_s in sh_keys:
                    pts = []
                    for (mx, my), (side, w) in zip(jf_verts, jf_w):
                        a_s = r_s if side == "R" else l_s
                        sign = -1.0 if side == "R" else 1.0
                        ang_full = sign * (-15.0) * (-a_s) if a_s < 0 else sign * 95.0 * a_s
                        ang = math.radians(w * ang_full)
                        ch = arm_chains[side]
                        ox, oy = ch["sh_ox"], ch["sh_oy"]
                        rx, ry = mx - ox, my - oy
                        nx_ = ox + rx * math.cos(ang) - ry * math.sin(ang)
                        ny_ = oy + rx * math.sin(ang) + ry * math.cos(ang) + w * 0.008 * max(0.0, a_s)
                        pts.append((nx_, ny_))
                    jf_kfs.append((1.0, meshes[ename]["do"], normalize_to_warp(pts, bw_lat_bounds)))
            mb.add_art_mesh(
                ename,
                part_body,
                def_body_warp,
                meshes[ename]["uvs"],
                meshes[ename]["indices"],
                [("ParamArmRShoulder", sh_keys), ("ParamArmLShoulder", sh_keys)],
                jf_kfs,
            )

    _pending_extras = sorted((do, ename) for ename, do, _ in PART_SPECS if ename in charcfg.EXTRA_PARTS and ename in meshes)

    def _flush_extras(upto: float) -> None:
        while _pending_extras and _pending_extras[0][0] < upto:
            _emit_extra(_pending_extras.pop(0)[1])

    _add_art_mesh_core = mb.add_art_mesh

    def _add_art_mesh_ordered(name, *args, **kwargs):
        if name not in charcfg.EXTRA_PARTS:
            _flush_extras(meshes[name]["do"])
        return _add_art_mesh_core(name, *args, **kwargs)

    mb.add_art_mesh = _add_art_mesh_ordered

    # 4c. Core Upper Arms (do=508, 509)
    for side in ("R", "L"):
        if full_sleeve.enabled():
            full_sleeve.rig(mb, part_arms, arm_chains[side], placements["arm_R_upper"], atlas_size, W, H, landmarks,
                            "upper", side, save_dir=SLEEVE_QA)
            continue
        aname = f"arm_{side}_upper"
        ch = arm_chains[side]
        mb.add_art_mesh(
            aname,
            part_arms,
            ch["def_sh"],
            meshes[aname]["uvs"],
            meshes[aname]["indices"],
            [],
            [(1.0, meshes[aname]["do"], shift_points(meshes[aname]["verts"], ch["sh_ox"], ch["sh_oy"]))],
        )

    # 4d. Armless Torso (do=510) - legacy place; with full_sleeve draw_order.torso > cuff the torso is drawn after the arms (below)
    if not full_sleeve.torso_over_arms():
        mb.add_art_mesh(
            "body_torso",
            part_body,
            def_body_warp,
            meshes["body_torso"]["uvs"],
            meshes["body_torso"]["indices"],
            [],
            [(1.0, full_sleeve.torso_order() if full_sleeve.enabled() else meshes["body_torso"]["do"],
              normalize_to_warp(meshes["body_torso"]["verts"], bw_lat_bounds))],
        )

    # 4e. Hands (do=511.5..512.6)
    for side in ("R", "L"):
        ch = arm_chains[side]
        # ParamHand{R|L}Form is a 3-state selector in [-1, 1]:
        #   -1 = open palm (fingers spread)   0 = relaxed hanging hand   +1 = pointing (index extended)
        # Keyforms cross-fade over |form| in (0.45, 0.55); relaxed<->palm and relaxed<->point are adjacent,
        # so a motion never flashes the third pose while switching.
        form_keys = [-1.0, -0.55, -0.45, 0.45, 0.55, 1.0]
        for variant, ops in (
            ("open", [0.0, 0.0, 1.0, 1.0, 0.0, 0.0]),
            ("point", [0.0, 0.0, 0.0, 0.0, 1.0, 1.0]),
            ("palm", [1.0, 1.0, 0.0, 0.0, 0.0, 0.0]),
        ):
            hname = f"hand_{side}_{variant}"
            if hname not in meshes:
                continue
            local_pts = shift_points(meshes[hname]["verts"], ch["wr_ox"], ch["wr_oy"])
            mb.add_art_mesh(
                hname,
                part_arms,
                ch["def_wr"],
                meshes[hname]["uvs"],
                meshes[hname]["indices"],
                [(ch["fm_pid"], form_keys)],
                [(op, meshes[hname]["do"], local_pts) for op in ops],
            )

    # 4f. Lower Arms (do=514, 515)
    for side in ("R", "L"):
        ch = arm_chains[side]
        if full_sleeve.enabled():
            cuff_texture = full_sleeve.cuff_texture_name()
            full_sleeve.rig(mb, part_arms, ch, placements[cuff_texture], atlas_size, W, H, landmarks, "cuff", side,
                            save_dir=SLEEVE_QA)
            continue
        lname = f"arm_{side}_lower"
        mb.add_art_mesh(
            lname,
            part_arms,
            ch["def_el"],
            meshes[lname]["uvs"],
            meshes[lname]["indices"],
            [],
            [(1.0, meshes[lname]["do"], shift_points(meshes[lname]["verts"], ch["el_ox"], ch["el_oy"]))],
        )

    # 4d'. Armless torso over the whole arm (full-sleeve mode: the sleeve never switches between behind/in front of the
    # torso, so there is no layer-switch seam at chest height; the cuff piece still covers the wrist because it is drawn
    # after the hands).
    if full_sleeve.torso_over_arms():
        mb.add_art_mesh(
            "body_torso",
            part_body,
            def_body_warp,
            meshes["body_torso"]["uvs"],
            meshes["body_torso"]["indices"],
            [],
            [(1.0, full_sleeve.torso_order(), normalize_to_warp(meshes["body_torso"]["verts"], bw_lat_bounds))],
        )

    # 4g. Head & All Facial Features (exact ascending do order!)
    hf_bounds = box_to_model_bounds(bboxes["head_face"], W, H, pad_px=35.0)
    hf_rows, hf_cols = 6, 6
    hf_grid = make_warp_grid(*hf_bounds, hf_rows, hf_cols)
    hf_kfs = []
    for ay in (-30.0, 0.0, 30.0):
        for ax in (-30.0, 0.0, 30.0):
            nx_a = ax / 30.0
            ny_a = ay / 30.0
            pts = []
            for x, y, s, t in hf_grid:
                face_w = math.exp(-((s - 0.5) / 0.38) ** 2)
                ear_pull = -0.008 if (s < 0.18 or s > 0.82) else 0.0
                dx = nx_a * (0.036 * face_w + ear_pull)
                forehead_tuck = max(0.0, (t - 0.55) / 0.45)
                dx -= nx_a * (x - face_cx_m) * (0.08 + 0.14 * forehead_tuck) * abs(nx_a)
                dy = ny_a * (0.026 * math.exp(-((t - 0.45) / 0.45) ** 2) + 0.006)
                dy -= ny_a * (y - face_cy_m) * 0.04 * abs(ny_a)
                if perspective and nx_a:
                    # Replace the legacy signed squeeze, which expands on left turns.
                    shift_x, shift_y = face_perspective.face_shift(s, t, nx_a)
                    dx = shift_x * (hf_bounds[2] - hf_bounds[0])
                    dy += shift_y * (hf_bounds[3] - hf_bounds[1])
                pts.append((x + dx - neck_ox, y + dy - neck_oy))
            hf_kfs.append((1.0, pts))

    def_head_face = mb.add_warp_deformer(
        "Def_HeadFace",
        part_head,
        def_head_rot,
        hf_rows,
        hf_cols,
        [("ParamAngleX", [-30.0, 0.0, 30.0]), ("ParamAngleY", [-30.0, 0.0, 30.0])],
        hf_kfs,
    )

    hf_w_m = hf_bounds[2] - hf_bounds[0]
    hf_h_m = hf_bounds[3] - hf_bounds[1]

    _hfb = bboxes["head_face"]
    puff_dy = float(_hfb[3]) - 671.0                      # Arona head_face bottom (chin) is y=671
    puff_k = float(_hfb[2] - _hfb[0]) / 342.0             # Arona head_face width is 342 px

    def angry_puff_deform(nv: list[tuple[float, float]], puff: float) -> list[tuple[float, float]]:
        """Outward chubby lower-cheek bulge (keeping eyes/ears above y=566 & chin tip anchored)."""
        if puff <= 0.0:
            return nv
        out = []
        for nx, ny in nv:
            mx = hf_bounds[0] + nx * hf_w_m
            my = hf_bounds[1] + ny * hf_h_m
            px = W * 0.5 + mx * W
            py = H * 0.5 - my * W
            # Constants were tuned on Arona (chin y=671, face width 342); other characters are offset/scaled
            # from their own head_face bbox so the cheek bulge lands on their lower cheeks.
            wy = math.exp(-((py - (612.0 + puff_dy)) / (34.0 * puff_k)) ** 2)
            t_top = min(1.0, max(0.0, (py - (564.0 + puff_dy)) / (26.0 * puff_k)))
            t_bot = min(1.0, max(0.0, ((667.0 + puff_dy) - py) / (22.0 * puff_k)))
            dx_px = px - face_cx
            wx = math.copysign(1.0, dx_px) * (min(1.0, abs(dx_px) / (90.0 * puff_k)) ** 1.2)
            shift_px = puff * 21.5 * puff_k * wy * t_top * t_bot * wx
            dy_px = puff * 3.5 * puff_k * wy * t_top * t_bot * min(1.0, abs(dx_px) / (80.0 * puff_k))
            out.append((nx + (shift_px / W) / hf_w_m, ny - (dy_px / W) / hf_h_m))
        return out

    def add_face_mesh(name: str, part_idx: int, param_keys: list, keyforms_fn, masks=None):
        norm_verts = normalize_to_warp(meshes[name]["verts"], hf_bounds)
        kfs = keyforms_fn(norm_verts)
        mb.add_art_mesh(
            name,
            part_idx,
            def_head_face,
            meshes[name]["uvs"],
            meshes[name]["indices"],
            param_keys,
            kfs,
            masks=masks,
        )

    # head_face (520), blush (525), cheek_puff (526), nose (528)
    add_face_mesh(
        "head_face",
        part_head,
        [("ParamAngryPuff", [0.0, 1.0])],
        lambda nv: [
            (1.0, meshes["head_face"]["do"], nv),
            (1.0, meshes["head_face"]["do"], angry_puff_deform(nv, 1.0)),
        ],
    )
    add_face_mesh(
        "blush",
        part_head,
        [("ParamCheek", [0.0, 1.0])],
        lambda nv: [
            (0.25, meshes["blush"]["do"], nv),
            (1.00, meshes["blush"]["do"], nv),
        ],
    )
    add_face_mesh(
        "cheek_puff",
        part_head,
        [("ParamAngryPuff", [0.0, 1.0])],
        lambda nv: [
            (0.0, meshes["cheek_puff"]["do"], nv),
            (1.0, meshes["cheek_puff"]["do"], angry_puff_deform(nv, 1.0)),
        ],
    )
    add_face_mesh("nose", part_head, [], lambda nv: [(1.0, meshes["nose"]["do"], nv)])

    # Precompute per-eye normalized bounds for eyelids/blinks
    eye_geom = {}
    for side in ("L", "R"):
        sb = bboxes[f"eye_{side}_sclera"]
        ey_top_m = px_to_model(sb[0], sb[1], W, H)[1]
        ey_bot_m = px_to_model(sb[0], sb[3], W, H)[1]
        ey_top_n = (ey_top_m - hf_bounds[1]) / hf_h_m
        ey_bot_n = (ey_bot_m - hf_bounds[1]) / hf_h_m
        ey_h_n = max(ey_top_n - ey_bot_n, 1e-5)
        eye_geom[side] = {
            "ey_top_n": ey_top_n,
            "ey_bot_n": ey_bot_n,
            "ey_h_n": ey_h_n,
            "ey_close_y": ey_bot_n + 0.34 * ey_h_n,
            "ey_jit_y": ey_top_n - 0.43 * ey_h_n,
            "ey_rel_y": ey_top_n - 0.37 * ey_h_n,
        }

    # eye_*_sclera (530, 531)
    for side in ("L", "R"):
        s_name = f"eye_{side}_sclera"
        open_pid = f"ParamEye{side}Open"
        eg = eye_geom[side]

        def sclera_kfs(nv, eg=eg, sn=s_name):
            out = []
            for rel in GRADED_KEYS:
                for jit in GRADED_KEYS:
                    for hide in STEP_KEYS:
                        for eo in (0.0, 1.0):
                            op = 0.0 if (eo < 0.5 or hide > 0.25) else 1.0
                            if eo < 0.5:
                                pts = [(x, eg["ey_close_y"]) for x, _ in nv]
                            elif jit > 0.25:
                                frac = 0.26 if jit < 0.75 else 0.44
                                ycap = eg["ey_top_n"] - frac * eg["ey_h_n"]
                                pts = [(x, min(y, ycap)) for x, y in nv]
                            elif rel > 0.25:
                                frac = 0.24 if rel < 0.75 else 0.40
                                ycap = eg["ey_top_n"] - frac * eg["ey_h_n"]
                                pts = [(x, min(y, ycap)) for x, y in nv]
                            else:
                                pts = nv
                            out.append((op, meshes[sn]["do"], pts))
            return out

        add_face_mesh(
            s_name,
            part_eyes,
            [
                (open_pid, [0.0, 1.0]),
                ("ParamEyeHide", STEP_KEYS),
                ("ParamEyeJitome", GRADED_KEYS),
                ("ParamEyeRelaxed", GRADED_KEYS),
            ],
            sclera_kfs,
        )

    sx_range = (14.0 / W) / hf_w_m
    sy_range = (10.0 / W) / hf_h_m

    # eye_*_iris (534, 535) masked by sclera
    for side in ("L", "R"):
        i_name = f"eye_{side}_iris"
        s_name = f"eye_{side}_sclera"

        def iris_kfs(nv, iname=i_name):
            out = []
            for hide in STEP_KEYS:
                op = 0.0 if hide > 0.25 else 1.0
                for ey in (-1.0, 0.0, 1.0):
                    for ex in (-1.0, 0.0, 1.0):
                        out.append((op, meshes[iname]["do"], [(x + ex * sx_range, y + ey * sy_range) for x, y in nv]))
            return out

        add_face_mesh(
            i_name,
            part_eyes,
            [("ParamEyeBallX", [-1.0, 0.0, 1.0]), ("ParamEyeBallY", [-1.0, 0.0, 1.0]), ("ParamEyeHide", STEP_KEYS)],
            iris_kfs,
            masks=[s_name],
        )

    # eye_*_star (536, 536.5) masked by sclera, gaze-locked
    for side in ("L", "R"):
        st_name = f"eye_{side}_star"
        s_name = f"eye_{side}_sclera"

        def star_kfs(nv, sname=st_name):
            out = []
            for hide in STEP_KEYS:
                for star in (0.0, 1.0):
                    op = 1.0 if (star > 0.5 and hide < 0.25) else 0.0
                    for ey in (-1.0, 0.0, 1.0):
                        for ex in (-1.0, 0.0, 1.0):
                            out.append((op, meshes[sname]["do"], [(x + ex * sx_range, y + ey * sy_range) for x, y in nv]))
            return out

        add_face_mesh(
            st_name,
            part_eyes,
            [
                ("ParamEyeBallX", [-1.0, 0.0, 1.0]),
                ("ParamEyeBallY", [-1.0, 0.0, 1.0]),
                ("ParamEyeStar", [0.0, 1.0]),
                ("ParamEyeHide", STEP_KEYS),
            ],
            star_kfs,
            masks=[s_name],
        )

    # eye_*_tears_sad (537, 537.2)
    for side in ("L", "R"):
        ts_name = f"eye_{side}_tears_sad"
        open_pid = f"ParamEye{side}Open"

        def sad_kfs(nv, tname=ts_name):
            out = []
            for eo in (0.0, 1.0):
                for hide in STEP_KEYS:
                    for sad in (0.0, 1.0):
                        op = 1.0 if (sad > 0.5 and hide < 0.25 and eo > 0.5) else 0.0
                        out.append((op, meshes[tname]["do"], nv))
            return out

        add_face_mesh(
            ts_name,
            part_eyes,
            [("ParamEyeSad", [0.0, 1.0]), ("ParamEyeHide", STEP_KEYS), (open_pid, [0.0, 1.0])],
            sad_kfs,
        )

    # eye_*_tears_cry (537.5, 537.7)
    for side in ("L", "R"):
        tc_name = f"eye_{side}_tears_cry"

        def cry_kfs(nv, tname=tc_name):
            out = []
            for hide in STEP_KEYS:
                for cry in (0.0, 1.0):
                    op = 1.0 if (cry > 0.5 and hide < 0.25) else 0.0
                    out.append((op, meshes[tname]["do"], nv))
            return out

        add_face_mesh(
            tc_name,
            part_eyes,
            [("ParamEyeCry", [0.0, 1.0]), ("ParamEyeHide", STEP_KEYS)],
            cry_kfs,
        )

    # eye_*_lashes (538, 539): graded continuous [0, 0.5, 1] lid lowering for relaxed & jitome (zero double lashes)
    for side in ("L", "R"):
        l_name = f"eye_{side}_lashes"
        open_pid = f"ParamEye{side}Open"
        smile_pid = f"ParamEye{side}Smile"
        eg = eye_geom[side]

        lb = bboxes[l_name]
        lx0_m, _ = px_to_model(lb[0], lb[1], W, H)
        lx1_m, _ = px_to_model(lb[2], lb[3], W, H)
        lx0_n = (lx0_m - hf_bounds[0]) / hf_w_m
        lx1_n = (lx1_m - hf_bounds[0]) / hf_w_m
        l_cx_n = 0.5 * (lx0_n + lx1_n)
        l_half_w = max(0.5 * (lx1_n - lx0_n), 1e-5)

        def lashes_kfs(nv, eg=eg, cx=l_cx_n, hw=l_half_w, ln=l_name):
            cy = eg["ey_close_y"]
            eh = eg["ey_h_n"]
            eb = eg["ey_bot_n"]
            et = eg["ey_top_n"]
            out = []
            for rel in GRADED_KEYS:
                for jit in GRADED_KEYS:
                    for hide in STEP_KEYS:
                        for sm in (0.0, 1.0):
                            for eo in (0.0, 1.0):
                                op = 0.0 if hide > 0.25 else 1.0
                                pts = []
                                for x, y in nv:
                                    u_eye = (x - cx) / hw
                                    arch = max(0.0, 1.0 - u_eye * u_eye)
                                    if eo < 0.5:
                                        curve_dir = 0.24 * eh if sm > 0.5 else -0.14 * eh
                                        target_y = cy + curve_dir * arch
                                        ny = target_y + (y - cy) * 0.14
                                    elif jit > 0.25:
                                        frac = 0.26 if jit < 0.75 else 0.44
                                        y_jit = et - frac * eh
                                        scale_jit = (y_jit - eb) / eh
                                        y_n = (y - eb) / eh
                                        y_sc = eb + (y - eb) * scale_jit
                                        w_flat = max(0.0, min(1.0, (y_n - 0.30) / 0.45))
                                        y_bar = y_jit + (y - et) * 0.35
                                        ny = y_sc + (y_bar - y_sc) * ((0.35 if jit < 0.75 else 0.62) * w_flat)
                                    elif rel > 0.25:
                                        frac = 0.24 if rel < 0.75 else 0.40
                                        y_rel = et - frac * eh
                                        scale_rel = (y_rel - eb) / eh
                                        y_n = (y - eb) / eh
                                        y_sc = eb + (y - eb) * scale_rel
                                        w_soft = max(0.0, min(1.0, (y_n - 0.35) / 0.45))
                                        ny = y_sc + (y_rel - y_sc) * ((0.14 if rel < 0.75 else 0.24) * w_soft)
                                    else:
                                        ny = y + (0.08 * eh * arch if (sm > 0.5 and y < cy) else 0.0)
                                    pts.append((x, ny))
                                out.append((op, meshes[ln]["do"], pts))
            return out

        add_face_mesh(
            l_name,
            part_eyes,
            [
                (open_pid, [0.0, 1.0]),
                (smile_pid, [0.0, 1.0]),
                ("ParamEyeHide", STEP_KEYS),
                ("ParamEyeJitome", GRADED_KEYS),
                ("ParamEyeRelaxed", GRADED_KEYS),
            ],
            lashes_kfs,
        )

    # eye_*_relaxed & eye_*_jitome: disabled (0 opacity) so eye_*_lashes deforms directly with zero ghosting
    for side in ("L", "R"):
        r_name = f"eye_{side}_relaxed"
        add_face_mesh(r_name, part_eyes, [], lambda nv, rn=r_name: [(0.0, meshes[rn]["do"], nv)])

    for side in ("L", "R"):
        j_name = f"eye_{side}_jitome"
        add_face_mesh(j_name, part_eyes, [], lambda nv, jn=j_name: [(0.0, meshes[jn]["do"], nv)])

    # eye_*_circle (539.5, 539.6) step-switched with subtle gaze shift
    for side in ("L", "R"):
        c_name = f"eye_{side}_circle"

        def circle_kfs(nv, cn=c_name):
            out = []
            for ey in (-1.0, 0.0, 1.0):
                for ex in (-1.0, 0.0, 1.0):
                    shifted = [(x + ex * sx_range * 0.35, y + ey * sy_range * 0.35) for x, y in nv]
                    for circ in STEP_KEYS:
                        out.append((1.0 if circ > 0.25 else 0.0, meshes[cn]["do"], shifted))
            return out

        add_face_mesh(
            c_name,
            part_eyes,
            [("ParamEyeCircle", STEP_KEYS), ("ParamEyeBallX", [-1.0, 0.0, 1.0]), ("ParamEyeBallY", [-1.0, 0.0, 1.0])],
            circle_kfs,
        )

    # Step-switched eye overlays: smile_arc (539.7..539.8), hau (539.9..540.0), spiral (540.1..540.2)
    for stem, pid in (
        ("smile_arc", "ParamEyeSmileArc"),
        ("hau", "ParamEyeHau"),
        ("spiral", "ParamEyeSpiral"),
    ):
        for side in ("L", "R"):
            ename = f"eye_{side}_{stem}"
            add_face_mesh(
                ename,
                part_eyes,
                [(pid, STEP_KEYS)],
                lambda nv, en=ename: [(1.0 if v > 0.25 else 0.0, meshes[en]["do"], nv) for v in STEP_KEYS],
            )

    # Mouths: mouth_closed (542), mouth_wobble (542.5), mouth_open (543)
    mb_box = bboxes["mouth_open"]
    mx_c, my_top = px_to_model(0.5 * (mb_box[0] + mb_box[2]), mb_box[1] + 4.0, W, H)
    m_cx_n = (mx_c - hf_bounds[0]) / hf_w_m
    m_top_n = (my_top - hf_bounds[1]) / hf_h_m
    m_hw_n = max(((mb_box[2] - mb_box[0]) * 0.5 / W) / hf_w_m, 1e-5)
    m_h_n = max(((mb_box[3] - mb_box[1]) / W) / hf_h_m, 1e-5)

    def mouth_closed_kfs(nv):
        out = []
        for wob in STEP_KEYS:
            for mf in (-1.0, 0.0, 1.0):
                for mo in (0.0, 0.25, 1.0):
                    op = 1.0 if (mo < 0.1 and wob < 0.25) else 0.0
                    sx_delta = 0.12 * max(0.0, mf) - 0.14 * max(0.0, -mf)
                    pts = []
                    for x, y in nv:
                        u = (x - m_cx_n) / m_hw_n
                        neg = max(0.0, -mf)
                        pos = max(0.0, mf)
                        corner_dy = (0.35 * pos - 0.65 * neg) * m_h_n * (u * u)
                        center_lift = 0.25 * neg * m_h_n * max(0.0, 1.0 - u * u)
                        pts.append((x + (x - m_cx_n) * sx_delta, y + corner_dy + center_lift - 0.10 * m_h_n * min(mo, 0.5)))
                    out.append((op, meshes["mouth_closed"]["do"], pts))
        return out

    add_face_mesh(
        "mouth_closed",
        part_mouth,
        [("ParamMouthOpenY", [0.0, 0.25, 1.0]), ("ParamMouthForm", [-1.0, 0.0, 1.0]), ("ParamMouthWobble", STEP_KEYS)],
        mouth_closed_kfs,
    )

    def mouth_wobble_kfs(nv):
        out = []
        for wob in STEP_KEYS:
            for mo in (0.0, 0.25, 1.0):
                op = 1.0 if (mo < 0.1 and wob > 0.25) else 0.0
                out.append((op, meshes["mouth_wobble"]["do"], nv))
        return out

    add_face_mesh(
        "mouth_wobble",
        part_mouth,
        [("ParamMouthOpenY", [0.0, 0.25, 1.0]), ("ParamMouthWobble", STEP_KEYS)],
        mouth_wobble_kfs,
    )

    def mouth_open_kfs(nv):
        out = []
        for mf in (-1.0, 0.0, 1.0):
            for mo in (0.0, 0.25, 1.0):
                op = 0.0 if mo < 0.1 else (0.78 if mo < 0.5 else 1.0)
                sy = 0.12 if mo < 0.1 else (0.48 if mo < 0.5 else 1.05)
                sx = 1.0 + 0.14 * max(0.0, mf) - 0.20 * max(0.0, -mf)
                pts = []
                for x, y in nv:
                    nx = m_cx_n + (x - m_cx_n) * sx
                    ny = m_top_n + (y - m_top_n) * sy
                    pts.append((nx, ny))
                out.append((op, meshes["mouth_open"]["do"], pts))
        return out

    add_face_mesh(
        "mouth_open",
        part_mouth,
        [("ParamMouthOpenY", [0.0, 0.25, 1.0]), ("ParamMouthForm", [-1.0, 0.0, 1.0])],
        mouth_open_kfs,
    )

    # Brows L and R (vertical Y + isotropic model-space Angle!)
    for side in ("L", "R"):
        b_name = f"brow_{side}"
        bb = bboxes[b_name]
        bcx_m, bcy_m = px_to_model(0.5 * (bb[0] + bb[2]), 0.5 * (bb[1] + bb[3]), W, H)
        brow_shift_m = 16.0 / W
        ang_sign = 1.0 if side == "L" else -1.0

        def brow_kfs(nv, bs_m=brow_shift_m, bn=b_name, cx_m=bcx_m, cy_m=bcy_m, sgn=ang_sign):
            out = []
            for ba in (-1.0, 0.0, 1.0):
                th = math.radians(sgn * ba * 25.0)
                cs, sn = math.cos(th), math.sin(th)
                for bv in (-1.0, 0.0, 1.0):
                    pts = []
                    for nx, ny in nv:
                        lx = hf_bounds[0] + nx * hf_w_m - cx_m
                        ly = hf_bounds[1] + ny * hf_h_m - cy_m
                        rx = cx_m + (lx * cs - ly * sn)
                        ry = cy_m + (lx * sn + ly * cs) + bv * bs_m
                        pts.append(((rx - hf_bounds[0]) / hf_w_m, (ry - hf_bounds[1]) / hf_h_m))
                    out.append((1.0, meshes[bn]["do"], pts))
            return out

        add_face_mesh(
            b_name,
            part_head,
            [(f"ParamBrow{side}Y", [-1.0, 0.0, 1.0]), (f"ParamBrow{side}Angle", [-1.0, 0.0, 1.0])],
            brow_kfs,
        )

    # fx_gloom (549 - forehead dread shadow behind front_hair)
    add_face_mesh(
        "fx_gloom",
        part_head,
        [("ParamGloom", [0.0, 1.0])],
        lambda nv: [(0.0, meshes["fx_gloom"]["do"], nv), (0.85, meshes["fx_gloom"]["do"], nv)],
    )

    # 4h. Front Hair + Side Braid (555)
    def_front_turn, fh_bounds = make_head_turn_warp("Def_FrontHairTurn", part_hair, bboxes["front_hair"], 6, 4, depth=0.35)
    fh_local = make_warp_grid(0.0, 0.0, 1.0, 1.0, 6, 4)
    fh_sway_kfs = []
    for hs in (-1.0, 0.0, 1.0):
        for hf in (-1.0, 0.0, 1.0):
            pts = []
            for x, y, s, t in fh_local:
                bang_w = max(0.0, (0.68 - t) / 0.68) ** 1.4
                braid_w = max(0.0, (s - 0.55) / 0.45) * max(0.0, (0.58 - t) / 0.58)
                dx = hf * 0.055 * bang_w * (1.0 - 0.5 * braid_w) + hs * 0.13 * braid_w
                dy = abs(hf) * 0.010 * bang_w + abs(hs) * 0.020 * braid_w
                pts.append((x + dx, y + dy))
            fh_sway_kfs.append((1.0, pts))

    def_front_sway = mb.add_warp_deformer(
        "Def_FrontHairSway",
        part_hair,
        def_front_turn,
        6,
        4,
        [("ParamHairFront", [-1.0, 0.0, 1.0]), ("ParamHairSide", [-1.0, 0.0, 1.0])],
        fh_sway_kfs,
    )
    mb.add_art_mesh(
        "front_hair",
        part_hair,
        def_front_sway,
        meshes["front_hair"]["uvs"],
        meshes["front_hair"]["indices"],
        [],
        [(1.0, meshes["front_hair"]["do"], normalize_to_warp(meshes["front_hair"]["verts"], fh_bounds))],
    )

    # fx_sweat (560 - parented to Def_HeadFace so it tracks head turn/pitch cleanly in front of front_hair)
    sweat_dy = (6.0 / W) / hf_h_m
    add_face_mesh(
        "fx_sweat",
        part_head,
        [("ParamSweat", [0.0, 1.0])],
        lambda nv: [
            (0.0, meshes["fx_sweat"]["do"], nv),
            (1.0, meshes["fx_sweat"]["do"], [(x, y - sweat_dy) for x, y in nv]),
        ],
    )

    if "headband_ribbon" in meshes:  # optional accessory (absent for e.g. Plana)
        # 4i. Headband Ribbon (565)
        def_hb_turn, hb_bounds = make_head_turn_warp("Def_HeadbandTurn", part_hair, bboxes["headband_ribbon"], 2, 3, depth=0.35)
        hb_local = make_warp_grid(0.0, 0.0, 1.0, 1.0, 2, 3)
        hb_sway_kfs = []
        for hf in (-1.0, 0.0, 1.0):
            pts = []
            for x, y, _, t in hb_local:
                ear_w = max(0.0, (t - 0.25) / 0.75) ** 1.2
                pts.append((x + hf * 0.045 * ear_w, y - abs(hf) * 0.015 * ear_w))
            hb_sway_kfs.append((1.0, pts))

        def_hb_sway = mb.add_warp_deformer(
            "Def_HeadbandSway",
            part_hair,
            def_hb_turn,
            2,
            3,
            [("ParamHairFront", [-1.0, 0.0, 1.0])],
            hb_sway_kfs,
        )
        mb.add_art_mesh(
            "headband_ribbon",
            part_hair,
            def_hb_sway,
            meshes["headband_ribbon"]["uvs"],
            meshes["headband_ribbon"]["indices"],
            [],
            [(1.0, meshes["headband_ribbon"]["do"], normalize_to_warp(meshes["headband_ribbon"]["verts"], hb_bounds))],
        )

    _flush_extras(float("inf"))     # extras above every core mesh (e.g. a hat on top of the headband)
    moc = mb.compile()
    moc.to_file(DIST / f"{NAME}.moc3")
    print(f"Wrote {DIST / f'{NAME}.moc3'} ({(DIST / f'{NAME}.moc3').stat().st_size} bytes)")
    print(moc.summary())

    # Write all 20 expressions from motion_lib.packs.core_expressions
    exp_dir = DIST / "expressions"
    exp_dir.mkdir(parents=True, exist_ok=True)
    for old_exp in exp_dir.glob("*.exp3.json"):
        old_exp.unlink()

    exp_refs = []
    for eid, body in EXPRESSIONS.items():
        (exp_dir / f"{eid}.exp3.json").write_text(
            json.dumps({"Type": "Live2D Expression", **body}, indent=2) + "\n",
            encoding="utf-8",
        )
        exp_refs.append({"Name": eid, "File": f"expressions/{eid}.exp3.json"})
    for alias, od in active_outfits.items():
        (exp_dir / f"{alias}.exp3.json").write_text(
            json.dumps({"Type": "Live2D Expression", "FadeInTime": 0.2, "FadeOutTime": 0.2,
                        "Parameters": [{"Id": od["param"], "Value": 1.0, "Blend": "Overwrite"}]}, indent=2) + "\n",
            encoding="utf-8",
        )
        exp_refs.append({"Name": alias, "File": f"expressions/{alias}.exp3.json"})

    # Clear stale motions so motion_lib/compile_motions.py owns them cleanly
    motions_dir = DIST / "motions"
    motions_dir.mkdir(parents=True, exist_ok=True)
    for old_mot in motions_dir.glob("*.motion3.json"):
        old_mot.unlink()

    model3 = {
        "Version": 3,
        "FileReferences": {
            "Moc": f"{NAME}.moc3",
            "Textures": [tex_rel],
            "Physics": f"{NAME}.physics3.json",
            "DisplayInfo": f"{NAME}.cdi3.json",
            "Expressions": exp_refs,
        },
        "Groups": [
            {"Target": "Parameter", "Name": "EyeBlink", "Ids": ["ParamEyeLOpen", "ParamEyeROpen"]},
            {"Target": "Parameter", "Name": "LipSync", "Ids": ["ParamMouthOpenY"]},
        ],
    }
    (DIST / f"{NAME}.model3.json").write_text(json.dumps(model3, indent=2) + "\n", encoding="utf-8")

    cdi3 = {
        "Version": 3,
        "Parameters": [{"Id": pid, "GroupId": "", "Name": cdi_names.get(pid, pid)} for pid in mb.param_idx],
        "ParameterGroups": [],
        "Parts": [{"Id": p["id"], "Name": p["id"]} for p in mb.parts],
    }
    (DIST / f"{NAME}.cdi3.json").write_text(json.dumps(cdi3, indent=2) + "\n", encoding="utf-8")

    def make_pendulum(pid: str, in_id: str, in_type: str, out_id: str, mobility: float, delay: float, accel: float, scale: float):
        return {
            "Id": pid,
            "Input": [{"Source": {"Target": "Parameter", "Id": in_id}, "Weight": 100, "Type": in_type, "Reflect": False}],
            "Output": [{"Destination": {"Target": "Parameter", "Id": out_id}, "VertexIndex": 1, "Scale": scale, "Weight": 100, "Type": "Angle", "Reflect": False}],
            "Vertices": [
                {"Position": {"X": 0, "Y": 0}, "Mobility": 1, "Delay": 1, "Acceleration": 1, "Radius": 0},
                {"Position": {"X": 0, "Y": 10}, "Mobility": mobility, "Delay": delay, "Acceleration": accel, "Radius": 10},
            ],
            "Normalization": {
                "Position": {"Minimum": -10, "Default": 0, "Maximum": 10},
                "Angle": {"Minimum": -57.3, "Default": 0, "Maximum": 57.3},
            },
        }

    physics_settings = [
        make_pendulum("PhysicsHairFront", "ParamAngleX", "X", "ParamHairFront", 0.90, 0.85, 1.2, 1.0),
        make_pendulum("PhysicsHairSide", "ParamAngleZ", "Angle", "ParamHairSide", 0.92, 0.95, 1.4, 1.2),
        make_pendulum("PhysicsHairBack", "ParamBodyAngleX", "X", "ParamHairBack", 0.85, 1.05, 1.1, 1.0),
    ]
    physics3 = {
        "Version": 3,
        "Meta": {
            "PhysicsSettingCount": len(physics_settings),
            "TotalInputCount": len(physics_settings),
            "TotalOutputCount": len(physics_settings),
            "VertexCount": len(physics_settings) * 2,
            "Fps": 60,
            "EffectiveForces": {"Gravity": {"X": 0, "Y": -1}, "Wind": {"X": 0, "Y": 0}},
            "PhysicsDictionary": [{"Id": s["Id"], "Name": s["Id"]} for s in physics_settings],
        },
        "PhysicsSettings": physics_settings,
    }
    (DIST / f"{NAME}.physics3.json").write_text(json.dumps(physics3, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {NAME}.model3.json, cdi3.json, physics3.json, and {len(exp_refs)} expressions.")


if __name__ == "__main__":
    main()
