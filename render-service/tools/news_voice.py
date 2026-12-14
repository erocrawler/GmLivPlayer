#!/usr/bin/env python3
"""news_voice.py - 早报/锐评 TTS 准备脚本（2026-12-13 按 NEWS-DUO-PIPELINE.md 步骤 4/5 重写）。

两种用法：
1. 命令行：只在本地校验剧本里的表演标签并生成逐句 TTS 参数，不请求任何服务、不读任何密钥。
     python3 news_voice.py sp_raw.json --out tts-plan.json [--date 20261213]
   校验通过才写文件（先写临时文件、能解析再原子替换）；失败时退出码 2、stderr 写原因、不留空文件。
   加 --info info.json（GET /info 的回包）时，TTS 之前再按 Live2D 清单校验：各说话人自己的 expr/action 名、拒绝 scene.actors 里的 .vrm、
   残留的 VRM 字段（anim / shot.view / scene.filter）只告警（文档说会被丢掉、不用退回）、整期字数是否塞得进单片 maxFrames。
   也兼容旧写法 `news_voice.py sp_raw.json > tts-plan.json`，但失败会留下空文件，推荐用 --out。
2. 模块：news_compile.py 用 `from news_voice import display_text`。
   display_text(line) 返回去掉合法标签的可视台词；遇到未知标签等返回 ValueError。

规则（来自 hydrogen-news-prompt.md / NEWS-DUO-PIPELINE.md）：
- 标签只认官方 3.1 Flash 表：控制 23 个、非语言 7 个，半角方括号、英文原样。
- 每句最多 2 个控制标签、1 个非语言标签；控制标签后必须有台词；去标签后正文非空，≤60 字。
- 严肃句（tone == "serious"）只允许 [serious] / [empathetic] 或不用，不带非语言标签。
- 普拉娜不用 [laughing]（只轻笑 [giggles]）。
"""
import argparse
import json
import os
import re
import sys
import tempfile

MODEL = 'qwen-audio-3.1-tts-flash'
WS_URL = 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference'
FORMAT = 'WAV_24000HZ_MONO_16BIT'
VOICES = {
    'arona': 'qwen-audio-3.1-tts-flash-arona-a91a1cc92e234dca92e1b50e295c23ac',
    'plana': 'qwen-audio-3.1-tts-flash-plana-297e8138cdf2463690479d232d63366b',
}
CONTROL_TAGS = (
    'sad', 'amazed', 'deep and loud shouting', 'trembling', 'angry', 'excited', 'sarcastic',
    'curious', 'like dracula', 'bored', 'tired', 'scornful', 'shouting', 'asmr', 'panicked',
    'mischievously', 'empathetic', 'whispers', 'reluctantly', 'crying', 'serious',
    'very slowly', 'very fast',
)
NONVERBAL_TAGS = ('gasp', 'sighing', 'clears throat', 'giggles', 'laughing', 'cough', 'snorts')
SERIOUS_OK = ('serious', 'empathetic')
MAX_CONTROL = 2
MAX_NONVERBAL = 1
MAX_CHARS = 60
MIN_SEC, MAX_SEC = 0.8, 12.0  # 单句时长上限/下限，合成后由执行者核对
# 角色底稿 + 语言底稿，拼接后连同 lines[].instruction 一起作为 instruction 发送。
ROLE_BASE = {
    'arona': {'zh': '活泼元气的少女声线，语速轻快。', 'ja': '元気で明るい少女の声で、テンポよく話してください。'},
    'plana': {'zh': '冷静温柔的少女声线，语速平稳。', 'ja': '落ち着いて優しい少女の声で、穏やかに話してください。'},
}
TAG_RE = re.compile(r'\[([^\[\]]*)\]')
KANA_RE = re.compile(r'[぀-ヿ]')
SAFE_NAME_RE = re.compile(r'[^A-Za-z0-9_.-]')


def _tags(text):
    """返回 [(match, name)]；未知标签 -> ValueError。"""
    out = []
    for m in TAG_RE.finditer(text):
        name = m.group(1)
        if name not in CONTROL_TAGS and name not in NONVERBAL_TAGS:
            raise ValueError('未知表演标签 [%s]' % name)
        out.append((m, name))
    return out


