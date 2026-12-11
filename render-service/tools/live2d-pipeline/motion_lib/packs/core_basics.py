"""Normalized core basic motion pack for generated Live2D characters.

Compatible with shinshin86/live2d-add-motion-sample-web-ui's define(curve, motion)
interface. Values are normalized in [-1, +1] relative to each parameter's
(default, min, max) range.

Manifest tuples may optionally provide a 5th dict with extra metadata such as
{"group": "Idle" | "Action", "hold_end": bool}.
"""


def _char_params() -> dict:
    """Per-character gesture overrides from configs/<char>.json "motion_params" (e.g. longer sleeves need a smaller
    pointing reach to keep the fingertip inside the fixed 9:16 render frame). Defaults reproduce the Arona pack."""
    try:
        import sys
        from pathlib import Path
        sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
        import charcfg
        return dict(charcfg.CFG.get("motion_params", {}))
    except Exception:
        return {}


def _hand_wave_curves(curve, duration: float, main: str, other: str):
    """Build normalized hand-wave curves for main side ('R' or 'L') using ONLY arm/hand params.

    ParamHand*Form: -1 = open palm, 0 = relaxed, +1 = pointing (see build_live2d.py hand keyforms)."""
    return [
        curve(f"ParamArm{main}Shoulder", [
            (0.00, 0.00),
            (0.42, 0.58),
            (0.75, 0.55),
            (1.10, 0.63),
            (1.45, 0.56),
            (1.80, 0.62),
            (2.25, 0.55),
            (duration, 0.00),
        ]),
        curve(f"ParamArm{main}Elbow", [
            (0.00, 0.00),
            (0.42, 0.74),
            (0.70, 0.40),
            (1.00, 0.78),
            (1.30, 0.40),
            (1.60, 0.78),
            (1.90, 0.44),
            (2.20, 0.70),
            (duration, 0.00),
        ], smooth=True),
        curve(f"ParamHand{main}Wrist", [
            (0.00, 0.00),
            (0.49, 0.35),
            (0.77, -0.58),
            (1.07, 0.40),
            (1.37, -0.58),
            (1.67, 0.38),
            (1.97, -0.45),
            (2.27, 0.28),
            (duration, 0.00),
        ], smooth=True),
        # Form -1 = open palm (fingers spread, palm to viewer); 0 = relaxed. Open as the arm lifts, relax on the way down.
        curve(f"ParamHand{main}Form", [
            (0.00, 0.00),
            (0.20, 0.00),
            (0.35, -1.00),
            (2.35, -1.00),
            (2.55, 0.00),
            (duration, 0.00),
        ]),
        curve(f"ParamArm{other}Shoulder", [
            (0.00, 0.00),
            (0.45, 0.08),
            (2.20, 0.07),
            (duration, 0.00),
        ]),
    ]


def _pointing_curves(curve, duration: float, main: str, other: str):
    """Build normalized pointing gesture curves for main side ('R' or 'L') using ONLY arm/hand params."""
    mp = _char_params()
    sh = float(mp.get("pointing_shoulder", 0.60))
    el = float(mp.get("pointing_elbow", 0.50))
    return [
        curve(f"ParamArm{main}Shoulder", [
            (0.00, 0.00),
            (0.35, sh),
            (0.85, sh),
            (1.05, sh + 0.04),
            (1.25, sh),
            (1.95, sh),
            (duration, 0.00),
        ]),
        curve(f"ParamArm{main}Elbow", [
            (0.00, 0.00),
            (0.35, el + 0.08),
            (0.55, el),
            (1.95, el),
            (duration, 0.00),
        ]),
        curve(f"ParamHand{main}Wrist", [
            (0.00, 0.00),
            (0.35, 0.16),
            (0.85, 0.14),
            (1.05, 0.28),
            (1.25, 0.14),
            (1.95, 0.14),
            (duration, 0.00),
        ]),
        curve(f"ParamHand{main}Form", [
            (0.00, 0.00),
            (0.15, 0.00),
            (0.30, 1.00),
            (2.10, 1.00),
            (2.30, 0.00),
            (duration, 0.00),
        ]),
        curve(f"ParamArm{other}Shoulder", [
            (0.00, 0.00),
            (0.40, -0.10),
            (1.95, -0.09),
            (duration, 0.00),
        ]),
    ]


