#!/usr/bin/env python3
"""Generate 4x-supersampled procedural cel-shaded anime expression overlays on the full character canvas."""

import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def _render_patch_4x(w: int, h: int, cx: float, cy: float, half_w: int, half_h: int, draw_fn) -> np.ndarray:
    """Draw inside a tight 4x-supersampled patch around (cx, cy) and composite onto a full WxH RGBA array."""
    ss = 4
    px0 = max(0, int(round(cx)) - half_w)
    py0 = max(0, int(round(cy)) - half_h)
    px1 = min(w, int(round(cx)) + half_w)
    py1 = min(h, int(round(cy)) + half_h)
    pw, ph = px1 - px0, py1 - py0

    hi = Image.new("RGBA", (pw * ss, ph * ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(hi)
    draw_fn(draw, hi, (cx - px0) * ss, (cy - py0) * ss, ss)
    lo = hi.resize((pw, ph), Image.LANCZOS)

    out = np.zeros((h, w, 4), dtype=np.uint8)
    out[py0:py1, px0:px1] = np.array(lo, dtype=np.uint8)
    return out


def _draw_thick_poly(draw: ImageDraw.ImageDraw, pts: list[tuple[float, float]], fill, widths: list[float] | float) -> None:
    """Draw a variable- or fixed-width antialiased polyline with round joints."""
    if isinstance(widths, (int, float)):
        r = widths * 0.5
        for i in range(len(pts) - 1):
            draw.line([pts[i], pts[i + 1]], fill=fill, width=max(1, int(round(widths))))
        for p in pts:
            draw.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=fill)
        return

    for i in range(len(pts) - 1):
        w = max(1, int(round(0.5 * (widths[i] + widths[i + 1]))))
        draw.line([pts[i], pts[i + 1]], fill=fill, width=w)
    for p, w in zip(pts, widths):
        r = w * 0.5
        draw.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=fill)


def _sample_palette(head_arr: np.ndarray, lashes_arr: np.ndarray, mouth_arr: np.ndarray) -> dict:
    """Sample skin, lash, and mouth colors from the character's own clean layers."""
    h, w, _ = head_arr.shape
    a_hd = head_arr[:, :, 3] > 200
    ys, xs = np.where(a_hd)
    lid_rgb = tuple(int(v) for v in np.percentile(head_arr[ys, xs, :3], 88, axis=0))
    cheek_rgb = tuple(int(v) for v in np.percentile(head_arr[ys, xs, :3], 45, axis=0))

    l_mask = lashes_arr[:, :, 3] > 200
    if l_mask.any():
        lp = lashes_arr[l_mask, :3]
        lum = lp.mean(axis=1)
        lash_rgb = tuple(int(v) for v in lp[lum <= np.percentile(lum, 30)].mean(axis=0))
        # Clamp near-pure black slightly toward warm dark plum for clean anti-aliasing
        lash_rgb = (max(lash_rgb[0], 26), max(lash_rgb[1], 14), max(lash_rgb[2], 32))
    else:
        lash_rgb = (30, 16, 36)

    m_mask = mouth_arr[:, :, 3] > 140
    if m_mask.any():
        mouth_rgb = tuple(int(v) for v in mouth_arr[m_mask, :3].mean(axis=0))
    else:
        mouth_rgb = (141, 68, 61)

    return {"lid_skin": lid_rgb, "cheek_skin": cheek_rgb, "lash": lash_rgb, "mouth": mouth_rgb}


def _head_eroded_mask(head_arr: np.ndarray, size: int = 5) -> np.ndarray:
    alpha_im = Image.fromarray(head_arr[:, :, 3], "L").filter(ImageFilter.MinFilter(size))
    return np.array(alpha_im, dtype=np.float32) / 255.0


def _clip_to_mask(arr: np.ndarray, mask: np.ndarray) -> np.ndarray:
    out = arr.copy()
    out[:, :, 3] = np.clip(out[:, :, 3].astype(np.float32) * mask, 0, 255).astype(np.uint8)
    out[out[:, :, 3] < 8, 3] = 0
    return out


