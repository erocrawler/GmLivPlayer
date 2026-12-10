"""Standard Generated Live2D Rig Contract (v1) and conventional parameter references."""

import re

# Ordered standard parameter contract:
# (id, vmin, vmax, vdef, group, display_name)
STANDARD_PARAMS: list[tuple[str, float, float, float, str, str]] = [
    # Head
    ("ParamAngleX", -30.0, 30.0, 0.0, "Head", "Head Yaw (Angle X)"),
    ("ParamAngleY", -30.0, 30.0, 0.0, "Head", "Head Pitch (Angle Y)"),
    ("ParamAngleZ", -30.0, 30.0, 0.0, "Head", "Head Tilt (Angle Z)"),
    # Body & Breath
    ("ParamBodyAngleX", -10.0, 10.0, 0.0, "Body", "Body Turn (X)"),
    ("ParamBodyAngleY", -10.0, 10.0, 0.0, "Body", "Body Lean/Bounce (Y)"),
    ("ParamBodyAngleZ", -10.0, 10.0, 0.0, "Body", "Body Sway/Tilt (Z)"),
    ("ParamBreath", 0.0, 1.0, 0.0, "Body", "Breath"),
    # Eyes & Brows
    ("ParamEyeLOpen", 0.0, 1.0, 1.0, "Eyes", "Left Eye Open"),
    ("ParamEyeROpen", 0.0, 1.0, 1.0, "Eyes", "Right Eye Open"),
    ("ParamEyeLSmile", 0.0, 1.0, 0.0, "Eyes", "Left Eye Smile"),
    ("ParamEyeRSmile", 0.0, 1.0, 0.0, "Eyes", "Right Eye Smile"),
    ("ParamEyeBallX", -1.0, 1.0, 0.0, "Eyes", "Eye Gaze X"),
    ("ParamEyeBallY", -1.0, 1.0, 0.0, "Eyes", "Eye Gaze Y"),
    ("ParamBrowLY", -1.0, 1.0, 0.0, "Brows", "Left Brow Y"),
    ("ParamBrowRY", -1.0, 1.0, 0.0, "Brows", "Right Brow Y"),
    ("ParamBrowLAngle", -1.0, 1.0, 0.0, "Brows", "Left Brow Angle"),
    ("ParamBrowRAngle", -1.0, 1.0, 0.0, "Brows", "Right Brow Angle"),
    # Mouth & Cheek
    ("ParamMouthOpenY", 0.0, 1.0, 0.0, "Mouth", "Mouth Open"),
    ("ParamMouthForm", -1.0, 1.0, 0.0, "Mouth", "Mouth Form"),
    ("ParamMouthWobble", 0.0, 1.0, 0.0, "Mouth", "Wobble Mouth"),
    ("ParamCheek", 0.0, 1.0, 0.0, "Face", "Cheek Blush"),
    # Facial Expression Overlays (all [0, 1], independent of auto-blink ParamEye*Open)
    ("ParamEyeHide", 0.0, 1.0, 0.0, "Expressions", "Hide Base Eyes"),
    ("ParamEyeCircle", 0.0, 1.0, 0.0, "Expressions", "White Circle Eyes"),
    ("ParamEyeStar", 0.0, 1.0, 0.0, "Expressions", "Starry Eyes"),
    ("ParamEyeJitome", 0.0, 1.0, 0.0, "Expressions", "Jitome Half-Lids"),
    ("ParamEyeSmileArc", 0.0, 1.0, 0.0, "Expressions", "Smile Arc Eyes"),
    ("ParamEyeRelaxed", 0.0, 1.0, 0.0, "Expressions", "Relaxed Lids"),
    ("ParamEyeHau", 0.0, 1.0, 0.0, "Expressions", "Hau (> <) Eyes"),
    ("ParamEyeSpiral", 0.0, 1.0, 0.0, "Expressions", "Spiral (@ @) Eyes"),
    ("ParamEyeSad", 0.0, 1.0, 0.0, "Expressions", "Sad Brimming Tears"),
    ("ParamEyeCry", 0.0, 1.0, 0.0, "Expressions", "Streaming Cry Tears"),
    ("ParamAngryPuff", 0.0, 1.0, 0.0, "Expressions", "Angry Puffy Cheeks"),
    ("ParamSweat", 0.0, 1.0, 0.0, "Expressions", "Temple Sweatdrop"),
    ("ParamGloom", 0.0, 1.0, 0.0, "Expressions", "Forehead Gloom Shadow"),
    # Articulated Arms & Hands (mirrored semantics: +1 = raise/flex/inward on BOTH sides)
    ("ParamArmRShoulder", -1.0, 1.0, 0.0, "Arms", "Right Arm Shoulder"),
    ("ParamArmRElbow", -1.0, 1.0, 0.0, "Arms", "Right Arm Elbow"),
    ("ParamHandRWrist", -1.0, 1.0, 0.0, "Arms", "Right Hand Wrist"),
    ("ParamHandRForm", -1.0, 1.0, 0.0, "Arms", "Right Hand Form (-1 open palm, 0 relaxed, +1 point)"),
    ("ParamArmLShoulder", -1.0, 1.0, 0.0, "Arms", "Left Arm Shoulder"),
    ("ParamArmLElbow", -1.0, 1.0, 0.0, "Arms", "Left Arm Elbow"),
    ("ParamHandLWrist", -1.0, 1.0, 0.0, "Arms", "Left Hand Wrist"),
    ("ParamHandLForm", -1.0, 1.0, 0.0, "Arms", "Left Hand Form (-1 open palm, 0 relaxed, +1 point)"),
    # Physics Outputs (never motion-driven directly)
    ("ParamHairFront", -1.0, 1.0, 0.0, "Physics", "Front Hair Sway"),
    ("ParamHairSide", -1.0, 1.0, 0.0, "Physics", "Side Hair Sway"),
    ("ParamHairBack", -1.0, 1.0, 0.0, "Physics", "Back Hair Sway"),
    # Optional Accessory
    ("ParamHaloFloat", -1.0, 1.0, 0.0, "Accessory", "Halo Float"),
]

