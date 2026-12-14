#!/usr/bin/env python3
"""news_compile.py — 把 hydrogen 写的 screenplay.json 机械地编译成 /scenes 请求体（arona-scene/1）。

只做确定性的事，不做创作判断：
  1. screenplay 里每句的 audio 已由调用方（阿罗娜）填好（TTS 后上传的 wav 文件名）。
  2. 第一遍：不带镜头/动画，POST /scenes/validate，拿到每句的起止时间。
  3. 第二遍：用起止时间把「第几句用什么镜头 / 什么动画」换算成绝对时间，写入 camera.viewTimeline / actors[].animations，再 validate。
  4. 成功 → 写出 scene.json，stdout 打一行 JSON {"ok":true,...}；失败 → stdout 一行 {"ok":false,"errors":[...]}，退出码 2。

Live2D 版（--live2d，早报用）：
  演员直接是 Live2D 模型（Arona/Plana），按 /scenes/validate 的 Live2D 清单校验表情/动作名；不带 VRM 房间、镜头、全身动画。
  不加 --live2d 会按 VRM 清单（nod/shake/tilt/hop/shy 与 5 个表情）校验，hand_wave/pointing/gloom/blush 这类 Live2D 名字必被拒
  （E_SCENE_MOTION_UNKNOWN / E_SCENE_EXPR_UNKNOWN）——2026-12-13 早报试跑就是这么翻的。--live2d 之后仍接 news_live2d.py。

用法：
  python3 news_compile.py --screenplay sp.json --out scene.json --base http://127.0.0.1:27662 --key-file /workspace/plana-render/.key
  （阿罗娜在别的机器上就把 --base 换成 https://arona.gmgard.com，key 用 x-render-key 同一把）
"""
import argparse, json, sys, urllib.request, urllib.error

from news_voice import display_text

# 固定事实由脚本强制，不信任 hydrogen 的输出（避免它自己改模型/比例/机位）：
FIXED_ACTORS = [
    {'id': 'arona', 'vrm': 'arona_toon3c.vrm', 'name': 'アロナ', 'scale': 0.83},   # 与普拉娜等高（实测 425:424 px）
    {'id': 'plana', 'vrm': 'plana_polandick.vrm', 'name': 'プラナ', 'scale': 1},
]
FIXED_PORTRAIT = {'base_view': {'x': 0, 'y': 0.33, 'zoom': 2.6, 'pitch': 0, 'yaw': 0, 'lens': 1},   # 竖屏：两人头到脚都在画面里、占约 80% 高（duo 17:57 要求大部分上半身入画）
                  'cx': {'arona': 0.42, 'plana': 0.58}}
# 竖屏的单人景别（房间命名视角在竖屏里不合适：wide 人物太小，half 只剩头肩）。focus 再把镜头平移到说话人。
# 实测（2026-12-02 3090）：zoom 2.6 + lens 1 = 头到脚；lens 1.5 = 头到膝（大部分上半身）；lens 1.8 = 头到腰。
PORTRAIT_SHOTS = {
    'full': {'x': 0, 'y': 0.33, 'zoom': 2.6, 'pitch': 0, 'yaw': 0, 'lens': 1},
    'half': {'x': 0, 'y': 0.33, 'zoom': 2.6, 'pitch': 0, 'yaw': 0, 'lens': 1.5},
}
LIVE2D_ACTORS = [
    {'id': 'arona', 'name': 'アロナ', 'live2d': 'Arona'},
    {'id': 'plana', 'name': 'プラナ', 'live2d': 'Plana'},
]
LEAD = 0.15      # 镜头比句首提前开始过渡
DUR_DEFAULT = 0.5
OUTRO_AFTER = 0.3

def http(base, key, path, body=None):
    req = urllib.request.Request(base + path, data=(json.dumps(body).encode() if body is not None else None),
                                 headers={'x-render-key': key, 'content-type': 'application/json',
                                          # 公网入口在 Cloudflare 后面：默认的 Python-urllib User-Agent 会被拒（403, error code 1010）
                                          'User-Agent': 'Mozilla/5.0 (news_compile.py)'})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try: return e.code, json.load(e)
        except Exception: return e.code, {'error': 'HTTP %d' % e.code}

