"""Preview only: normalized V2 face offsets for the frontal rig's yaw keys."""
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "live2d-pipeline/scripts"))
from face_perspective import face_shift


def wider_shift(s, t, yaw):
    """Apply x from neutral, y from the current key. Coordinates are bottom-up."""
    u = s - 0.5
    x, y = face_shift(s, t, yaw)
    cheek = 0.055 + 0.018 * math.exp(-((t - 0.36) / 0.2) ** 2) - 0.032 * abs(u)
    jaw = max(0, 1 - t / 0.35)
    x += yaw * cheek * (1 if yaw < 0 else 0.95)
    x += abs(yaw) * u * (0.08 + 0.05 * jaw) - yaw * 0.054 * max(0, 1 - t / 0.40)
    return x, y - abs(yaw) * 0.012 * jaw
