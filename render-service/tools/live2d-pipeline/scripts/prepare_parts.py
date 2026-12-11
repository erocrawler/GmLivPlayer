#!/usr/bin/env python3
"""Post-process extracted 2K RGBA parts, split articulated arms/hands, compute landmarks, and render checks."""

import json
from pathlib import Path
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402
ROOT = charcfg.ROOT

from gen_expression_parts import generate_expression_parts  # noqa: E402
PARTS = charcfg.PARTS
CLEAN = charcfg.CLEAN
VERIFY = charcfg.VERIFY

ALPHA_THRESH = 12


def load_rgba(path: Path, target_size: tuple[int, int]) -> np.ndarray:
    im = Image.open(path).convert("RGBA")
    if im.size != target_size:
        im = im.resize(target_size, Image.LANCZOS)
    arr = np.array(im, dtype=np.uint8)
    mask = arr[:, :, 3] < ALPHA_THRESH
    arr[mask, 3] = 0
    return arr


def alpha_bbox(arr: np.ndarray, thresh: int = ALPHA_THRESH) -> list[int]:
    ys, xs = np.where(arr[:, :, 3] >= thresh)
    if len(xs) == 0:
        raise ValueError("Empty alpha layer!")
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


def split_lr(arr: np.ndarray, split_x: int) -> tuple[np.ndarray, np.ndarray]:
    """Split array into viewer-left (character Right: x < split_x) and viewer-right (character Left: x >= split_x)."""
    viewer_left = arr.copy()
    viewer_left[:, split_x:, :] = 0
    viewer_right = arr.copy()
    viewer_right[:, :split_x, :] = 0
    return viewer_left, viewer_right