def define(curve, motion):
    """Return (MOTIONS, MANIFEST) normalized motion definitions."""
    motions = {}

    # 1. Idle Body Sway (6.0s seamless C1 periodic loop; no eye/mouth/arm overlap)
    d_idle = 6.0
    motions["idle"] = motion(d_idle, [
        curve("ParamBreath", [
            (0.00, 0.25),
            (1.00, 0.85),
            (2.25, 0.05),
            (3.00, 0.25),
            (4.00, 0.85),
            (5.25, 0.05),
            (d_idle, 0.25),
        ], loop=True),
        curve("ParamBodyAngleZ", [
            (0.00, 0.00),
            (1.50, 0.36),
            (3.00, 0.00),
            (4.50, -0.36),
            (d_idle, 0.00),
        ], loop=True),
        curve("ParamBodyAngleX", [
            (0.00, 0.00),
            (1.50, 0.22),
            (3.00, 0.00),
            (4.50, -0.22),
            (d_idle, 0.00),
        ], loop=True),
        curve("ParamBodyAngleY", [
            (0.00, 0.16),
            (0.75, 0.00),
            (1.50, -0.18),
            (2.25, 0.00),
            (3.00, 0.16),
            (3.75, 0.00),
            (4.50, -0.18),
            (5.25, 0.00),
            (d_idle, 0.16),
        ], loop=True),
        curve("ParamAngleX", [
            (0.00, -0.04),
            (1.70, 0.14),
            (3.30, 0.04),
            (4.80, -0.14),
            (d_idle, -0.04),
        ], loop=True),
        curve("ParamAngleY", [
            (0.00, 0.02),
            (1.50, 0.10),
            (3.00, -0.06),
            (4.50, 0.08),
            (d_idle, 0.02),
        ], loop=True),
        curve("ParamAngleZ", [
            (0.00, 0.00),
            (1.60, -0.13),
            (3.20, 0.00),
            (4.60, 0.13),
            (d_idle, 0.00),
        ], loop=True),
        curve("ParamHaloFloat", [
            (0.00, -0.65),
            (1.50, 0.65),
            (3.00, -0.65),
            (4.50, 0.65),
            (d_idle, -0.65),
        ], loop=True),
    ], loop=True)

    # 2. Hand Wave (right & left; strictly arm/hand parameters only)
    d_wave = 2.8
    motions["hand_wave"] = motion(d_wave, _hand_wave_curves(curve, d_wave, "R", "L"))
    motions["hand_wave_left"] = motion(d_wave, _hand_wave_curves(curve, d_wave, "L", "R"))

    # 3. Pointing (right & left; strictly arm/hand parameters only)
    d_point = 2.6
    motions["pointing"] = motion(d_point, _pointing_curves(curve, d_point, "R", "L"))
    motions["pointing_left"] = motion(d_point, _pointing_curves(curve, d_point, "L", "R"))

    # 4. Nod (1.8s double nod, returns to base)
    d_nod = 1.8
    motions["nod"] = motion(d_nod, [
        curve("ParamAngleY", [(0.00, 0.00), (0.30, -0.55), (0.65, 0.12), (1.00, -0.35), (d_nod, 0.00)]),
        curve("ParamBodyAngleY", [(0.00, 0.00), (0.35, -0.25), (0.75, 0.05), (d_nod, 0.00)]),
    ])

    # 5. Look Left / Look Right (1.4s pose-hold for dual-character scenes)
    d_look = 1.4
    motions["look_left"] = motion(d_look, [
        curve("ParamAngleX", [(0.00, 0.00), (0.45, -0.80), (d_look, -0.73)]),
        curve("ParamBodyAngleX", [(0.00, 0.00), (0.50, -0.60), (d_look, -0.55)]),
        curve("ParamEyeBallX", [(0.00, 0.00), (0.35, -0.85), (d_look, -0.85)]),
    ])
    motions["look_right"] = motion(d_look, [
        curve("ParamAngleX", [(0.00, 0.00), (0.45, 0.80), (d_look, 0.73)]),
        curve("ParamBodyAngleX", [(0.00, 0.00), (0.50, 0.60), (d_look, 0.55)]),
        curve("ParamEyeBallX", [(0.00, 0.00), (0.35, 0.85), (d_look, 0.85)]),
    ])

    # 6. Look Front: return head/body/eyes to default from wherever look_left/right left them.
    # No hard-coded start pose: a constant-0 curve + fade-in blends from the current value.
    d_front = 1.0
    motions["look_front"] = motion(d_front, [
        curve("ParamAngleX", [(0.00, 0.00), (d_front, 0.00)]),
        curve("ParamBodyAngleX", [(0.00, 0.00), (d_front, 0.00)]),
        curve("ParamEyeBallX", [(0.00, 0.00), (d_front, 0.00)]),
    ])

    manifest = [
        ("idle", "Idle Body Sway", 0.4, 0.4, {"group": "Idle", "hold_end": False}),
        ("hand_wave", "Hand Wave", 0.3, 0.4, {"group": "Action", "hold_end": False}),
        ("hand_wave_left", "Hand Wave (Left)", 0.3, 0.4, {"group": "Action", "hold_end": False}),
        ("pointing", "Pointing", 0.25, 0.35, {"group": "Action", "hold_end": False}),
        ("pointing_left", "Pointing (Left)", 0.25, 0.35, {"group": "Action", "hold_end": False}),
        ("nod", "Nod", 0.3, 0.4, {"group": "Action", "hold_end": False}),
        ("look_left", "Look Left", 0.3, 0.4, {"group": "Action", "hold_end": True}),
        ("look_right", "Look Right", 0.3, 0.4, {"group": "Action", "hold_end": True}),
        ("look_front", "Look Front", 0.45, 0.3, {"group": "Action", "hold_end": False}),
    ]
    return motions, manifest
