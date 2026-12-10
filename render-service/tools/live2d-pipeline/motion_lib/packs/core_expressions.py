"""Standard expression definitions matching prod Arona VRM + DSGongpi feature parity.

CRITICAL player compatibility rule:
render-live2d overwrites ParamEyeLOpen, ParamEyeROpen (auto-blink), and
ParamMouthOpenY (lip sync) EVERY frame after applying expressions. Therefore NONE
of these expressions touch ParamEye*Open or ParamMouthOpenY; comic/closed eye
modes work cleanly via ParamEyeHide + dedicated eye layers.
"""


def _p(pid: str, value: float, blend: str = "Overwrite") -> dict:
    return {"Id": pid, "Value": float(value), "Blend": blend}


def _expr(params: list[tuple[str, float, str]], fade_in: float = 0.35, fade_out: float = 0.35) -> dict:
    return {
        "FadeInTime": float(fade_in),
        "FadeOutTime": float(fade_out),
        "Parameters": [_p(pid, val, blend) for pid, val, blend in params],
    }


EXPRESSIONS: dict[str, dict] = {
    "happy": _expr([
        ("ParamMouthForm", 1.0, "Overwrite"),
        ("ParamCheek", 0.65, "Overwrite"),
        ("ParamEyeLSmile", 0.6, "Overwrite"),
        ("ParamEyeRSmile", 0.6, "Overwrite"),
        ("ParamBrowLY", 0.35, "Add"),
        ("ParamBrowRY", 0.35, "Add"),
    ], fade_in=0.4, fade_out=0.4),
    "smile": _expr([
        ("ParamMouthForm", 0.75, "Overwrite"),
        ("ParamCheek", 0.35, "Overwrite"),
        ("ParamBrowLY", 0.15, "Add"),
        ("ParamBrowRY", 0.15, "Add"),
    ], fade_in=0.4, fade_out=0.4),
    "smileEyes": _expr([
        ("ParamEyeHide", 1.0, "Overwrite"),
        ("ParamEyeSmileArc", 1.0, "Overwrite"),
        ("ParamCheek", 0.45, "Add"),
        ("ParamMouthForm", 0.7, "Overwrite"),
    ], fade_in=0.25, fade_out=0.3),
    "relaxed": _expr([
        ("ParamEyeRelaxed", 1.0, "Overwrite"),
        ("ParamMouthForm", 0.45, "Overwrite"),
        ("ParamBrowLY", 0.12, "Add"),
        ("ParamBrowRY", 0.12, "Add"),
    ]),
    "angry": _expr([
        ("ParamAngryPuff", 1.0, "Overwrite"),
        ("ParamBrowLAngle", -1.0, "Overwrite"),
        ("ParamBrowRAngle", -1.0, "Overwrite"),
        ("ParamBrowLY", -0.55, "Overwrite"),
        ("ParamBrowRY", -0.55, "Overwrite"),
        ("ParamMouthForm", -0.95, "Overwrite"),
        ("ParamCheek", 0.55, "Overwrite"),
    ], fade_in=0.3, fade_out=0.35),
    "sad": _expr([
        ("ParamEyeSad", 1.0, "Overwrite"),
        ("ParamBrowLAngle", 1.0, "Overwrite"),
        ("ParamBrowRAngle", 1.0, "Overwrite"),
        ("ParamBrowLY", -0.35, "Overwrite"),
        ("ParamBrowRY", -0.35, "Overwrite"),
        ("ParamMouthForm", -0.95, "Overwrite"),
        ("ParamAngleY", -7.0, "Add"),
    ], fade_in=0.35, fade_out=0.4),
    "surprised": _expr([
        ("ParamEyeHide", 1.0, "Overwrite"),
        ("ParamEyeCircle", 1.0, "Overwrite"),
        ("ParamBrowLY", 0.9, "Overwrite"),
        ("ParamBrowRY", 0.9, "Overwrite"),
        ("ParamBrowLAngle", 0.35, "Overwrite"),
        ("ParamBrowRAngle", 0.35, "Overwrite"),
        ("ParamMouthForm", -1.0, "Overwrite"),
        ("ParamAngleY", 5.0, "Add"),
    ], fade_in=0.2, fade_out=0.35),
    "roundEyes": _expr([
        ("ParamEyeHide", 1.0, "Overwrite"),
        ("ParamEyeCircle", 1.0, "Overwrite"),
    ], fade_in=0.2, fade_out=0.3),
    "sweat": _expr([
        ("ParamSweat", 1.0, "Overwrite"),
        ("ParamBrowLAngle", 0.75, "Overwrite"),
        ("ParamBrowRAngle", 0.75, "Overwrite"),
        ("ParamBrowLY", 0.25, "Add"),
        ("ParamBrowRY", 0.25, "Add"),
        ("ParamMouthForm", 0.45, "Overwrite"),
        ("ParamCheek", 0.35, "Add"),
    ], fade_in=0.25, fade_out=0.35),
    "starEyes": _expr([
        ("ParamEyeStar", 1.0, "Overwrite"),
        ("ParamBrowLY", 0.3, "Add"),
        ("ParamBrowRY", 0.3, "Add"),
        ("ParamCheek", 0.3, "Add"),
    ], fade_in=0.25, fade_out=0.35),
    "jitomeEyes": _expr([
        ("ParamEyeJitome", 1.0, "Overwrite"),
        ("ParamBrowLY", -0.55, "Overwrite"),
        ("ParamBrowRY", -0.55, "Overwrite"),
        ("ParamMouthForm", -0.45, "Overwrite"),
    ], fade_in=0.25, fade_out=0.3),
    "jitome": _expr([
        ("ParamEyeJitome", 1.0, "Overwrite"),
        ("ParamBrowLY", -0.55, "Overwrite"),
        ("ParamBrowRY", -0.55, "Overwrite"),
        ("ParamMouthForm", -0.45, "Overwrite"),
    ], fade_in=0.25, fade_out=0.3),
    "shy": _expr([
        ("ParamCheek", 1.0, "Overwrite"),
        ("ParamBrowLAngle", 0.55, "Overwrite"),
        ("ParamBrowRAngle", 0.55, "Overwrite"),
        ("ParamBrowLY", -0.2, "Add"),
        ("ParamBrowRY", -0.2, "Add"),
        ("ParamMouthForm", 0.25, "Overwrite"),
        ("ParamEyeBallY", -0.35, "Add"),
    ], fade_in=0.4, fade_out=0.4),
    "blush": _expr([
        ("ParamCheek", 1.0, "Overwrite"),
    ], fade_in=0.4, fade_out=0.4),
    "cry": _expr([
        ("ParamEyeCry", 1.0, "Overwrite"),
        ("ParamEyeSad", 1.0, "Overwrite"),
        ("ParamBrowLAngle", 1.0, "Overwrite"),
        ("ParamBrowRAngle", 1.0, "Overwrite"),
        ("ParamBrowLY", -0.45, "Overwrite"),
        ("ParamBrowRY", -0.45, "Overwrite"),
        ("ParamMouthForm", -0.95, "Overwrite"),
        ("ParamCheek", 0.45, "Overwrite"),
    ], fade_in=0.35, fade_out=0.4),
    "gloom": _expr([
        ("ParamGloom", 1.0, "Overwrite"),
        ("ParamBrowLY", -0.4, "Overwrite"),
        ("ParamBrowRY", -0.4, "Overwrite"),
        ("ParamBrowLAngle", 0.55, "Overwrite"),
        ("ParamBrowRAngle", 0.55, "Overwrite"),
        ("ParamMouthForm", -0.7, "Overwrite"),
    ], fade_in=0.35, fade_out=0.4),
    "faceShadow": _expr([
        ("ParamGloom", 1.0, "Overwrite"),
    ], fade_in=0.3, fade_out=0.35),
    "hauEyes": _expr([
        ("ParamEyeHide", 1.0, "Overwrite"),
        ("ParamEyeHau", 1.0, "Overwrite"),
        ("ParamCheek", 0.4, "Add"),
    ], fade_in=0.2, fade_out=0.3),
    "spiralEyes": _expr([
        ("ParamEyeHide", 1.0, "Overwrite"),
        ("ParamEyeSpiral", 1.0, "Overwrite"),
    ], fade_in=0.2, fade_out=0.3),
    "wobbleMouth": _expr([
        ("ParamMouthWobble", 1.0, "Overwrite"),
    ], fade_in=0.2, fade_out=0.25),
}