def save_rgba(arr: np.ndarray, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(arr, "RGBA").save(path, "PNG")


def build_locked_armless_torso(orig: np.ndarray, armless: np.ndarray) -> np.ndarray:
    """Preserve pixel-locked neck/collar/bow/legs from original torso and armless side cardigan/skirt edges."""
    t = charcfg.TUNING
    h, w, _ = orig.shape
    keep_orig = np.zeros((h, w), dtype=np.float32)
    # Untouched interior regions: neck, collar+bow center, and legs+shoes
    keep_orig[:t["torso_keep_top_rows"], :] = 1.0
    r0, r1, c0, c1 = t["torso_keep_center"]
    keep_orig[r0:r1, c0:c1] = 1.0
    keep_orig[t["torso_keep_bottom_rows"]:, :] = 1.0

    # Smooth 10px feathered weight mask via box/gaussian blur
    mask_im = Image.fromarray((keep_orig * 255.0).astype(np.uint8), "L").filter(ImageFilter.GaussianBlur(radius=4.5))
    w_orig = np.array(mask_im, dtype=np.float32)[:, :, None] / 255.0

    # Blend RGB & alpha where both have coverage; outside keep_orig use armless directly
    blended = orig.astype(np.float32) * w_orig + armless.astype(np.float32) * (1.0 - w_orig)
    out = np.clip(blended, 0, 255).astype(np.uint8)
    # Remove any stray fringe outside torso/skirt horizontal bounds
    out[:, :t["torso_x"][0], :] = 0
    out[:, t["torso_x"][1]:, :] = 0
    out[out[:, :, 3] < ALPHA_THRESH, 3] = 0
    return out


def align_hand_wrist(hand_open: np.ndarray, hand_point: np.ndarray, cuff_y_cut: int | None = None, tol_px: float = 4.0) -> np.ndarray:
    """Shift hand_point if its wrist centroid drifts beyond tol_px relative to hand_open."""
    if cuff_y_cut is None:
        cuff_y_cut = int(charcfg.TUNING.get("wrist_cut_y", 1265))
    yo, xo = np.where((hand_open[:, :, 3] >= 20) & (np.arange(hand_open.shape[0])[:, None] < cuff_y_cut))
    yp, xp = np.where((hand_point[:, :, 3] >= 20) & (np.arange(hand_point.shape[0])[:, None] < cuff_y_cut))
    if len(xo) == 0 or len(xp) == 0:
        return hand_point
    dx = float(xo.mean() - xp.mean())
    dy = float(yo.mean() - yp.mean())
    dist = float(np.hypot(dx, dy))
    if dist <= tol_px:
        print(f"    wrist delta={dist:.2f}px (<= {tol_px}px, locked)")
        return hand_point
    print(f"    shifting pointing hand by ({dx:+.2f}, {dy:+.2f})px to align wrist")
    im = Image.fromarray(hand_point, "RGBA")
    shifted = im.transform(im.size, Image.AFFINE, (1, 0, -dx, 0, 1, -dy), resample=Image.BICUBIC)
    arr = np.array(shifted, dtype=np.uint8)
    arr[arr[:, :, 3] < ALPHA_THRESH, 3] = 0
    return arr


def overlap_centroid(a: np.ndarray, b: np.ndarray, thresh: int = 20) -> tuple[list[int], int]:
    """Compute centroid [x, y] and pixel count of alpha overlap between two layers."""
    ys, xs = np.where((a[:, :, 3] >= thresh) & (b[:, :, 3] >= thresh))
    if len(xs) > 0:
        return [int(round(xs.mean())), int(round(ys.mean()))], int(len(xs))
    # Fallback midpoint between lower edge of a and upper edge of b
    ab = alpha_bbox(a)
    bb = alpha_bbox(b)
    cx = int(round(0.25 * (ab[0] + ab[2] + bb[0] + bb[2])))
    cy = int(round(0.5 * (ab[3] + bb[1])))
    return [cx, cy], 0


def shoulder_pivot_from_upper(upper: np.ndarray) -> list[int]:
    """Derive anatomical shoulder pivot from top 15% centroid of the upper-arm cap."""
    ys, xs = np.where(upper[:, :, 3] >= 20)
    y_cut = ys.min() + 0.15 * (ys.max() - ys.min())
    top_m = ys <= y_cut
    return [int(round(xs[top_m].mean())), int(round(ys[top_m].mean()))]


def make_blush(head_arr: np.ndarray, eye_l_box: list[int], eye_r_box: list[int]) -> np.ndarray:
    h, w, _ = head_arr.shape
    blush = np.zeros((h, w, 4), dtype=np.float32)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)

    for ex0, ey0, ex1, ey1 in (eye_l_box, eye_r_box):
        cx = 0.5 * (ex0 + ex1)
        cy = ey1 + 0.35 * (ey1 - ey0)
        rx = 0.52 * (ex1 - ex0)
        ry = 0.24 * (ey1 - ey0)
        dist2 = ((xx - cx) / max(rx, 1.0)) ** 2 + ((yy - cy) / max(ry, 1.0)) ** 2
        falloff = np.clip(1.0 - dist2, 0.0, 1.0) ** 1.6
        alpha = falloff * 0.42
        blush[:, :, 0] = np.maximum(blush[:, :, 0], 255.0)
        blush[:, :, 1] = np.where(alpha > blush[:, :, 3], 165.0, blush[:, :, 1])
        blush[:, :, 2] = np.where(alpha > blush[:, :, 3], 172.0, blush[:, :, 2])
        blush[:, :, 3] = np.maximum(blush[:, :, 3], alpha * 255.0)

    head_alpha = Image.fromarray(head_arr[:, :, 3], "L").filter(ImageFilter.MinFilter(5))
    head_mask = np.array(head_alpha, dtype=np.float32) / 255.0
    blush[:, :, 3] *= head_mask

    out_im = Image.fromarray(np.clip(blush, 0, 255).astype(np.uint8), "RGBA")
    draw = ImageDraw.Draw(out_im)
    for ex0, ey0, ex1, ey1 in (eye_l_box, eye_r_box):
        cx = 0.5 * (ex0 + ex1)
        cy = ey1 + 0.34 * (ey1 - ey0)
        for dx in (-10, 0, 10):
            draw.line([(cx + dx - 3, cy + 5), (cx + dx + 3, cy - 5)], fill=(242, 138, 148, 95), width=2)
    arr = np.array(out_im, dtype=np.uint8)
    arr[:, :, 3] = (arr[:, :, 3].astype(np.float32) * head_mask).astype(np.uint8)
    return arr