def fail(errors):
    print(json.dumps({'ok': False, 'errors': errors}, ensure_ascii=False)); sys.exit(2)

def build(sp, with_timing, starts, ends, info):
    sc = dict(sp['scene']); lines = sp['lines']
    sc['actors'] = FIXED_ACTORS                                   # 角色/模型/比例固定
    portrait = sc.get('canvas', 'portrait') == 'portrait'
    if portrait:                                                  # 竖屏机位与站位固定（命名视角 wide 在竖屏里人物只占约 20% 高）
        sc['base_view'] = FIXED_PORTRAIT['base_view']; sc['cx'] = FIXED_PORTRAIT['cx']
    canvas = {'orientation': sc.get('canvas', 'portrait'), 'fps': 24}
    d = {'schema': 'arona-scene/1', 'canvas': canvas, 'pre': 0.6, 'post': 1.2,
         'background': {'bg3d': sc.get('room', 'arona_room.glb')},
         'layout': {'template': sc.get('layout', 'duo-lr'),
                    'overrides': {a['id']: dict({'face': 'camera'}, **({'cx': sc['cx'][a['id']]} if sc.get('cx', {}).get(a['id']) is not None else {})) for a in sc['actors']}},
         'highlight': {'enabled': False}, 'nameplate': {'enabled': bool(sc.get('nameplate', True)), 'pos': 'auto'},
         'lookAt': {'mode': 'auto'},
         'actors': [], 'timeline': []}
    if sc.get('filter'): d['filter'] = sc['filter']
    for a in sc['actors']:
        x = {'id': a['id'], 'name': a.get('name', a['id']), 'vrm': a['vrm']}
        if a.get('scale') not in (None, 1, 1.0): x['scale'] = a['scale']
        d['actors'].append(x)
    prev = None
    for ln in lines:
        t = {'speaker': ln['speaker'], 'audio': ln['audio'], 'text': display_text(ln)}
        if prev is not None: t['gap'] = ln.get('gap', 0.35)
        for k in ('expr', 'action', 'to'):
            if ln.get(k): t[k] = ln[k]
        d['timeline'].append(t); prev = ln
    if with_timing:
        keys = []
        base_view = sc.get('base_view', 'wide')
        d['camera'] = {'view': base_view}
        for i, ln in enumerate(lines):
            shot = ln.get('shot')
            if not shot: continue
            v = shot['view']
            if portrait:
                if v == 'wide': v = base_view
                elif v in PORTRAIT_SHOTS: v = PORTRAIT_SHOTS[v]
            k = {'t': round(starts[i] - LEAD, 3), 'view': v, 'dur': shot.get('dur', DUR_DEFAULT)}
            if shot.get('focus'): k['focus'] = shot['focus']
            if shot.get('lens'): k['lens'] = shot['lens']
            keys.append(k)
        # 去重 + 保证过渡在下一关键帧前结束（时间不能相同）
        keys.sort(key=lambda k: k['t'])
        out = []
        for k in keys:
            if out and k['t'] - out[-1]['t'] < 0.05: out[-1] = k; continue
            out.append(k)
        # 末尾回到基础镜头
        if lines:
            out.append({'t': round(ends[-1] + OUTRO_AFTER, 3), 'view': base_view, 'dur': 0.5})
        for i in range(len(out) - 1):
            room = out[i+1]['t'] - out[i]['t'] - 0.02
            if out[i].get('dur', 0) > room: out[i]['dur'] = max(0, round(room, 3))
        if out: d['camera']['viewTimeline'] = out
        # 动画
        per = {a['id']: [] for a in sc['actors']}
        for i, ln in enumerate(lines):
            an = ln.get('anim')
            if not an: continue
            if an['file'] not in info.get('animations', {}):
                fail([{'path': 'lines[%d].anim.file' % i, 'message': 'unknown animation ' + an['file']}])
            who = an.get('actor') or ln['speaker']
            e = {'t': round(starts[i] + an.get('offset', 0), 3), 'file': an['file']}
            if an.get('layer'): e['layer'] = an['layer']
            per[who].append(e)
        for a in d['actors']:
            if per.get(a['id']): a['animations'] = per[a['id']]
    return d