def make_star_eye(w: int, h: int, iris_box: list[int]) -> np.ndarray:
    """4-point concave golden sparkle star (✦) matching prod Arona's starEyes screenshot."""
    ix0, iy0, ix1, iy1 = iris_box
    cx = 0.5 * (ix0 + ix1)
    cy = iy0 + 0.43 * (iy1 - iy0)
    rx = 0.46 * (ix1 - ix0)
    ry = 0.35 * (iy1 - iy0)

    def draw_fn(draw, hi, lcx, lcy, ss):
        pts_glow = []
        for deg in range(0, 360, 4):
            th = math.radians(deg)
            c, s = math.cos(th), math.sin(th)
            scale = (abs(c) ** 0.48 + abs(s) ** 0.48) ** (-1.0 / 0.48)
            x = lcx + (rx * 1.18 * ss) * scale * c
            y = lcy + (ry * 1.18 * ss) * scale * s
            pts_glow.append((x, y))
        glow_mask = Image.new("L", hi.size, 0)
        ImageDraw.Draw(glow_mask).polygon(pts_glow, fill=115)
        glow_mask = glow_mask.filter(ImageFilter.GaussianBlur(radius=2.5 * ss))
        glow_rgb = Image.new("RGBA", hi.size, (255, 232, 72, 0))
        glow_rgb.putalpha(glow_mask)
        hi.alpha_composite(glow_rgb)

        pts_outer = []
        pts_inner = []
        for deg in range(0, 360, 3):
            th = math.radians(deg)
            c, s = math.cos(th), math.sin(th)
            scale = (abs(c) ** 0.46 + abs(s) ** 0.46) ** (-1.0 / 0.46)
            pts_outer.append((lcx + (rx * ss) * scale * c, lcy + (ry * ss) * scale * s))
            pts_inner.append((lcx + (rx * 0.64 * ss) * scale * c, lcy + (ry * 0.64 * ss) * scale * s))
        draw.polygon(pts_outer, fill=(255, 240, 68, 255), outline=(224, 178, 32, 255), width=max(2, int(1.4 * ss)))
        draw.polygon(pts_inner, fill=(255, 252, 184, 255))

    return _render_patch_4x(w, h, cx, cy, 48, 54, draw_fn)


def make_circle_eye(w: int, h: int, sclera_box: list[int]) -> np.ndarray:
    """Concentric mauve-ring + bright white oval shocked circle eye (大肥鱼 圈圈眼 style)."""
    ex0, ey0, ex1, ey1 = sclera_box
    cx = 0.5 * (ex0 + ex1)
    cy = 0.5 * (ey0 + ey1) + 1.0
    rx_out = 0.44 * (ex1 - ex0)
    ry_out = 0.41 * (ey1 - ey0)
    rx_in = 0.31 * (ex1 - ex0)
    ry_in = 0.29 * (ey1 - ey0)

    def draw_fn(draw, hi, lcx, lcy, ss):
        # Soft shaded outer mauve ring (vertical gradient inside ellipse)
        ro_x, ro_y = rx_out * ss, ry_out * ss
        ring_img = Image.new("RGBA", hi.size, (0, 0, 0, 0))
        rdraw = ImageDraw.Draw(ring_img)
        rdraw.ellipse([lcx - ro_x, lcy - ro_y, lcx + ro_x, lcy + ro_y], fill=(138, 106, 114, 255))
        # Upper muted-dark shading gradient matching 大肥鱼's ArtMesh153
        shade = np.array(ring_img, dtype=np.float32)
        yy = np.arange(hi.size[1], dtype=np.float32)[:, None]
        t_grad = np.clip((yy - (lcy - ro_y)) / max(2.0 * ro_y, 1.0), 0.0, 1.0)
        shade[:, :, 0] = 104 + 46 * t_grad
        shade[:, :, 1] = 74 + 40 * t_grad
        shade[:, :, 2] = 84 + 38 * t_grad
        hi.alpha_composite(Image.fromarray(np.clip(shade, 0, 255).astype(np.uint8), "RGBA"))

        # Crisp dark-brown cel outline around outer ring
        draw.ellipse(
            [lcx - ro_x, lcy - ro_y, lcx + ro_x, lcy + ro_y],
            outline=(50, 30, 38, 255),
            width=max(2, int(round(2.4 * ss))),
        )
        # Inner pure-white circle + crisp dark-brown outline
        ri_x, ri_y = rx_in * ss, ry_in * ss
        draw.ellipse(
            [lcx - ri_x, lcy - ri_y, lcx + ri_x, lcy + ri_y],
            fill=(255, 255, 255, 255),
            outline=(50, 30, 38, 255),
            width=max(2, int(round(2.0 * ss))),
        )

    return _render_patch_4x(w, h, cx, cy, 48, 48, draw_fn)


