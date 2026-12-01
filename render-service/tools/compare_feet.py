#!/usr/bin/env python3
"""compare_feet.py <jobs-root> <baseline-id> <lookat-id> — does the look-at overlay leave the legs, the hips path and the walk exactly alone?

Both jobs are the same scene (idle off, so the pose is deterministic), one with lookAt, one without. Per frame and actor it compares the debug log of
the baseline against the look-at run: group position / yaw, the world position of both feet, the leftFoot / leftUpperLeg local quaternions (all must be
IDENTICAL up to float noise), and shows how far head / upper-arm moved (head must differ while a turn is on; upper arm differs only through the spine turn).
"""
import json, sys, os, math
root, ida, idb = sys.argv[1:4]
def load(i): return [json.loads(l) for l in open(os.path.join(root, 'jobs', i, 'frames.jsonl'))]
A, B = load(ida), load(idb)
assert len(A) == len(B), (len(A), len(B))
def d(u, v): return max(abs(x - y) for x, y in zip(u, v))
def qd(u, v):   # angle between two quaternions (deg), sign-insensitive
    dot = abs(sum(x * y for x, y in zip(u, v))); return 2 * math.degrees(math.acos(min(1, dot)))
res = {}
for a in A[0]['applied']:
    r = {'pos': 0, 'yaw': 0, 'foot_world_m': 0, 'leftFoot_q_deg': 0, 'leftUpperLeg_q_deg': 0, 'head_q_deg_max': 0, 'leftUpperArm_q_deg_max': 0, 'frames_head_differs': 0}
    for fa, fb in zip(A, B):
        ma, mb = fa['applied'][a], fb['applied'][a]
        na, nb = ma['motion'], mb['motion']
        r['pos'] = max(r['pos'], d(na['position'], nb['position'])); r['yaw'] = max(r['yaw'], abs(na['yaw'] - nb['yaw']))
        r['foot_world_m'] = max(r['foot_world_m'], d(ma['feet']['l'], mb['feet']['l']), d(ma['feet']['r'], mb['feet']['r']))
        r['leftFoot_q_deg'] = max(r['leftFoot_q_deg'], qd(na['leftFoot'], nb['leftFoot'])); r['leftUpperLeg_q_deg'] = max(r['leftUpperLeg_q_deg'], qd(na['leftUpperLeg'], nb['leftUpperLeg']))
        hq = qd(na['head'], nb['head']); r['head_q_deg_max'] = max(r['head_q_deg_max'], hq); r['frames_head_differs'] += hq > 0.5
        r['leftUpperArm_q_deg_max'] = max(r['leftUpperArm_q_deg_max'], qd(na['leftUpperArm'], nb['leftUpperArm']))
    res[a] = {k: (round(v, 6) if isinstance(v, float) else v) for k, v in r.items()}
print(json.dumps({'frames': len(A), 'actors': res}, indent=1))
