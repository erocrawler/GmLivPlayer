#!/usr/bin/env python3
"""Software-rasterize PurismCore-evaluated Arona motion strips, joint close-ups, and pose sheets."""

import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
import charcfg  # noqa: E402
ROOT = charcfg.ROOT
VERIFY = charcfg.VERIFY
DIST = charcfg.DIST


def load_texture(model3_path: Path) -> np.ndarray:
    m3 = json.loads(model3_path.read_text("utf-8"))
    tex_path = model3_path.parent / m3["FileReferences"]["Textures"][0]
    return np.array(Image.open(tex_path).convert("RGBA"), dtype=np.float32) / 255.0


def rasterize_drawable_into(
    buf_rgba: np.ndarray,
    tex: np.ndarray,
    positions: list[float],
    uvs: list[float],
    indices: list[int],
    opacity: float,
    out_w: int,
    out_h: int,
    cx_px: float,
    cy_px: float,
    scale_px: float,
    mask_buf: np.ndarray | None = None,
    alpha_only: bool = False,
) -> None:
    if opacity <= 1e-4:
        return
    th, tw, _ = tex.shape
    pts_x = np.array(positions[0::2], dtype=np.float64) * scale_px + cx_px
    pts_y = -np.array(positions[1::2], dtype=np.float64) * scale_px + cy_px
    us = np.array(uvs[0::2], dtype=np.float64) * (tw - 1)
    vs = (1.0 - np.array(uvs[1::2], dtype=np.float64)) * (th - 1)

    for k in range(0, len(indices), 3):
        i0, i1, i2 = indices[k], indices[k + 1], indices[k + 2]
        x0, y0 = pts_x[i0], pts_y[i0]
        x1, y1 = pts_x[i1], pts_y[i1]
        x2, y2 = pts_x[i2], pts_y[i2]

        bx0 = max(0, int(np.floor(min(x0, x1, x2))))
        by0 = max(0, int(np.floor(min(y0, y1, y2))))
        bx1 = min(out_w - 1, int(np.ceil(max(x0, x1, x2))))
        by1 = min(out_h - 1, int(np.ceil(max(y0, y1, y2))))
        if bx1 < bx0 or by1 < by0:
            continue

        denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(denom) < 1e-9:
            continue

        px = np.arange(bx0, bx1 + 1, dtype=np.float64)[None, :] + 0.5
        py = np.arange(by0, by1 + 1, dtype=np.float64)[:, None] + 0.5

        w0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / denom
        w1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / denom
        w2 = 1.0 - w0 - w1

        inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not inside.any():
            continue

        iy, ix = np.where(inside)
        w0i, w1i, w2i = w0[iy, ix], w1[iy, ix], w2[iy, ix]

        su = np.clip(w0i * us[i0] + w1i * us[i1] + w2i * us[i2], 0.0, tw - 1.001)
        sv = np.clip(w0i * vs[i0] + w1i * vs[i1] + w2i * vs[i2], 0.0, th - 1.001)

        ux0 = np.floor(su).astype(np.int32)
        vy0 = np.floor(sv).astype(np.int32)
        fx = (su - ux0)[:, None]
        fy = (sv - vy0)[:, None]

        samp = (
            (1 - fx) * (1 - fy) * tex[vy0, ux0]
            + fx * (1 - fy) * tex[vy0, ux0 + 1]
            + (1 - fx) * fy * tex[vy0 + 1, ux0]
            + fx * fy * tex[vy0 + 1, ux0 + 1]
        )

        py_idx = by0 + iy
        px_idx = bx0 + ix

        if alpha_only:
            buf_rgba[py_idx, px_idx] = np.maximum(buf_rgba[py_idx, px_idx], samp[:, 3])
            continue

        sa = samp[:, 3] * opacity
        if mask_buf is not None:
            sa *= mask_buf[py_idx, px_idx]

        valid = sa > 1e-4
        if not valid.any():
            continue
        py_idx = py_idx[valid]
        px_idx = px_idx[valid]
        sa = sa[valid, None]
        srgb = samp[valid, :3]

        dst_rgb = buf_rgba[py_idx, px_idx, :3]
        dst_a = buf_rgba[py_idx, px_idx, 3:4]
        out_a = sa + dst_a * (1.0 - sa)
        num_rgb = srgb * sa + dst_rgb * dst_a * (1.0 - sa)
        buf_rgba[py_idx, px_idx, :3] = np.where(out_a > 1e-6, num_rgb / np.maximum(out_a, 1e-6), 0.0)
        buf_rgba[py_idx, px_idx, 3:4] = out_a