STANDARD_PARAM_MAP: dict[str, tuple[float, float, float, str, str]] = {
    pid: (vmin, vmax, vdef, grp, disp)
    for pid, vmin, vmax, vdef, grp, disp in STANDARD_PARAMS
}

IDLE_PARAMS: set[str] = {
    "ParamBreath",
    "ParamBodyAngleX",
    "ParamBodyAngleY",
    "ParamBodyAngleZ",
    "ParamAngleX",
    "ParamAngleY",
    "ParamAngleZ",
    "ParamHaloFloat",
}

ARM_PARAMS: set[str] = {
    "ParamArmRShoulder",
    "ParamArmRElbow",
    "ParamHandRWrist",
    "ParamHandRForm",
    "ParamArmLShoulder",
    "ParamArmLElbow",
    "ParamHandLWrist",
    "ParamHandLForm",
}


def conventional_reference(pid: str) -> tuple[float, tuple[float, float]] | None:
    """Return (default, (min, max)) for standard rig IDs or conventional Cubism IDs."""
    if pid in STANDARD_PARAM_MAP:
        vmin, vmax, vdef, _, _ = STANDARD_PARAM_MAP[pid]
        return vdef, (vmin, vmax)
    if re.fullmatch(r"ParamAngle[XYZ]", pid):
        return 0.0, (-30.0, 30.0)
    if re.fullmatch(r"ParamBodyAngle[XYZ]", pid):
        return 0.0, (-10.0, 10.0)
    if pid in ("ParamEyeLOpen", "ParamEyeROpen"):
        return 1.0, (0.0, 1.0)
    if pid in ("ParamEyeLSmile", "ParamEyeRSmile", "ParamMouthOpenY", "ParamCheek", "ParamBreath"):
        return 0.0, (0.0, 1.0)
    if pid in ("ParamEyeBallX", "ParamEyeBallY", "ParamMouthForm") or re.fullmatch(r"ParamBrow[LR](?:X|Y|Angle|Form)", pid):
        return 0.0, (-1.0, 1.0)
    if re.fullmatch(r"ParamArm[LR](?:Shoulder|Elbow|A|B)", pid) or re.fullmatch(r"ParamHand[LR](?:Wrist|Angle)", pid):
        return 0.0, (-1.0, 1.0)
    if re.fullmatch(r"ParamHand[LR]Form", pid):
        return 0.0, (-1.0, 1.0)  # 3-state selector: -1 open palm / 0 relaxed / +1 point
    if pid == "ParamHaloFloat":
        return 0.0, (-1.0, 1.0)
    return None