def strip_tags(text):
    """去掉合法标签；遇到未知标签抛 ValueError。"""
    if not isinstance(text, str):
        raise TypeError('text 不是字符串')
    _tags(text)
    return re.sub(r'\s+', ' ', TAG_RE.sub('', text)).strip()


def display_text(line):
    """字幕/编译用的可视台词：优先 display_text，其次 text，统一去标签。"""
    if not isinstance(line, dict):
        raise TypeError('line 不是对象')
    src = line.get('display_text')
    if src is None or src == '':
        src = line['text']
    return strip_tags(src)


def check_line(line, idx):
    """校验单句，返回错误列表（空表示通过）。"""
    errs = []
    where = 'lines[%d]' % idx
    if not isinstance(line, dict):
        return ['%s 不是对象' % where]
    speaker = line.get('speaker')
    if speaker not in VOICES:
        errs.append('%s.speaker=%r 不在 {arona, plana}' % (where, speaker))
    text = line.get('text')
    if not isinstance(text, str) or not text.strip():
        return errs + ['%s.text 缺失或为空' % where]
    try:
        tags = _tags(text)
    except ValueError as e:
        return errs + ['%s.text %s' % (where, e)]
    controls = [n for _, n in tags if n in CONTROL_TAGS]
    nonverbal = [n for _, n in tags if n in NONVERBAL_TAGS]
    if len(controls) > MAX_CONTROL:
        errs.append('%s 控制标签 %d 个，最多 %d' % (where, len(controls), MAX_CONTROL))
    if len(nonverbal) > MAX_NONVERBAL:
        errs.append('%s 非语言标签 %d 个，最多 %d' % (where, len(nonverbal), MAX_NONVERBAL))
    # 控制标签后必须有台词：取该标签到下一个控制标签（或句末）之间，去非语言标签后非空。
    ctl = [(m, n) for m, n in tags if n in CONTROL_TAGS]
    for i, (m, n) in enumerate(ctl):
        end = ctl[i + 1][0].start() if i + 1 < len(ctl) else len(text)
        seg = TAG_RE.sub('', text[m.end():end]).strip()
        if not seg:
            errs.append('%s 控制标签 [%s] 后没有台词' % (where, n))
    shown = strip_tags(text)
    if not shown:
        errs.append('%s 去标签后正文为空' % where)
    if len(shown.replace(' ', '')) > MAX_CHARS:
        errs.append('%s 正文 %d 字，超过 %d' % (where, len(shown.replace(' ', '')), MAX_CHARS))
    if line.get('tone') == 'serious':
        bad = [n for n in controls if n not in SERIOUS_OK]
        if bad:
            errs.append('%s 严肃句只允许 [serious]/[empathetic]，出现 %s' % (where, ','.join('[%s]' % b for b in bad)))
        if nonverbal:
            errs.append('%s 严肃句不能带非语言标签 %s' % (where, ','.join('[%s]' % b for b in nonverbal)))
    if speaker == 'plana' and 'laughing' in nonverbal:
        errs.append('%s 普拉娜不用 [laughing]（只轻笑 [giggles]）' % where)
    ins = line.get('instruction')
    if ins is not None and not isinstance(ins, str):
        errs.append('%s.instruction 不是字符串' % where)
    return errs


def check_script(sp):
    errs = []
    if not isinstance(sp, dict) or not isinstance(sp.get('lines'), list):
        return ['剧本缺少 lines 数组']
    lines = sp['lines']
    if not 2 <= len(lines) <= 40:
        errs.append('lines 共 %d 条，应为 2–40 条' % len(lines))
    for i, ln in enumerate(lines):
        errs.extend(check_line(ln, i))
    speakers = [ln.get('speaker') for ln in lines if isinstance(ln, dict)]
    for s in VOICES:
        if s not in speakers:
            errs.append('%s 一句都没说' % s)
    run = 1
    for i in range(1, len(speakers)):
        run = run + 1 if speakers[i] == speakers[i - 1] else 1
        if run > 2:
            errs.append('lines[%d] 起同一人连续超过 2 句' % i)
            break
    ids = [ln.get('id') for ln in lines if isinstance(ln, dict) and ln.get('id')]
    if len(ids) != len(set(ids)):
        errs.append('lines[].id 有重复')
    return errs