def render_pose(
    pose_data: dict,
    tex: np.ndarray,
    out_w: int,
    out_h: int,
    cx_px: float,
    cy_px: float,
    scale_px: float,
) -> Image.Image:
    drawables = pose_data["drawables"]
    buf = np.zeros((out_h, out_w, 4), dtype=np.float32)
    order = sorted(range(len(drawables)), key=lambda i: drawables[i]["renderOrder"])

    for idx in order:
        d = drawables[idx]
        if d["opacity"] <= 1e-4:
            continue
        mask_buf = None
        if d["masks"]:
            mask_buf = np.zeros((out_h, out_w), dtype=np.float32)
            for midx in d["masks"]:
                md = drawables[midx]
                rasterize_drawable_into(
                    mask_buf, tex, md["positions"], md["uvs"], md["indices"],
                    1.0, out_w, out_h, cx_px, cy_px, scale_px, alpha_only=True,
                )
        rasterize_drawable_into(
            buf, tex, d["positions"], d["uvs"], d["indices"],
            d["opacity"], out_w, out_h, cx_px, cy_px, scale_px, mask_buf=mask_buf,
        )

    return Image.fromarray(np.clip(buf * 255.0, 0, 255).astype(np.uint8), "RGBA")


def paste_cell(dst: Image.Image, draw: ImageDraw.ImageDraw, img: Image.Image, gx: int, gy: int, w: int, h: int, title: str, sub: str = ""):
    cell = Image.new("RGBA", (w, h), (236, 241, 249, 255))
    cell = Image.alpha_composite(cell, img).convert("RGB")
    dst.paste(cell, (gx, gy))
    draw.rectangle([gx, gy, gx + w - 1, gy + h - 1], outline=(190, 200, 215), width=2)
    draw.rectangle([gx + 6, gy + 6, gx + min(w - 8, 220), gy + 30], fill=(28, 34, 46))
    draw.text((gx + 12, gy + 11), title, fill=(255, 255, 255))
    if sub:
        draw.rectangle([gx + 6, gy + h - 28, gx + w - 6, gy + h - 6], fill=(24, 30, 42))
        draw.text((gx + 10, gy + h - 23), sub, fill=(175, 220, 255))


