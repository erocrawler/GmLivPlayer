#!/usr/bin/env python3
"""news_tts.py - 按 news_voice.py 的 tts-plan.json 逐句合成 WAV、核验、可选上传，并把 audio 文件名写回剧本。

存在的理由：2026-12-13 试跑里这一步是阿罗娜临时手写的代码（且读的是旧版计划格式）。这里固定下来：
  - 合成：国际站 DashScope SpeechSynthesizer（model/voice/instruction/url 全取自计划），text 原样送，不剥标签。
  - 核验：RIFF/WAVE、16-bit PCM、单声道、24000 Hz、时长在计划 limits 内、不是静音（峰值 > 300）；流式头的占位长度按真实 PCM 重写。
  - 复用：同目录 <wav>.meta.json 记录 text/voice/instruction/model 的 sha256，逐句完全一致才复用，否则重合成。
  - 总时长：合成后立刻把整期时长（念白 + 句间 0.35 + 片头尾 1.8）和单片上限比，超了退出码 2、不上传。
  - 上传：--upload 时 PUT {base}/assets/audio/<wav_name>（带浏览器 UA，Cloudflare 会拒默认 UA）。
key：qwen key 读 --qwen-key-file（JSON 的 qwen_api_key，默认 /AstrBot/data/config/genie-tts_config.json），渲染 key 读 --key-file；都不打印。
退出码：0 成功；2 校验未过（时长/静音/总长）；3 合成或上传失败。
用法：
  python3 news_tts.py --plan tts-plan.json --screenplay sp_raw.json --out sp_with_audio.json --wav-dir wav \
      [--only l1,l2] [--upload --base https://arona.gmgard.com --key-file /AstrBot/data/.arona_render_key] [--info info.json]
"""
import argparse
import array
import hashlib
import json
import os
import struct
import sys
import time
import urllib.error
import urllib.request
import wave

PRE_POST_SEC = 1.8
DEFAULT_GAP = 0.35
MIN_PEAK = 300


def fix_wav(raw, out_path):
    """把 SpeechSynthesizer 返回的字节（可能是占位长度的流式头）按真实 PCM 重写成标准 16-bit/24k/mono WAV。返回时长。"""
    i = raw.find(b'data')
    pcm = raw[i + 8:] if i >= 0 else raw[44:]
    if len(pcm) % 2:
        pcm = pcm[:-1]
    with wave.open(out_path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000)
        w.writeframes(pcm)
    return len(pcm) / 2 / 24000.0