def make_jitome_eye(w: int, h: int, sclera_box: list[int], side: str, palette: dict, head_mask: np.ndarray) -> np.ndarray:
    """Deadpan flat upper lid cover + bold horizontal lash bar + cool upper-iris shadow + subtle lower lid."""
    ex0, ey0, ex1, ey1 = sclera_box
    ew, eh = ex1 - ex0, ey1 - ey0
    y_cut = ey0 + 0.43 * eh
    cx = 0.5 * (ex0 + ex1)
    cy = 0.5 * (ey0 + ey1)
    lid = palette["lid_skin"]
    lash = palette["lash"]

    def draw_fn(draw, hi, lcx, lcy, ss):
        dy_cut = (y_cut - cy) * ss
        left_pad = 16 if side == "L" else 8
        right_pad = 8 if side == "L" else 16
        x0 = lcx - (0.5 * ew + left_pad) * ss
        x1 = lcx + (0.5 * ew + right_pad) * ss
        y_top = lcy - (0.5 * eh + 18) * ss
        y_bar = lcy + dy_cut

        # Soft skin lid rectangle above y_bar with feathered top & outer edges
        skin_im = Image.new("RGBA", hi.size, (0, 0, 0, 0))
        ImageDraw.Draw(skin_im).rounded_rectangle(
            [x0, y_top, x1, y_bar + 1.5 * ss],
            radius=8 * ss,
            fill=(*lid, 255),
        )
        skin_arr = np.array(skin_im, dtype=np.float32)
        yy, xx = np.mgrid[0 : hi.size[1], 0 : hi.size[0]].astype(np.float32)
        top_fade = np.clip((yy - y_top) / max(10.0 * ss, 1.0), 0.0, 1.0)
        l_fade = np.clip((xx - x0) / max(8.0 * ss, 1.0), 0.0, 1.0)
        r_fade = np.clip((x1 - xx) / max(8.0 * ss, 1.0), 0.0, 1.0)
        # Keep bottom edge crisp right up to y_bar
        fade = np.where(yy >= y_bar - 10 * ss, 1.0, top_fade) * l_fade * r_fade
        skin_arr[:, :, 3] *= fade
        hi.alpha_composite(Image.fromarray(np.clip(skin_arr, 0, 255).astype(np.uint8), "RGBA"))

        # Cool slate shadow strip directly beneath y_bar
        sh_im = Image.new("RGBA", hi.size, (0, 0, 0, 0))
        sh_arr = np.array(sh_im, dtype=np.float32)
        sh_h = 11.0 * ss
        in_x = (xx >= x0 + 10 * ss) & (xx <= x1 - 10 * ss)
        in_y = (yy >= y_bar) & (yy <= y_bar + sh_h)
        t_sh = np.clip(1.0 - (yy - y_bar) / sh_h, 0.0, 1.0)
        alpha_sh = np.where(in_x & in_y, 130.0 * (t_sh ** 1.2), 0.0)
        sh_arr[:, :, 0] = 185.0
        sh_arr[:, :, 1] = 198.0
        sh_arr[:, :, 2] = 224.0
        sh_arr[:, :, 3] = alpha_sh
        hi.alpha_composite(Image.fromarray(np.clip(sh_arr, 0, 255).astype(np.uint8), "RGBA"))

        # Subtle eyelid crease line above lash bar
        crease_y = y_bar - 10.5 * ss
        cx_pad = 12 * ss
        draw.line(
            [(x0 + cx_pad + (6 * ss if side == "L" else 0), crease_y),
             (x1 - cx_pad - (6 * ss if side == "R" else 0), crease_y)],
            fill=(188, 134, 132, 165),
            width=max(1, int(1.6 * ss)),
        )

        # Bold crisp horizontal upper lash bar with slight outer flare
        pts_bar = []
        widths_bar = []
        bx0 = x0 + (4 * ss if side == "L" else 8 * ss)
        bx1 = x1 - (8 * ss if side == "L" else 4 * ss)
        n = 16
        for i in range(n + 1):
            t = i / n
            px = bx0 + t * (bx1 - bx0)
            outer_u = (1.0 - t) if side == "L" else t
            py = y_bar - 1.8 * ss * (outer_u ** 2)
            thick = (6.8 + 1.8 * math.sin(math.pi * t) + 1.2 * outer_u) * ss
            pts_bar.append((px, py))
            widths_bar.append(thick)
        _draw_thick_poly(draw, pts_bar, (*lash, 255), widths_bar)

        # Delicate thin lower lid arc
        lx0 = lcx - 0.36 * ew * ss
        lx1 = lcx + 0.36 * ew * ss
        ly_bot = lcy + (0.5 * eh - 1.5) * ss
        pts_low = []
        w_low = []
        for i in range(13):
            t = i / 12.0
            u = 2.0 * t - 1.0
            px = lx0 + t * (lx1 - lx0)
            py = ly_bot - 2.8 * ss * (u * u)
            pts_low.append((px, py))
            w_low.append((2.2 - 0.9 * abs(u)) * ss)
        _draw_thick_poly(draw, pts_low, (72, 46, 58, 210), w_low)

    patch = _render_patch_4x(w, h, cx, cy, 64, 62, draw_fn)
    return _clip_to_mask(patch, head_mask)


