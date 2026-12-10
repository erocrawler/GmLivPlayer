#!/usr/bin/env python3
"""Synthesise a minimal, artwork-free test character for the Live2D pipeline.

Writes  <work>/parts_synthetic/clean/<part>.png  (50 full-canvas RGBA parts, flat colours / simple geometry)
and     <work>/parts_synthetic/landmarks.json    (canvas, pivots, tight per-part bboxes)
matching configs/synthetic.json (the full standard rig, including the optional headband).

Nothing here is derived from any copyrighted character: every part is a rectangle, ellipse or line drawn from the
numbers below. It exists so the post-split half of the pipeline (build_live2d -> compile_motions -> make_config ->
validate_motions -> verify_purismcore) can be exercised on a clean machine with no artwork, no gemini-api, no API key.

usage: make_synthetic_character.py <work_dir>        (LIVE2D_WORK for the pipeline scripts should be the same dir)
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

W, H = 832, 1248          # 2:3 canvas, half the size of the real characters' 1664x2496
CX = W // 2

# name -> (kind, (x0, y0, x1, y1), RGBA colour).  kinds: rect | ell | ring
# Eye parts exist for the left (viewer-left, x<CX) and right eye; the right one is mirrored around CX below.
_EYE_L = {
    "eye_L_sclera":    ("ell", (364, 238, 396, 258), (250, 250, 250, 255)),
    "eye_L_iris":      ("ell", (372, 237, 394, 258), (60, 110, 220, 255)),
    "eye_L_star":      ("ell", (372, 240, 394, 254), (250, 220, 60, 255)),
    "eye_L_tears_sad": ("ell", (366, 249, 394, 262), (150, 200, 250, 255)),
    "eye_L_tears_cry": ("ell", (366, 252, 393, 280), (120, 180, 250, 255)),
    "eye_L_lashes":    ("rect", (352, 231, 400, 236), (30, 30, 40, 255)),
    "eye_L_relaxed":   ("rect", (356, 231, 400, 237), (40, 40, 60, 255)),
    "eye_L_jitome":    ("rect", (355, 230, 400, 242), (70, 70, 90, 255)),
    "eye_L_circle":    ("ring", (365, 240, 394, 256), (30, 30, 40, 255)),
    "eye_L_smile_arc": ("rect", (363, 242, 396, 248), (30, 30, 40, 255)),
    "eye_L_hau":       ("rect", (366, 242, 390, 256), (60, 60, 80, 255)),
    "eye_L_spiral":    ("ring", (366, 240, 394, 256), (90, 40, 140, 255)),
}

PARTS = {
    "back_hair":        ("ell", (165, 102, 648, 772), (170, 190, 230, 255)),
    "halo":             ("ring", (336, 40, 496, 100), (250, 120, 150, 255)),
    "arm_R_upper":      ("rect", (266, 341, 356, 558), (60, 70, 120, 255)),
    "arm_L_upper":      ("rect", (475, 341, 567, 558), (60, 70, 120, 255)),
    "body_torso":       ("rect", (237, 289, 590, 1226), (230, 230, 240, 255)),
    "hand_R_open":      ("rect", (215, 644, 280, 755), (250, 215, 195, 255)),
    "hand_R_point":     ("rect", (218, 644, 280, 748), (250, 200, 180, 255)),
    "hand_R_palm":      ("rect", (196, 644, 280, 760), (250, 225, 205, 255)),
    "hand_L_open":      ("rect", (552, 644, 616, 755), (250, 215, 195, 255)),
    "hand_L_point":     ("rect", (552, 644, 614, 748), (250, 200, 180, 255)),
    "hand_L_palm":      ("rect", (552, 644, 636, 760), (250, 225, 205, 255)),
    "arm_R_lower":      ("rect", (219, 482, 341, 714), (80, 90, 150, 255)),
    "arm_L_lower":      ("rect", (491, 482, 613, 714), (80, 90, 150, 255)),
    "head_face":        ("ell", (342, 126, 490, 312), (252, 226, 208, 255)),
    "blush":            ("ell", (366, 260, 467, 268), (250, 150, 160, 200)),
    "cheek_puff":       ("ell", (368, 276, 464, 302), (252, 210, 195, 255)),
    "nose":             ("ell", (412, 263, 418, 271), (225, 170, 150, 255)),
    **_EYE_L,
    "mouth_closed":     ("rect", (411, 286, 420, 290), (150, 60, 70, 255)),
    "mouth_wobble":     ("rect", (404, 286, 428, 291), (150, 60, 70, 255)),
    "mouth_open":       ("ell", (403, 280, 429, 298), (190, 70, 90, 255)),
    "brow_L":           ("rect", (360, 212, 400, 218), (90, 70, 80, 255)),
    "brow_R":           ("rect", (431, 212, 472, 219), (90, 70, 80, 255)),
    "fx_gloom":         ("rect", (342, 129, 489, 279), (40, 40, 90, 120)),
    "front_hair":       ("rect", (296, 110, 500, 190), (170, 190, 230, 255)),
    "fx_sweat":         ("ell", (349, 202, 363, 230), (150, 210, 250, 255)),
    "headband_ribbon":  ("rect", (235, 14, 460, 60), (30, 30, 40, 255)),
}
# derive the right-eye parts by mirroring the left ones around the face axis
for _n, (_k, (_x0, _y0, _x1, _y1), _c) in list(_EYE_L.items()):
    PARTS[_n.replace("eye_L_", "eye_R_")] = (_k, (2 * CX - _x1, _y0, 2 * CX - _x0, _y1), _c)


def draw_part(kind, box, colour):
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    x0, y0, x1, y1 = box
    if kind == "rect":
        d.rectangle((x0, y0, x1 - 1, y1 - 1), fill=colour)
    elif kind == "ell":
        d.ellipse((x0, y0, x1 - 1, y1 - 1), fill=colour)
    elif kind == "ring":
        d.ellipse((x0, y0, x1 - 1, y1 - 1), outline=colour, width=max(2, min(x1 - x0, y1 - y0) // 6))
    else:
        raise ValueError(kind)
    return im


def tight_bbox(im):
    bb = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    assert bb, "empty part"
    return list(bb)


def main(work):
    work = Path(work)
    clean = work / "parts_synthetic" / "clean"
    clean.mkdir(parents=True, exist_ok=True)
    bboxes = {}
    for name, (kind, box, colour) in PARTS.items():
        im = draw_part(kind, box, colour)
        im.save(clean / f"{name}.png", "PNG")
        bboxes[name] = tight_bbox(im)
    cfg = json.loads((Path(__file__).resolve().parent.parent / "configs" / "synthetic.json").read_text("utf-8"))
    spec_names = [n for n, _, _ in cfg["part_specs"]]
    missing = sorted(set(spec_names) - set(PARTS))
    extra = sorted(set(PARTS) - set(spec_names))
    assert not missing and not extra, f"synthetic parts and configs/synthetic.json disagree: missing={missing} extra={extra}"
    landmarks = {
        "canvas": [W, H],
        "face_cx": CX, "face_cy": 219,
        "neck_pivot": [CX, 307], "body_pivot": [CX, 711],
        "shoulder_R_pivot": [340, 360], "shoulder_L_pivot": [492, 360],
        "elbow_R_pivot": [305, 520], "elbow_L_pivot": [526, 520],
        "wrist_R_pivot": [258, 680], "wrist_L_pivot": [573, 680],
        "bboxes": bboxes,
        "neck_top_y": 289, "chin_y": 312,
    }
    (work / "parts_synthetic" / "landmarks.json").write_text(json.dumps(landmarks, indent=1) + "\n", "utf-8")
    print(f"synthetic character: {len(PARTS)} parts, canvas {W}x{H} -> {work / 'parts_synthetic'}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
