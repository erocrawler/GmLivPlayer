// Stage coordinates are normalized to canvas width/height. Use a stable eye
// landmark, not the animated bounds (a nod should not make the partner bob).
const limit = x => Math.max(-1, Math.min(1, x));
const eyeHeight = p => .82 * p.h * (p.scale ?? 1) - p.footY;
export function liveGaze(actor, frame, layers, aspect) {
  const p = actor.place, look = actor.look;
  const rest = [p.face === 'right' ? 1 : p.face === 'left' ? -1 : 0, 0];
  function target(id) {
    if (!id) return rest;
    if (id === 'camera') return [0, 0];
    const q = layers.get(id)?.actor.place;
    if (!q) return rest;
    const dx = (q.cx - p.cx) * aspect;
    return [limit(dx / .24), limit((eyeHeight(q) - eyeHeight(p)) / Math.max(.18, Math.abs(dx)))];
  }
  function sample(lk) {
    if (!look || !lk) return rest;
    const a = target(lk.from), b = target(lk.to);
    return a.map((v,i) => v + (b[i] - v) * lk.k);
  }
  const [ex,ey] = sample(frame.look);
  const [hx,hy] = sample('headLook' in frame ? frame.headLook : frame.look);
  const [bx] = sample('bodyLook' in frame ? frame.bodyLook : frame.look);
  const yaw = look?.maxYawDeg ?? 30, head = look?.headWeight ?? .55;
  // Leave room for authored motion. A model's parameter limit is not a safe
  // aiming angle, especially while a shake or an expression is playing.
  return {
    yaw: hx * Math.min(18, yaw * head),
    pitch: hy * Math.min(6, (look?.maxPitchDeg ?? 10) * head),
    bodyYaw: bx * Math.min(3, yaw * (look?.spineWeight ?? 0)),
    eye: ex * .36 * (look?.eyeWeight ?? 1),
    eyeY: ey * .20 * (look?.eyeWeight ?? 1),
  };
}
