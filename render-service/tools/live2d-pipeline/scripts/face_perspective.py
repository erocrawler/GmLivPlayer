"""Opt in with tuning.face_perspective: true. Shared warp keeps masks aligned.
A frontal sheet cannot reveal hidden cheek/ear art or supply profile occluders.
"""
import math


def enabled(tuning):
    value = tuning.get("face_perspective", False)
    if not isinstance(value, bool):
        raise ValueError("tuning.face_perspective must be a boolean")
    return value


def face_shift(s, t, yaw):
    """Fraction of padded face width/height, bottom-up; positive yaw looks right."""
    u = s - 0.5
    # Convex surface: the side toward the turn foreshortens more.
    dome = math.exp(-(u / 0.39) ** 2)
    center = math.exp(-(u / 0.20) ** 2)
    nose = math.exp(-((t - 0.40) / 0.11) ** 2)
    lips = math.exp(-((t - 0.25) / 0.09) ** 2)
    jaw = max(0.0, 1.0 - t / 0.35)
    depth = 0.087 * dome + center * (0.029 * nose + 0.014 * lips)
    dx = yaw * (depth - 0.023 * jaw) - abs(yaw) * u * (0.12 + 0.08 * jaw)
    return dx, abs(yaw) * 0.014 * jaw * dome


def hair_shift(yaw, depth, crown_lock):
    """Extra parallax in face widths; keep the front roots close to the skull."""
    return yaw * depth * 0.045 * crown_lock
