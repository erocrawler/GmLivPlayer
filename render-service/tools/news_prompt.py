#!/usr/bin/env python3
"""news_prompt.py - 按 NEWS-DUO-LIVE2D.md 组装 hydrogen 的 system / user 提示词（stdlib，Live2D 版）。

为什么要有它：2026-12-13 早报试跑就是手拼提示词翻的车。这里把「现取 /info → 过滤清单 → 填模板 → 追加 §3」全部脚本化，
清单永远来自渲染服务当下的 GET /info（不照抄文档旧值）。

做的事（规则以 docs/NEWS-DUO-LIVE2D.md §1/§2/§3 为准）：
  1. 取 /info 的 live2dModels.Arona / Plana（--info 给本地 JSON 则不联网；否则 --base + --key-file 现取）。
  2. 表情：expressions 去掉 outfits；每个表情标注档位（只能 0/1 的写「只能 0/1」，其余 0/0.5/1）。
     动作：motions 的 alias 去掉 idle 和 look_*。
  3. 模板 docs/hydrogen-news-prompt.md：「系统提示词」到「日期：」之前 = system，「日期：」起到「变量清单」之前 = user。
     {{INFO_ANIMATIONS}}/{{VIEWS}} 填「无」，{{FILTER}} 填 null，其余变量按参数填；system 末尾追加 §3 整段。
     固定设定里的 VRM actors 换成不带 vrm/scale 的 Live2D 版（否则 hydrogen 会照抄 .vrm，news_voice --info 会拒）。
  4. 任何 {{变量}} 残留、清单为空、/info 缺 live2dModels，都退出码 2，不写文件（变量缺一不发）。
输出：--out-system / --out-user 两个文件，stdout 一行 JSON 摘要（不含密钥）。

用法：
  python3 news_prompt.py --base https://arona.gmgard.com --key-file /AstrBot/data/.arona_render_key \
      --date 2026-12-14 --edition 早间 --canvas portrait --language 中文 --target-seconds 70 \
      --material-file material.txt --out-system system.txt --out-user user.txt [--save-info info.json]
"""
import argparse
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_TEMPLATE = os.path.join(HERE, '..', 'docs', 'hydrogen-news-prompt.md')
MODELS = (('arona', 'Arona'), ('plana', 'Plana'))

# NEWS-DUO-LIVE2D.md §3 的整段（逐字）。test 会核对文档里仍是这段。
LIVE2D_APPENDIX = """【Live2D 版附加规则】本期用二维 Live2D 角色出片，不用 3D 房间。
- 镜头、全身动画、滤镜由系统处理：你不需要写 shot / anim，写了会被忽略。
- expr 只能用我给的该角色表情清单里的名字；权重只用 0.5 或 1（带「只能 0/1」标注的表情只写 1）；不要写其他小数。
- action 只能用我给的该角色动作清单里的名字，每句至多一个，没有合适的就省略，不要写清单外的动作名。
- 台词、语气、谁先谁后、挂图范围照旧；叠图卡的句子系统会自动改成两人全景，你不用管镜头。"""

VRM_ACTORS_BLOCK = ('"actors": [\n'
                    '  {"id":"arona","vrm":"arona_toon3c.vrm","name":"アロナ","scale":0.83},\n'
                    '  {"id":"plana","vrm":"plana_polandick.vrm","name":"プラナ","scale":1}\n'
                    '],')
LIVE2D_ACTORS_BLOCK = ('"actors": [\n'
                       '  {"id":"arona","name":"アロナ"},\n'
                       '  {"id":"plana","name":"プラナ"}\n'
                       '],')
# 紧跟在 §3 整段后面的一句补充（文档 §3 本身不动）：actors 在 Live2D 版里没有 vrm/scale。
ACTORS_NOTE = '- scene.actors 照固定设定只写 id 和 name，不要写 vrm / scale / live2d 字段。'


