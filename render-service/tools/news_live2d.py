#!/usr/bin/env python3
"""news_live2d.py — 把 news_compile.py 编出的 VRM 版 scene.json 机械地转成 Live2D 版（arona-scene/1，平面背景 + camera2d）。

只做确定性的事，不做创作判断（台词、表情、动作取 hydrogen 原值，装不下的就丢掉并报告）：
  1. 角色 arona/plana -> Live2D 模型 Arona/Plana；去掉 VRM 专属字段（vrm/scale/move/animations/filter/camera/3D 房间）。
  2. 表情、动作按 GET /info 的 live2dModels 过滤；表情权重吸附到该表情允许的档位（二值表情只收 0/1，其余 0/0.5/1），
     服装开关表情（outfits，如 coatDraped）一律丢弃——早报用默认服装。
  3. 背景：默认用渲染机上的 classroom-flood.jpg（积水教室，duo 2026-12-11 指定）；缺图时退回纯色并报 warning。
  4. 镜头：默认 camera2d 说话人特写（mode:speaker，outro:wide）。叠图卡的台词（来自 --screenplay 的 overlays，或 --wide-lines）
     改用全景，避免卡片盖脸：先 /scenes/validate 取每句实际起止，再写手工 camera2d.keys。
  5. 最后再 /scenes/validate 一遍；成功写出 --out，stdout 打一行 {"ok":true,...}；失败 {"ok":false,"errors":[...]}，退出码 2。

用法：
  python3 news_live2d.py --scene scene.json --out scene-l2d.json --base https://arona.gmgard.com --key-file <key> \
      [--screenplay sp.json] [--wide-lines l3,l4] [--zoom 2.0] [--background-image classroom-flood.jpg | --background-image '' --background '#1c2636']
"""
import argparse, json, sys, urllib.request, urllib.error
from copy import deepcopy

MODELS = {'arona': 'Arona', 'plana': 'Plana'}
SKIP_MOTIONS = {'idle'}   # idle 由后端自带；look_* 由 lookAt 自动处理
ACTOR_FIELDS_DROP = ('vrm', 'backend', 'scale', 'move', 'animations', 'anim', 'idle', 'place', 'cx')
TIME_EPS = 1e-6

def http(base, key, path, body=None):
    req = urllib.request.Request(base + path, data=(json.dumps(body).encode() if body is not None else None),
                                 headers={'x-render-key': key, 'content-type': 'application/json',
                                          'User-Agent': 'Mozilla/5.0 (news_live2d.py)'})   # Cloudflare 会拒默认 Python UA
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try: return e.code, json.load(e)
        except Exception: return e.code, {'error': 'HTTP %d' % e.code}

def fail(errors):
    print(json.dumps({'ok': False, 'errors': errors}, ensure_ascii=False)); sys.exit(2)

def snap(weight, levels):
    """吸附到允许档位里最近的一个（并列取高档）。"""
    return min(levels, key=lambda lv: (abs(lv - weight), -lv))

def convert(scene, info, zoom, background, bg_image=None):
    if scene.get('schema') != 'arona-scene/1' or not 1 <= len(scene.get('actors', [])) <= 2:
        raise ValueError('expected a compiled arona-scene/1 request with one or two actors')
    models = info.get('live2dModels') or {}
    sc = deepcopy(scene); warnings = []; caps = {}
    for a in sc['actors']:
        model = MODELS.get(a['id'])
        if model not in models: raise ValueError('no Live2D model for actor %r in /info.live2dModels' % a['id'])
        m = models[model]
        outfits = set(m.get('outfits') or [])
        caps[a['id']] = {'motions': {x['alias'] for x in m.get('motions', [])} - SKIP_MOTIONS - {x['alias'] for x in m.get('motions', []) if x['alias'].startswith('look_')},
                         'expr': set(m.get('expressions') or []) - outfits,
                         'levels': m.get('expressionLevels') or {}}
        for f in ACTOR_FIELDS_DROP:
            if f in a:
                if f in ('move', 'animations', 'anim'): warnings.append('%s: dropped %s (VRM only)' % (a['id'], f))
                a.pop(f)
        a['live2d'] = model

    def cues(item, aid, label):
        c = caps[aid]
        for key in ('action',):
            if item.get(key) and item[key] not in c['motions']:
                warnings.append('%s: dropped motion %s' % (label, item.pop(key)))
        if 'actions' in item:
            keep = []
            for act in item['actions']:
                (keep.append(act) if act['name'] in c['motions'] else warnings.append('%s: dropped motion %s' % (label, act['name'])))
            item['actions'] = keep
        if 'expr' in item:
            out = {}
            for name, w in item['expr'].items():
                if name not in c['expr']: warnings.append('%s: dropped expression %s' % (label, name)); continue
                lv = c['levels'].get(name) or [0, 0.5, 1]
                s = snap(float(w), lv)
                if abs(s - float(w)) > 1e-9: warnings.append('%s: %s %s -> %s' % (label, name, w, s))
                out[name] = s
            item['expr'] = out
    for a in sc['actors']: cues(a, a['id'], a['id'])
    for i, line in enumerate(sc['timeline']): cues(line, line['speaker'], 'line %d' % (i + 1))
    for field in ('camera', 'filter', 'highlight'):
        if sc.pop(field, None) is not None: warnings.append('scene: dropped %s (VRM only)' % field)
    if sc.get('background', {}).get('bg3d'): warnings.append('scene: replaced the 3D room with the flat background')
    have = (info.get('assets') or {}).get('bg') or []
    if bg_image and bg_image in have: sc['background'] = {'image': bg_image}
    else:
        if bg_image: warnings.append('scene: background image %s is not on the renderer (/info assets.bg), using the solid colour' % bg_image)
        sc['background'] = {'color': background}
    sc['layout'] = {'template': 'duo-lr' if len(sc['actors']) == 2 else 'solo'}
    sc['camera2d'] = {'mode': 'speaker', 'zoom': zoom, 'outro': 'wide'}
    return sc, warnings

