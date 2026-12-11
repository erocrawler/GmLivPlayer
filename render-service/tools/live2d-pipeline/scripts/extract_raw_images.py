#!/usr/bin/env python3
"""Extract all generated image blocks from a gemini-api --raw-response JSON."""

import argparse
import base64
import io
import json
from pathlib import Path
import numpy as np
from PIL import Image


def collect_images(node, out):
    """Recursively collect (mime_type, raw_bytes) image blocks from API JSON."""
    if isinstance(node, dict):
        # Interactions API content block: {"type": "image", "data": "...", "mime_type": "..."}
        if node.get("type") == "image" and isinstance(node.get("data"), str) and len(node["data"]) > 64:
            out.append((node.get("mime_type", "image/png"), base64.b64decode(node["data"])))
            return
        # generateContent inlineData
        inline = node.get("inlineData") or node.get("inline_data")
        if isinstance(inline, dict) and isinstance(inline.get("data"), str):
            out.append((inline.get("mimeType") or inline.get("mime_type") or "image/png", base64.b64decode(inline["data"])))
            return
        for v in node.values():
            collect_images(v, out)
    elif isinstance(node, list):
        for item in node:
            collect_images(item, out)


def collect_texts(node, out):
    """Collect any text blocks returned alongside images."""
    if isinstance(node, dict):
        if node.get("type") == "text" and isinstance(node.get("text"), str):
            out.append(node["text"])
            return
        for v in node.values():
            collect_texts(v, out)
    elif isinstance(node, list):
        for item in node:
            collect_texts(item, out)


def analyze_and_save(raw_bytes: bytes, out_path: Path):
    im = Image.open(io.BytesIO(raw_bytes))
    rgba = im.convert("RGBA")
    arr = np.array(rgba)
    a = arr[:, :, 3]
    total = a.size
    zero = int((a == 0).sum())
    part = int(((a > 0) & (a < 255)).sum())
    full = int((a == 255).sum())
    ys, xs = np.where(a >= 12)
    bbox = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1) if len(xs) else None
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rgba.save(out_path, "PNG")
    print(
        f"Saved {out_path} | src_fmt={im.format} mode={im.mode} size={im.size} | "
        f"alpha0={zero*100/total:.2f}% part={part*100/total:.2f}% opaque={full*100/total:.2f}% | bbox={bbox}"
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("raw_json", type=Path)
    ap.add_argument("out_prefix", type=Path, help="Prefix path without .png (or exact .png with --single)")
    ap.add_argument("--single", action="store_true", help="Save first image directly to out_prefix (.png)")
    args = ap.parse_args()

    doc = json.loads(args.raw_json.read_text("utf-8"))
    texts = []
    collect_texts(doc, texts)
    if texts:
        print("Texts:", " | ".join(t[:120] for t in texts))
    imgs = []
    collect_images(doc, imgs)
    print(f"Extracted {len(imgs)} image(s) from {args.raw_json.name} (status={doc.get('status')}, id={doc.get('id')})")
    if not imgs:
        print("Raw keys:", list(doc.keys()))
        raise SystemExit(1)

    if args.single:
        out_p = args.out_prefix if args.out_prefix.suffix == ".png" else Path(str(args.out_prefix) + ".png")
        analyze_and_save(imgs[0][1], out_p)
        if len(imgs) > 1:
            for idx, (_, raw) in enumerate(imgs[1:], 1):
                analyze_and_save(raw, Path(f"{out_p.with_suffix('')}_extra{idx}.png"))
    else:
        stem = str(args.out_prefix.with_suffix(""))
        for idx, (_, raw) in enumerate(imgs):
            analyze_and_save(raw, Path(f"{stem}_{idx}.png"))


if __name__ == "__main__":
    main()