CPS_FLOOR = 3.3      # 与 news_voice.py 一致：实测念白平均约 3.9 字/秒，最慢 3.35
PRE_POST_SEC = 1.8
DEFAULT_GAP = 0.35


def duration_note(info, lines_hint):
    """渲染服务单片有帧数上限（/info.scenes.maxFrames，24 fps）；文档模板的「每句 8–25 字 × 17 句」会念到 100 秒以上，必超。"""
    max_sec = ((info.get('scenes') or {}).get('maxFrames') or 1800) / 24.0
    budget = max_sec - PRE_POST_SEC - DEFAULT_GAP * max(lines_hint - 1, 0)
    cap = int(budget * CPS_FLOOR)
    return ('- 时长硬上限：渲染服务单片最长 %d 秒，念出来超了整期作废。全部台词去掉表演标签后总字数 ≤ %d 字（中文约 3.5 字/秒念），句数不超过 %d；'
            '宁可少讲一条新闻，也不要超。' % (max_sec, cap, lines_hint + 2))


class PromptError(Exception):
    pass


def fetch_info(base, key_file):
    key = open(key_file, encoding='utf-8').read().strip()
    req = urllib.request.Request(base.rstrip('/') + '/info',
                                 headers={'x-render-key': key, 'User-Agent': 'Mozilla/5.0 (news_prompt.py)'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise PromptError('/info HTTP %d' % e.code)
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise PromptError('/info 取不到: %s' % type(e).__name__)


def usable_lists(info):
    """返回 {actor_id: {'expr': [(name, levels)], 'motions': [alias]}}，按 §2 过滤。"""
    models = (info or {}).get('live2dModels')
    if not isinstance(models, dict):
        raise PromptError('/info 里没有 live2dModels')
    out = {}
    for aid, mname in MODELS:
        m = models.get(mname)
        if not isinstance(m, dict):
            raise PromptError('/info.live2dModels 没有 %s' % mname)
        outfits = set(m.get('outfits') or [])
        levels = m.get('expressionLevels') or {}
        expr = [(n, levels.get(n) or [0, 0.5, 1]) for n in sorted(set(m.get('expressions') or []) - outfits)]
        motions = sorted({x['alias'] for x in m.get('motions') or []
                          if x['alias'] != 'idle' and not x['alias'].startswith('look_')})
        if not expr:
            raise PromptError('%s 的表情清单为空' % mname)
        if not motions:
            raise PromptError('%s 的动作清单为空' % mname)
        out[aid] = {'expr': expr, 'motions': motions}
    return out


def fmt_expr(pairs):
    return '、'.join(n + ('（只能 0/1）' if sorted(lv) == [0, 1] else '') for n, lv in pairs)


def split_template(text):
    a = text.find('## 系统提示词')
    b = text.find('\n日期：{{DATE}}')
    c = text.find('\n## 变量清单')
    if min(a, b, c) < 0 or not a < b < c:
        raise PromptError('模板结构不对（缺 系统提示词 / 日期： / 变量清单 分段）')
    system = text[a:b].split('\n', 1)[1].strip('\n')
    user = text[b + 1:c].strip('\n')
    return system, user


def render(template_text, info, v):
    lists = usable_lists(info)
    system, user = split_template(template_text)
    # 固定设定里的 VRM actors → Live2D 版；Live2D 里普拉娜有 blush，去掉模板里「没有脸红」的 VRM 括注。
    if VRM_ACTORS_BLOCK not in system:
        raise PromptError('模板里找不到固定设定的 VRM actors 块，不敢乱改')
    system = system.replace(VRM_ACTORS_BLOCK, LIVE2D_ACTORS_BLOCK)
    system = system.replace('（只有这几个，没有脸红）', '')
    mapping = {
        'DATE': v['date'], 'EDITION': v['edition'], 'CANVAS': v['canvas'], 'LANGUAGE': v['language'],
        'TARGET_SECONDS': str(v['target_seconds']), 'LINES_HINT': str(v['lines_hint']),
        'MATERIAL': v['material'].strip(), 'FILTER': 'null',
        'EXPRESSIONS_ARONA': fmt_expr(lists['arona']['expr']), 'EXPRESSIONS_PLANA': fmt_expr(lists['plana']['expr']),
        'ACTIONS_ARONA': '、'.join(lists['arona']['motions']), 'ACTIONS_PLANA': '、'.join(lists['plana']['motions']),
        'INFO_ANIMATIONS': '无', 'VIEWS': '无',
    }
    def fill(s):
        return re.sub(r'\{\{([A-Z_]+)\}\}', lambda m: mapping[m.group(1)] if m.group(1) in mapping else m.group(0), s)
    system = fill(system) + '\n\n' + LIVE2D_APPENDIX + '\n' + ACTORS_NOTE + '\n' + duration_note(info, v['lines_hint']) + '\n'
    user = fill(user) + '\n'
    left = sorted(set(re.findall(r'\{\{[A-Z_]+\}\}', system + user)))
    if left:
        raise PromptError('还有没填的变量: %s' % ' '.join(left))
    if not mapping['MATERIAL']:
        raise PromptError('素材为空')
    return system, user, lists


def write_atomic(path, data):
    d = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(prefix='.prompt.', suffix='.tmp', dir=d)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(data)
        os.replace(tmp, path)
    except Exception:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def main(argv=None):
    ap = argparse.ArgumentParser(description='组装 hydrogen 的 Live2D 版 system/user 提示词')
    ap.add_argument('--info', help='本地 /info JSON（不联网）；缺省则用 --base/--key-file 现取')
    ap.add_argument('--base', default='https://arona.gmgard.com')
    ap.add_argument('--key-file', default='/AstrBot/data/.arona_render_key')
    ap.add_argument('--save-info', help='把取到的 /info 存成该文件，供 news_voice.py --info 复用')
    ap.add_argument('--template', default=DEFAULT_TEMPLATE)
    ap.add_argument('--date', required=True, help='YYYY-MM-DD')
    ap.add_argument('--edition', default='早间')
    ap.add_argument('--canvas', default='portrait', choices=['portrait', 'landscape'])
    ap.add_argument('--language', default='中文')
    ap.add_argument('--target-seconds', type=int, default=55, help='目标念白秒数；单片上限约 75 秒，别超过 60')
    ap.add_argument('--lines-hint', type=int, help='缺省 = 目标秒数 // 4')
    ap.add_argument('--material-file', required=True, help='素材文本（含「上期已播」等栏），原样放进提示词')
    ap.add_argument('--out-system', required=True)
    ap.add_argument('--out-user', required=True)
    a = ap.parse_args(argv)
    try:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', a.date):
            raise PromptError('--date 要 YYYY-MM-DD')
        if a.info:
            info = json.load(open(a.info, encoding='utf-8'))
        else:
            info = fetch_info(a.base, a.key_file)
            if a.save_info:
                write_atomic(a.save_info, json.dumps(info, ensure_ascii=False, indent=1) + '\n')
        v = {'date': a.date, 'edition': a.edition, 'canvas': a.canvas, 'language': a.language,
             'target_seconds': a.target_seconds, 'lines_hint': a.lines_hint or max(2, a.target_seconds // 4),
             'material': open(a.material_file, encoding='utf-8').read()}
        system, user, lists = render(open(a.template, encoding='utf-8').read(), info, v)
    except (PromptError, OSError, ValueError) as e:
        sys.stderr.write('news_prompt: %s\n' % e)
        return 2
    write_atomic(a.out_system, system)
    write_atomic(a.out_user, user)
    print(json.dumps({'ok': True, 'system_chars': len(system), 'user_chars': len(user),
                      'arona': {'expr': len(lists['arona']['expr']), 'motions': lists['arona']['motions']},
                      'plana': {'expr': len(lists['plana']['expr']), 'motions': lists['plana']['motions']}},
                     ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
