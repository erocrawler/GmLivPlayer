#!/usr/bin/env python3
"""Read-only sleeve QA for prepared art. A 2D diagnostic, not a rig render."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def check(clean, landmarks, output, chest_band, margin=24):
    def load(name):
        with Image.open(clean / (name + '.png')) as image:
            return image.convert('RGBA')

    def mask(image):
        return np.asarray(image.getchannel('A')) >= 32

    torso = load('body_torso')
    t = mask(torso)
    report = {}
    panels = {'torso only': torso}
    parts = {}
    for side in ('R', 'L'):
        upper, lower = (load(f'arm_{side}_{segment}') for segment in ('upper', 'lower'))
        shoulder, elbow, wrist = (landmarks[f'{joint}_{side}_pivot'] for joint in ('shoulder', 'elbow', 'wrist'))
        y0, y1 = chest_band
        edge = max(0, shoulder[0] - margin) if side == 'R' else min(t.shape[1], shoulder[0] + margin)
        overhang = t[y0:y1, :edge] if side == 'R' else t[y0:y1, edge:]
        def widths(part, a, b):
            alpha = mask(part)
            result = []
            for f in (.15, .30, .50, .70, .85):
                x, y = (round(i + (j-i)*f) for i,j in zip(a,b))
                radius = round(np.linalg.norm(np.subtract(a,b)) * .35)
                result.append(int(np.count_nonzero(alpha[y, max(0,x-radius):x+radius+1])))
            return result
        report[side] = {'torso_overhang_px': int(np.count_nonzero(overhang)),
                        'upper_width_samples_px': widths(upper, shoulder, elbow),
                        'lower_width_samples_px': widths(lower, elbow, wrist), 'poses': {}}
        parts[side] = (upper, lower, shoulder)

    for angle in (0, 60, 90):
        canvas = Image.new('RGBA', torso.size)
        layers = {}
        for side, (upper, lower, shoulder) in parts.items():
            a = -angle if side == 'R' else angle
            u, l = (part.rotate(a, Image.Resampling.BICUBIC, center=tuple(shoulder)) for part in (upper, lower))
            um, lm = mask(u), mask(l)
            report[side]['poses'][str(angle)] = {
                'shoulder_overlap_px': int(np.count_nonzero(um & t)),
                'elbow_overlap_px': int(np.count_nonzero(um & lm)),
            }
            layers[side] = l
            canvas.alpha_composite(u)
        canvas.alpha_composite(torso)
        for layer in layers.values():
            canvas.alpha_composite(layer)
        panels[f'{angle} deg'] = canvas

    # Keep the full art canvas in each preview so a displaced sleeve is visible.
    sheet = Image.new('RGB', (4 * 350, 550), '#777777')
    draw = ImageDraw.Draw(sheet)
    for i, (name, panel) in enumerate(panels.items()):
        panel = panel.copy()
        panel.thumbnail((350, 520), Image.Resampling.LANCZOS)
        sheet.paste(panel, (i*350+(350-panel.width)//2, 25), panel)
        draw.text((i*350+8, 5), name, fill='white')
    output.mkdir(parents=True, exist_ok=True)
    sheet.save(output / 'arm-geometry.png')
    for side, data in report.items():
        if data['torso_overhang_px']:
            print(f'WARNING {side}: torso extends beyond the shoulder band; inspect whether it is intentional')
        if min(data['upper_width_samples_px'] + data['lower_width_samples_px']) == 0:
            print(f'WARNING {side}: empty sleeve cross-section')
        neutral = data['poses']['0']['shoulder_overlap_px']
        if neutral and any(data['poses'][a]['shoulder_overlap_px'] < neutral * .2 for a in ('60', '90')):
            print(f'WARNING {side}: raised shoulder overlap falls below 20% of neutral; inspect sleeve root')
        if any(not v['shoulder_overlap_px'] or not v['elbow_overlap_px'] for v in data['poses'].values()):
            print(f'WARNING {side}: joint overlap disappears in preview')
    (output / 'arm-geometry.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import charcfg
    lm = json.loads((charcfg.PARTS / 'landmarks.json').read_text())
    band = charcfg.TUNING.get('arm_qa_chest_band')
    if band is None:
        band = [min(lm[f'shoulder_{s}_pivot'][1] for s in ('R', 'L')),
                min(lm[f'elbow_{s}_pivot'][1] for s in ('R', 'L'))]
    check(charcfg.CLEAN, lm, charcfg.VERIFY, band)