# ---- Live2D 版校验（--info）----
MODEL_NAMES = {'arona': 'Arona', 'plana': 'Plana'}
CPS_FLOOR = 3.3      # 实测念白 3.35–5.6 字/秒、平均 3.9（2026-12-13 试跑 18 句）；按 3.3 估上限，宁可早退回
PRE_POST_SEC = 1.8   # 场景 pre 0.6 + post 1.2
DEFAULT_GAP = 0.35


def live2d_caps(info):
    """{speaker: (模型名, 表情集合, 动作集合, 档位表)}；按 NEWS-DUO-LIVE2D.md §2 过滤（去 outfits、idle、look_*）。"""
    models = (info or {}).get('live2dModels')
    if not isinstance(models, dict):
        raise ValueError('/info 里没有 live2dModels')
    caps = {}
    for sid, mname in MODEL_NAMES.items():
        m = models.get(mname)
        if not isinstance(m, dict):
            raise ValueError('/info.live2dModels 没有 %s' % mname)
        outfits = set(m.get('outfits') or [])
        motions = {x['alias'] for x in m.get('motions') or []}
        motions = {x for x in motions if x != 'idle' and not x.startswith('look_')}
        caps[sid] = (mname, set(m.get('expressions') or []) - outfits, motions, m.get('expressionLevels') or {})
    return caps


def check_live2d(sp, info):
    """返回 (errors, warnings)。errors 非空 => 退出码 2。"""
    errs, warns = [], []
    caps = live2d_caps(info)
    scene = sp.get('scene') if isinstance(sp.get('scene'), dict) else {}
    actors = scene.get('actors') or []
    for j, a in enumerate(actors if isinstance(actors, list) else []):
        blob = json.dumps(a, ensure_ascii=False)
        if (isinstance(a, dict) and 'vrm' in a) or '.vrm' in blob:
            errs.append('scene.actors[%d] 含 VRM 模型（%s）：Live2D 版 actors 只写 id/name，退回 hydrogen 重编' % (j, blob[:80]))
    if scene.get('filter'):
        warns.append('scene.filter=%r 是 VRM 字段，Live2D 版会被丢掉' % scene.get('filter'))
    chars = 0
    for i, ln in enumerate(sp.get('lines') or []):
        if not isinstance(ln, dict) or ln.get('speaker') not in caps:
            continue                                   # 结构问题由 check_script 报
        who = '第 %d 句（id=%s, %s）' % (i + 1, ln.get('id') or '?', ln['speaker'])
        mname, exprs, motions, levels = caps[ln['speaker']]
        expr = ln.get('expr')
        if expr:
            if not isinstance(expr, dict):
                errs.append('%s expr 不是对象' % who)
            else:
                for name, w in expr.items():
                    if name not in exprs:
                        errs.append('%s expr 名字 %r 不在 %s 的表情清单里' % (who, name, mname))
                        continue
                    if isinstance(w, bool) or not isinstance(w, (int, float)) or not 0 <= w <= 1:
                        errs.append('%s expr %r 的权重 %r 不是 0~1 的数' % (who, name, w))
                    elif w not in (levels.get(name) or [0, 0.5, 1]):
                        warns.append('%s expr %r 权重 %s 不在档位 %s，转换时会吸附' % (who, name, w, levels.get(name) or [0, 0.5, 1]))
        act = ln.get('action')
        if act:
            if not isinstance(act, str) or act not in motions:
                errs.append('%s action %r 不在 %s 的动作清单里' % (who, act, mname))
        if ln.get('anim'):
            warns.append('%s 带 anim（VRM 全身动画，Live2D 版会被丢掉）' % who)
        shot = ln.get('shot')
        if isinstance(shot, dict) and shot.get('view'):
            warns.append('%s 带 shot.view=%r（VRM 视角，Live2D 版会被丢掉）' % (who, shot.get('view')))
        try:
            chars += len(strip_tags(ln.get('display_text') or ln.get('text') or '').replace(' ', ''))
        except (ValueError, TypeError):
            pass                                        # 标签问题由 check_script 报
    scn = (info or {}).get('scenes') or {}
    max_sec = (scn.get('maxFrames') or 1800) / 24.0
    n = len(sp.get('lines') or [])
    budget = max_sec - PRE_POST_SEC - DEFAULT_GAP * max(n - 1, 0)
    if chars > budget * CPS_FLOOR:
        errs.append('正文共 %d 字、%d 句，按 %.1f 字/秒估算念不进单片上限 %.0f 秒（可念时间约 %.0f 秒，约容 %d 字）：回 hydrogen 缩句/合并'
                    % (chars, n, CPS_FLOOR, max_sec, budget, int(budget * CPS_FLOOR)))
    return errs, warns


