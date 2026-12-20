import * as T from 'three';
import R from '@dimforge/rapier3d-compat';
import { nearestSurface } from './picking.js';

const { clamp } = T.MathUtils;
const open = Math.PI / 2;

// The walking guide passes through the leading edges of the actual stone
// treads. Only the player rides it; loose objects still hit individual steps.
function pitch(treads) {
  treads.sort((a, b) => a.max.y - b.max.y);
  const first = treads[0],
    last = treads.at(-1),
    count = treads.length;
  const edge = last.min.x > first.min.x ? 'min' : 'max';
  const run = (last[edge].x - first[edge].x) / (count - 1),
    rise = (last.max.y - first.max.y) / (count - 1);
  const end = last[edge].x,
    top = last.max.y,
    base = top - count * rise;
  return { first, last, top, at: (x) => clamp(top + ((x - end) * rise) / run, base, top) };
}

function stairwell(room, world, pin) {
  const barriers = [],
    solids = [],
    runs = [[], []];
  const size = new T.Vector3(),
    center = new T.Vector3();
  let casing,
    nearest = 0.1;
  for (const mesh of room.scenery) {
    const { role, bay } = mesh.userData;
    if (role !== 'masonryCore' && role !== 'slabCore') continue;
    const box = new T.Box3().setFromObject(mesh),
      { min, max } = box;
    box.getSize(size);
    box.getCenter(center);
    solids.push(mesh);
    // Keep both jambs, each return and the opening above the sill distinct.
    // A combined hull would trap the open leaf and anything thrown through it.
    const desc = R.ColliderDesc.cuboid(size.x * 0.5, size.y * 0.5, size.z * 0.5).setTranslation(
      center.x,
      center.y,
      center.z,
    );
    world.createCollider(desc.setCollisionGroups(0x00010006).setFriction(0.78));
    if (bay === 1 || bay === 2) {
      if (role === 'slabCore') runs[bay - 1].push(box);
      continue;
    }
    if (role === 'masonryCore') {
      barriers.push({ box });
      // The raised wood casing, not the pin itself, carries the torn screw.
      const gap = Math.hypot(center.x - pin.x, center.z - pin.z);
      if (gap < nearest && max.x < pin.x && size.y > 1.5 && size.z > 0.04 && size.z < 0.12) {
        casing = { mesh, x: max.x, z: center.z };
        nearest = gap;
      }
    }
  }
  if (runs.some((run) => run.length < 2)) return { solids, barriers, casing, floor: () => 0 };
  const low = pitch(runs[0]),
    high = pitch(runs[1]);
  const split = low.first.max.z,
    wall = high.last.min.x,
    turn = high.first.max.x;
  // The high end of the return meets a cupboard on the level below. Its
  // exposed face and flank are not walkable ramps from that side. The iron
  // handrail and its curved end project beyond this divider at the turn.
  const edge = (x, z, right, near) =>
    barriers.push({ box: new T.Box3(new T.Vector3(x, 0, z), new T.Vector3(right, room.box[4], near)) });
  edge(wall, split, wall, high.last.max.z);
  edge(wall, split, turn, split);
  function floor(x, z) {
    if (x <= pin.x) return 0;
    if (z < low.first.min.z || z > high.first.max.z) return NaN;
    if (z < split) return low.at(x);
    return x < wall ? 0 : high.at(x);
  }
  return { solids, barriers, casing, floor };
}