def check_wav(path, min_sec, max_sec):
    """返回 (时长秒, 错误列表)。"""
    errs = []
    try:
        with open(path, 'rb') as f:
            head = f.read(12)
        if head[:4] != b'RIFF' or head[8:12] != b'WAVE':
            return 0.0, ['不是 RIFF/WAVE']
        with wave.open(path, 'rb') as w:
            ch, sw, fr, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
            data = w.readframes(n)
    except (wave.Error, EOFError, OSError) as e:
        return 0.0, ['WAV 读不了: %s' % e]
    if (ch, sw, fr) != (1, 2, 24000):
        errs.append('格式 %d 声道 %d 位 %d Hz，应为 1/16/24000' % (ch, sw * 8, fr))
    dur = n / float(fr or 1)
    if not min_sec <= dur <= max_sec:
        errs.append('时长 %.2fs 不在 %.1f–%.1fs' % (dur, min_sec, max_sec))
    if sw == 2:
        samples = array.array('h'); samples.frombytes(data[:len(data) // 2 * 2])
        if sys.byteorder == 'big':
            samples.byteswap()
        peak = max((abs(x) for x in samples), default=0)
        if peak <= MIN_PEAK:
            errs.append('近乎静音（峰值 %d）' % peak)
    return dur, errs


def line_fingerprint(plan, row):
    s = json.dumps([plan.get('model'), row['voice'], row['text'], row['instruction']], ensure_ascii=False)
    return hashlib.sha256(s.encode('utf-8')).hexdigest()


def total_seconds(durs, gap=DEFAULT_GAP):
    return sum(durs) + gap * max(len(durs) - 1, 0) + PRE_POST_SEC


def put_audio(base, key, name, data):
    req = urllib.request.Request(base.rstrip('/') + '/assets/audio/' + name, data=data, method='PUT',
                                 headers={'x-render-key': key, 'Content-Type': 'application/octet-stream',
                                          'User-Agent': 'Mozilla/5.0 (news_tts.py)'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.status


def synth(plan, row, qwen_key):
    import dashscope
    from dashscope.audio.tts_v2 import SpeechSynthesizer, AudioFormat
    dashscope.api_key = qwen_key
    dashscope.base_http_api_url = 'https://dashscope-intl.aliyuncs.com/api/v1'
    dashscope.base_websocket_api_url = plan['url']
    s = SpeechSynthesizer(model=plan['model'], voice=row['voice'], format=AudioFormat.WAV_24000HZ_MONO_16BIT,
                          url=plan['url'], instruction=row['instruction'])
    audio = s.call(row['text'])
    if not audio or len(audio) < 1000:
        raise RuntimeError('TTS 返回空音频')
    return audio


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--plan', required=True); ap.add_argument('--screenplay'); ap.add_argument('--out')
    ap.add_argument('--wav-dir', required=True)
    ap.add_argument('--only', help='只处理这些句 id（逗号分隔），用来先合成两句验头')
    ap.add_argument('--upload', action='store_true')
    ap.add_argument('--base', default='https://arona.gmgard.com'); ap.add_argument('--key-file', default='/AstrBot/data/.arona_render_key')
    ap.add_argument('--qwen-key-file', default='/AstrBot/data/config/genie-tts_config.json')
    ap.add_argument('--info', help='/info JSON：用 scenes.maxFrames 算单片上限，缺省 1800 帧 = 75 秒')
    a = ap.parse_args(argv)
    with open(a.plan, encoding='utf-8') as f:
        plan = json.load(f)
    if not isinstance(plan, dict) or not isinstance(plan.get('lines'), list):
        sys.stderr.write('plan 不是 news_voice.py 的输出格式（缺 lines）\n'); return 2
    lim = plan.get('limits') or {}
    min_s, max_s = lim.get('min_seconds', 0.8), lim.get('max_seconds', 12.0)
    max_frames = 1800
    if a.info:
        with open(a.info, encoding='utf-8') as f:
            max_frames = ((json.load(f).get('scenes') or {}).get('maxFrames')) or 1800
    os.makedirs(a.wav_dir, exist_ok=True)
    only = set(x.strip() for x in a.only.split(',')) if a.only else None
    qwen_key = None
    durs, report, fails = {}, [], []
    for row in plan['lines']:
        if only and row['id'] not in only:
            continue
        path = os.path.join(a.wav_dir, row['wav_name']); meta = path + '.meta.json'
        fp = line_fingerprint(plan, row)
        reused = False
        if os.path.exists(path) and os.path.exists(meta):
            with open(meta, encoding='utf-8') as f:
                if json.load(f).get('sha256') == fp:
                    dur, errs = check_wav(path, min_s, max_s); reused = not errs
        if not reused:
            if qwen_key is None:
                with open(a.qwen_key_file, encoding='utf-8-sig') as f:
                    qwen_key = json.load(f).get('qwen_api_key') or ''
                if len(qwen_key) < 20:
                    sys.stderr.write('没有可用的 qwen key\n'); return 3
            try:
                raw = synth(plan, row, qwen_key)
            except Exception as e:                         # 不回显异常正文，避免带出请求细节
                sys.stderr.write('合成失败 %s: %s\n' % (row['id'], type(e).__name__)); return 3
            fix_wav(raw, path)
            dur, errs = check_wav(path, min_s, max_s)
            if errs:
                fails.append('%s(%s): %s' % (row['id'], row['wav_name'], '；'.join(errs)))
            else:
                with open(meta, 'w', encoding='utf-8') as f:
                    json.dump({'sha256': fp, 'id': row['id']}, f)
            time.sleep(0.5)
        else:
            dur, errs = check_wav(path, min_s, max_s)
        durs[row['id']] = dur
        report.append({'id': row['id'], 'sec': round(dur, 2), 'reused': reused})
    if fails:
        sys.stderr.write('WAV 核验未过：\n' + '\n'.join('  - ' + x for x in fails) + '\n'); return 2
    summary = {'ok': True, 'lines': report}
    if not only:
        total = total_seconds([durs[r['id']] for r in plan['lines']])
        summary['totalSec'] = round(total, 1)
        if total > max_frames / 24.0:
            sys.stderr.write('整期 %.1f 秒 > 单片上限 %.0f 秒（%d 帧 @24fps）：回 hydrogen 缩句/合并，不上传\n' % (total, max_frames / 24.0, max_frames))
            return 2
    if a.upload:
        with open(a.key_file, encoding='utf-8') as f:
            key = f.read().strip()
        for row in plan['lines']:
            if only and row['id'] not in only:
                continue
            with open(os.path.join(a.wav_dir, row['wav_name']), 'rb') as f:
                data = f.read()
            for attempt in range(3):
                try:
                    put_audio(a.base, key, row['wav_name'], data); break
                except (urllib.error.URLError, OSError) as e:
                    code = getattr(e, 'code', type(e).__name__)
                    if attempt == 2:
                        sys.stderr.write('上传失败 %s: %s\n' % (row['wav_name'], code)); return 3
                    time.sleep(2)
        summary['uploaded'] = len([r for r in plan['lines'] if not only or r['id'] in only])
    if a.screenplay and a.out and not only:
        with open(a.screenplay, encoding='utf-8') as f:
            sp = json.load(f)
        names = {r['id']: r['wav_name'] for r in plan['lines']}
        for ln in sp['lines']:
            ln['audio'] = names[ln['id']]
        tmp = a.out + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(sp, f, ensure_ascii=False, indent=1)
        os.replace(tmp, a.out)
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