def make_relaxed_lid(w: int, h: int, sclera_box: list[int], side: str, palette: dict, head_mask: np.ndarray) -> np.ndarray:
    """Soft calm half-closed gently arched upper eyelid + lash curve + delicate lower lid."""
    ex0, ey0, ex1, ey1 = sclera_box
    ew, eh = ex1 - ex0, ey1 - ey0
    cx = 0.5 * (ex0 + ex1)
    cy = 0.5 * (ey0 + ey1)
    lid = palette["lid_skin"]
    lash = palette["lash"]

    def draw_fn(draw, hi, lcx, lcy, ss):
        left_pad = 14 if side == "L" else 6
        right_pad = 6 if side == "L" else 14
        x0 = lcx - (0.5 * ew + left_pad) * ss
        x1 = lcx + (0.5 * ew + right_pad) * ss
        y_top = lcy - (0.5 * eh + 18) * ss
        y_lid_base = ey0 + 0.37 * eh
        dy_lid = (y_lid_base - cy) * ss

        # Gently arched relaxed upper lid curve (higher at sides, soft dip in center)
        n = 24
        arc_pts = []
        for i in range(n + 1):
            t = i / n
            u = 2.0 * t - 1.0
            px = x0 + t * (x1 - x0)
            py = (lcy + dy_lid) - 4.0 * ss * (1.0 - u * u) + 3.5 * ss * (u * u)
            arc_pts.append((px, py))

        # Soft pure-lid-skin fill above lid arc (no dark fringe!)
        poly = [(x0, y_top), (x1, y_top)] + list(reversed(arc_pts))
        skin_mask = Image.new("L", hi.size, 0)
        ImageDraw.Draw(skin_mask).polygon(poly, fill=255)
        yy, xx = np.mgrid[0 : hi.size[1], 0 : hi.size[0]].astype(np.float32)
        top_fade = np.clip((yy - y_top) / max(12.0 * ss, 1.0), 0.0, 1.0)
        l_fade = np.clip((xx - x0) / max(8.0 * ss, 1.0), 0.0, 1.0)
        r_fade = np.clip((x1 - xx) / max(8.0 * ss, 1.0), 0.0, 1.0)
        m_arr = np.array(skin_mask, dtype=np.float32)
        m_arr *= np.where(yy >= (lcy + dy_lid - 8 * ss), 1.0, top_fade) * l_fade * r_fade
        skin_rgb = np.zeros((hi.size[1], hi.size[0], 4), dtype=np.uint8)
        skin_rgb[:, :, :3] = lid
        skin_rgb[:, :, 3] = np.clip(m_arr, 0, 255).astype(np.uint8)
        hi.alpha_composite(Image.fromarray(skin_rgb, "RGBA"))

        # Soft crease above + warm iris top shadow below
        crease_pts = [(px, py - 9.0 * ss) for px, py in arc_pts[3:-3]]
        _draw_thick_poly(draw, crease_pts, (186, 132, 132, 160), 1.5 * ss)

        # Gentle curved lash arc + slight outer wing
        lash_widths = [(6.2 - 2.8 * ((2.0 * (i / n) - 1.0) ** 2)) * ss for i in range(n + 1)]
        _draw_thick_poly(draw, arc_pts, (*lash, 255), lash_widths)

        # Delicate lower lid rim
        lx0 = lcx - 0.36 * ew * ss
        lx1 = lcx + 0.36 * ew * ss
        ly_bot = lcy + (0.5 * eh - 1.5) * ss
        pts_low = []
        w_low = []
        for i in range(13):
            t = i / 12.0
            u = 2.0 * t - 1.0
            pts_low.append((lx0 + t * (lx1 - lx0), ly_bot - 2.8 * ss * (u * u)))
            w_low.append((2.2 - 0.9 * abs(u)) * ss)
        _draw_thick_poly(draw, pts_low, (72, 46, 58, 210), w_low)

    patch = _render_patch_4x(w, h, cx, cy, 62, 62, draw_fn)
    return _clip_to_mask(patch, head_mask)