def build_live2d(sp):
    """Live2D 中间物：只有演员（live2d 模型）+ 时间线；镜头/背景/滤镜/全身动画都交给 news_live2d.py。"""
    sc = sp['scene']
    d = {'schema': 'arona-scene/1', 'canvas': {'orientation': sc.get('canvas', 'portrait'), 'fps': 24}, 'pre': 0.6, 'post': 1.2,
         'background': {'color': '#1c2636'},
         'layout': {'template': 'duo-lr'},
         'nameplate': {'enabled': bool(sc.get('nameplate', True)), 'pos': 'auto'},
         'lookAt': {'mode': 'auto'},
         'actors': [dict(a) for a in LIVE2D_ACTORS], 'timeline': []}
    prev = None
    for ln in sp['lines']:
        t = {'speaker': ln['speaker'], 'audio': ln['audio'], 'text': display_text(ln)}
        if prev is not None: t['gap'] = ln.get('gap', 0.35)
        for k in ('expr', 'action', 'to'):
            if ln.get(k): t[k] = ln[k]
        d['timeline'].append(t); prev = ln
    return d

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--screenplay', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--base', default='http://127.0.0.1:27662'); ap.add_argument('--key-file', required=True)
    ap.add_argument('--live2d', action='store_true', help='Live2D 版中间物（早报用）：按 Live2D 清单校验名字，不生成 VRM 镜头/动画')
    a = ap.parse_args()
    key = open(a.key_file).read().strip()
    sp = json.load(open(a.screenplay, encoding='utf-8'))
    miss = [i for i, l in enumerate(sp['lines']) if not l.get('audio')]
    if miss: fail([{'path': 'lines[%d].audio' % i, 'message': 'audio not filled (TTS/upload first)'} for i in miss])
    try:
        for line in sp['lines']:
            display_text(line)
    except (KeyError, TypeError, ValueError) as e:
        fail([{'path': 'lines', 'message': str(e)}])
    if a.live2d:
        d = build_live2d(sp)
        st, r = http(a.base, key, '/scenes/validate', d)
        if st != 200 or not r.get('ok'): fail(r.get('errors') or [{'message': r.get('error', 'validate failed')}])
        json.dump(d, open(a.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        p = r['plan']
        print(json.dumps({'ok': True, 'out': a.out, 'mode': 'live2d', 'frames': p.get('frames'), 'videoSec': p.get('videoSec'),
                          'estSec': p.get('estSec'), 'vramGateMiB': p.get('vramGateMiB'), 'warnings': r.get('warnings', [])}, ensure_ascii=False))
        return
    st, info = http(a.base, key, '/info')
    if st != 200: fail([{'message': '/info HTTP %d' % st}])
    d1 = build(sp, False, None, None, info)
    st, r = http(a.base, key, '/scenes/validate', d1)
    if st != 200 or not r.get('ok'): fail(r.get('errors') or [{'message': r.get('error', 'validate failed')}])
    tl = r['plan']['timeline']
    starts = [x['start'] for x in tl]; ends = [x['end'] for x in tl]
    d2 = build(sp, True, starts, ends, info)
    st, r2 = http(a.base, key, '/scenes/validate', d2)
    if st != 200 or not r2.get('ok'): fail(r2.get('errors') or [{'message': r2.get('error', 'validate failed (2nd pass)')}])
    json.dump(d2, open(a.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    p = r2['plan']
    print(json.dumps({'ok': True, 'out': a.out, 'frames': p.get('frames'), 'videoSec': p.get('videoSec'),
                      'estSec': p.get('estSec'), 'vramGateMiB': p.get('vramGateMiB'),
                      'cameraSwitches': (p.get('camera') or {}).get('switches'), 'warnings': r2.get('warnings', [])}, ensure_ascii=False))

if __name__ == '__main__': main()
