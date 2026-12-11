#!/usr/bin/env python3
"""Fit a Banana-generated hand crop (on green) back into the 1664x2496 part canvas.

Usage: fit_hand.py <gen.png> <in_ref.png> <out_part.png> --old-hand <clean/hand_R_open.png> --lower <clean/arm_R_lower.png> [--box x0 y0 x1 y1] [--mirror-cx 832]
The generated crop was made from `in_ref` (the BOX of the canvas, upscaled to 800x800 on pure green).
 1. resize gen -> ref size, register to ref with a sleeve(blue/white-cuff) mask search (shift + tiny scale)
 2. chroma-key the green, despill
 3. inside the lower-arm (sleeve) mask keep the OLD hand pixels (wrist stub under the cuff); outside use the NEW hand
 4. paste into full canvas, save RGBA
"""
import argparse
import numpy as np
from PIL import Image, ImageFilter

def key_green(rgb: np.ndarray) -> np.ndarray:
    r, g, b = [rgb[..., i].astype(np.float32) for i in range(3)]
    d = g - np.maximum(r, b)
    a = np.clip((150.0 - d) / 90.0, 0.0, 1.0)  # d<=60 -> 1 ; d>=150 -> 0
    # The Banana JPEG leaves chroma speckle along the key edge (ragged fingers): median-denoise the matte, then
    # re-sharpen the soft zone so outlines stay crisp instead of fraying.
    m = Image.fromarray((a * 255).astype(np.uint8), "L").filter(ImageFilter.MedianFilter(5)).filter(ImageFilter.GaussianBlur(0.7))
    a = np.array(m, dtype=np.float32) / 255.0
    return np.clip((a - 0.30) / 0.45, 0.0, 1.0)

def despill(rgb: np.ndarray, a: np.ndarray) -> np.ndarray:
    out = rgb.astype(np.float32).copy()
    r, g, b = out[..., 0], out[..., 1], out[..., 2]
    lim = np.maximum(r, b)
    out[..., 1] = np.minimum(g, lim)
    return out

SLEEVE_MODE = "blue"  # "blue" (Arona cyan sleeve) | "dark" (Plana black jacket sleeve)


def sleeve_mask(rgb: np.ndarray) -> np.ndarray:
    r, g, b = [rgb[..., i].astype(np.float32) for i in range(3)]
    if SLEEVE_MODE == "dark":
        mx = np.maximum(np.maximum(r, g), b)
        mn = np.minimum(np.minimum(r, g), b)
        return (((r + g + b) / 3.0) < 95) & ((mx - mn) < 35)
    return ((b - r) > 40) & ((g - np.maximum(r, b)) < 20)

