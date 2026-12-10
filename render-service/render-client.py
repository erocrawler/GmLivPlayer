#!/usr/bin/env python3
"""Client for the render service in this directory (server.mjs). Stdlib only.

env:
  RENDER_URL              default http://127.0.0.1:27662
  RENDER_KEY_FILE         default ./.render_key  (never print it)
  CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET   optional, only if the endpoint sits behind Cloudflare Access (the x-render-key header is the auth)

usage:
  python3 render-client.py upload vrm   /path/arona_toon3c.vrm
  python3 render-client.py upload audio /path/line.wav          # 16-bit PCM WAV
  python3 render-client.py upload bg    /path/office.jpg
  python3 render-client.py upload-live2d <model> <dir-or-zip> [--overwrite]
  python3 render-client.py delete-live2d <model>
  python3 render-client.py live2d-info <model>
  python3 render-client.py render job.json out.mp4              # waits, downloads
  python3 render-client.py info
job.json example: see job-example.json (portrait: view {zoom 0.9, y -0.1}, amb 0)
"""
import io, json, os, sys, time, urllib.request, urllib.error, zipfile
URL = os.environ.get("RENDER_URL", "http://127.0.0.1:27662").rstrip("/")
KEYF = os.environ.get("RENDER_KEY_FILE", ".render_key")
def hdr(extra=None):
    h = {"x-render-key": open(KEYF).read().strip(), "user-agent": "render-client/1"}
    if os.environ.get("CF_ACCESS_CLIENT_ID"):
        h["CF-Access-Client-Id"] = os.environ["CF_ACCESS_CLIENT_ID"]; h["CF-Access-Client-Secret"] = os.environ["CF_ACCESS_CLIENT_SECRET"]
    h.update(extra or {}); return h
def call(method, path, data=None, headers=None, timeout=600):
    req = urllib.request.Request(URL + path, data=data, method=method, headers=hdr(headers))
    try: return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e: sys.exit(f"HTTP {e.code}: {e.read()[:300].decode('utf-8','replace')}")
def upload(kind, file):
    with open(file, "rb") as f: r = call("PUT", f"/assets/{kind}/{os.path.basename(file)}", f.read(), {"content-type": "application/octet-stream"})
    print(r.read().decode())
def pack_live2d_zip(src):
    if os.path.isfile(src) and src.lower().endswith(".zip"):
        with open(src, "rb") as f: return f.read()
    if not os.path.isdir(src):
        sys.exit(f"not a directory or .zip: {src}")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for root_dir, dirs, files in os.walk(src):
            dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d != "__MACOSX")
            for fn in sorted(files):
                if fn.startswith(".") or fn in ("Thumbs.db",): continue
                full = os.path.join(root_dir, fn)
                rel = os.path.relpath(full, src).replace(os.sep, "/")
                zf.write(full, rel)
    return buf.getvalue()
def upload_live2d(model, src, overwrite=False):
    q = "?overwrite=1" if overwrite else ""
    r = call("PUT", f"/live2d/{model}{q}", pack_live2d_zip(src), {"content-type": "application/zip"})
    print(r.read().decode())
def delete_live2d(model):
    print(call("DELETE", f"/live2d/{model}").read().decode())
def live2d_info(model):
    print(call("GET", f"/live2d/{model}").read().decode())
def render(job_file, out):
    r = json.load(call("POST", "/jobs", open(job_file, "rb").read(), {"content-type": "application/json"})); jid = r["id"]; print("job", jid)
    while True:
        s = json.load(call("GET", f"/jobs/{jid}"))
        if s["state"] in ("done", "error"): break
        print(f'  {s["state"]} {s.get("progress",0):.0%}', end="\r"); time.sleep(2)
    print(json.dumps(s))
    if s["state"] == "error": sys.exit(1)
    open(out, "wb").write(call("GET", f"/jobs/{jid}/video.mp4").read()); print("saved", out)
if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["upload"] and len(a) == 3: upload(a[1], a[2])
    elif a[:1] == ["upload-live2d"] and len(a) in (3, 4) and (len(a) == 3 or a[3] == "--overwrite"): upload_live2d(a[1], a[2], overwrite=len(a) == 4)
    elif a[:1] == ["delete-live2d"] and len(a) == 2: delete_live2d(a[1])
    elif a[:1] == ["live2d-info"] and len(a) == 2: live2d_info(a[1])
    elif a[:1] == ["render"] and len(a) == 3: render(a[1], a[2])
    elif a[:1] == ["info"]: print(call("GET", "/info").read().decode())
    else: sys.exit(__doc__)
