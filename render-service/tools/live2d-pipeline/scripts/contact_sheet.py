#!/usr/bin/env python3
"""contact_sheet.py out.png cols cellw file1 file2 ... : composite RGBA files on a light bg in a grid with labels."""
import sys
from PIL import Image, ImageDraw
out, cols, cw = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
files = sys.argv[4:]
cells = []
for f in files:
    im = Image.open(f).convert("RGBA")
    ch = int(cw * im.height / im.width)
    bg = Image.new("RGBA", im.size, (200, 215, 235, 255))
    # checker-ish bg: flat mid-grey blue so both dark and light parts are visible
    cells.append((f.split("/")[-1], Image.alpha_composite(bg, im).convert("RGB").resize((cw, ch), Image.LANCZOS)))
rows = (len(cells) + cols - 1) // cols
ch = max(c.height for _, c in cells)
sheet = Image.new("RGB", (cols * cw, rows * ch), (255, 255, 255))
d = ImageDraw.Draw(sheet)
for i, (n, c) in enumerate(cells):
    x, y = (i % cols) * cw, (i // cols) * ch
    sheet.paste(c, (x, y)); d.rectangle([x, y, x + 260, y + 16], fill=(0, 0, 0)); d.text((x + 3, y + 2), n, fill=(255, 255, 255))
sheet.save(out)