// A slit, five tapering fibres, a lifted wood plug and a slotted metal head
// share one draw per loaded knuckle. Their depth grows out of the stationary
// casing, even if the leaf subsequently opens or falls away.
function tear(casing, y) {
  const vertices = [],
    colors = [];
  function tri(a, b, c, tint) {
    vertices.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) colors.push(...tint);
  }
  const dark = [0.038, 0.018, 0.008],
    steel = [0.51, 0.46, 0.35],
    oak = [0.72, 0.423, 0.201];
  tri([0.08, -22, -1.5], [0.16, 4, -5.4], [0.14, 22, 0.8], dark);
  tri([0.08, -22, -1.5], [0.14, 22, 0.8], [0.17, -3, 5.1], dark);
  for (let i = -2; i <= 2; i++) {
    const z = i * 1.4,
      root = -17 + Math.cos(i * 5) * 4;
    tri([0.24, root, z], [6, 2, z - 0.41], [5.4, 3, z + 1.1], i % 2 ? oak : [0.91, 0.64, 0.35]);
  }
  const center = [7.7, 3.1, 0.8];
  function rim(i, x, r) {
    return [x, 3.1 + r * Math.cos((i * Math.PI) / 4), 0.8 + r * Math.sin((i * Math.PI) / 4)];
  }
  for (let i = 0; i < 8; i++) {
    const a = rim(i, 6.3, 3.5),
      b = rim(i + 1, 6.3, 3.5),
      c = rim(i, 7.6, 3.1),
      d = rim(i + 1, 7.6, 3.1);
    tri([0.2, -2, 0], a, b, oak);
    tri(a, b, c, steel);
    tri(c, d, b, steel);
    tri(c, d, center, steel);
  }
  tri([7.83, 1, -0.7], [7.83, 1, -0.1], [7.83, 5.2, 2.4], dark);
  tri([7.83, 1, -0.7], [7.83, 5.2, 1.8], [7.83, 5.2, 2.4], dark);
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const mesh = new T.Mesh(
    geometry,
    new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, roughness: 0.61 }),
  );
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  const base = casing.mesh.matrixWorld
    .clone()
    .invert()
    .multiply(new T.Matrix4().makeTranslation(casing.x + 0.0002, y, casing.z));
  casing.mesh.add(mesh);
  const scale = new T.Vector3();
  return (depth) => {
    mesh.visible = depth > 0;
    mesh.matrix.copy(base).scale(scale.set(0.001 * depth, 0.001, 0.001));
    mesh.matrixWorldNeedsUpdate = true;
  };
}

