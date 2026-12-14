"""Persist confirmed news deliveries, or emit prior editions for Hydrogen."""
import argparse
from datetime import date
import json
import os
from pathlib import Path
import tempfile

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('mode', choices=['read', 'record'])
p.add_argument('--group', required=True)
p.add_argument('--date', required=True, type=date.fromisoformat)
p.add_argument('--meta', type=Path)
p.add_argument('--receipt', type=Path)
p.add_argument('--root', type=Path, default=Path('/AstrBot/data/news/delivered'))
a = p.parse_args()
if not a.group.isascii() or not a.group.isdecimal():
    p.error('invalid group')
folder = a.root / a.group
path = folder / f'{a.date}.json'
def load(path):
    return json.loads(path.read_text(encoding='utf-8'))
if a.mode == 'read':
    history = []
    for f in sorted(folder.glob('????-??-??.json'), reverse=True):
        try:
            if date.fromisoformat(f.stem) >= a.date:
                continue
            x = load(f)
            if x.get('date') == f.stem and x.get('group') == a.group and (x.get('file_id') or x.get('message_id')):
                history.append(x)
        except (ValueError, OSError, AttributeError):
            continue
    print(json.dumps({'上期已播': ({k: history[0].get(k) for k in ('date','title','summary','topics','weather')} if history else None),
                      '历史主题': [t for x in history for t in x.get('topics', [])]}, ensure_ascii=False))
else:
    if not a.meta or not a.receipt:
        p.error('record needs --meta and --receipt')
    receipt, meta = load(a.receipt), load(a.meta)
    fid = (receipt.get('data') or {}).get('file_id')
    if not fid and receipt.get('ok') is True:   # send-media 的回执形状：{"ok":true,"retcode":0,"file_id":"…"}
        fid = receipt.get('file_id')
    mid = receipt.get('message_id')
    if receipt.get('retcode') == 0 and isinstance(fid, str) and fid.strip():
        delivery = {'file_id': fid}
    elif (receipt.get('group_id') == a.group and receipt.get('kind') == 'verified_video'
          and isinstance(mid, str) and mid.isascii() and mid.isdecimal()):
        delivery = {'message_id': mid}
    else:
        p.error('confirmed upload receipt or verified same-group video required')
    if meta.get('date') != str(a.date) or meta.get('version') not in ('news_only','news_and_commentary'):
        p.error('metadata date or edition version mismatch')
    item = {k: meta[k] for k in ('title','summary','topics','weather','commentary','sent_at_cst','version') if k in meta}
    item.update(date=str(a.date),group=a.group,**delivery)
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=folder,delete=False) as f:
        tmp = Path(f.name)
        try:
            json.dump(item,f,ensure_ascii=False,indent=2)
            f.flush()
            os.fsync(f.fileno())
            try:
                os.link(tmp,path)
            except FileExistsError:
                if load(path) != item:
                    p.error(f'conflicting existing edition: {path}')
        finally:
            tmp.unlink()
    print(path)