def wide_indices(args, scene):
    ids = set()
    if args.wide_lines: ids |= {x.strip() for x in args.wide_lines.split(',') if x.strip()}
    order = None
    if args.screenplay:
        sp = json.load(open(args.screenplay, encoding='utf-8'))
        order = [l['id'] for l in sp['lines']]
        for ov in sp.get('overlays') or []:
            a, b = ov.get('from_line'), ov.get('to_line')
            if a in order and b in order:
                ids |= set(order[order.index(a):order.index(b) + 1])
    if not ids: return set()
    if order is None: order = ['l%d' % (i + 1) for i in range(len(scene['timeline']))]
    return {order.index(i) for i in ids if i in order and order.index(i) < len(scene['timeline'])}

def manual_keys(plan_timeline, wide, zoom):
    keys, prev = [], None
    for i, l in enumerate(plan_timeline):
        state = None if i in wide else l['speaker']
        if state != prev:
            keys.append({'t': round(l['start'], 3), 'focus': state, 'zoom': 1 if state is None else zoom, 'dur': 0})
            prev = state
    end = max(l['end'] for l in plan_timeline)
    if prev is not None: keys.append({'t': round(end, 3), 'focus': None, 'zoom': 1, 'dur': 0})
    for k in range(1, len(keys)):                         # 严格递增
        if keys[k]['t'] <= keys[k - 1]['t']: keys[k]['t'] = round(keys[k - 1]['t'] + 0.001, 3)
    return keys

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--scene', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--base', default='http://127.0.0.1:27662'); ap.add_argument('--key-file', required=True)
    ap.add_argument('--screenplay'); ap.add_argument('--wide-lines')
    ap.add_argument('--zoom', type=float, default=2.0); ap.add_argument('--background', default='#1c2636')
    ap.add_argument('--background-image', default='classroom-flood.jpg', help='file under /assets/bg on the renderer (see /info assets.bg); "" = solid colour only')
    a = ap.parse_args()
    key = open(a.key_file).read().strip()
    scene = json.load(open(a.scene, encoding='utf-8'))
    st, info = http(a.base, key, '/info')
    if st != 200: fail([{'message': '/info HTTP %d' % st}])
    if 'live2d' not in (info.get('scenes') or {}).get('backends', []): fail([{'message': 'renderer has no live2d scene backend'}])
    try: sc, warnings = convert(scene, info, a.zoom, a.background, a.background_image or None)
    except (KeyError, TypeError, ValueError) as e: fail([{'message': str(e)}])
    wide = wide_indices(a, sc)
    st, v = http(a.base, key, '/scenes/validate', sc)
    if st != 200 or not v.get('plan'): fail(v.get('errors') or [{'message': 'validate HTTP %d' % st, 'body': v}])
    if wide:
        sc['camera2d'] = {'keys': manual_keys(v['plan']['timeline'], wide, a.zoom)}
        st, v = http(a.base, key, '/scenes/validate', sc)
        if st != 200 or not v.get('plan'): fail(v.get('errors') or [{'message': 'validate HTTP %d' % st, 'body': v}])
    json.dump(sc, open(a.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    p = v['plan']
    print(json.dumps({'ok': True, 'frames': p.get('frames'), 'videoSec': p.get('videoSec'), 'wideLines': sorted(i + 1 for i in wide),
                      'camera2d': p.get('camera2d', {}).get('mode'), 'warnings': warnings}, ensure_ascii=False))

if __name__ == '__main__':
    main()
