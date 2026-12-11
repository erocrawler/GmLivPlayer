#!/usr/bin/env python3
"""Large zoomed renders of the key hand poses (PurismCore-evaluated, software rasterised) for visual QA.
Writes verify/peaks_<name>.png (left/right wave & pointing peaks side by side, upper body) and a rest-pose hand crop."""
import json
import sys
from pathlib import Path
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402
from render_pose_sheet import load_texture, render_pose, paste_cell  # noqa: E402

V = charcfg.VERIFY
tex = load_texture(charcfg.DIST / f"{charcfg.NAME}.model3.json")
poses = json.loads((V / "purismcore_poses.json").read_text("utf-8"))["poses"]
W, H = 640, 640
cells = [("hand_wave_peak", 0.80), ("hand_wave_peak2", 0.80), ("pointing_peak", 0.80), ("hand_wave_left_peak", 0.20), ("pointing_left_peak", 0.20), ("neutral", 0.80)]
sheet = Image.new("RGB", (W * 3, H * 2), (235, 240, 248))
d = ImageDraw.Draw(sheet)
for i, (n, cxf) in enumerate(cells):
    if n not in poses:
        continue
    im = render_pose(poses[n], tex, W, H, cx_px=W * cxf, cy_px=H * (1.12 if n != "neutral" else 1.62), scale_px=W * 1.25)
    paste_cell(sheet, d, im, (i % 3) * W, (i // 3) * H, W, H, n)
sheet.save(V / "peaks_zoom.png")
print("saved", V / "peaks_zoom.png")
