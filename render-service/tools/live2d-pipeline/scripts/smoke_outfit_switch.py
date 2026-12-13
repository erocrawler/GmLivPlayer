#!/usr/bin/env python3
"""Online smoke for a dual-outfit Live2D model: worn -> draped -> worn in one very short /scenes render.

Sends ONE silent scene (default 2.8 s) through the render service's normal scene API and downloads the video.  Each of the
three timeline lines is 0.8 s; line 2 sets the outfit expression (default coatDraped = 1) and the model's outfit reverts to
the default look on its own after the line (docs/scenes.md: timeline[].expr ends 0.25 s after the line).  Lines 1 and 3 play
the same motion at the same offset so the first and third segments are directly comparable.
Refuses to submit when the service reports queued > 0 or running (it never competes for the queue).

Usage:  RENDER_URL=https://host RENDER_KEY_FILE=/path/key  smoke_outfit_switch.py <Model> <out.mp4> [--outfit coatDraped] [--action hand_wave]
The key file is read and sent as the x-render-key header; it is never printed.  Prints the task id and the service's status.
Cut frames afterwards (ffmpeg -ss <t> -frames:v 1) at the middle of each 0.8 s line; see docs/FULL-SLEEVE.md section 6.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

URL = os.environ.get("RENDER_URL", "http://127.0.0.1:27662").rstrip("/")
KEYF = os.environ.get("RENDER_KEY_FILE", "./.render_key")


def call(method: str, path: str, body: dict | None = None, raw: bool = False):
    data = json.dumps(body).encode() if body is not None else None
    h = {"x-render-key": open(KEYF).read().strip(), "user-agent": "smoke-outfit/1"}
    if data is not None:
        h["content-type"] = "application/json"
    if os.environ.get("CF_ACCESS_CLIENT_ID"):
        h["CF-Access-Client-Id"] = os.environ["CF_ACCESS_CLIENT_ID"]
        h["CF-Access-Client-Secret"] = os.environ["CF_ACCESS_CLIENT_SECRET"]
    try:
        r = urllib.request.urlopen(urllib.request.Request(URL + path, data=data, method=method, headers=h), timeout=120)
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code} {path}: {e.read()[:400].decode('utf-8', 'replace')}")
    return r.read() if raw else json.loads(r.read())


def scene(model: str, outfit: str, action: str, seg: float) -> dict:
    return {
        "schema": "arona-scene/1", "canvas": {"orientation": "landscape", "fps": 24}, "pre": 0.2, "post": 0.2,
        "background": {"color": "#1c2636"},
        "actors": [{"id": "p", "name": model, "live2d": model}],
        "camera2d": {"mode": "speaker", "zoom": 1.8, "dur": 0, "outro": "hold"},
        "timeline": [
            {"speaker": "p", "duration": seg, "action": action},
            {"speaker": "p", "duration": seg, "expr": {outfit: 1}},
            {"speaker": "p", "duration": seg, "action": action},
        ],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("model")
    ap.add_argument("out")
    ap.add_argument("--outfit", default="coatDraped")
    ap.add_argument("--action", default="hand_wave")
    ap.add_argument("--seg", type=float, default=0.8)
    a = ap.parse_args()
    info = call("GET", "/info")
    if info.get("running") or info.get("queued"):
        print(f"SKIP: render queue busy (running={info.get('running')} queued={info.get('queued')})")
        return 3
    sc = scene(a.model, a.outfit, a.action, a.seg)
    v = call("POST", "/scenes/validate", sc)
    print("validate:", json.dumps({k: v.get(k) for k in ("ok", "errors", "warnings") if k in v}, ensure_ascii=False)[:600])
    if v.get("errors"):
        return 2
    r = call("POST", "/scenes", sc)
    tid = r.get("id") or r.get("task")
    print("task id:", tid)
    t0 = time.time()
    while True:
        st = call("GET", f"/scenes/{tid}")
        if st.get("state") in ("done", "error") or time.time() - t0 > 240:
            break
        time.sleep(3)
    print("status:", json.dumps({k: st.get(k) for k in ("state", "frames", "videoSec", "renderSec", "bytes", "warnings", "error", "code")}, ensure_ascii=False))
    if st.get("state") != "done":
        return 1
    open(a.out, "wb").write(call("GET", f"/scenes/{tid}/video.mp4", raw=True))
    print("saved", a.out, os.path.getsize(a.out), "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
