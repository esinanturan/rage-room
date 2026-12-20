import { bodyState, setBody } from './room-shapes.js';
import * as T from 'three';
import R from '@dimforge/rapier3d-compat';
import { isAssembly } from './joints.js';
import { mountedPicture } from './fittings.js';
import { stock, surface, weigh } from './contact-stock.js';

// Travel under one impulse, in metres. A large upholstered seat is not a chair on casters;
// use the size of the entire assembly, never that of the part the player happened to hit.
function travel(parts, size, lightTable) {
  const p = parts[0],
    width = Math.max(size.x, size.z),
    span = Math.max(width, size.y);
  if (p.mount === 'wall' || p.mount === 'ceiling' || mountedPicture(parts)) return 0;
  if (p.apartment && parts.some((q) => q.role === 'mixer' || q.role === 'basin')) return 0;
  if (p.keycaps) return 0.39;
  if (isAssembly(p))
    return span > 0.85
      ? 0
      : T.MathUtils.clamp(0.092 - 0.092 * span, 0.018, 0.068) * (p.profile === 'pc' ? 0.6 : 1);
  switch (p.profile) {
    case 'monitor':
      return T.MathUtils.clamp(0.077 / Math.max(0.43, span), 0.062, 0.13);
    case 'chair': {
      if (/bürostuhl|office chair|drehstuhl|rollenstuhl|gaming chair/i.test(p.label)) return 0.24;
      if (
        /sessel|armchair|recliner/i.test(p.label) ||
        (width > 0.8 && parts.some((q) => q.kind === 'fabric'))
      )
        return 0.016;
      // The tubular apartment chair has rubber feet. A hit shifts it, but
      // leaves the next bite within reach of the same patch of oak.
      return p.apartment ? 0.097 : 0.165;
    }
    case 'table':
      return lightTable ? 0.078 : width < 1.45 && size.y < 0.72 ? 0.051 : 0;
    case 'prop':
      if (span > 0.72 || (!p.parent && size.y < 0.075)) return 0;
      return T.MathUtils.clamp(0.34 - span * 0.37, 0.07, 0.3);
    default:
      return 0;
  }
}