def make_smile_arc_eye(w: int, h: int, sclera_box: list[int], side: str, palette: dict) -> np.ndarray:
    """Happy closed smiling (^ ^) arch."""
    ex0, ey0, ex1, ey1 = sclera_box
    ew, eh = ex1 - ex0, ey1 - ey0
    cx = 0.5 * (ex0 + ex1)
    cy = ey0 + 0.54 * eh
    lash = palette["lash"]

    def draw_fn(draw, hi, lcx, lcy, ss):
        hw = 0.48 * ew * ss
        n = 24
        pts = []
        widths = []
        for i in range(n + 1):
            t = i / n
            u = 2.0 * t - 1.0
            px = lcx + u * hw
            # Bright upward smile arch (^), slightly lifted on outer lash tip
            outer_u = (1.0 - t) if side == "L" else t
            py = (lcy - 10.0 * ss) + 19.0 * ss * (u * u) - 2.5 * ss * (outer_u ** 3)
            pts.append((px, py))
            widths.append((7.8 - 4.4 * (u * u)) * ss)
        # Soft rosy shadow just beneath the closed smile line
        shadow_pts = [(px, py + 3.0 * ss) for px, py in pts]
        _draw_thick_poly(draw, shadow_pts, (226, 168, 172, 110), [max(1.5 * ss, wd * 0.7) for wd in widths])
        _draw_thick_poly(draw, pts, (*lash, 255), widths)

    return _render_patch_4x(w, h, cx, cy, 52, 40, draw_fn)


def make_hau_eye(w: int, h: int, sclera_box: list[int], side: str, palette: dict) -> np.ndarray:
    """Comic (> <) squeezed eye."""
    ex0, ey0, ex1, ey1 = sclera_box
    ew, eh = ex1 - ex0, ey1 - ey0
    cx = 0.5 * (ex0 + ex1)
    cy = ey0 + 0.52 * eh
    lash = palette["lash"]

    def draw_fn(draw, hi, lcx, lcy, ss):
        # viewer-left L draws '>', viewer-right R draws '<'
        dir_x = 1.0 if side == "L" else -1.0
        tip_x = lcx + dir_x * (0.28 * ew * ss)
        base_x = lcx - dir_x * (0.36 * ew * ss)
        dy = 0.28 * eh * ss

        for sgn in (-1.0, 1.0):
            pts = []
            widths = []
            for i in range(13):
                t = i / 12.0
                px = base_x + t * (tip_x - base_x)
                # Slightly curved anime arms bowing smoothly inward
                py = lcy + sgn * dy * (1.0 - t ** 1.15)
                pts.append((px, py))
                widths.append((5.4 + 1.4 * math.sin(math.pi * t)) * ss)
            _draw_thick_poly(draw, pts, (*lash, 255), widths)

    return _render_patch_4x(w, h, cx, cy, 50, 44, draw_fn)


def make_spiral_eye(w: int, h: int, sclera_box: list[int]) -> np.ndarray:
    """Comic (@ @) dizzy spiral eye on crisp white sclera oval."""
    ex0, ey0, ex1, ey1 = sclera_box
    ew, eh = ex1 - ex0, ey1 - ey0
    cx = 0.5 * (ex0 + ex1)
    cy = 0.5 * (ey0 + ey1) + 1.0

    def draw_fn(draw, hi, lcx, lcy, ss):
        rx = 0.42 * ew * ss
        ry = 0.40 * eh * ss
        draw.ellipse(
            [lcx - rx, lcy - ry, lcx + rx, lcy + ry],
            fill=(255, 255, 255, 255),
            outline=(52, 40, 68, 255),
            width=max(2, int(round(2.4 * ss))),
        )
        # 2.3-turn Archimedean spiral centered inside white eye
        turns = 2.35
        steps = 140
        pts = []
        max_r = min(rx, ry) * 0.78
        for k in range(steps + 1):
            t = k / steps
            th = t * turns * 2.0 * math.pi
            r = t * max_r
            pts.append((lcx + r * math.cos(th), lcy + r * math.sin(th)))
        _draw_thick_poly(draw, pts, (50, 42, 76, 255), 3.0 * ss)

    return _render_patch_4x(w, h, cx, cy, 48, 48, draw_fn)