def main():
    mdata = json.loads((VERIFY / "purismcore_motions.json").read_text("utf-8"))
    pdata = json.loads((VERIFY / "purismcore_poses.json").read_text("utf-8"))
    tex = load_texture(DIST / f"{charcfg.NAME}.model3.json")
    seqs = mdata["sequences"]
    poses = pdata["poses"]

    # 1. Idle Body Sway strip (6 frames across 6.0s)
    idle_frames = seqs["idle"]
    iw, ih = 320, 520
    idle_strip = Image.new("RGB", (iw * len(idle_frames), ih), (235, 240, 248))
    idraw = ImageDraw.Draw(idle_strip)
    for idx, fr in enumerate(idle_frames):
        im = render_pose(fr, tex, iw, ih, cx_px=iw * 0.5, cy_px=ih * 0.50, scale_px=iw * 0.92)
        pr = fr["params"]
        sub = f"BZ={pr.get('ParamBodyAngleZ',0):+.1f} BX={pr.get('ParamBodyAngleX',0):+.1f} Br={pr.get('ParamBreath',0):.2f}"
        paste_cell(idle_strip, idraw, im, idx * iw, 0, iw, ih, f"idle t={fr['t']:.1f}s", sub)
    idle_strip.save(VERIFY / "motion_idle_sway.png", "PNG")
    print("Saved", VERIFY / "motion_idle_sway.png")

    # 2. Hand Wave strip (8 frames + zoomed peak joint inspection row)
    hw_frames = seqs["hand_wave"]
    fw, fh = 280, 460
    nhw = len(hw_frames)
    zw_row_h = 340
    hw_sheet = Image.new("RGB", (fw * nhw, fh + zw_row_h), (235, 240, 248))
    hdraw = ImageDraw.Draw(hw_sheet)
    for idx, fr in enumerate(hw_frames):
        im = render_pose(fr, tex, fw, fh, cx_px=fw * 0.54, cy_px=fh * 0.50, scale_px=fw * 0.86)
        pr = fr["params"]
        sub = f"Sh={pr.get('ParamArmRShoulder',0):+.2f} El={pr.get('ParamArmRElbow',0):+.2f} Wr={pr.get('ParamHandRWrist',0):+.2f}"
        paste_cell(hw_sheet, hdraw, im, idx * fw, 0, fw, fh, f"wave t={fr['t']:.2f}s", sub)

    # 4 large joint close-ups in bottom row centered on raised R shoulder/elbow/wrist/hand (mx~[-0.35..-0.05], my~[+0.15..+0.55])
    zw_w = (fw * nhw) // 4
    zoom_ts = [0.45, 1.00, 1.30, 1.60]
    for zidx, zt in enumerate(zoom_ts):
        fr = next(f for f in hw_frames if abs(f["t"] - zt) < 1e-3)
        im = render_pose(fr, tex, zw_w, zw_row_h, cx_px=zw_w * 0.82, cy_px=zw_row_h * 1.18, scale_px=zw_w * 1.35)
        paste_cell(hw_sheet, hdraw, im, zidx * zw_w, fh, zw_w, zw_row_h, f"Zoom Joints t={zt:.2f}s")
    hw_sheet.save(VERIFY / "motion_hand_wave.png", "PNG")
    print("Saved", VERIFY / "motion_hand_wave.png")

    # 3. Pointing strip (7 frames + zoomed open->point transition & peak close-ups)
    pt_frames = seqs["pointing"]
    npt = len(pt_frames)
    pw_w = 300
    pt_sheet = Image.new("RGB", (pw_w * npt, fh + zw_row_h), (235, 240, 248))
    pdraw = ImageDraw.Draw(pt_sheet)
    for idx, fr in enumerate(pt_frames):
        im = render_pose(fr, tex, pw_w, fh, cx_px=pw_w * 0.56, cy_px=fh * 0.50, scale_px=pw_w * 0.84)
        pr = fr["params"]
        sub = f"Sh={pr.get('ParamArmRShoulder',0):+.2f} Fm={pr.get('ParamHandRForm',0):.2f}"
        paste_cell(pt_sheet, pdraw, im, idx * pw_w, 0, pw_w, fh, f"point t={fr['t']:.2f}s", sub)

    pzw_w = (pw_w * npt) // 3
    for zidx, (zt, cy_fac, lbl) in enumerate([
        (0.00, 0.72, "Rest Open Hand (t=0.00s)"),
        (0.25, 1.15, "Swap Transition (t=0.25s)"),
        (1.05, 1.25, "Peak Pointing Hand & Arm (t=1.05s)"),
    ]):
        fr = next(f for f in pt_frames if abs(f["t"] - zt) < 1e-3)
        im = render_pose(fr, tex, pzw_w, zw_row_h, cx_px=pzw_w * 0.86, cy_px=zw_row_h * cy_fac, scale_px=pzw_w * 1.12)
        paste_cell(pt_sheet, pdraw, im, zidx * pzw_w, fh, pzw_w, zw_row_h, lbl)
    pt_sheet.save(VERIFY / "motion_pointing.png", "PNG")
    print("Saved", VERIFY / "motion_pointing.png")

    # 4. Updated 2x4 Pose Sheet
    cw, ch = 420, 660
    pose_names = [
        "hand_wave_peak", "pointing_peak", "pointing_left_peak", "hand_wave_left_peak",
        "look_right", "look_left", "happy_blush", "talk_open",
    ]
    sheet = Image.new("RGB", (4 * cw, 2 * ch), (235, 240, 248))
    sdraw = ImageDraw.Draw(sheet)
    for idx, pname in enumerate(pose_names):
        im = render_pose(poses[pname], tex, cw, ch, cx_px=cw * 0.5, cy_px=ch * 0.50, scale_px=cw * 0.88)
        paste_cell(sheet, sdraw, im, (idx % 4) * cw, (idx // 4) * ch, cw, ch, pname)
    sheet.save(VERIFY / "pose_sheet.png", "PNG")
    print("Saved", VERIFY / "pose_sheet.png")

    # 5. All 20 Facial Expressions Sheet (4x5 zoomed face close-ups) + 6 Combos Sheet
    exp_path = VERIFY / "purismcore_expressions.json"
    if exp_path.is_file():
        edata = json.loads(exp_path.read_text("utf-8"))
        exprs = edata["expressions"]
        combos = edata["combos"]

        fw_e, fh_e = 360, 380
        exp_order = [
            "neutral", "happy", "smile", "smileEyes",
            "relaxed", "angry", "sad", "surprised",
            "roundEyes", "sweat", "starEyes", "jitome",
            "shy", "blush", "cry", "gloom",
            "faceShadow", "hauEyes", "spiralEyes", "wobbleMouth",
        ]
        esheet = Image.new("RGB", (4 * fw_e, 5 * fh_e), (235, 240, 248))
        edraw = ImageDraw.Draw(esheet)
        # Zoom tightly on face+halo (face center my ~ +0.46, headband top ~ +0.71, chin ~ +0.35)
        for idx, ename in enumerate(exp_order):
            im = render_pose(exprs[ename], tex, fw_e, fh_e, cx_px=fw_e * 0.5, cy_px=fh_e * 0.5 + 0.44 * 660, scale_px=660)
            paste_cell(esheet, edraw, im, (idx % 4) * fw_e, (idx // 4) * fh_e, fw_e, fh_e, ename)
        esheet.save(VERIFY / "expressions_sheet.png", "PNG")
        print("Saved", VERIFY / "expressions_sheet.png")

        combo_order = [
            ("happy_smileEyes", "happy + smileEyes"),
            ("starEyes_talk", "starEyes + talk"),
            ("angry_talk", "angry (puff) + talk"),
            ("surprised_talk", "surprised (circle) + talk"),
            ("sweat_talk", "sweat + talk"),
            ("jitome_gaze_side", "jitome + gaze side"),
        ]
        csheet = Image.new("RGB", (3 * fw_e, 2 * fh_e), (235, 240, 248))
        cdraw = ImageDraw.Draw(csheet)
        for idx, (ckey, clbl) in enumerate(combo_order):
            im = render_pose(combos[ckey], tex, fw_e, fh_e, cx_px=fw_e * 0.5, cy_px=fh_e * 0.5 + 0.44 * 660, scale_px=660)
            paste_cell(csheet, cdraw, im, (idx % 3) * fw_e, (idx // 3) * fh_e, fw_e, fh_e, clbl)
        csheet.save(VERIFY / "expressions_combos.png", "PNG")
        print("Saved", VERIFY / "expressions_combos.png")


if __name__ == "__main__":
    main()