export function createLanding(room, chips) {
  const door = room.parts.find((p) => p?.role === 'entryDoor');
  if (!door) return;
  const pin = room.parts.find((p) => p?.role === 'entryHinge'),
    pivot = pin.center;
  const { solids, barriers, casing, floor } = stairwell(room, chips.world, pivot);
  const members = new Map(),
    contacts = [];
  for (const p of room.parts)
    if (p === door || p?.role === 'entryTrim') {
      const box = p.box.clone();
      members.set(p, { box, center: p.center.clone(), fit: p.fit.clone(), toRoom: p.toRoom?.clone() });
      if (box.max.y >= 0.14 && box.min.y <= room.bindPose.elements[13] + 0.095) contacts.push({ p, box });
    }
  const pose = new T.Matrix4(),
    rotation = new T.Quaternion(),
    offset = new T.Vector3(),
    velocity = new T.Vector3(),
    spin = new T.Vector3();
  const ray = new T.Raycaster(),
    aim = new T.Vector2();
  ray.far = 2.2;
  const nearest = nearestSurface(ray),
    targets = [pin, ...members.keys()];
  const inReach = (p) =>
    !p.loose && p.box.distanceToPoint(ray.ray.origin) <= ray.far && ray.ray.intersectsBox(p.box);
  const wear = new Map(),
    scars = new Map();
  let angle = 0,
    speed = 0,
    rest = 0,
    blocked = false,
    driving = false,
    settling = false,
    straining = false;
  function overlap(x, z, radius, at = angle) {
    if (door.loose) return false;
    const c = Math.cos(at),
      s = Math.sin(at),
      dx = x - pivot.x,
      dz = z - pivot.z;
    const u = pivot.x + c * dx - s * dz,
      v = pivot.z + s * dx + c * dz;
    for (const {
      p,
      box: { min, max },
    } of contacts) {
      if (p.loose) continue;
      const a = u - clamp(u, min.x, max.x),
        b = v - clamp(v, min.z, max.z);
      if (a * a + b * b < radius * radius) return true;
    }
    return false;
  }
  function clip(x, z, dx, dz, t, clipBox) {
    if (door.loose) return t;
    const c = Math.cos(angle),
      s = Math.sin(angle),
      a = x - pivot.x,
      b = z - pivot.z;
    const u = pivot.x + c * a - s * b,
      v = pivot.z + s * a + c * b;
    const du = c * dx - s * dz,
      dv = s * dx + c * dz;
    for (const { p, box } of contacts) if (!p.loose) t = clipBox(u, v, du, dv, box, t);
    return t;
  }
  function canUse(camera) {
    if (door.loose || pin.loose) return false;
    ray.setFromCamera(aim, camera);
    // E also grabs cloth. Away from the door, leave the only raycast to
    // the grab. Near it, test the real triangles including loose blockers.
    if (!targets.some(inReach)) return false;
    const first = nearest(room.selected),
      p = first?.object.userData.part;
    if (!p || p.loose || (p !== pin && !members.has(p))) return false;
    if (nearest(solids)?.distance < first.distance) return false;
    return true;
  }
  function use(camera, player) {
    if (!canUse(camera)) return false;
    if (api.beforeUse?.(player) === false) return true;
    // E reverses a travelling leaf, but retries a blocked target unchanged.
    drive(nextOpen());
    return true;
  }
  function nextOpen() {
    return (!blocked || angle === rest) ? !rest : !!rest;
  }
  function drive(opening) {
    if (door.loose || pin.loose) return;
    rest = opening ? open : 0;
    speed = 0;
    blocked = false;
    driving = true;
  }
  function strain(y, power) {
    if (!casing) return;
    const i = clamp(Math.round((y - pivot.y) / 0.82), -1, 1);
    let scar = scars.get(i);
    if (!scar) {
      scar = { draw: tear(casing, pivot.y + i * 0.82), depth: 0, target: 0 };
      scars.set(i, scar);
    }
    scar.target = Math.min(1.45, scar.target + 0.5 * power);
    straining = true;
  }
  function strike(p, hit) {
    if ((p !== pin && !members.has(p)) || p.loose) return;
    const power =
      hit.tool === 'mallet' || hit.tool === 'saw'
        ? 4
        : hit.tool === 'drill'
          ? 3
          : hit.tool === 'axe' || hit.tool === 'pry'
            ? 2
            : 1;
    const load = (wear.get(p) ?? 0) + power,
      limit = p.kind === 'wood' ? 4 : p.kind === 'metal' ? 3 : 2;
    wear.set(p, load);
    const release = new Set();
    if (load >= limit) release.add(p);
    if (!pin.loose && !door.loose) {
      strain(hit.point.y, power);
      const reach = clamp(Math.hypot(hit.point.x - pivot.x, hit.point.z - pivot.z) / 0.85, 0.08, 1);
      speed += (rest ? -1 : 1) * reach * power * 0.74 * door.motion.kick;
      driving = true;
      blocked = false;
    }
    hit.effect = !release.size
      ? 'Latch rattled'
      : p === pin
        ? 'Hinges torn out'
        : p === door
          ? 'Door unseated'
          : 'Fitting knocked loose';
    return release;
  }
  function detach(release) {
    if (release.has(pin) && !door.loose) release.add(door);
    if (!release.has(door)) return;
    for (const p of members.keys()) if (!p.loose) release.add(p);
    driving = settling = blocked = false;
    speed = 0;
  }
  function place(previous, drive) {
    pose.makeRotationY(angle);
    pose.setPosition(offset.copy(pivot).applyMatrix4(pose).negate().add(pivot));
    rotation.setFromRotationMatrix(pose);
    spin.set(0, (angle - previous) * 60, 0);
    for (const [p, bind] of members) {
      if (p.loose) continue;
      p.moved = angle !== 0;
      p.center.copy(bind.center).applyMatrix4(pose);
      p.box.copy(bind.box).applyMatrix4(pose);
      p.fit.multiplyMatrices(pose, bind.fit);
      if (bind.toRoom) p.toRoom.multiplyMatrices(pose, bind.toRoom);
      p.mesh.matrix.copy(p.fit);
      p.mesh.matrixWorldNeedsUpdate = true;
      if (!drive) continue;
      const body = chips.world.getRigidBody(p.handle);
      if (body.isFixed()) body.setBodyType(R.RigidBodyType.KinematicVelocityBased, true);
      velocity.subVectors(p.center, body.translation(offset)).multiplyScalar(60);
      body.setLinvel(velocity, true);
      body.setAngvel(spin, true);
    }
    if (drive && (angle === 0) !== (previous === 0)) room.refresh();
  }
  function step(player) {
    const changed = straining;
    if (straining) {
      straining = false;
      for (const scar of scars.values())
        if (scar.depth < scar.target) {
          scar.depth = Math.min(scar.target, scar.depth + 0.095);
          scar.draw(scar.depth);
          if (scar.depth < scar.target) straining = true;
        }
    }
    if (!driving) {
      if (!settling) return changed;
      // The last velocity has now been integrated by both Rapier substeps.
      for (const p of members.keys())
        if (!p.loose) {
          const b = chips.world.getRigidBody(p.handle);
          b.setBodyType(R.RigidBodyType.Fixed, true);
          b.setTranslation(p.center, true);
          b.setRotation(rotation, true);
        }
      settling = false;
      return true;
    }
    const previous = angle,
      rate = 8 / door.motion.tail;
    for (let i = 0; i < 3; i++) {
      speed += (rate * rate * (rest - angle) - 1.46 * rate * speed) / 180;
      let next = clamp(angle + speed / 180, 0, open);
      if (Math.abs(next - rest) < 0.001 && Math.abs(speed) < 0.012) next = rest;
      if (player && overlap(player.feet.x, player.feet.z, player.radius, next)) {
        blocked = true;
        driving = false;
        speed = 0;
        break;
      }
      angle = next;
      if (angle === rest && Math.abs(speed) < 0.012) {
        speed = 0;
        driving = false;
        break;
      }
    }
    place(previous, true);
    settling = !driving;
    return true;
  }
  function snapshot() {
    return {
      angle,
      speed,
      rest,
      blocked,
      driving,
      settling,
      wear: new Map(wear),
      tears: Array.from(scars, ([i, { depth, target }]) => [i, depth, target]),
    };
  }
  function restore(state, joining = false) {
    ({ angle, speed, rest, blocked, driving, settling } = state);
    wear.clear();
    for (const [p, value] of state.wear) wear.set(p, value);
    straining = false;
    for (const scar of scars.values()) {
      scar.depth = scar.target = 0;
      scar.draw(0);
    }
    for (const [i, depth, target] of state.tears) {
      const scar = scars.get(i);
      scar.depth = depth;
      scar.target = target;
      scar.draw(depth);
      if (depth < target) straining = true;
    }
    place(angle, false);
    if (joining && angle) for (const p of members.keys()) if (!p.loose) {
      const body = chips.world.getRigidBody(p.handle);
      body.setBodyType(R.RigidBodyType.KinematicVelocityBased, false);
      body.setTranslation(p.center, false);
      body.setRotation(rotation, false);
    }
  }
  function metrics() {
    return { angle, rest, speed, blocked, wear: wear.get(door) ?? 0 };
  }
  const api = {
    barriers,
    floor,
    clip,
    overlap,
    carries: (p) => members.has(p),
    use,
    canUse,
    nextOpen,
    drive,
    strike,
    detach,
    step,
    snapshot,
    restore,
    metrics,
    get awake() {
      return driving || settling || straining;
    },
  };
  return api;
}