def register(gen_rgb: np.ndarray, ref_rgb: np.ndarray):
    """brute-force shift/scale of gen to ref based on sleeve masks; returns (scale, dx, dy)."""
    ref_m = sleeve_mask(ref_rgb)
    H, W = ref_m.shape
    gm_img = Image.fromarray((sleeve_mask(gen_rgb) * 255).astype(np.uint8))
    best = (-1, 1.0, 0, 0)
    for s in (0.97, 0.98, 0.99, 1.0, 1.01, 1.02, 1.03):
        sz = int(round(W * s))
        g = np.array(gm_img.resize((sz, sz), Image.BILINEAR)) > 127
        # center-anchored canvas
        for dy in range(-24, 25, 2):
            for dx in range(-24, 25, 2):
                canvas = np.zeros((H, W), bool)
                ox = (W - sz) // 2 + dx
                oy = (H - sz) // 2 + dy
                xs0, ys0 = max(0, ox), max(0, oy)
                xs1, ys1 = min(W, ox + sz), min(H, oy + sz)
                if xs1 <= xs0 or ys1 <= ys0:
                    continue
                canvas[ys0:ys1, xs0:xs1] = g[ys0 - oy:ys1 - oy, xs0 - ox:xs1 - ox]
                inter = (canvas & ref_m).sum()
                union = (canvas | ref_m).sum()
                iou = inter / max(union, 1)
                if iou > best[0]:
                    best = (iou, s, dx, dy)
    return best

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("gen"); ap.add_argument("ref"); ap.add_argument("out")
    ap.add_argument("--old-hand", required=True); ap.add_argument("--lower", required=True)
    ap.add_argument("--box", nargs=4, type=int, default=[330, 1100, 730, 1500])
    ap.add_argument("--mirror-cx", type=float, default=None, help="mirror final canvas part around this x (for the other hand)")
    ap.add_argument("--grow", type=int, default=3, help="px of sleeve mask dilation where old hand pixels are kept")
    ap.add_argument("--no-register", action="store_true")
    ap.add_argument("--sleeve", choices=["blue", "dark"], default="blue")
    a = ap.parse_args()
    global SLEEVE_MODE
    SLEEVE_MODE = a.sleeve

    x0, y0, x1, y1 = a.box
    ref = np.array(Image.open(a.ref).convert("RGB"))
    H, W = ref.shape[:2]
    gen_im = Image.open(a.gen).convert("RGB").resize((W, H), Image.LANCZOS)
    gen = np.array(gen_im)
    if a.no_register:
        s, dx, dy, iou = 1.0, 0, 0, -1
    else:
        iou, s, dx, dy = register(gen, ref)
    print(f"register: iou={iou:.4f} scale={s} dx={dx} dy={dy}")
    sz = int(round(W * s))
    g = gen_im.resize((sz, sz), Image.LANCZOS)
    canvas = Image.new("RGB", (W, H), (0, 255, 0))
    canvas.paste(g, ((W - sz) // 2 + dx, (H - sz) // 2 + dy))
    gen = np.array(canvas)

    alpha = key_green(gen)
    rgb = despill(gen, alpha)
    new = np.dstack([rgb, alpha * 255.0]).astype(np.float32)   # crop-res (800) RGBA

    # to native crop res
    cw, ch = x1 - x0, y1 - y0
    new_native = np.array(Image.fromarray(np.clip(new, 0, 255).astype(np.uint8), "RGBA").resize((cw, ch), Image.LANCZOS)).astype(np.float32)

    full_old = np.array(Image.open(a.old_hand).convert("RGBA")).astype(np.float32)
    lower = np.array(Image.open(a.lower).convert("RGBA"))[..., 3]
    old = full_old[y0:y1, x0:x1]
    lm = (lower[y0:y1, x0:x1] > 8)
    lm_im = Image.fromarray((lm * 255).astype(np.uint8), "L").filter(ImageFilter.MaxFilter(2 * a.grow + 1))
    lm_soft = np.array(lm_im.filter(ImageFilter.GaussianBlur(1.2)), dtype=np.float32)[..., None] / 255.0

    # new hand must not include sleeve pixels: outside the sleeve mask, kill remaining sleeve-colour pixels
    nrgb = new_native[..., :3].astype(np.uint8)
    sm = sleeve_mask(nrgb)
    sm = np.array(Image.fromarray((sm * 255).astype(np.uint8), "L").filter(ImageFilter.MaxFilter(5))) > 127
    new_native[sm, 3] = 0

    # premultiplied blend: inside sleeve region -> old hand, else new hand
    na = new_native[..., 3:4] / 255.0
    oa = old[..., 3:4] / 255.0
    w = lm_soft
    pa = oa * w + na * (1 - w)
    prgb = (old[..., :3] * oa * w + new_native[..., :3] * na * (1 - w))
    rgb_out = np.where(pa > 1e-4, prgb / np.maximum(pa, 1e-4), 0)
    out_crop = np.dstack([rgb_out, pa * 255.0])
    out_crop[out_crop[..., 3] < 12, 3] = 0

    full = np.zeros((2496, 1664, 4), np.float32)
    full[y0:y1, x0:x1] = out_crop
    out = Image.fromarray(np.clip(full, 0, 255).astype(np.uint8), "RGBA")
    if a.mirror_cx is not None:
        out = out.transpose(Image.FLIP_LEFT_RIGHT)  # mirror around canvas centre (cx=832 == W/2)
        assert abs(a.mirror_cx - 832) < 1e-6, "mirror only about canvas centre"
    out.save(a.out)
    ys, xs = np.where(np.array(out)[..., 3] > 12)
    print("saved", a.out, "bbox", xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)

if __name__ == "__main__":
    main()