def draw_crosshair(draw: ImageDraw.ImageDraw, x: float, y: float, color: tuple[int, int, int], label: str) -> None:
    r = 9
    draw.ellipse([x - r, y - r, x + r, y + r], outline=color, width=2)
    draw.line([(x - 14, y), (x + 14, y)], fill=color, width=2)
    draw.line([(x, y - 14), (x, y + 14)], fill=color, width=2)
    draw.rectangle([x + 12, y - 11, x + 12 + len(label) * 7 + 8, y + 7], fill=(24, 28, 38))
    draw.text((x + 16, y - 8), label, fill=(255, 255, 255))


def main():
    master = Image.open(PARTS / "00_master_base.png").convert("RGBA")
    W, H = master.size
    print(f"Master canvas: {W}x{H}")

    # Load existing hair & face parts
    halo = load_rgba(PARTS / "hair_layer_0.png", (W, H))
    headband = load_rgba(PARTS / "hair_layer_1.png", (W, H)) if charcfg.HAS_HEADBAND else None
    front_hair = load_rgba(PARTS / "hair_layer_2.png", (W, H))
    back_hair = load_rgba(PARTS / "hair_layer_3.png", (W, H))
    head_face = load_rgba(PARTS / "head_face.png", (W, H))

    # Build pixel-locked armless torso
    body_orig = load_rgba(PARTS / "body_torso.png", (W, H))
    body_armless_raw = load_rgba(PARTS / "body_torso_armless.png", (W, H))
    body_torso = build_locked_armless_torso(body_orig, body_armless_raw)

    # Load generated articulated arm & hand sheets
    arms_upper = load_rgba(PARTS / "arms_layer_0.png", (W, H))
    arms_lower = load_rgba(PARTS / "arms_layer_1.png", (W, H))
    # Optional per-character elbow repair (Plana: the generated "upper sleeve" runs the whole way to the wrist, so the
    # overlap centroid lands mid-forearm). Truncate the upper layer below the real elbow and feather the lower
    # layer's flat elbow cap into the textured sleeve underneath.
    el_t = charcfg.TUNING.get("elbow")
    if el_t:
        yy = np.arange(H, dtype=np.float32)[:, None]
        xx = np.arange(W, dtype=np.float32)[None, :]
        y_c = float(el_t["upper_cut_y"])
        cap_h = float(el_t["upper_fade"])          # half-ellipse cap height below y_c
        for x_lo, x_hi in ((0, W // 2), (W // 2, W)):
            row = arms_upper[int(y_c), x_lo:x_hi, 3] >= ALPHA_THRESH
            if not row.any():
                continue
            xs_row = np.where(row)[0] + x_lo
            xc, a = 0.5 * (xs_row.min() + xs_row.max()), 0.5 * (xs_row.max() - xs_row.min()) + 3.0
            below = yy > y_c
            inside = (((xx - xc) / a) ** 2 + ((yy - y_c) / cap_h) ** 2) <= 1.0
            keep = np.where(below, inside, True)
            keep[:, :x_lo] = True
            keep[:, x_hi:] = True
            m = Image.fromarray((keep * 255).astype(np.uint8), "L").filter(ImageFilter.GaussianBlur(1.0))
            arms_upper[:, x_lo:x_hi, 3] = (arms_upper[:, x_lo:x_hi, 3].astype(np.float32) * (np.array(m, dtype=np.float32)[:, x_lo:x_hi] / 255.0)).astype(np.uint8)
        lo_ramp = np.clip((yy - el_t["lower_fade"][0]) / float(el_t["lower_fade"][1] - el_t["lower_fade"][0]), 0.0, 1.0)
        arms_lower[:, :, 3] = (arms_lower[:, :, 3].astype(np.float32) * lo_ramp).astype(np.uint8)
        arms_upper[arms_upper[:, :, 3] < ALPHA_THRESH, 3] = 0
        arms_lower[arms_lower[:, :, 3] < ALPHA_THRESH, 3] = 0
        print(f"elbow repair: upper cut y={el_t['upper_cut_y']} (fade {el_t['upper_fade']}), lower fade {el_t['lower_fade']}")
    hands_open = load_rgba(PARTS / "arms_layer_2.png", (W, H))
    hands_point = load_rgba(PARTS / "hands_point.png", (W, H)) if (PARTS / "hands_point.png").exists() else hands_open.copy()

    eyes_sclera = load_rgba(PARTS / "face_layer_0.png", (W, H))
    eyes_iris = load_rgba(PARTS / "face_layer_1.png", (W, H))
    eyes_lashes = load_rgba(PARTS / "face_layer_2.png", (W, H))
    brows = load_rgba(PARTS / "face_layer_3.png", (W, H))
    mouth_open = load_rgba(PARTS / "mouth_open.png", (W, H))
    mouth_closed_raw = load_rgba(PARTS / "mouth_closed.png", (W, H))

    # Clean brow bleed from eyes_lashes & separate nose dot from mouth_closed
    brow_box = alpha_bbox(brows)
    lash_cut_y = brow_box[3] + charcfg.TUNING["lash_cut_pad"]
    eyes_lashes[:lash_cut_y, :, :] = 0
    nose_arr = mouth_closed_raw.copy()
    nose_arr[charcfg.TUNING["nose_cut_y"]:, :, :] = 0
    mouth_closed = mouth_closed_raw.copy()
    mouth_closed[:charcfg.TUNING["nose_cut_y"], :, :] = 0

    face_box = alpha_bbox(head_face)
    face_cx = int(round(0.5 * (face_box[0] + face_box[2])))
    face_cy = int(round(0.5 * (face_box[1] + face_box[3])))
    print(f"face_box={face_box}, face_cx={face_cx}, face_cy={face_cy}")

    # Taper upper forehead/temple edges (y < 484) inside front_hair to avoid bald temple slivers
    fh_alpha = front_hair[:, :, 3] >= ALPHA_THRESH
    hf_alpha = head_face[:, :, 3].astype(np.float32)
    fo = charcfg.TUNING["forehead"]
    for y in range(0, fo["taper_rows"]):
        fx = np.where(fh_alpha[y])[0]
        if len(fx) == 0:
            continue
        t_y = np.clip((fo["y_hi"] - y) / (fo["y_hi"] - fo["y_lo"]), 0.0, 1.0)
        in_pad = fo["pad"] * t_y
        min_half = fo["half_top"] if y < fo["y_mid"] else fo["half_mid"]
        x_left = min(face_cx - min_half, int(round(fx.min() + in_pad)))
        x_right = max(face_cx + min_half, int(round(fx.max() - in_pad)))
        xs = np.arange(W, dtype=np.float32)
        m_l = np.clip((xs - (x_left - 4)) / 6.0, 0.0, 1.0)
        m_r = np.clip(((x_right + 4) - xs) / 6.0, 0.0, 1.0)
        hf_alpha[y] *= m_l * m_r
    head_face[:, :, 3] = np.clip(hf_alpha, 0, 255).astype(np.uint8)
    head_face[head_face[:, :, 3] < ALPHA_THRESH, 3] = 0

    # Split symmetric facial parts (viewer-left='L' in prior scheme, kept unchanged for face)
    eye_L_sclera, eye_R_sclera = split_lr(eyes_sclera, face_cx)
    eye_L_iris, eye_R_iris = split_lr(eyes_iris, face_cx)
    eye_L_lashes, eye_R_lashes = split_lr(eyes_lashes, face_cx)
    brow_L, brow_R = split_lr(brows, face_cx)
    eye_l_box = alpha_bbox(eye_L_sclera)
    eye_r_box = alpha_bbox(eye_R_sclera)
    blush = make_blush(head_face, eye_l_box, eye_r_box)

    # Split articulated arm & hand parts using Cubism/anatomical convention:
    # viewer-left (x < face_cx) = R (character's right); viewer-right (x >= face_cx) = L (character's left)
    arm_R_upper, arm_L_upper = split_lr(arms_upper, face_cx)
    arm_R_lower, arm_L_lower = split_lr(arms_lower, face_cx)
    hand_R_open, hand_L_open = split_lr(hands_open, face_cx)
    hand_R_point, hand_L_point = split_lr(hands_point, face_cx)

    # v2 hand art (parts/hands_v2): Banana-redrawn pointing hand (index extended) + open palm, generated on the
    # same crop as the relaxed hand and spliced back so the wrist stub under the cuff is the original pixels.
    HV2 = PARTS / "hands_v2"
    hand_R_palm = hand_L_palm = None
    if (HV2 / "hand_R_palm.png").exists():
        hand_R_point = load_rgba(HV2 / "hand_R_point.png", (W, H))
        hand_L_point = load_rgba(HV2 / "hand_L_point.png", (W, H))
        hand_R_palm = load_rgba(HV2 / "hand_R_palm.png", (W, H))
        hand_L_palm = load_rgba(HV2 / "hand_L_palm.png", (W, H))
        print("Using hands_v2 point/palm hands")

    print("Checking hand_point vs hand_open wrist alignment:")
    hand_R_point = align_hand_wrist(hand_R_open, hand_R_point)
    hand_L_point = align_hand_wrist(hand_L_open, hand_L_point)
    if hand_R_palm is not None:
        print("Checking hand_palm wrist alignment:")
        hand_R_palm = align_hand_wrist(hand_R_open, hand_R_palm)
        hand_L_palm = align_hand_wrist(hand_L_open, hand_L_palm)

    # Joint pivots & overlap assertions
    sh_R_pivot = shoulder_pivot_from_upper(arm_R_upper)
    sh_L_pivot = shoulder_pivot_from_upper(arm_L_upper)
    el_R_pivot, el_R_ov = overlap_centroid(arm_R_upper, arm_R_lower)
    el_L_pivot, el_L_ov = overlap_centroid(arm_L_upper, arm_L_lower)
    wr_R_pivot, wr_R_ov = overlap_centroid(arm_R_lower, hand_R_open)
    wr_L_pivot, wr_L_ov = overlap_centroid(arm_L_lower, hand_L_open)
    _, wr_R_pt_ov = overlap_centroid(arm_R_lower, hand_R_point)
    _, wr_L_pt_ov = overlap_centroid(arm_L_lower, hand_L_point)

    print(f"Joint overlaps: R elbow={el_R_ov}px wrist_open={wr_R_ov}px wrist_point={wr_R_pt_ov}px")
    print(f"Joint overlaps: L elbow={el_L_ov}px wrist_open={wr_L_ov}px wrist_point={wr_L_pt_ov}px")
    assert el_R_ov > 2000 and el_L_ov > 2000, "Insufficient elbow overlap!"
    assert wr_R_ov > 1000 and wr_L_ov > 1000 and wr_R_pt_ov > 1000 and wr_L_pt_ov > 1000, "Insufficient wrist overlap!"
    if hand_R_palm is not None:
        assert overlap_centroid(arm_R_lower, hand_R_palm)[1] > 1000 and overlap_centroid(arm_L_lower, hand_L_palm)[1] > 1000, "Insufficient palm wrist overlap!"

    parts_map = {
        "back_hair": back_hair,
        "halo": halo,
        "arm_R_upper": arm_R_upper,
        "arm_L_upper": arm_L_upper,
        "body_torso": body_torso,
        "hand_R_open": hand_R_open,
        "hand_R_point": hand_R_point,
        "hand_L_open": hand_L_open,
        "hand_L_point": hand_L_point,
        **({"hand_R_palm": hand_R_palm, "hand_L_palm": hand_L_palm} if hand_R_palm is not None else {}),
        "arm_R_lower": arm_R_lower,
        "arm_L_lower": arm_L_lower,
        "head_face": head_face,
        "nose": nose_arr,
        "blush": blush,
        "eye_L_sclera": eye_L_sclera,
        "eye_R_sclera": eye_R_sclera,
        "eye_L_iris": eye_L_iris,
        "eye_R_iris": eye_R_iris,
        "eye_L_lashes": eye_L_lashes,
        "eye_R_lashes": eye_R_lashes,
        "mouth_closed": mouth_closed,
        "mouth_open": mouth_open,
        "brow_L": brow_L,
        "brow_R": brow_R,
        "front_hair": front_hair,
        **({"headband_ribbon": headband} if headband is not None else {}),
    }

    # Generate 20 high-res procedural expression overlay parts aligned to base face landmarks
    base_bboxes = {k: alpha_bbox(v) for k, v in parts_map.items()}
    expr_parts = generate_expression_parts(parts_map, base_bboxes, (W, H), float(face_cx), sweat_pos=tuple(charcfg.TUNING["sweat_pos"]))
    parts_map.update(expr_parts)
    print(f"Generated {len(expr_parts)} procedural expression layers (total {len(parts_map)} parts).")

    CLEAN.mkdir(parents=True, exist_ok=True)
    bboxes = {}
    for name, arr in parts_map.items():
        save_rgba(arr, CLEAN / f"{name}.png")
        bboxes[name] = alpha_bbox(arr)
        print(f"  {name:16s} bbox={bboxes[name]}")

    body_box = bboxes["body_torso"]
    chin_y = face_box[3]
    neck_y = body_box[1]
    landmarks = {
        "canvas": [W, H],
        "face_cx": face_cx,
        "face_cy": face_cy,
        "neck_pivot": [face_cx, int(round(chin_y - 10))],
        "body_pivot": [face_cx, int(round(body_box[1] + 0.45 * (body_box[3] - body_box[1])))],
        "shoulder_R_pivot": sh_R_pivot,
        "shoulder_L_pivot": sh_L_pivot,
        "elbow_R_pivot": el_R_pivot,
        "elbow_L_pivot": el_L_pivot,
        "wrist_R_pivot": wr_R_pivot,
        "wrist_L_pivot": wr_L_pivot,
        "bboxes": bboxes,
        "neck_top_y": neck_y,
        "chin_y": chin_y,
    }
    (PARTS / "landmarks.json").write_text(json.dumps(landmarks, indent=2) + "\n", encoding="utf-8")

    # 1. Reassembled neutral check with strict rig draw order
    draw_order = [
        ("back_hair", 1.0),
        ("halo", 1.0),
        ("arm_R_upper", 1.0),
        ("arm_L_upper", 1.0),
        ("body_torso", 1.0),
        ("hand_R_open", 1.0),
        ("hand_L_open", 1.0),
        ("arm_R_lower", 1.0),
        ("arm_L_lower", 1.0),
        ("head_face", 1.0),
        ("blush", 0.35),
        ("nose", 1.0),
        ("eye_L_sclera", 1.0),
        ("eye_R_sclera", 1.0),
        ("eye_L_iris", 1.0),
        ("eye_R_iris", 1.0),
        ("eye_L_lashes", 1.0),
        ("eye_R_lashes", 1.0),
        ("mouth_closed", 1.0),
        ("brow_L", 1.0),
        ("brow_R", 1.0),
        ("front_hair", 1.0),
        *([("headband_ribbon", 1.0)] if headband is not None else []),
    ]

    comp = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    for name, op in draw_order:
        arr = parts_map[name].copy()
        if op < 1.0:
            arr[:, :, 3] = (arr[:, :, 3].astype(np.float32) * op).astype(np.uint8)
        comp = Image.alpha_composite(comp, Image.fromarray(arr, "RGBA"))

    comp_point = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    for name, op in draw_order:
        key = "hand_R_point" if name == "hand_R_open" else "hand_L_point" if name == "hand_L_open" else name
        arr = parts_map[key].copy()
        if key == "front_hair":
            arr[:, :, 3] = (arr[:, :, 3].astype(np.float32) * 0.25).astype(np.uint8)
        elif key == "mouth_closed":
            arr = parts_map["mouth_open"].copy()
        elif op < 1.0:
            arr[:, :, 3] = (arr[:, :, 3].astype(np.float32) * op).astype(np.uint8)
        comp_point = Image.alpha_composite(comp_point, Image.fromarray(arr, "RGBA"))

    VERIFY.mkdir(parents=True, exist_ok=True)
    panels = [
        ("Original NB3 Master", master),
        ("26-Layer Reassembled (Neutral)", comp),
        ("Open Mouth + Pointing Hands", comp_point),
    ]
    out = Image.new("RGB", (W * 3, H), (235, 240, 248))
    draw = ImageDraw.Draw(out)
    for idx, (label, layer) in enumerate(panels):
        cell = Image.new("RGBA", (W, H), (235, 240, 248, 255))
        cell = Image.alpha_composite(cell, layer).convert("RGB")
        out.paste(cell, (idx * W, 0))
        draw.rectangle([idx * W + 20, 20, idx * W + 620, 74], fill=(28, 34, 46))
        draw.text((idx * W + 36, 36), label, fill=(255, 255, 255))

    out.resize((W * 3 // 2, H // 2), Image.LANCZOS).save(VERIFY / "01_reassembled_neutral.png", "PNG")
    print("Saved", VERIFY / "01_reassembled_neutral.png")

    # 2. Arms & joint pivots verification sheet
    crop_box = (360, 620, 1304, 1520)  # 944 x 900 around torso & arms
    cw, ch = crop_box[2] - crop_box[0], crop_box[3] - crop_box[1]
    sheet = Image.new("RGB", (cw * 2, ch * 2), (235, 240, 248))
    sdraw = ImageDraw.Draw(sheet)

    def composite_crop(layer_names: list[str]) -> Image.Image:
        buf = Image.new("RGBA", (W, H), (235, 240, 248, 255))
        for n in layer_names:
            buf = Image.alpha_composite(buf, Image.fromarray(parts_map[n], "RGBA"))
        return buf.crop(crop_box).convert("RGB")

    # Quadrant 1: Reassembled arms + pivot crosshairs
    q1 = composite_crop(["arm_R_upper", "arm_L_upper", "body_torso", "hand_R_open", "hand_L_open", "arm_R_lower", "arm_L_lower"])
    q1_draw = ImageDraw.Draw(q1)
    for pt, color, lbl in [
        (sh_R_pivot, (220, 40, 40), "shR"),
        (sh_L_pivot, (220, 40, 40), "shL"),
        (el_R_pivot, (20, 145, 45), "elR"),
        (el_L_pivot, (20, 145, 45), "elL"),
        (wr_R_pivot, (30, 90, 230), "wrR"),
        (wr_L_pivot, (30, 90, 230), "wrL"),
    ]:
        draw_crosshair(q1_draw, pt[0] - crop_box[0], pt[1] - crop_box[1], color, lbl)

    q2 = composite_crop(["body_torso"])
    q3 = composite_crop(["arm_R_upper", "arm_L_upper", "hand_R_open", "hand_L_open"])
    q4 = composite_crop(["arm_R_lower", "arm_L_lower", "hand_R_point", "hand_L_point"])

    quads = [
        (0, 0, "Pivots & Draw Order Check", q1),
        (cw, 0, "Armless Torso Only", q2),
        (0, ch, "Upper Sleeves + Open Hands", q3),
        (cw, ch, "Lower Sleeves + Pointing Hands", q4),
    ]
    for qx, qy, title, img in quads:
        sheet.paste(img, (qx, qy))
        sdraw.rectangle([qx + 16, qy + 16, qx + 380, qy + 52], fill=(24, 28, 38))
        sdraw.text((qx + 28, qy + 27), title, fill=(255, 255, 255))
        sdraw.rectangle([qx, qy, qx + cw - 1, qy + ch - 1], outline=(180, 190, 205), width=2)

    sheet.save(VERIFY / "02_arms_landmarks.png", "PNG")
    print("Saved", VERIFY / "02_arms_landmarks.png")

    # 3. Quick raw visual check of key expression overlays composited on Arona's face
    f_box = (600, 220, 1064, 710)
    fcw, fch = f_box[2] - f_box[0], f_box[3] - f_box[1]
    e_cases = [
        ("angry puff+gloom", ["head_face", "cheek_puff", "nose", "eye_L_sclera", "eye_R_sclera", "eye_L_iris", "eye_R_iris", "eye_L_lashes", "eye_R_lashes", "mouth_wobble", "brow_L", "brow_R", "front_hair"]),
        ("circle eyes (surprised)", ["head_face", "nose", "eye_L_circle", "eye_R_circle", "mouth_open", "brow_L", "brow_R", "front_hair"]),
        ("starEyes + blush", ["head_face", "blush", "nose", "eye_L_sclera", "eye_R_sclera", "eye_L_iris", "eye_R_iris", "eye_L_star", "eye_R_star", "eye_L_lashes", "eye_R_lashes", "mouth_closed", "brow_L", "brow_R", "front_hair"]),
        ("jitome + gloom", ["head_face", "nose", "eye_L_sclera", "eye_R_sclera", "eye_L_iris", "eye_R_iris", "eye_L_jitome", "eye_R_jitome", "mouth_closed", "brow_L", "brow_R", "fx_gloom", "front_hair"]),
        ("cry + sad tears", ["head_face", "blush", "nose", "eye_L_sclera", "eye_R_sclera", "eye_L_iris", "eye_R_iris", "eye_L_tears_sad", "eye_R_tears_sad", "eye_L_tears_cry", "eye_R_tears_cry", "eye_L_lashes", "eye_R_lashes", "mouth_wobble", "brow_L", "brow_R", "front_hair"]),
        ("sweat + relaxed", ["head_face", "blush", "nose", "eye_L_sclera", "eye_R_sclera", "eye_L_iris", "eye_R_iris", "eye_L_relaxed", "eye_R_relaxed", "mouth_closed", "brow_L", "brow_R", "front_hair", "fx_sweat"]),
        ("smileArc + blush", ["head_face", "blush", "nose", "eye_L_smile_arc", "eye_R_smile_arc", "mouth_open", "brow_L", "brow_R", "front_hair"]),
        ("hau + spiral (R)", ["head_face", "blush", "nose", "eye_L_hau", "eye_R_spiral", "mouth_wobble", "brow_L", "brow_R", "front_hair"]),
    ]
    esheet = Image.new("RGB", (fcw * 4, fch * 2), (235, 240, 248))
    edraw = ImageDraw.Draw(esheet)
    for idx, (lbl, layers) in enumerate(e_cases):
        ebuf = Image.new("RGBA", (W, H), (235, 240, 248, 255))
        for n in ["back_hair", "body_torso"] + layers + (["headband_ribbon"] if headband is not None else []):
            arr = parts_map[n]
            if n == "eye_L_jitome" or n == "eye_R_jitome":
                pass
            ebuf = Image.alpha_composite(ebuf, Image.fromarray(arr, "RGBA"))
        cell = ebuf.crop(f_box).convert("RGB")
        gx, gy = (idx % 4) * fcw, (idx // 4) * fch
        esheet.paste(cell, (gx, gy))
        edraw.rectangle([gx + 8, gy + 8, gx + 240, gy + 36], fill=(24, 28, 38))
        edraw.text((gx + 16, gy + 15), lbl, fill=(255, 255, 255))
        edraw.rectangle([gx, gy, gx + fcw - 1, gy + fch - 1], outline=(185, 195, 210), width=2)
    esheet.save(VERIFY / "03_expression_overlays.png", "PNG")
    print("Saved", VERIFY / "03_expression_overlays.png")


if __name__ == "__main__":
    main()
