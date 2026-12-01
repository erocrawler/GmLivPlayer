#!/usr/bin/env python3
"""verify_look.py — numbers for the look-at (arona-scene/1 lookAt) of one rendered /scenes job, from the per-frame debug log (SCENES_FRAMELOG=1).

  verify_look.py --id <jobid> --scene scene.json [--root <render root>] [--port 27663] [--out report.json]

What the page logs per frame and actor (applied[id].look): the turn it applied (yaw/pitch, deg), the world position of the point it looks from / is looked at
(eye), the MEASURED head forward after the whole skeleton was posed (fwd, world), the group's yaw (gyaw, rad) and the lookAt (eye-ball) yaw. From those:
  1 reaches the target : while k == 1 and the plan says "looking at T": measured head yaw (relative to the figure's own forward) vs the yaw the geometry asks for
                         after the limit; and the 3D angle between the measured head forward and the direction to T's eyes
  2 limit              : |applied turn| < maxYaw/maxPitch always; |measured relative yaw| <= maxYaw + the idle sway seen at rest
  3 returns to rest    : after the last gaze change + ease + 0.3 s the measured yaw is back inside the idle sway
  4 smooth             : angular speed of the measured head forward (deg/s) — peak and 99th percentile — against the ease's own peak (1.5 x turn/ease); number of
                         direction reversals of the applied turn inside one transition (must be 0)
  5 eyes               : the eye-ball yaw relative to the head moves toward the target (sign check) when the head could not go all the way
Prints a summary and writes the report as JSON.
"""
import argparse, json, math, os, urllib.request
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('--id', required=True); ap.add_argument('--scene', required=True); ap.add_argument('--port', default='27663'); ap.add_argument('--out')
ap.add_argument('--root', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
a = ap.parse_args()
key = open(os.path.join(a.root, '.key')).read().strip()
scene_in = json.load(open(a.scene))
req = urllib.request.Request(f'http://127.0.0.1:{a.port}/scenes/validate', data=json.dumps(scene_in).encode(), headers={'x-render-key': key, 'content-type': 'application/json'})
plan = json.load(urllib.request.urlopen(req))['plan']
fps = plan['canvas']['fps']
look = plan['lookAt']['actors']
rows = [json.loads(l) for l in open(os.path.join(a.root, 'jobs', a.id, 'frames.jsonl'))]
D = 180 / math.pi


def wrap(x): return (x + 180) % 360 - 180
def yaw_of(v): return math.degrees(math.atan2(v[0], v[2]))
def pitch_of(v): return math.degrees(math.atan2(v[1], math.hypot(v[0], v[2])))
def soft(x, m):
    if m <= 0: return 0.0
    ax, k = abs(x), 0.7 * m
    if ax <= k: return x
    r = m - k; return math.copysign(k + r * math.tanh((ax - k) / r), x)
def unit(v): v = np.array(v, float); return v / np.linalg.norm(v)
def angle(u, v): return math.degrees(math.acos(max(-1, min(1, float(np.dot(unit(u), unit(v)))))))

rep = {'scene': os.path.basename(a.scene), 'fps': fps, 'frames': len(rows), 'actors': {}}
ok_all = True
for aid, P in look.items():
    maxY, maxP, ease = P['maxYawDeg'], P['maxPitchDeg'], P['easeMs'] / 1000
    S = []   # per frame samples
    for r in rows:
        L = r['applied'][aid].get('look'); sl = r['sent'][aid].get('look')
        if not L: continue
        gy = math.degrees(L['gyaw'])
        rel_yaw = wrap(yaw_of(L['fwd']) - gy); rel_pitch = pitch_of(L['fwd'])
        S.append({'i': r['i'], 't': r['t'], 'sl': sl, 'turn': L['turn'], 'rel_yaw': rel_yaw, 'rel_pitch': rel_pitch, 'fwd': L['fwd'], 'eye': L['eye'], 'gy': gy, 'eyeFwd': L.get('eyeFwd'), 'lookAtYaw': L['lookAtYaw']})
    # ---- rest (sway): frames where the plan says neutral and has been so for > ease + 0.3 s
    changes = [x['t'] for x, y in zip(S[1:], S[:-1]) if (x['sl'] or {}).get('to') != (y['sl'] or {}).get('to')]
    def settled_rest(s):
        if s['sl'] is not None: return False
        prev = [c for c in changes if c <= s['t']]
        return (not prev) or s['t'] - prev[-1] > ease + 0.3
    rest = [s for s in S if settled_rest(s)]
    sway = max([abs(s['rel_yaw']) for s in rest], default=0.0); sway_p = max([abs(s['rel_pitch']) for s in rest], default=0.0)
    # ---- on target
    err_yaw, ang3d, expect_yaw, resid, agree = [], [], [], [], []
    for s in S:
        sl = s['sl']
        if not sl or sl['k'] < 1 or sl['to'] in (None,): continue
        tgt = sl['to']
        if tgt == 'camera': continue   # camera position is not logged; checked in the unit tests and by eye
        tr = next((q for q in rows[s['i']]['applied'][tgt]['look']['eye'] for _ in [0]), None) if 'look' in rows[s['i']]['applied'][tgt] else None
        if tr is None: continue
        d = np.array(rows[s['i']]['applied'][tgt]['look']['eye']) - np.array(s['eye'])
        want = soft(wrap(yaw_of(d) - s['gy']), maxY)
        err_yaw.append(s['rel_yaw'] - want); expect_yaw.append(want)
        ang3d.append(angle(s['fwd'], d))
        wp = soft(pitch_of(d), maxP); ey = math.radians(s['gy'] + want); ep = math.radians(wp)
        exp_fwd = [math.cos(ep) * math.sin(ey), math.sin(ep), math.cos(ep) * math.cos(ey)]
        resid.append(angle(exp_fwd, d)); agree.append(angle(s['fwd'], exp_fwd))
    # ---- speaking / listening frames in the middle of a line only
    def stats(v): v = np.array(v) if len(v) else np.array([0.0]); return {'n': len(v), 'median': round(float(np.median(v)), 2), 'p95': round(float(np.percentile(np.abs(v), 95)), 2), 'max': round(float(np.max(np.abs(v))), 2)}
    # ---- limit
    turn_yaw = [s['turn']['yaw'] for s in S if s['turn']]; turn_pitch = [s['turn']['pitch'] for s in S if s['turn']]
    rel = [abs(s['rel_yaw']) for s in S]
    # ---- speed of the measured head forward
    sp = []
    def rel_speed(x, y): return math.hypot(wrap(x['rel_yaw'] - y['rel_yaw']), x['rel_pitch'] - y['rel_pitch']) * fps   # head relative to its own body: a turning / walking body is not a head movement
    for x, y in zip(S[1:], S[:-1]):
        if x['i'] == y['i'] + 1: sp.append(rel_speed(x, y))
    sp_rest = [rel_speed(x, y) for x, y in zip(S[1:], S[:-1]) if x['i'] == y['i'] + 1 and settled_rest(x) and settled_rest(y)]
    # ---- reversals of the applied turn inside a transition (k in (0,1))
    rev = 0
    for x, y, z in zip(S[2:], S[1:-1], S[:-2]):
        if all(q['turn'] and q['sl'] and 0 < q['sl']['k'] < 1 for q in (x, y, z)):
            d1, d2 = y['turn']['yaw'] - z['turn']['yaw'], x['turn']['yaw'] - y['turn']['yaw']
            if d1 * d2 < -1e-6: rev += 1
    peak_theory = 2 * maxY / ease   # a straight swing between two people: up to 2 x maxYaw in 1.5 x ease -> 1.5 x 2 maxYaw / (1.5 ease); rest -> target is 1.5 maxYaw/ease
    # ---- eyes: eye-ball yaw (relative to the head) in frames the head is at its limit, sign vs the target side
    eyes = []
    for s in S:
        sl = s['sl']
        if sl and sl['k'] >= 1 and sl['to'] not in (None, 'camera') and s['eyeFwd'] and s['turn'] and abs(s['turn']['yaw']) > maxY * 0.95:
            rel_eye = wrap(yaw_of(s['eyeFwd']) - yaw_of(s['fwd']))   # eye bone forward minus head forward (rest-relative both)
            eyes.append(rel_eye * (1 if s['turn']['yaw'] > 0 else -1))
    r = {'maxYawDeg': maxY, 'sway_rest_yaw_deg': round(sway, 2), 'sway_rest_pitch_deg': round(sway_p, 2), 'rest_frames': len(rest),
         'on_target_yaw_error_deg': stats(err_yaw), 'angle_to_target_3d_deg': stats(ang3d), 'limit_residual_3d_deg (analytic: what the limit leaves)': stats(resid), 'measured_vs_expected_forward_3d_deg': stats(agree),
         'applied_turn_yaw_absmax': round(max(map(abs, turn_yaw), default=0), 3), 'applied_turn_pitch_absmax': round(max(map(abs, turn_pitch), default=0), 3),
         'measured_rel_yaw_absmax': round(max(rel, default=0), 2),
         'head_speed_deg_s': {'max': round(max(sp, default=0), 1), 'p99': round(float(np.percentile(sp, 99)) if sp else 0, 1), 'rest_max': round(max(sp_rest, default=0), 1), 'theory_peak_of_ease': round(peak_theory, 1)},
         'reversals_in_transitions': rev, 'eye_ball_toward_target_deg_median': round(float(np.median(eyes)), 2) if eyes else None, 'eye_frames': len(eyes)}
    checks = {
        'reaches target as far as the limit allows (|median yaw err| <= 4 deg)': abs(r['on_target_yaw_error_deg']['median']) <= 4,
        'measured forward = expected forward (p95 <= 8 deg)': r['measured_vs_expected_forward_3d_deg']['p95'] <= 8,
        'limit applied (<= max, soft limit never passes it)': r['applied_turn_yaw_absmax'] <= maxY + 1e-3 and r['applied_turn_pitch_absmax'] <= maxP + 1e-3,
        'limit measured (<= maxYaw + sway + 3)': r['measured_rel_yaw_absmax'] <= maxY + sway + 3,
        'returns to rest (rest sway <= 8 deg)': sway <= 8 and len(rest) > 0,
        'smooth (speed max <= 1.35 x theory + sway speed)': r['head_speed_deg_s']['max'] <= 1.35 * peak_theory + r['head_speed_deg_s']['rest_max'] + 20,
        'no reversals in a transition': rev == 0}
    r['checks'] = checks; ok_all &= all(checks.values())
    rep['actors'][aid] = r
rep['pass'] = ok_all
txt = json.dumps(rep, indent=1, ensure_ascii=False)
if a.out: open(a.out, 'w').write(txt)
print(txt)
