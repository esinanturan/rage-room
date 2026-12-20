import { Quaternion, Vector3 } from 'three';

// A pile can keep a whole contact island awake even when the pieces only
// jitter in place. Compare with a fixed pose over half a second, not the
// previous frame: even a slow slide or a long board pivoting must continue.
export function createRestTracker() {
  const poses = new WeakMap(), position = new Vector3(), rotation = new Quaternion();
  const speed = new Vector3(), toleranceSq = 0.0015 ** 2;
  return function rest(body, size, tick) {
    let anchor = poses.get(body);
    if (!anchor) {
      anchor = { point: new Vector3(), rotation: new Quaternion(), last: -Infinity };
      poses.set(body, anchor);
    }
    body.translation(position);
    body.rotation(rotation);
    const q = anchor.rotation;
    // Quaternion chord times the diagonal bounds motion at a corner.
    const angleSq = (rotation.x - q.x) ** 2 + (rotation.y - q.y) ** 2 +
      (rotation.z - q.z) ** 2 + (rotation.w - q.w) ** 2;
    if (anchor.last !== tick - 1 || position.distanceToSquared(anchor.point) > toleranceSq ||
        angleSq * size.lengthSq() > toleranceSq) {
      anchor.point.copy(position);
      q.copy(rotation);
      anchor.start = tick;
    }
    anchor.last = tick;
    if (tick - anchor.start < 30) return;
    // A fresh impulse may have landed on the last tick of the window.
    anchor.last = -Infinity;
    if (body.linvel(speed).lengthSq() > 0.04 ** 2 ||
        body.angvel(speed).lengthSq() * size.lengthSq() > 0.08 ** 2) return;
    body.sleep();
  };
}