def make_sad_tears(w: int, h: int, sclera_box: list[int], side: str) -> np.ndarray:
    """Glossy brimming icy-blue/white tear sheen hugging the lower eyelid (for 😟 sad)."""
    ex0, ey0, ex1, ey1 = sclera_box
    ew, eh = ex1 - ex0, ey1 - ey0
    cx = 0.5 * (ex0 + ex1)
    cy = ey0 + 0.74 * eh

    def draw_fn(draw, hi, lcx, lcy, ss):
        n = 20
        hw = 0.42 * ew * ss
        top_pts = []
        bot_pts = []
        for i in range(n + 1):
            t = i / n
            u = 2.0 * t - 1.0
            px = lcx + u * hw
            bot_y = lcy + (16.5 - 9.5 * u * u) * ss
            depth = (12.5 + 3.5 * (u * u) - 2.0 * (1.0 - abs(u))) * ss
            bot_pts.append((px, bot_y))
            top_pts.append((px, bot_y - depth))

        poly = top_pts + list(reversed(bot_pts))
        draw.polygon(poly, fill=(178, 224, 255, 228), outline=(96, 168, 222, 225), width=max(1, int(1.5 * ss)))

        for sx_u, r_x, r_y in [(-0.52, 5.8, 3.6), (0.50, 4.8, 3.2), (0.0, 6.8, 2.8)]:
            hx = lcx + sx_u * hw
            hy = lcy + (9.2 - 6.0 * sx_u * sx_u) * ss
            draw.ellipse([hx - r_x * ss, hy - r_y * ss, hx + r_x * ss, hy + r_y * ss], fill=(255, 255, 255, 248))

    return _render_patch_4x(w, h, cx, cy, 48, 38, draw_fn)


def make_cry_tears(w: int, h: int, sclera_box: list[int], side: str) -> np.ndarray:
    """Overflowing corner droplets + glossy translucent cyan-white tear streams running down cheeks."""
    ex0, ey0, ex1, ey1 = sclera_box
    ew, eh = ex1 - ex0, ey1 - ey0
    cx = 0.5 * (ex0 + ex1)
    cy = ey1 + 24.0

    def draw_fn(draw, hi, lcx, lcy, ss):
        inner_dx = (0.32 if side == "L" else -0.32) * ew
        outer_dx = (-0.36 if side == "L" else 0.36) * ew
        for dx_off, dy_off, rx, ln in [
            (inner_dx, -36.0, 7.2, 38.0),
            (outer_dx, -32.0, 6.4, 31.0),
            (inner_dx * 0.65, 8.0, 4.0, 12.0),
        ]:
            x = lcx + dx_off * ss
            y_t = lcy + dy_off * ss
            pts = []
            for deg in range(0, 360, 6):
                th = math.radians(deg)
                s = math.sin(th)
                c = math.cos(th)
                w_mod = 0.32 + 0.68 * (0.5 * (1.0 + s))
                pts.append((x + rx * w_mod * c * ss, y_t + 0.5 * ln * (1.0 + s) * ss))
            draw.polygon(pts, fill=(196, 236, 255, 220), outline=(98, 170, 222, 230), width=max(1, int(1.5 * ss)))
            draw.ellipse(
                [x - 0.42 * rx * ss, y_t + 0.54 * ln * ss, x + 0.05 * rx * ss, y_t + 0.80 * ln * ss],
                fill=(255, 255, 255, 245),
            )

    return _render_patch_4x(w, h, cx, cy, 48, 56, draw_fn)