def _lang(sp, line):
    lang = (line.get('lang') or (sp.get('meta') or {}).get('lang') or '').lower()
    if lang.startswith('ja') or lang.startswith('jp'):
        return 'ja'
    if lang.startswith('zh') or lang.startswith('cn'):
        return 'zh'
    return 'ja' if KANA_RE.search(display_text(line)) else 'zh'


def build_plan(sp, date=None):
    date = date or str((sp.get('meta') or {}).get('date') or 'undated').replace('-', '')
    date = SAFE_NAME_RE.sub('', date) or 'undated'
    plan = {
        'model': MODEL, 'url': WS_URL, 'format': FORMAT,
        'limits': {'min_seconds': MIN_SEC, 'max_seconds': MAX_SEC},
        'note': 'text 原样送 SpeechSynthesizer.call(text)，不要剥标签；字幕用 display_text。',
        'lines': [],
    }
    for i, ln in enumerate(sp['lines']):
        lid = SAFE_NAME_RE.sub('', str(ln.get('id') or 'l%d' % (i + 1))) or 'l%d' % (i + 1)
        lang = _lang(sp, ln)
        base = ROLE_BASE[ln['speaker']][lang]
        extra = (ln.get('instruction') or '').strip()
        name = ('news%s_%02d_%s.wav' % (date, i + 1, lid))[:80]
        if not name.endswith('.wav'):
            name = name[:-4] + '.wav'
        plan['lines'].append({
            'index': i, 'id': ln.get('id') or lid, 'speaker': ln['speaker'], 'lang': lang,
            'voice': VOICES[ln['speaker']],
            'text': ln['text'], 'display_text': display_text(ln),
            'instruction': (base + ' ' + extra).strip(),
            'wav_name': name,
        })
    return plan


def _write_atomic(path, data):
    d = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(prefix='.tts-plan.', suffix='.tmp', dir=d)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(data)
        json.loads(open(tmp, encoding='utf-8').read())  # 必须能解析
        os.replace(tmp, path)
    except Exception:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def main(argv=None):
    ap = argparse.ArgumentParser(description='校验剧本表演标签并生成逐句 TTS 计划（不请求任何服务）')
    ap.add_argument('screenplay')
    ap.add_argument('--out', help='写入该文件（校验通过才写，原子替换）；缺省输出到 stdout')
    ap.add_argument('--date', help='用于 wav 文件名的日期，缺省取 meta.date')
    ap.add_argument('--info', help='GET /info 的回包（JSON 文件）：加了就按 Live2D 清单校验 expr/action/.vrm，失败退出码 2')
    a = ap.parse_args(argv)
    try:
        sp = json.load(open(a.screenplay, encoding='utf-8'))
    except (OSError, ValueError) as e:
        sys.stderr.write('读不了剧本: %s\n' % e)
        return 2
    errs = check_script(sp)
    if a.info:
        try:
            info = json.load(open(a.info, encoding='utf-8'))
            l2d_errs, l2d_warns = check_live2d(sp, info)
        except (OSError, ValueError) as e:
            sys.stderr.write('读不了 --info: %s\n' % e)
            return 2
        errs += l2d_errs
        for w in l2d_warns:
            sys.stderr.write('警告：%s\n' % w)
    if errs:
        sys.stderr.write('剧本校验未通过（%d 项），不生成计划：\n' % len(errs))
        for e in errs:
            sys.stderr.write('  - %s\n' % e)
        return 2
    out = json.dumps(build_plan(sp, a.date), ensure_ascii=False, indent=1) + '\n'
    if a.out:
        _write_atomic(a.out, out)
    else:
        sys.stdout.write(out)
    return 0


if __name__ == '__main__':
    sys.exit(main())
