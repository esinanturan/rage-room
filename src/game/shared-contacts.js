import * as T from 'three';
import { createPicker } from './picking.js';
import { advanceContact } from '../physics/tool-contact.js';
import { caps, colors } from '../materials/spray-kit.js';
import { deposit, spraySample } from '../materials/spray.js';
import { earPan } from '../physics/clinks.js';

const tools = ['axe', 'mallet', 'pry', 'saw', 'drill', 'spray', 'door'];
const integer = (v, max) => Number.isInteger(v) && v >= 0 && v < max;
function vector(a, size) {
  if (!Array.isArray(a) || a.length !== size) return false;
  for (const n of a) if (!Number.isFinite(n) || Math.abs(n) > 64) return false;
  return true;
}
export const validPose = (a) => vector(a, 7) && Math.abs(Math.hypot(a[3], a[4], a[5], a[6]) - 1) < 0.001;
export const cameraPose = (camera) => camera.quaternion.toArray(camera.position.toArray(), 3);

function validInput(a) {
  return (
    validPose(a?.pose) &&
    tools.includes(a.tool) &&
    integer(a.pass, 2 ** 32) &&
    integer(a.variant, 4) &&
    integer(a.color, colors.length) &&
    integer(a.cap, caps.length)
  );
}

// Guests send only their view and tool. Raycast against the owner's geometry,
// then replay the exact contact even when another client's debris has moved.
export function sharedContacts(room, camera, regions, { strike, paint, door }) {
  const eye = camera.clone(),
    picker = createPicker(room, eye, regions);
  const gestures = new Map();
  function aim(pose) {
    eye.position.fromArray(pose);
    eye.quaternion.fromArray(pose, 3).normalize();
    eye.updateMatrixWorld();
  }
  function resolve(input, localHit) {
    if (!validInput(input)) return;
    const { pose, tool, variant, pass, color, cap } = input;
    const [x, y, z] = pose,
      [left, right, back, front, top] = room.box;
    if (x < left || x > right || z < back || z > front || y < -5 || y > top) return;
    if (!localHit || tool === 'door') aim(pose);
    if (tool === 'door') {
      if (room.landing?.canUse(eye)) return { tool, open: room.landing.nextOpen() };
      return;
    }
    // Apply the same reach limit as the local reticle before raycasting.
    // A miss from another player must not unpack distant hidden masonry.
    const h = localHit ?? picker.at(0.5, 0.5, 'walk', true);
    if (!h?.localPoint || !h.localNormal) return;
    return {
      pose: [...pose],
      tool,
      variant,
      pass,
      color,
      cap,
      piece: h.piece,
      shard: h.shard,
      x: h.x,
      y: h.y,
      point: h.point.toArray(),
      local: h.localPoint.toArray(),
      normal: h.localNormal.toArray(),
      dye: h.paintNormal?.toArray(),
      cut: !!h.cutFace,
      wall: h.wallFace,
      key: h.keyJoint,
    };
  }
  function apply({ id, action: a }, ordinal, replay) {
    if (a.tool === 'door') {
      if (typeof a.open === 'boolean') door(a.open, replay);
      return;
    }
    if (
      !validInput(a) ||
      !integer(a.piece, room.parts.length) ||
      !vector(a.point, 3) ||
      !vector(a.local, 3) ||
      !vector(a.normal, 3) ||
      (a.dye != null && !vector(a.dye, 3)) ||
      !Number.isFinite(a.x) ||
      !Number.isFinite(a.y)
    )
      return;
    const p = room.parts[a.piece];
    if (
      !p ||
      (a.shard === -1
        ? !p.backing
        : a.shard != null && (!integer(a.shard, p.shards?.length) || !p.shards[a.shard]))
    )
      return;
    if (p.shards && a.shard == null && !p.shards[0]) return;
    aim(a.pose);
    const point = new T.Vector3().fromArray(a.point);
    const range = eye.position.distanceTo(point);
    if (range > 2.201) return;
    const hit = picker.describe(p, a.x, a.y, p.kind, point, 'walk');
    if (!hit) return;
    hit.unmapped = true;
    hit.shard = a.shard ?? undefined;
    hit.localPoint = new T.Vector3().fromArray(a.local);
    hit.localNormal = new T.Vector3().fromArray(a.normal).normalize();
    if (a.dye) hit.paintNormal = new T.Vector3().fromArray(a.dye).normalize();
    if (p.weave) hit.weave = p.weave;
    hit.cutFace = a.cut === true;
    if (Number.isInteger(a.wall)) hit.wallFace = a.wall;
    if (integer(a.key, 128)) hit.keyJoint = a.key;
    hit.pan = earPan(point, camera, room.box);
    let gesture = gestures.get(id);
    if (gesture?.pass !== a.pass || gesture.tool !== a.tool) {
      gesture = { pass: a.pass, tool: a.tool, stroke: { paint: [] } };
      gestures.set(id, gesture);
    }
    if (a.tool === 'spray') {
      const sample = spraySample(hit, range, gesture.sample, 0.1, a);
      if (!sample) return;
      deposit(sample, gesture.sample, gesture, 0.1);
      gesture.sample = sample;
      if (gesture.stroke.paint.length) paint(gesture.stroke.paint, hit, !gesture.painted);
      gesture.painted = true;
      gesture.stroke.paint.length = 0;
      return;
    }
    const motor = a.tool === 'saw' || a.tool === 'drill';
    if (motor) advanceContact(gesture, hit, a.tool);
    strike(hit, { eye, motor, tool: a.tool, variant: a.variant, id, ordinal, replay });
  }
  function motors() {
    const data = [];
    for (const [id, g] of gestures) if (g.last) {
      const { piece, shard, localPoint, localNormal } = g.last;
      data.push([id, g.pass, g.tool, g.pressure, g.threshold, piece, shard, localPoint.toArray(), localNormal.toArray()]);
    }
    return data;
  }
  function resume(data) {
    for (const [id, pass, tool, pressure, threshold, piece, shard, p, n] of data) {
      if (!vector(p, 3) || !vector(n, 3) || !['saw', 'drill'].includes(tool)) throw Error('Invalid motor');
      gestures.set(id, { pass, tool, pressure, threshold, last: { piece, shard: shard ?? undefined,
        localPoint: new T.Vector3().fromArray(p), localNormal: new T.Vector3().fromArray(n) } });
    }
  }
  return { resolve, apply, motors, resume, clear: () => gestures.clear() };
}