def make_cheek_puff(w: int, h: int, face_cx: float, eye_l_box: list[int], eye_r_box: list[int], head_mask: np.ndarray) -> np.ndarray:
    """Rosy lower-cheek puff glow + crisp curved anime puff crease strokes for angry puffy cheeks."""
    cy = 0.5 * (eye_l_box[3] + 645)
    l_cx = 0.5 * (eye_l_box[0] + eye_l_box[2]) - 4.0
    r_cx = 0.5 * (eye_r_box[0] + eye_r_box[2]) + 4.0

    def draw_fn(draw, hi, lcx, lcy, ss):
        # Pure warm coral-pink glow (blur alpha channel ONLY so zero black RGB halo!)
        glow_mask = Image.new("L", hi.size, 0)
        gdraw = ImageDraw.Draw(glow_mask)
        for sx in (l_cx - face_cx, r_cx - face_cx):
            gx = lcx + sx * ss
            gy = lcy + 4.0 * ss
            gdraw.ellipse([gx - 34 * ss, gy - 20 * ss, gx + 34 * ss, gy + 20 * ss], fill=135)
        glow_mask = glow_mask.filter(ImageFilter.GaussianBlur(radius=9 * ss))
        glow_rgb = Image.new("RGBA", hi.size, (255, 148, 160, 0))
        glow_rgb.putalpha(glow_mask)
        hi.alpha_composite(glow_rgb)

        # Crisp anime curved cheek-puff crease arcs on each puffed mound + bright puff highlight ovals
        for sgn, sx in ((-1.0, l_cx - face_cx), (1.0, r_cx - face_cx)):
            gx = lcx + sx * ss
            gy = lcy + 4.0 * ss
            pts = []
            widths = []
            for i in range(17):
                t = i / 16.0
                u = 2.0 * t - 1.0
                px = gx + sgn * (12.0 - 7.5 * (u * u)) * ss
                py = gy + u * 16.0 * ss
                pts.append((px, py))
                widths.append((2.8 - 1.2 * (u * u)) * ss)
            _draw_thick_poly(draw, pts, (196, 106, 110, 225), widths)

            hx = gx - sgn * 8.0 * ss
            hy = gy - 6.0 * ss
            draw.ellipse([hx - 6.5 * ss, hy - 3.5 * ss, hx + 6.5 * ss, hy + 3.5 * ss], fill=(255, 248, 246, 175))

    patch = _render_patch_4x(w, h, face_cx, cy, 155, 55, draw_fn)
    return _clip_to_mask(patch, head_mask)


def make_wobble_mouth(w: int, h: int, mouth_closed_box: list[int], palette: dict) -> np.ndarray:
    """Cute wavy worried (﹏) mouth."""
    mx0, my0, mx1, my1 = mouth_closed_box
    cx = 0.5 * (mx0 + mx1)
    cy = 0.5 * (my0 + my1)
    mw = max(44.0, (mx1 - mx0) * 1.15)
    m_rgb = palette["mouth"]

    def draw_fn(draw, hi, lcx, lcy, ss):
        hw = 0.5 * mw * ss
        n = 36
        pts = []
        widths = []
        for i in range(n + 1):
            t = i / n
            u = 2.0 * t - 1.0
            px = lcx + u * hw
            # 2.5 smooth gentle waves, tapering vertically at corners
            env = math.sin(math.pi * t) ** 0.5
            py = lcy + 3.4 * ss * env * math.cos(2.5 * math.pi * u)
            pts.append((px, py))
            widths.append((3.2 - 1.0 * abs(u)) * ss)
        _draw_thick_poly(draw, pts, (*m_rgb, 245), widths)

    return _render_patch_4x(w, h, cx, cy, 38, 22, draw_fn)


def make_fx_gloom(w: int, h: int, face_box: list[int], head_mask: np.ndarray) -> np.ndarray:
    """Classic anime forehead dread shadow fading smoothly across eyes."""
    fx0, fy0, fx1, _ = face_box
    arr = np.zeros((h, w, 4), dtype=np.float32)
    y_start = fy0 + 6
    y_end = 584
    yy = np.arange(y_start, y_end, dtype=np.float32)[:, None]
    t = np.clip((yy - y_start) / max(float(y_end - y_start), 1.0), 0.0, 1.0)
    alpha = 218.0 * (1.0 - t) ** 1.15

    xx = np.arange(fx0, fx1, dtype=np.float32)[None, :]
    stripes = 0.84 + 0.16 * np.sin(xx * (2.0 * math.pi / 8.5))
    stripe_fade = np.clip(1.0 - t * 1.25, 0.0, 1.0)
    alpha = alpha * (1.0 - stripe_fade + stripe_fade * stripes)

    arr[y_start:y_end, fx0:fx1, 0] = 36.0
    arr[y_start:y_end, fx0:fx1, 1] = 42.0
    arr[y_start:y_end, fx0:fx1, 2] = 72.0
    arr[y_start:y_end, fx0:fx1, 3] = alpha

    u8 = np.clip(arr, 0, 255).astype(np.uint8)
    return _clip_to_mask(u8, head_mask)


