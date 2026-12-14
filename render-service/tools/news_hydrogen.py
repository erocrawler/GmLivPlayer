#!/usr/bin/env python3
"""news_hydrogen.py - 调 hydrogen（gemini-api generate）出稿：key 读取、重试、取出 JSON 对象，全部固定下来。

  python3 news_hydrogen.py --system system.txt --user user.txt --out sp_raw.json [--raw sp_raw.txt] \
      [--config /AstrBot/data/cmd_config.json] [--gemini-bin /AstrBot/data/bin/gemini-api]
key：config 里 provider_sources 中 id=google_gemini 的 key 列表第一项（只放进子进程环境，不打印；报错里出现的 key 会被抹掉）。
重试：失败（503/超时/非 0 退出）等 20 秒再试，最多 2 次重试（NEWS-DUO-PIPELINE 步骤 3）。
退出码：0 成功（--out 已写）；2 返回里取不出 JSON 对象；3 key 缺失 / 401/403 / 重试后仍失败（停，把脱敏报错交给 duo）。
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time


def extract_json(text):
    """从模型回复里取出第一个完整 JSON 对象（兼容 ```json 围栏与前后废话）。取不出返回 None。"""
    t = text.strip()
    m = re.search(r'```(?:json)?\s*(\{.*\})\s*```', t, re.S)
    if m:
        t = m.group(1)
    i, j = t.find('{'), t.rfind('}')
    if i < 0 or j <= i:
        return None
    try:
        obj = json.loads(t[i:j + 1])
    except ValueError:
        return None
    return obj if isinstance(obj, dict) else None


def scrub(s, secret):
    if secret:
        s = s.replace(secret, '***')
    return re.sub(r'AIza[0-9A-Za-z_-]{20,}', '***', s)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--system', required=True); ap.add_argument('--user', required=True)
    ap.add_argument('--out', required=True); ap.add_argument('--raw')
    ap.add_argument('--config', default='/AstrBot/data/cmd_config.json')
    ap.add_argument("--gemini-bin", dest="llm_bin", default='/AstrBot/data/bin/gemini-api')
    ap.add_argument('--retries', type=int, default=2); ap.add_argument('--wait', type=int, default=20)
    ap.add_argument('--timeout', type=int, default=240)
    a = ap.parse_args(argv)
    try:
        with open(a.config, encoding='utf-8-sig') as f:
            keys = [e for e in json.load(f).get('provider_sources', []) if e.get('id') == 'google_gemini'][0]['key']
        key = keys[0]
    except (OSError, ValueError, IndexError, KeyError, TypeError):
        sys.stderr.write('hydrogen: 取不到 google_gemini 的 key（列表为空/配置读不了），停，告诉 duo；不要换别的 key\n'); return 3
    with open(a.system, encoding='utf-8') as f:
        system = f.read()
    with open(a.user, encoding='utf-8') as f:
        user = f.read()
    env = dict(os.environ, GEMINI_API_KEY=key)
    last = ''
    for attempt in range(a.retries + 1):
        try:
            p = subprocess.run([a.llm_bin, 'generate', '--system', system, '--stream=false', user],
                               capture_output=True, text=True, timeout=a.timeout, env=env)
            rc, out, err = p.returncode, p.stdout, p.stderr
        except subprocess.TimeoutExpired:
            rc, out, err = -1, '', 'timeout after %ds' % a.timeout
        if a.raw:
            with open(a.raw, 'w', encoding='utf-8') as f:
                f.write(scrub(out, key))
        if rc == 0 and out.strip():
            obj = extract_json(out)
            if obj is None:
                sys.stderr.write('hydrogen: 回复里取不出 JSON 对象（原文见 --raw）\n'); return 2
            tmp = a.out + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(obj, f, ensure_ascii=False, indent=1)
            os.replace(tmp, a.out)
            print(json.dumps({'ok': True, 'attempts': attempt + 1, 'lines': len(obj.get('lines') or []),
                              'title': (obj.get('meta') or {}).get('title')}, ensure_ascii=False))
            return 0
        last = scrub(err.strip()[-400:], key) or 'rc=%s, 空回复' % rc
        if rc == 3 or re.search(r'\b40[13]\b', last):
            sys.stderr.write('hydrogen: 鉴权失败（401/403）：停，告诉 duo。%s\n' % last); return 3
        if attempt < a.retries:
            time.sleep(a.wait)
    sys.stderr.write('hydrogen: 重试 %d 次后仍失败：%s\n' % (a.retries, last)); return 3


if __name__ == '__main__':
    sys.exit(main())