// Anchored assemblies slide with dry friction. An overhanging object or a screen that loses
// its fixing becomes ONE free rigid body, until a later impact actually separates its pieces.
export function createMobility(room, chips, audio, clinks) {
  const groups = new Map(),
    moved = new Set(),
    sliding = new Set(),
    falling = new Set();
  const [left, right, back, front] = room.box,
    { rear } = room;
  const offset = new T.Vector3(),
    pos = new T.Vector3(),
    rot = new T.Quaternion(),
    identity = new T.Matrix4();
  const step = new T.Vector3(),
    extent = new T.Box3(),
    carried = new Set();
  for (const [id, parts] of room.byId) {
    const box = new T.Box3();
    for (const p of parts) box.union(p.box);
    const size = box.getSize(new T.Vector3()),
      center = box.getCenter(new T.Vector3());
    // A pedestal or a solid plinth has no separate feet. Only articulated frames
    // need the empty space beneath the seat to remain open after a joint fails.
    const frame =
      parts.some((p) => p.role === 'leg') &&
      parts.some(
        (p) => (p.profile === 'chair' && p.role === 'seat') || (p.profile === 'table' && p.role === 'desk'),
      );
    if (frame) for (const p of parts) p.footed = true;
    const lightTable =
      frame &&
      parts[0].apartment &&
      parts[0].profile === 'table' &&
      Math.max(size.x, size.z) < 0.5 &&
      size.y < 0.72;
    const chair = frame && parts[0].apartment && parts[0].profile === 'chair';
    const partial =
      chair || isAssembly(parts[0]) || parts[0].study === 'plant' || parts[0].study === 'diffuser';
    groups.set(id, {
      id,
      parts,
      box,
      size,
      center,
      frame,
      chair,
      partial,
      lightTable,
      distance: travel(parts, size, lightTable),
      children: [],
      pose: new T.Matrix4(),
    });
  }
  for (const g of groups.values()) {
    const parent = groups.get(g.parts[0].parent);
    if (!parent || g.parts[0].drape) continue;
    parent.children.push(g);
    // A desk can consist of several contiguous boards. Keep the adjacent ones as supports too.
    const bearing = parent.parts.find((p) => p.contents.includes(g.parts[0]));
    g.bearing = bearing;
    if (bearing)
      g.ledges =
        bearing.study === 'plant' && bearing.stockKind === 'stone'
          ? [bearing]
          : parent.parts.filter((p) => Math.abs(p.box.max.y - bearing.box.max.y) < 0.045);
  }
  function base(g) {
    return g.parts.find((p) => !p.loose && (p.role === 'housing' || p.role === 'case')) ?? g.parts[0];
  }
  function carriedLoad(g) {
    return g.partial
      ? g.parts.some((p) => !p.loose)
      : !g.parts.some((p) => p.loose && p.role !== 'mugHandle');
  }
  const bearingRay = new T.Raycaster(new T.Vector3(), new T.Vector3(0, -1, 0), 0, 0.12),
    bearingHits = [];
  function supported(g, release) {
    if (!g.ledges) return true;
    pos.copy(g.center).applyMatrix4(g.pose);
    for (const p of g.ledges) {
      if (
        pos.x < p.box.min.x - 0.015 ||
        pos.x > p.box.max.x + 0.015 ||
        pos.z < p.box.min.z - 0.015 ||
        pos.z > p.box.max.z + 0.015
      )
        continue;
      if (!p.loose && !release?.has(p)) return true;
      if (p.role !== 'desk' || !p.shards) continue;
      // Interlocking tips overlap in plan view. A box test would still
      // hold the cup over a hole, even where the top surface is gone.
      bearingRay.ray.origin.set(pos.x, p.box.max.y + 0.03, pos.z);
      for (const strip of p.shards)
        if (!strip.loose) {
          strip.mesh.updateMatrixWorld();
          bearingHits.length = 0;
          if (bearingRay.intersectObject(strip.mesh, false, bearingHits).length) return true;
        }
    }
    return false;
  }
  function loseSupport(id, release) {
    for (const child of groups.get(id).children) {
      if (child.handle !== undefined || !child.ledges?.some((p) => release.has(p))) continue;
      // A shifted load can now be resting on an adjacent board. A scan whose foot never
      // intersected any ledge retains its original support until that board is removed.
      if (supported(child, release) || (!supported(child) && !release.has(child.bearing))) continue;
      if (carriedLoad(child)) drop(child, 0, 0, false);
      else {
        for (const p of child.parts) if (!p.loose) release.add(p);
        loseSupport(child.id, release);
      }
    }
  }
  function remember(g) {
    if (moved.has(g)) return;
    moved.add(g);
    for (const p of g.parts) {
      if (!p.rest)
        p.rest = {
          center: p.center.clone(),
          box: p.box.clone(),
          fit: p.fit.clone(),
          toRoom: p.toRoom?.clone(),
        };
    }
  }
  function apply(g, reset = false) {
    const pose = reset ? identity : g.pose;
    rot.setFromRotationMatrix(pose);
    for (const p of g.parts) {
      if (g.partial && p.loose && !reset) continue;
      const r = p.rest;
      p.moved = !reset;
      p.free = !reset && !p.loose && g.handle !== undefined;
      p.center.copy(r.center).applyMatrix4(pose);
      p.box.copy(r.box).applyMatrix4(pose);
      p.fit.multiplyMatrices(pose, r.fit);
      if (p.toRoom) p.toRoom.multiplyMatrices(pose, r.toRoom);
      if (p.loose) continue;
      p.mesh.matrix.copy(p.fit);
      p.mesh.matrixWorldNeedsUpdate = true;
      if (p.free || reset) continue;
      const b = chips.world.getRigidBody(p.handle);
      b.setTranslation(p.center, true);
      b.setRotation(rot, true);
    }
    room.transform?.(g.id, pose);
  }
  function stop(g) {
    sliding.delete(g);
    g.slide = null;
  }
  function collect(g) {
    if (g.handle !== undefined || !carriedLoad(g)) return;
    carried.add(g.id);
    for (const p of g.parts) if (!p.loose) extent.union(p.box);
    for (const child of g.children) collect(child);
  }
  // Scanned panels can intersect their enclosing cabinet at rest. Releasing a dynamic
  // body inside those boards wedges it permanently. Slide the intact screen out along
  // its mount first; only constrain the distance actually shared with the enclosure.
  function unseat(g, body, x, z) {
    const parent = groups.get(g.parts[0].parent);
    if (!parent) return;
    const axis = Math.abs(x) > Math.abs(z) ? 'x' : 'z',
      direction = Math.sign(axis === 'x' ? x : z);
    extent.copy(g.box).applyMatrix4(g.pose);
    let travel = 0;
    for (const p of parent.parts) {
      if (p.loose || p.box.max.y <= extent.min.y + 0.025 || !extent.intersectsBox(p.box)) continue;
      const clearance =
        direction > 0 ? p.box.max[axis] - extent.min[axis] : extent.max[axis] - p.box.min[axis];
      travel = Math.max(travel, clearance + 0.015);
    }
    if (!travel) return;
    const boundary = axis === 'x' ? (direction > 0 ? right : left) : direction > 0 ? front : back;
    const roomLeft = direction * (boundary - extent[direction > 0 ? 'max' : 'min'][axis]);
    travel = Math.min(travel, 0.72, roomLeft);
    if (travel <= 0) return;
    body.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
    g.slide = { rail: axis, remaining: direction * travel, x, z };
    sliding.add(g);
  }
  function clearMount(g) {
    const body = chips.world.getRigidBody(g.handle),
      s = g.slide;
    if (Math.abs(s.remaining) > 0.00001) {
      const d = T.MathUtils.clamp(s.remaining, -0.034, 0.034);
      pos.copy(body.translation());
      pos[s.rail] += d;
      body.setNextKinematicTranslation(pos);
      s.remaining -= d;
    } else {
      body.setBodyType(R.RigidBodyType.Dynamic, true);
      body.setLinvel({ x: s.x, y: 0.06, z: s.z }, true);
      body.setAngvel({ x: s.z * 2.25, y: 0.18, z: -s.x * 2.25 }, true);
      stop(g);
    }
  }
  function fitProxy(g, body, release) {
    extent.makeEmpty();
    for (const p of g.parts) if (!p.loose && !release?.has(p)) extent.union(p.rest.box);
    if (extent.isEmpty()) return false;
    const proxy = body.collider(0);
    proxy.setTranslationWrtParent(extent.getCenter(pos).sub(g.center));
    proxy.setHalfExtents(extent.getSize(pos).multiplyScalar(0.45).clampScalar(0.006, Infinity));
    if (g.parts[0].apartment) weighProxy(g, body, release);
    body.wakeUp();
    return true;
  }
  function weighProxy(g, body, release) {
    let mass = 0;
    for (const p of g.parts) if (!p.loose && !release?.has(p) && p.weight) mass += p.weight;
    if (mass) weigh(body, mass);
  }
  // The original colliders are centred on each member. Keep their shapes and
  // densities, but let Rapier compute one centre of mass and inertia tensor.
  function frameColliders(g, body) {
    const members = new Map();
    for (const p of g.parts) {
      if (p.loose) continue;
      const original = chips.world.getRigidBody(p.handle).collider(0);
      offset.subVectors(p.rest.center, g.center);
      const shape = new R.ColliderDesc(original.shape)
        .setTranslation(offset.x, offset.y, offset.z)
        .setDensity(original.density())
        .setFriction(0.76)
        .setRestitution(0.045)
        .setCollisionGroups(0x00020003);
      if (p.apartment) {
        surface(shape, stock(p));
        shape.setMass(original.mass());
      }
      members.set(p, chips.world.createCollider(shape, body).handle);
    }
    g.members = members;
  }
  // Project the combined centre of mass of the frame and its stationary
  // contents onto the surviving feet. A load that has slid off no longer
  // supplies a counterweight. Only evaluated when a joint actually fails.
  const centroid = new T.Vector3();
  function loadMoment(g) {
    let kg = 0;
    for (const p of g.parts)
      if (!p.loose && p.weight) {
        kg += p.weight;
        centroid.addScaledVector(p.center, p.weight);
      }
    for (const child of g.children)
      if (child.handle === undefined && supported(child)) kg += loadMoment(child);
    return kg;
  }
  function balanced(g) {
    const legs = g.parts.filter((p) => p.role === 'leg' && !p.loose);
    if (legs.length < 3) return false;
    if (
      !g.parts.some((p) =>
        g.chair
          ? !p.loose && p.role === 'seat' && p.kind === 'wood'
          : p.role === 'desk' && (!p.loose || p.shards?.some((q) => !q.loose)),
      )
    )
      return false;
    if (!g.parts.some((p) => p.loose && p.role === 'leg')) return true;
    centroid.set(0, 0, 0);
    const mass = loadMoment(g);
    centroid.divideScalar(mass);
    // Test the supporting edges of the convex footprint. On an edge the
    // finite width of the soles still carries a centred, three-legged chair.
    for (let i = 0; i < legs.length; i++)
      for (let j = i + 1; j < legs.length; j++) {
        const a = legs[i].center,
          b = legs[j].center,
          dx = b.x - a.x,
          dz = b.z - a.z;
        const side = (centroid.x - a.x) * dz - (centroid.z - a.z) * dx;
        const width = Math.min(
          0.035,
          legs[i].size.x * 0.5,
          legs[i].size.z * 0.5,
          legs[j].size.x * 0.5,
          legs[j].size.z * 0.5,
        );
        if (Math.abs(side) <= width * Math.hypot(dx, dz)) continue;
        if (!legs.some(({ center: c }) => side * ((c.x - a.x) * dz - (c.z - a.z) * dx) > 0)) return false;
      }
    return true;
  }
  function balance(id) {
    const g = groups.get(id);
    if (!g.frame || g.handle !== undefined || !g.parts.some((p) => !p.loose)) return;
    if (g.parts[0].apartment && balanced(g)) return;
    drop(g, 0, 0, false);
  }
  function drop(g, x, z, tip, cascade = true) {
    stop(g);
    remember(g);
    const { size: s } = g;
    pos.copy(g.center).applyMatrix4(g.pose);
    const body = chips.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation(rot.setFromRotationMatrix(g.pose))
        .setCcdEnabled(true)
        .setLinearDamping(0.29)
        .setAngularDamping(0.59)
        .setLinvel(x, tip ? 0.06 : 0, z)
        .setAngvel({ x: z * (tip ? 2.25 : 1.4), y: g.frame ? 0 : 0.18, z: -x * (tip ? 2.25 : 1.4) }),
    );
    if (g.frame) frameColliders(g, body);
    else {
      chips.world.createCollider(
        R.ColliderDesc.cuboid(
          Math.max(0.006, s.x * 0.45),
          Math.max(0.006, s.y * 0.485),
          Math.max(0.006, s.z * 0.45),
        )
          .setDensity(tip ? 35 : 65)
          .setFriction(0.61)
          .setRestitution(0.1)
          .setCollisionGroups(0x00020003),
        body,
      );
      if (g.parts.some((p) => p.loose)) fitProxy(g, body);
      else if (g.parts[0].apartment) weighProxy(g, body);
    }
    if (g.parts[0].apartment) {
      const material = stock(base(g));
      if (!g.frame) surface(body.collider(0), material);
      const tail = base(g).motion?.tail ?? 1;
      body.setLinearDamping(material.drag / tail);
      body.setAngularDamping(material.spinDrag / tail);
    }
    for (const p of g.parts)
      if (!p.loose) {
        chips.world.getRigidBody(p.handle).setEnabled(false);
        p.free = true;
        p.moved = true;
      }
    g.handle = body.handle;
    falling.add(g);
    clinks.arm(body, g.parts.find((p) => p.kind === 'screen' && !p.loose) ?? base(g), s);
    if (tip) unseat(g, body, x, z);
    if (cascade) for (const child of g.children)
      if (child.handle === undefined && carriedLoad(child)) drop(child, x * 0.85, z * 0.85, false);
  }
  // Carry a stack by its original bearing. Once sliding starts, Rapier owns
  // the entire load, including any objects resting on a book or folded towel.
  function carry(p, pose) {
    const g = groups.get(p.id);
    if (g.handle !== undefined || !carriedLoad(g) || sliding.has(g)) return;
    remember(g);
    g.pose.copy(pose);
    apply(g);
    for (const child of g.children) carry(child.parts[0], pose);
  }
  function slip(p, velocity, spin) {
    const g = groups.get(p.id);
    if (g.handle !== undefined || !carriedLoad(g)) return;
    drop(g, velocity.x, velocity.z, false);
    const body = chips.world.getRigidBody(g.handle);
    body.setLinvel(velocity, true);
    body.setAngvel(spin, true);
    if (p.role === 'volume') body.collider(0).setFriction(0.24);
  }
  // Catch small objects on the return run of the chain. Work from the top
  // of a stack down: dropping a book first would quietly carry its load off
  // at the book's much lower speed. Never aim at a particular destination.
  const catchable = Array.from(groups.values())
    .filter((g) => {
      const p = g.parts[0];
      return (
        p.apartment &&
        g.bearing &&
        p.profile === 'prop' &&
        !p.weave &&
        !p.drape &&
        g.size.lengthSq() < 0.37 ** 2 &&
        g.box.min.y >= g.bearing.box.max.y - 0.035
      );
    })
    .sort((a, b) => b.box.min.y - a.box.min.y);
  const barriers = room.parts.filter(
    (p) => p && (p.role === 'wall' || p.role === 'door' || p.role === 'entryDoor' || p.role === 'window'),
  );
  const path = new T.Ray(),
    crossing = new T.Vector3(),
    throwVelocity = new T.Vector3(),
    tumble = new T.Vector3();
  function rake(p, hit) {
    let count = 0;
    for (const g of catchable) {
      const item = g.parts[0],
        direct = p.id === g.id;
      if (g.handle !== undefined || (direct && item.study !== 'glasses')) continue;
      pos.copy(g.center).applyMatrix4(g.pose);
      const d2 = pos.distanceToSquared(hit.point);
      if (d2 > 0.43 ** 2 || pos.y < hit.point.y - 0.19 || !carriedLoad(g)) continue;
      const distance = Math.sqrt(d2);
      let kg = 0;
      for (const q of g.parts) kg += q.weight;
      if (kg > 0.72) continue;
      path.origin.copy(hit.point);
      path.direction.subVectors(pos, hit.point).normalize();
      if (
        barriers.some(
          (q) => !q.loose && path.intersectBox(q.box, crossing) && crossing.distanceTo(hit.point) < distance,
        )
      )
        continue;
      const grip = 1 - T.MathUtils.smoothstep(distance, 0.29, 0.46);
      const speed = (grip * 8.55) / (1 + 2.1 * kg);
      // The drive sprocket is to one side of the guide. Light loads leave
      // obliquely with more lift and spin than a heavy plate or book.
      const x = hit.nx - 0.23 * hit.nz,
        z = hit.nz + 0.23 * hit.nx;
      throwVelocity.set(x, 0, z).setLength(speed);
      throwVelocity.y = speed * 0.575;
      tumble.set(z * 1.7, -0.8, -x * 0.85).multiplyScalar(speed);
      slip(item, throwVelocity, tumble);
      if (++count === 5) break;
    }
    return count;
  }
  function detach(p, release) {
    const g = groups.get(p.id);
    stop(g);
    if (!p.free) return;
    // Keep the surviving assembly in flight. Its proxy shrinks in the original
    // body frame, so no attached piece jumps or becomes fixed in mid-air.
    const body = chips.world.getRigidBody(g.handle);
    rot.setFromRotationMatrix(g.pose);
    const spin = body.angvel();
    for (const q of g.parts) {
      if (!release.has(q)) continue;
      q.free = false;
      const b = chips.world.getRigidBody(q.handle);
      b.setEnabled(true);
      b.setTranslation(q.center, true);
      b.setRotation(rot, true);
      // Capture the rigid velocity field before resizing or removing the parent.
      // Every departing part needs its own tangential velocity, not just the first.
      b.setBodyType(R.RigidBodyType.Dynamic, true);
      b.setLinvel(body.velocityAtPoint(q.center, pos), true);
      b.setAngvel(spin, true);
    }
    if (g.frame) {
      // Copy on write: undo retains the exact collider handles of the old frame.
      const members = new Map(g.members);
      for (const [part, handle] of g.members)
        if (release.has(part)) {
          chips.world.removeCollider(chips.world.getCollider(handle), true);
          members.delete(part);
        }
      g.members = members;
      if (members.size) return;
    } else if (fitProxy(g, body, release)) return;
    chips.world.removeRigidBody(body);
    falling.delete(g);
    g.handle = undefined;
  }
  function hit(p, h) {
    const g = groups.get(p.id);
    if (g.frame && g.handle !== undefined) {
      const body = chips.world.getRigidBody(g.handle);
      const mass = body.mass(),
        push = (0.23 * mass) / (1 + 0.12 * Math.sqrt(mass));
      body.applyImpulseAtPoint(step.set(-h.nx, 0, -h.nz).multiplyScalar(push), h.point, true);
      return false;
    }
    if (g.handle !== undefined || !carriedLoad(g)) return false;
    if (h.dismount) {
      // Tip towards the room, away from the nearest wall, rather than through the mounting.
      const { center: c, size: s } = g;
      const x = s.x < s.z ? Math.sign((left + right) * 0.5 - c.x) || 1 : h.nx * 0.28;
      const z = s.x < s.z ? h.nz * 0.28 : Math.sign((back + front) * 0.5 - c.z) || 1;
      drop(g, 1.53 * x, 1.53 * z, true);
      return true;
    }
    if (!g.distance) return false;
    pos.copy(g.center).applyMatrix4(g.pose).sub(h.point);
    const lever = (pos.x * h.nz - pos.z * h.nx) / Math.max(0.15, g.size.x, g.size.z);
    const side = T.MathUtils.clamp(
      lever * 1.35 + (p.keycaps ? 0.68 : 0.2) * (h.variant % 2 ? -1 : 1),
      -0.9,
      0.9,
    );
    const scale = (g.distance * Math.sqrt(p.motion?.kick ?? 1)) / Math.hypot(1, side);
    const frames = Math.round((10 + g.distance * 28) * (p.motion?.tail ?? 1));
    g.slide = {
      x: (-h.nx + h.nz * side) * scale,
      z: (-h.nz - h.nx * side) * scale,
      frames,
      left: frames,
      check: supported(g),
    };
    sliding.add(g);
    return false;
  }
  function limit(axis, amount, player, shift = 0) {
    if (!amount) return 0;
    const other = axis === 'x' ? 'z' : 'x';
    const end = amount > 0 ? 'max' : 'min',
      start = amount > 0 ? 'min' : 'max';
    const bound = axis === 'x' ? (amount > 0 ? right : left) : amount > 0 ? front : back;
    function shorten(gap) {
      return amount > 0 ? Math.max(0, Math.min(amount, gap)) : Math.min(0, Math.max(amount, gap));
    }
    amount = shorten(bound - extent[end][axis]);
    if (rear) {
      const { normalX: x, normalZ: z } = rear,
        normal = axis === 'x' ? x : z;
      if (amount * normal < 0) {
        const gap =
          (extent[x > 0 ? 'min' : 'max'].x - rear.x) * x +
          (extent[z > 0 ? 'min' : 'max'].z - rear.z) * z -
          0.02;
        amount = shorten(-(gap + shift * (axis === 'x' ? z : x)) / normal);
      }
    }
    for (const id of carried)
      for (const p of groups.get(id).parts) {
        if (p.loose) continue;
        const { min, max } = p.box,
          lo = min[other] + shift,
          hi = max[other] + shift;
        if (player && max.y >= (player.level ?? 0) + 0.14 && min.y <= player.feet.y + 0.095) {
          const { feet, radius } = player;
          const d = feet[other] - T.MathUtils.clamp(feet[other], lo, hi);
          if (Math.abs(d) < radius) {
            const gap = feet[axis] - p.box[end][axis];
            if (gap * amount > 0)
              amount = shorten(gap - Math.sign(amount) * (Math.sqrt(radius * radius - d * d) + 1e-6));
          }
        }
        for (const q of room.parts) {
          if (!amount) return 0;
          if (!q || q.drape || q.loose || q.free || carried.has(q.id) || q.id === p.parent) continue;
          const b = q.box;
          if (b.max.y <= min.y + 0.01 || b.min.y >= max.y - 0.01 || b.max[other] <= lo || b.min[other] >= hi)
            continue;
          // Oblique scans often overlap in their *empty* bounding-box corners at rest. Do not
          // eject either object from these; only block entry through a previously clear face.
          const gap = b[start][axis] - p.box[end][axis];
          if (gap * amount >= 0) amount = shorten(gap);
        }
      }
    return amount;
  }
  function advance(player) {
    let refresh = false,
      changed = false;
    for (const g of sliding) {
      if (g.slide.rail) {
        clearMount(g);
        changed = true;
        continue;
      }
      const s = g.slide,
        t = (2 * s.left - 1) / (s.frames * s.frames);
      carried.clear();
      extent.makeEmpty();
      collect(g);
      if (!carried.size) {
        stop(g);
        continue;
      }
      // The second sweep starts from the result of the first. Independent sweeps
      // against the starting box would let a diagonal step cross a corner.
      step.x = limit('x', s.x * t, player);
      step.z = limit('z', s.z * t, player, step.x);
      if (step.lengthSq() < 1e-12) {
        stop(g);
        continue;
      }
      if (s.left === s.frames && g.distance > 0.03) audio?.shuffle(base(g).kind);
      // The lamp and nested load ride on the nightstand, but the small cup
      // lags behind. Only release it when the frame actually starts moving.
      if (g.lightTable && s.left === s.frames)
        for (const child of g.children) {
          if (carried.has(child.id) && child.parts.length === 1 && child.parts[0].kind === 'ceramic') {
            drop(child, step.x * 12, step.z * 12, false);
            carried.delete(child.id);
          }
        }
      for (const id of carried) {
        const item = groups.get(id);
        if (!moved.has(item)) refresh = true;
        remember(item);
        item.pose.elements[12] += step.x;
        item.pose.elements[14] += step.z;
        apply(item);
      }
      changed = true;
      if (s.check && !supported(g)) {
        drop(g, step.x * 60, step.z * 60, false);
        refresh = true;
      } else if (!--s.left) stop(g);
    }
    if (refresh) room.refresh();
    return changed;
  }
  function sync(settle, tick) {
    let changed = false;
    for (const g of falling) {
      const body = chips.world.getRigidBody(g.handle);
      if (body.isSleeping()) continue;
      body.rotation(rot);
      offset.copy(g.center).applyQuaternion(rot);
      body.translation(pos).sub(offset);
      g.pose.makeRotationFromQuaternion(rot).setPosition(pos);
      apply(g);
      settle?.(body, g.size, tick);
      changed = true;
    }
    return changed;
  }
  function draw(shadows) {
    for (const g of falling) {
      const body = chips.world.getRigidBody(g.handle);
      body.rotation(rot);
      if (g.parts.some((p) => p.loose)) {
        for (const p of g.parts) if (!p.loose) shadows.add(p.center, rot, p.size, p.kind === 'glass');
      } else shadows.add(body.translation(pos), rot, g.size, false);
    }
  }
  function snapshot() {
    return {
      moved: Array.from(moved, (g) => [g, g.pose.clone(), g.handle, g.members]),
      slides: Array.from(sliding, (g) => [g, { ...g.slide }]),
    };
  }
  function restore(saved) {
    for (const g of moved) {
      g.pose.identity();
      g.handle = g.members = undefined;
      apply(g, true);
    }
    for (const g of sliding) g.slide = null;
    moved.clear();
    sliding.clear();
    falling.clear();
    for (const [g, pose, handle, members] of saved.moved) {
      moved.add(g);
      g.pose.copy(pose);
      g.handle = handle;
      g.members = members;
      if (handle !== undefined) falling.add(g);
      apply(g);
    }
    for (const [g, slide] of saved.slides) {
      sliding.add(g);
      g.slide = { ...slide };
    }
  }
  function metrics() {
    const shifted = [];
    for (const g of moved) {
      if (g.parts.every((p) => p.loose)) continue;
      pos.copy(g.center).applyMatrix4(g.pose).sub(g.center);
      shifted.push([g.id, pos.x, pos.y, pos.z, g.handle !== undefined]);
    }
    return shifted;
  }
  return {
    captureRoom() {
      return Array.from(moved, g => [g.id, g.pose.toArray(),
        g.handle === undefined ? null : bodyState(chips.world.getRigidBody(g.handle))]);
    },
    installRoom(records) {
      for (const [id, pose, state] of records) {
        const g = groups.get(id);
        if (!g || moved.has(g) || pose.length !== 16 || !pose.every(Number.isFinite)) throw Error('Invalid assembly');
        remember(g);
        g.pose.fromArray(pose);
        if (state && g.parts.some(p => !p.loose)) {
          drop(g, 0, 0, false, false);
          setBody(chips.world.getRigidBody(g.handle), state);
        }
        apply(g);
      }
    },
    detach,
    hit,
    loseSupport,
    balance,
    carry,
    slip,
    rake,
    advance,
    sync,
    draw,
    snapshot,
    restore,
    metrics,
    handleOf(id) {
      return groups.get(id).handle;
    },
    eachFalling(visit) {
      for (const g of falling) visit(chips.world.getRigidBody(g.handle));
    },
    kindOf(handle) {
      for (const g of falling) if (g.handle === handle) return base(g).kind;
    },
    get free() {
      return falling.size;
    },
    get awake() {
      if (sliding.size) return true;
      for (const g of falling) if (!chips.world.getRigidBody(g.handle).isSleeping()) return true;
      return false;
    },
  };
}