def make_fx_sweat(w: int, h: int, cx: float = 690.0, cy: float = 462.0) -> np.ndarray:
    """Glossy cel-shaded blue anime sweatdrop (😅) on temple."""
    rx = 17.5
    ln = 56.0

    def draw_fn(draw, hi, lcx, lcy, ss):
        y_top = lcy - 0.5 * ln * ss
        pts = []
        for deg in range(0, 360, 4):
            th = math.radians(deg)
            s = math.sin(th)
            c = math.cos(th)
            # Pointed top stem tapering down to plump round drop bottom
            u = 0.5 * (1.0 + s)
            w_mod = (u ** 0.82) * math.sqrt(max(0.0, 1.0 - (2.0 * u - 1.0) ** 2))
            # Scale normalized teardrop profile
            y_norm = y_top + ln * u * ss
            x_norm = lcx + rx * (0.28 * u + 0.92 * (u ** 0.75)) * c * ss
            # Cleaner parametric drop: r(u) = sin(pi * u)^(0.65) * (0.3 + 0.7*u)
            r_u = (math.sin(math.pi * u) ** 0.65) * (0.35 + 0.72 * u)
            pts.append((lcx + rx * r_u * c * ss, y_norm))

        drop_im = Image.new("RGBA", hi.size, (0, 0, 0, 0))
        ImageDraw.Draw(drop_im).polygon(pts, fill=(110, 206, 255, 255))
        darr = np.array(drop_im, dtype=np.float32)
        yy = np.arange(hi.size[1], dtype=np.float32)[:, None]
        u_g = np.clip((yy - y_top) / (ln * ss), 0.0, 1.0)
        # Gradient: icy white-cyan top (#F4FCFF) -> vivid sky-blue (#60C2FF) -> deep cyan rim
        darr[:, :, 0] = 244.0 - 150.0 * (u_g ** 0.85)
        darr[:, :, 1] = 252.0 - 58.0 * (u_g ** 0.95)
        darr[:, :, 2] = 255.0
        hi.alpha_composite(Image.fromarray(np.clip(darr, 0, 255).astype(np.uint8), "RGBA"))

        # Dark slate-blue outline
        draw.polygon(pts, outline=(50, 96, 148, 255), width=max(2, int(round(2.4 * ss))))

        # Crisp white specular highlight pill on upper-left lower belly
        draw.ellipse(
            [lcx - 8.5 * ss, lcy + 4.0 * ss, lcx - 2.2 * ss, lcy + 17.0 * ss],
            fill=(255, 255, 255, 245),
        )
        draw.ellipse(
            [lcx - 6.0 * ss, lcy - 10.0 * ss, lcx - 2.5 * ss, lcy - 3.5 * ss],
            fill=(255, 255, 255, 220),
        )

    return _render_patch_4x(w, h, cx, cy, 32, 42, draw_fn)


def generate_expression_parts(base_parts: dict, bboxes: dict, canvas_size: tuple[int, int], face_cx: float, sweat_pos: tuple[float, float] = (690.0, 462.0)) -> dict[str, np.ndarray]:
    """Generate all 20 procedural facial expression layers aligned to base_parts."""
    w, h = canvas_size
    head = base_parts["head_face"]
    lashes = base_parts["eye_L_lashes"]
    mouth = base_parts["mouth_closed"]
    palette = _sample_palette(head, lashes, mouth)
    head_mask = _head_eroded_mask(head, size=5)

    out: dict[str, np.ndarray] = {}
    for side in ("L", "R"):
        s_box = bboxes[f"eye_{side}_sclera"]
        i_box = bboxes[f"eye_{side}_iris"]
        out[f"eye_{side}_star"] = make_star_eye(w, h, i_box)
        out[f"eye_{side}_circle"] = make_circle_eye(w, h, s_box)
        out[f"eye_{side}_jitome"] = make_jitome_eye(w, h, s_box, side, palette, head_mask)
        out[f"eye_{side}_relaxed"] = make_relaxed_lid(w, h, s_box, side, palette, head_mask)
        out[f"eye_{side}_smile_arc"] = make_smile_arc_eye(w, h, s_box, side, palette)
        out[f"eye_{side}_hau"] = make_hau_eye(w, h, s_box, side, palette)
        out[f"eye_{side}_spiral"] = make_spiral_eye(w, h, s_box)
        out[f"eye_{side}_tears_sad"] = make_sad_tears(w, h, s_box, side)
        out[f"eye_{side}_tears_cry"] = make_cry_tears(w, h, s_box, side)

    out["cheek_puff"] = make_cheek_puff(w, h, float(face_cx), bboxes["eye_L_sclera"], bboxes["eye_R_sclera"], head_mask)
    out["mouth_wobble"] = make_wobble_mouth(w, h, bboxes["mouth_closed"], palette)
    out["fx_gloom"] = make_fx_gloom(w, h, bboxes["head_face"], head_mask)
    out["fx_sweat"] = make_fx_sweat(w, h, cx=float(sweat_pos[0]), cy=float(sweat_pos[1]))
    return out
