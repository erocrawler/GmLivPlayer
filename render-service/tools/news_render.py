#!/usr/bin/env python3
"""news_render.py - 提交 scene-l2d.json → 轮询 → 取片 → 机械验收（§5），一条命令，失败就停。

  python3 news_render.py --scene scene-l2d.json --out-dir render --base https://arona.gmgard.com --key-file /AstrBot/data/.arona_render_key
步骤：POST /scenes/validate（拿 videoSec）→ POST /scenes（id 必须 12 位十六进制）→ 每 3 秒 GET /scenes/<id>（done/error，--timeout 秒后放弃）
      → GET /scenes/<id>/video.mp4 存 <out-dir>/video.mp4 → 验收：> 100 KB；ffprobe 时长与 videoSec 差 < 0.5 秒；抽开头/中间/结尾三帧存 <out-dir>/frame_{start,mid,end}.jpg。
输出：最后一行 JSON 摘要（id、videoSec、renderSec、各步耗时、验收结果）。**不发群**；发群用 send-media。
退出码：0 通过；2 validate 未过 / 提交被拒；3 渲染 error 或超时；4 验收未过（成片仍留在 out-dir）。
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request


def http(base, key, method, path, body=None, raw=False, timeout=60):
    req = urllib.request.Request(base.rstrip('/') + path, method=method,
                                 data=(json.dumps(body).encode() if body is not None else None),
                                 headers={'x-render-key': key, 'content-type': 'application/json', 'User-Agent': 'Mozilla/5.0 (news_render.py)'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read()
            return r.status, (data if raw else json.loads(data))
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except ValueError:
            return e.code, {'error': 'HTTP %d' % e.code}


def probe_duration(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path],
                         capture_output=True, text=True, timeout=60)
    return float(out.stdout.strip())


def extract_frame(path, t, out):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', '%.2f' % t, '-i', path, '-frames:v', '1', '-q:v', '3', out],
                   capture_output=True, timeout=60)
    return os.path.exists(out) and os.path.getsize(out) > 1000


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--scene', required=True); ap.add_argument('--out-dir', required=True)
    ap.add_argument('--base', default='https://arona.gmgard.com'); ap.add_argument('--key-file', default='/AstrBot/data/.arona_render_key')
    ap.add_argument('--timeout', type=int, default=900)
    a = ap.parse_args(argv)
    with open(a.key_file, encoding='utf-8') as f:
        key = f.read().strip()
    with open(a.scene, encoding='utf-8') as f:
        scene = json.load(f)
    os.makedirs(a.out_dir, exist_ok=True)
    t0 = time.time(); steps = {}
    st, v = http(a.base, key, 'POST', '/scenes/validate', scene)
    if st != 200 or not v.get('plan'):
        print(json.dumps({'ok': False, 'stage': 'validate', 'http': st, 'errors': v.get('errors') or v.get('error')}, ensure_ascii=False)); return 2
    video_sec = v['plan'].get('videoSec')
    st, r = http(a.base, key, 'POST', '/scenes', scene)
    sid = r.get('id') if isinstance(r, dict) else None
    if st not in (200, 201, 202) or not isinstance(sid, str) or not re.fullmatch(r'[0-9a-f]{12}', sid):
        print(json.dumps({'ok': False, 'stage': 'submit', 'http': st, 'body': r}, ensure_ascii=False)[:1500]); return 2
    steps['submit'] = round(time.time() - t0, 1)
    detail = {}
    while time.time() - t0 < a.timeout:
        time.sleep(3)
        st, detail = http(a.base, key, 'GET', '/scenes/' + sid, timeout=30)
        if st != 200:
            continue
        if detail.get('state') == 'done':
            break
        if detail.get('state') == 'error':
            print(json.dumps({'ok': False, 'stage': 'render', 'id': sid, 'detail': detail}, ensure_ascii=False)[:2000]); return 3
    else:
        print(json.dumps({'ok': False, 'stage': 'timeout', 'id': sid, 'state': detail.get('state'), 'progress': detail.get('progress')}, ensure_ascii=False)); return 3
    steps['render'] = round(time.time() - t0 - steps['submit'], 1)
    st, data = http(a.base, key, 'GET', '/scenes/%s/video.mp4' % sid, raw=True, timeout=180)
    video = os.path.join(a.out_dir, 'video.mp4')
    if st != 200:
        print(json.dumps({'ok': False, 'stage': 'download', 'http': st, 'id': sid})); return 3
    with open(video, 'wb') as f:
        f.write(data)
    steps['download'] = round(time.time() - t0 - steps['submit'] - steps['render'], 1)
    checks, ok = {}, True
    checks['size'] = len(data); ok &= len(data) > 100 * 1024
    dur = probe_duration(video); checks['duration'] = round(dur, 2); checks['videoSec'] = video_sec
    checks['durationDiff'] = round(abs(dur - float(video_sec)), 2) if video_sec is not None else None
    ok &= checks['durationDiff'] is not None and checks['durationDiff'] < 0.5
    for name, t in (('start', 0.5), ('mid', dur / 2), ('end', max(dur - 0.5, 0))):
        checks['frame_' + name] = extract_frame(video, t, os.path.join(a.out_dir, 'frame_%s.jpg' % name)); ok &= checks['frame_' + name]
    print(json.dumps({'ok': bool(ok), 'id': sid, 'videoSec': video_sec, 'renderSec': detail.get('renderSec'), 'stepsSec': steps, 'checks': checks,
                      'video': video}, ensure_ascii=False))
    return 0 if ok else 4


if __name__ == '__main__':
    sys.exit(main())
