#!/usr/bin/env python3
"""Handedness QA: render each hand state (relaxed / palm / point, both sides) at its own pose big, crop the hand,
and (optionally, --vlm) ask Gemini whether it is a LEFT or RIGHT hand, palm or back, thumb side.
Writes verify*/hands_check_<name>.png and prints one line per crop.

Expected for a hand drawn on the viewer-LEFT side of the image (character's RIGHT hand) seen palm-forward:
  fingers up  -> thumb on the image RIGHT (toward the body midline);  fingers down -> thumb on the image LEFT (outer).
The mirror holds for the viewer-RIGHT (character's LEFT) hand."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402
from render_pose_sheet import load_texture, render_pose  # noqa: E402

V = charcfg.VERIFY
GEMINI_BIN = os.environ.get("GEMINI_API_BIN", "gemini-api")
if "--vlm" in sys.argv and not shutil.which(GEMINI_BIN):
    sys.exit(f"check_hands.py --vlm: '{GEMINI_BIN}' not found on PATH. --vlm is optional (and a VLM is unreliable on "
             "left/right hands anyway); drop the flag to just write the crops, or set GEMINI_API_BIN=<path>.")
if "--vlm" in sys.argv and not os.environ.get("GEMINI_API_KEY"):
    sys.exit("check_hands.py --vlm: set GEMINI_API_KEY (the gemini-api CLI reads it from the environment).")
tex = load_texture(charcfg.DIST / f"{charcfg.NAME}.model3.json")
poses = json.loads((V / "purismcore_poses.json").read_text("utf-8"))["poses"]
W, H, SC = 1800, 2600, 1800.0
CX, CY = W / 2, H / 2
cases = [  # (label, pose, drawable, side, expect)
    ("R relaxed (rest)", "neutral", "hand_R_open", "R"), ("L relaxed (rest)", "neutral", "hand_L_open", "L"),
    ("R palm (wave)", "hand_wave_peak", "hand_R_palm", "R"), ("L palm (wave_left)", "hand_wave_left_peak", "hand_L_palm", "L"),
    ("R point", "pointing_peak", "hand_R_point", "R"), ("L point", "pointing_left_peak", "hand_L_point", "L"),
]
crops = []
for label, pose, did, side in cases:
    fr = poses[pose]
    im = render_pose(fr, tex, W, H, cx_px=CX, cy_px=CY, scale_px=SC)
    bg = Image.new("RGBA", (W, H), (60, 70, 90, 255))
    im = Image.alpha_composite(bg, im).convert("RGB")
    pos = [d for d in fr["drawables"] if d["id"] == did][0]["positions"]
    xs, ys = pos[0::2], pos[1::2]
    x0, x1 = CX + min(xs) * SC, CX + max(xs) * SC
    y0, y1 = CY - max(ys) * SC, CY - min(ys) * SC
    pad = 90
    c = im.crop((int(x0 - pad), int(y0 - pad), int(x1 + pad), int(y1 + pad)))
    c = c.resize((int(c.width * 700 / max(c.size)), int(c.height * 700 / max(c.size))), Image.LANCZOS)
    p = V / f"hand_crop_{did}_{pose}.png"
    c.save(p)
    crops.append((label, p, c))
    if "--vlm" in sys.argv:
        q = (f"Anime character hand crop. This hand belongs to the character's {'RIGHT' if side == 'R' else 'LEFT'} arm "
             f"(it is on the {'left' if side == 'R' else 'right'} half of the image because she faces the viewer). "
             "Answer in exactly 3 short lines: (1) palm side or back of hand visible? (2) where is the thumb "
             "(left or right of the image, or not visible)? (3) anatomically, is the drawn hand a left hand or a right hand?")
        out = subprocess.run([GEMINI_BIN, "analyze", "-i", str(p), q], capture_output=True, text=True, env=os.environ).stdout.strip().splitlines()
        print(label, "|", " / ".join(l.strip() for l in out if l.strip() and not l.startswith("Analyzing")))
sheet = Image.new("RGB", (3 * 700, 2 * 700), (0, 0, 0))
d = ImageDraw.Draw(sheet)
for i, (label, p, c) in enumerate(crops):
    sheet.paste(c, ((i % 3) * 700, (i // 3) * 700))
    d.rectangle([(i % 3) * 700, (i // 3) * 700, (i % 3) * 700 + 260, (i // 3) * 700 + 18], fill=(0, 0, 0))
    d.text(((i % 3) * 700 + 4, (i // 3) * 700 + 3), label, fill=(255, 255, 255))
sheet.save(V / "hands_check.png")
print("saved", V / "hands_check.png")
