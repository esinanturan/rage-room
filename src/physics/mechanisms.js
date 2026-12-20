import { Box3, Matrix4, Vector3, MathUtils, Quaternion } from 'three';
import R from '@dimforge/rapier3d-compat';
import { leaf, tiers, unsupported } from './hardware.js';

const precise = (hit) => hit.tool === 'saw' || hit.tool === 'drill' || hit.tool === 'pry';
const attached = (p) => !p.loose && !p.free;
const copyState = (s) => ({ ...s, wear: s.wear && new Map(s.wear) });

// The fixed-step solver owns the hinges and runners. Moving rigid parts are
// velocity-driven through both Rapier substeps. Loads belong to mobility:
// never register a second motor for a child or a second body for a stack.
export function createMechanisms(room, chips, motion, audio) {
  const drivers = new Map(),
    bearings = new Map(),
    states = new Map(),
    moving = new Set();
  const supports = room.parts.filter(
    (p) =>
      p?.apartment &&
      (p.role === 'seat' ||
        p.role === 'desk' ||
        p.role === 'worktop' ||
        p.role === 'tankLid' ||
        p.role === 'toiletLid' ||
        p.role === 'base' ||
        (p.role === 'board' && (p.profile === 'shelf' || p.profile === 'cabinet'))),
  );
  const pose = new Matrix4(),
    offset = new Vector3(),
    angular = new Vector3(),
    velocity = new Vector3();
  const identity = new Matrix4(),
    zero = new Vector3(),
    inverse = new Matrix4(),
    bent = new Matrix4();
  const rotation = new Quaternion(),
    previous = new Quaternion(),
    bounds = new Box3(),
    test = new Vector3();
  function register(m) {
    if (!m) return;
    for (const { p } of m.members) drivers.set(p, m);
    if (m.brackets) for (const side of m.brackets) for (const p of side) drivers.set(p, m);
    const bearing = m.stile || m.runner;
    if (bearing) {
      if (!bearings.has(bearing)) bearings.set(bearing, []);
      bearings.get(bearing).push(m.driver);
    }
  }
  for (const batch of room.byId.values()) {
    const first = batch[0];
    if (!first.apartment) continue;
    if (first.profile === 'shelf' || first.study === 'vanity' || first.study === 'console')
      for (const m of tiers(batch)) register(m);
    if (first.profile === 'cabinet')
      for (const p of batch) if (p.study || p.role === 'drawer') register(leaf(batch, p));
  }
  function wake(m, s) {
    states.set(m, s);
    if (moving.has(m)) return;
    for (const { p } of m.members)
      if (attached(p)) {
        p.moved = true;
        chips.world.getRigidBody(p.handle).setBodyType(R.RigidBodyType.KinematicVelocityBased, true);
      }
    moving.add(m);
  }
  function releaseMembers(m, out) {
    for (const { p } of m.members) if (attached(p)) out.add(p);
    for (const p of m.pins ?? []) if (attached(p)) out.add(p);
    return out;
  }
  function slip(load, v, w) {
    if (attached(load)) motion.slip(load, v, w);
  }
  function tip(m, right, out) {
    const state = { value: 0, speed: 0, side: right ? 1 : -1 };
    for (const p of m.brackets[Number(right)])
      if (attached(p) && (!p.study || p.role !== 'flange')) out.add(p);
    if (m.driver.study) for (const load of m.loads) if (load.role !== 'volume') slip(load, zero, zero);
    wake(m, state);
    audio?.shuffle?.('wood');
  }
  function legacy(m, p, hit) {
    const cutting = hit.tool === 'saw' || hit.tool === 'drill';
    if (!m.brackets && p !== m.driver && p.role !== 'drawerBox' && precise(hit)) return;
    const out = new Set();
    if (states.has(m) || (cutting && (!m.brackets || p === m.driver))) {
      hit.effect = m.brackets ? 'Shelf torn free' : 'Drawer pulled free';
      if (m.brackets && p !== m.driver)
        for (const side of m.brackets) for (const q of side) if (attached(q)) out.add(q);
      return releaseMembers(m, out);
    }
    if (m.brackets) {
      tip(m, p === m.driver ? hit.point[m.axis] > m.driver.center[m.axis] : m.brackets[1].includes(p), out);
      hit.effect = 'Shelf bracket gave way';
    } else {
      hit.effect = 'Drawer slid open';
      velocity.set(0, 0, 0);
      velocity[m.axis] = m.sign * 0.55;
      for (const load of m.loads) slip(load, velocity, zero);
      wake(m, { value: 0, speed: 0 });
      audio?.shuffle?.('wood');
    }
    return out;
  }
  function hinge(matrix, axis, pivot, value) {
    matrix.makeRotationAxis(axis, value);
    return matrix.setPosition(offset.copy(pivot).applyMatrix4(matrix).negate().add(pivot));
  }
  function turn(m, s, value) {
    if (m.rail) return pose.makeTranslation(offset.copy(m.face).multiplyScalar(value));
    if (m.brackets)
      return hinge(
        pose,
        angular.set(m.axis === 'z' ? s.side : 0, 0, m.axis === 'x' ? -s.side : 0),
        m.pivots[Number(s.side < 0)],
        value,
      );
    return hinge(pose, m.spin, m.pivot, value);
  }
  function gripPose(s) {
    return hinge(bent, s.socket.bendAxis, s.socket.pivot, s.bend).premultiply(pose);
  }
  function state(m) {
    return (
      states.get(m) ?? {
        value: 0,
        speed: 0,
        rest: 0,
        damage: 0,
        delay: 0,
        bend: 0,
        bendSpeed: 0,
        wear: m.cold ? new Map() : null,
      }
    );
  }
  function coldStrike(m, s, p, hit, power, lever, out) {
    const torque = power * MathUtils.clamp(lever, 0, 1);
    if (p !== m.driver) {
      if (p === m.grip) {
        let best = Infinity;
        for (const socket of m.sockets)
          if (attached(socket.p)) {
            const d = socket.p.center.distanceToSquared(hit.point);
            if (d < best) {
              best = d;
              p = socket.p;
            }
          }
      }
      const wear = (s.wear.get(p) ?? 0) + power;
      s.wear.set(p, wear);
      if (wear >= 3) {
        out.add(p);
        if (p.role === 'pullSocket') {
          const other = m.sockets.find((socket) => socket.p !== p && attached(socket.p));
          if (other) s.bendSpeed = 1.5 + 0.64 * power;
          else if (attached(m.grip)) out.add(m.grip);
        }
        hit.effect =
          p.role === 'seal'
            ? 'Seal peeled away'
            : p.role === 'pullSocket'
              ? 'Handle screw torn out'
              : 'Rack dislodged';
      } else hit.effect = p.role === 'seal' ? 'Seal compressed' : 'Mount loosened';
      // Load the surviving pin, not the door latch.
      s.speed += torque * 0.28;
      return;
    }
    s.damage += power;
    if (s.damage >= 5) {
      hit.effect = 'Door torn off';
      return releaseMembers(m, out);
    }
    if (!s.rest) {
      let holding = 0;
      for (const { p, load } of m.seals)
        if (attached(p)) holding += load * (1 - (0.65 * (s.wear.get(p) ?? 0)) / 3);
      const peel = m.fullSeal ? (0.87 * holding) / m.fullSeal : 0;
      if (torque <= peel) {
        s.speed += torque * 0.84;
        hit.effect = 'Seal flexed';
        return;
      }
      s.delay = (0.22 * (m.driver.motion?.peak ?? 0.42) * peel) / torque;
      s.speed = 0;
    }
    s.rest = Math.min(1.26, s.rest + 0.18 + 0.57 * torque);
    if (s.value > 0) s.speed += torque * (m.driver.motion?.kick ?? 1);
    if (s.socket) s.bendSpeed += torque * 0.76;
    hit.effect = 'Magnetic seal opened';
  }
  function strike(p, hit) {
    if (p.free || p.loose) return;
    if (p.study === 'hob' || p.study === 'extractor') hit.hardwareLaunch = launch;
    if (p.study === 'kitchen-drawer' && p.role === 'utensil' && !precise(hit)) {
      hit.effect = 'Utensil knocked loose';
      return new Set([p]);
    }
    const m = drivers.get(p);
    if (!m || !attached(m.driver)) return;
    if (!m.driver.study) return legacy(m, p, hit);
    if (m.brackets || precise(hit)) return;
    if (m.cold && p !== m.driver && p !== m.grip && !['pullSocket', 'seal', 'doorRack'].includes(p.role))
      return;
    const power = hit.power ?? (hit.tool === 'mallet' ? 4 : hit.tool === 'axe' ? 2 : 1);
    const s = state(m),
      out = new Set(),
      pane = p.role === 'ovenPane';
    const point = test.copy(hit.point).applyMatrix4(inverse.copy(turn(m, s, s.value)).invert());
    const lever = m.rail ? 1 : point.sub(m.pivot).dot(m.radial) / m.width;
    hit.hardwareLaunch = launch;
    if (m.cold) coldStrike(m, s, p, hit, power, lever, out);
    else {
      const strength = m.driver.role === 'door' || m.driver.kind !== 'wood' ? 3 : 4;
      const load = pane ? 1 : power;
      if (!pane && s.damage && s.damage + load > strength) {
        hit.effect = m.rail ? 'Drawer pulled free' : 'Door torn off';
        return releaseMembers(m, out);
      }
      if (!s.damage) s.delay = 0.18 * (m.driver.motion?.peak ?? 0.33);
      s.damage = Math.min(strength, s.damage + load);
      const arm = MathUtils.clamp(lever, 0.12, 1),
        kick = m.driver.motion?.kick ?? 1;
      const limit = m.rail ? 0.97 * m.travel : pane ? 0.32 : m.hatch ? 1.43 : 1.58;
      s.rest = Math.max(
        s.rest,
        Math.min(limit, s.rest + limit * (0.28 + 0.21 * power) * (0.56 + 0.71 * arm) * kick),
      );
      s.speed += limit * (1.25 + power * 0.74) * arm * kick;
      // The pane owner controls fracture and delayed shedding. Only load
      // the hatch here; even a second pane contact cannot tear it off.
      if (!pane)
        hit.effect = m.rail ? 'Drawer slid open' : m.hatch ? 'Oven door swung down' : 'Door swung open';
    }
    if (!out.has(m.driver)) {
      if (!m.cold || p === m.driver) s.blocked = false;
      s.stopped = false;
      wake(m, s);
      audio?.shuffle?.(m.driver.kind);
    }
    if (!pane) return out;
  }
  function detach(out) {
    for (const p of out) {
      const m = drivers.get(p);
      if (
        p.study &&
        (p.profile === 'cabinet' ||
          p.profile === 'shelf' ||
          p.study === 'magnet' ||
          p.study === 'shower-rail' ||
          p.study === 'towel-rail')
      ) {
        unsupported(room.byId.get(p.id), p, out);
        const carried = bearings.get(p);
        if (carried) for (const q of carried) if (attached(q)) out.add(q);
        // The device controller owns the PCB stack. Expand only mechanical
        // supports here, including indirect releases that bypassed joints.
        if (p.study !== 'fridge' || m || p.role === 'compressor')
          for (const q of p.contents) if (q.id === p.id && attached(q) && !q.drape) out.add(q);
        if (
          m?.cold &&
          p.role === 'pullSocket' &&
          !out.has(m.driver) &&
          !out.has(m.grip) &&
          attached(m.grip)
        ) {
          const socket = m.sockets.find((q) => attached(q.p) && !out.has(q.p));
          if (socket) {
            const s = state(m);
            s.socket = socket;
            s.bendSpeed ||= 2.4;
            wake(m, s);
          }
        }
      }
      if (!m) continue;
      if (m.brackets) {
        if (m.brackets[0].includes(p) || m.brackets[1].includes(p)) {
          if (!m.boards.some((q) => attached(q) && !out.has(q))) continue;
          const right = m.brackets[1].includes(p),
            s = states.get(m);
          if (!s) tip(m, right, out);
          else if (s.side > 0 !== right) releaseMembers(m, out);
        }
        if (!m.boards.some((q) => attached(q) && !out.has(q))) moving.delete(m);
        continue;
      }
      if (p !== m.driver) {
        // Both are often already in the same release set. Only the front
        // hands the load off to mobility, even when the tray failed first.
        if (p.role === 'drawerBox' && attached(m.driver)) out.add(m.driver);
        continue;
      }
      moving.delete(m);
      releaseMembers(m, out);
      const s = states.get(m);
      if (m.rail) {
        angular.copy(zero);
        velocity.copy(m.face).multiplyScalar((s?.speed ?? 0) + 0.82 * (m.driver.motion?.kick ?? 1));
      } else angular.copy(m.spin).multiplyScalar(s?.speed ?? 0);
      for (const load of m.loads) {
        if (out.has(load)) continue;
        if (!m.rail) velocity.crossVectors(angular, offset.subVectors(load.center, m.pivot));
        slip(load, velocity, angular);
      }
    }
  }
  // These parts leave the contact with a known velocity field. Do not also
  // give them the generic fracture impulse (especially into the cupboard).
  function launch(p, body) {
    const source = room.parts[p.index] ?? p,
      role = source.role;
    const filter = role === 'filter';
    if (filter || role === 'hotplate' || role === 'hobRing') {
      velocity.set(0, (filter ? -0.44 : 1.32) * (source.motion?.lift ?? 1), 0);
      angular.set(1, 0, 0).multiplyScalar((filter ? 4.1 : 8.7) * (source.motion?.kick ?? 1));
    } else {
      const m = drivers.get(source),
        s = states.get(m);
      if (!s || m.brackets) return false;
      const kick = m.driver.motion?.kick ?? 1;
      if (m.rail) {
        velocity.copy(m.face).multiplyScalar(s.speed + 0.74 * kick);
        angular.set(0, 1, 0).cross(m.face).multiplyScalar(3.8);
      } else {
        const glass = role === 'ovenPane',
          collar = role === 'pullSocket',
          seal = role === 'seal';
        const face = test.copy(m.face).applyAxisAngle(m.spin, s.value);
        const speed = seal
          ? -0.14
          : collar
            ? 0.12
            : role === 'doorRack'
              ? -0.43
              : source === m.grip && m.cold
                ? 0.72
                : (glass ? 0.82 : 0.46) * kick;
        angular.copy(m.spin).multiplyScalar(s.speed);
        velocity
          .crossVectors(angular, offset.copy(body.translation()).sub(m.pivot))
          .addScaledVector(face, speed);
        velocity.y -= collar ? 0.36 : glass ? 0.26 : seal ? 0.23 : 0.09;
        if (collar) velocity.addScaledVector(offset.crossVectors(m.spin, face), -0.84);
        if (source === m.grip && s.socket) {
          const pivot = offset.copy(s.socket.pivot).sub(m.pivot).applyAxisAngle(m.spin, s.value).add(m.pivot);
          const twist = test
            .copy(s.socket.bendAxis)
            .applyAxisAngle(m.spin, s.value)
            .multiplyScalar(s.bendSpeed);
          angular.add(twist);
          velocity.add(twist.cross(pivot.sub(body.translation()).negate()));
        }
        angular.addScaledVector(m.spin, seal ? 0.58 : 1.5);
      }
    }
    body.setLinvel(velocity, true);
    body.setAngvel(angular, true);
    return true;
  }
  function place(m, s, drive) {
    const transform = s ? turn(m, s, s.value) : identity;
    if (s?.socket) gripPose(s);
    for (const { p, box, center, fit, toRoom } of m.members) {
      if (!attached(p)) continue;
      const matrix = s?.socket && p === m.grip ? bent : transform;
      p.moved = !!s;
      p.center.copy(center).applyMatrix4(matrix);
      p.box.copy(box).applyMatrix4(matrix);
      p.fit.multiplyMatrices(matrix, fit);
      if (toRoom) p.toRoom.multiplyMatrices(matrix, toRoom);
      p.mesh.matrix.copy(p.fit);
      p.mesh.matrixWorldNeedsUpdate = true;
      if (!drive) continue;
      const b = chips.world.getRigidBody(p.handle);
      velocity.subVectors(p.center, b.translation(offset)).multiplyScalar(60);
      // Use the relative pose, including a second rotation at the surviving
      // pull socket, not the scalar speed after damping or stop rebound.
      rotation.setFromRotationMatrix(matrix).multiply(previous.copy(b.rotation()).invert());
      angular.set(rotation.x, rotation.y, rotation.z).multiplyScalar(rotation.w < 0 ? -120 : 120);
      b.setLinvel(velocity, true);
      b.setAngvel(angular, true);
    }
  }
  function ride(m, s) {
    const pivot = m.pivots[Number(s.side < 0)],
      width = m.surface.max[m.axis] - m.surface.min[m.axis];
    angular.set(m.axis === 'z' ? s.side : 0, 0, m.axis === 'x' ? -s.side : 0).multiplyScalar(s.speed);
    for (const p of m.loads) {
      if (!attached(p)) continue;
      motion.carry(p, pose);
      const fromEdge = 0.5 - ((p.center[m.axis] - m.driver.center[m.axis]) * s.side) / width;
      const threshold = 0.1 + 0.44 * fromEdge;
      if (s.value < threshold && s.value < m.limit && !(s.blocked && s.value > 0.35)) continue;
      velocity.crossVectors(angular, offset.subVectors(p.center, pivot));
      velocity[m.axis] += s.side * 0.27;
      motion.slip(p, velocity, angular);
    }
  }
  // Sweep the underside down to the first corner of a seat, another tier,
  // the console base or the floor. A broken support can resume a stopped tip.
  function tiltLimit(m, s) {
    const pivot = m.pivots[Number(s.side < 0)],
      { axis } = m,
      across = axis === 'x' ? 'z' : 'x';
    const { min, max } = m.surface;
    const reach = Math.abs((s.side > 0 ? max : min)[axis] - pivot[axis]);
    let limit = Math.min(m.limit, Math.asin(MathUtils.clamp(pivot.y / reach, 0, 1)));
    for (const p of supports) {
      if (!attached(p) || m.boards.includes(p)) continue;
      const box = p.box,
        drop = pivot.y - box.max.y;
      if (
        drop <= 0 ||
        drop >= reach * Math.sin(limit) ||
        box.max[across] <= min[across] ||
        box.min[across] >= max[across]
      )
        continue;
      const far = s.side * ((s.side > 0 ? box.max : box.min)[axis] - pivot[axis]);
      const near = s.side * ((s.side > 0 ? box.min : box.max)[axis] - pivot[axis]);
      if (far <= 0 || (near * near >= reach * reach - drop * drop && near > 0)) continue;
      limit = Math.min(limit, Math.max(Math.atan2(drop, far), Math.asin(drop / reach)));
    }
    return limit;
  }
  function clearance(m, player) {
    if (!player) return m.limit;
    const { feet, radius } = player,
      { min, max } = m.bounds,
      other = m.axis === 'x' ? 'z' : 'x';
    const d = feet[other] - MathUtils.clamp(feet[other], min[other], max[other]);
    if (Math.abs(d) >= radius) return m.limit;
    const gap = (feet[m.axis] - (m.sign > 0 ? max : min)[m.axis]) * m.sign;
    if (gap < 0) return m.limit;
    return MathUtils.clamp(gap - Math.sqrt(radius * radius - d * d) - 0.001, 0, m.limit);
  }
  function blocked(m, s, next, { feet, radius }) {
    turn(m, s, next);
    if (s.socket) gripPose(s);
    for (const { p, box } of m.members) {
      if (!attached(p)) continue;
      const matrix = p === m.grip && s.socket ? bent : pose;
      const projected = m.hatch || matrix === bent;
      const { min, max } = projected ? bounds.copy(box).applyMatrix4(matrix) : box;
      if (max.y < 0.1 || min.y > feet.y + 0.11) continue;
      test.copy(feet);
      if (!projected) test.applyMatrix4(inverse.copy(matrix).invert());
      const x = test.x - MathUtils.clamp(test.x, min.x, max.x),
        z = test.z - MathUtils.clamp(test.z, min.z, max.z);
      if (x * x + z * z < radius * radius) return true;
    }
    return false;
  }
  function spring(m, s, player) {
    const seated = m.cold && !s.rest;
    const rate = seated ? 38 : (m.rail ? 12 : m.cold ? 9.5 : 10) / (m.driver.motion?.tail ?? 1);
    const damping = m.rail ? 0.57 : seated ? 0.73 : m.cold ? 0.61 : 0.52;
    const limit = m.rail ? m.travel : m.hatch ? Math.PI / 2 : seated ? 0.014 : m.cold ? 1.3 : 1.68;
    for (let i = 0; i < 3; i++) {
      if (s.socket && attached(m.grip)) {
        s.bendSpeed += (158 * (s.socket.rest - s.bend) - 7.2 * s.bendSpeed) / 180;
        s.bend += s.bendSpeed / 180;
        if (Math.abs(s.bend - s.socket.rest) < 0.001 && Math.abs(s.bendSpeed) < 0.012) {
          s.bend = s.socket.rest;
          s.bendSpeed = 0;
        }
      }
      if (s.blocked || s.stopped) continue;
      const delay = Math.min(s.delay, 1 / 180);
      s.delay -= delay;
      const dt = 1 / 180 - delay;
      if (!dt) continue;
      s.speed += dt * (rate * rate * (s.rest - s.value) - 2 * rate * damping * s.speed);
      const next = MathUtils.clamp(s.value + dt * s.speed, 0, limit);
      if (player && blocked(m, s, next, player)) {
        s.speed = 0;
        s.blocked = true;
        continue;
      }
      if (next === limit && s.speed > 0) {
        if (!seated && s.speed > 0.7) audio?.land?.(m.rail ? 'wood' : 'metal', 0.57, 0, false, 0.33);
        s.speed *= -0.24;
      }
      s.value = next;
      if (Math.abs(next - s.rest) < 0.001 && Math.abs(s.speed) < 0.012) {
        s.value = s.rest;
        s.speed = 0;
        s.stopped = true;
      }
    }
  }
  function step(player) {
    for (const [m, s] of states)
      if (m.brackets && s.blocked && m.boards.some(attached) && tiltLimit(m, s) > s.value + 0.001) {
        s.blocked = false;
        s.speed = 0;
        wake(m, s);
      }
    if (!moving.size) return false;
    for (const m of moving) {
      const s = states.get(m),
        native = !m.brackets && m.driver.study;
      const done = native
        ? (s.stopped || s.blocked) && (!s.socket || !attached(m.grip) || !s.bendSpeed)
        : s.value === m.limit || s.blocked;
      if (done) {
        for (const { p } of m.members) {
          if (!attached(p)) continue;
          const b = chips.world.getRigidBody(p.handle);
          b.setLinvel(zero, false);
          b.setAngvel(zero, false);
          b.setBodyType(R.RigidBodyType.Fixed, true);
        }
        moving.delete(m);
        continue;
      }
      if (native) spring(m, s, player);
      else {
        const limit = Math.max(s.value, m.brackets ? tiltLimit(m, s) : clearance(m, player));
        const acceleration = m.brackets ? 7.8 * Math.cos(s.value) - 2.2 * s.speed : 13 - 8 * s.speed;
        const next = Math.min(limit, s.value + (s.speed + acceleration / 60) / 60);
        s.speed = (next - s.value) * 60;
        s.value = next;
        s.blocked = next === limit && limit < m.limit;
        if (next === limit) audio?.land?.('wood', 0.57, 0, false, 0.33);
      }
      place(m, s, true);
      if (m.brackets) ride(m, s);
      else if (native) for (const load of m.loads) if (attached(load)) motion.carry(load, pose);
    }
    return true;
  }
  function snapshot() {
    return Array.from(states, ([m, s]) => [m, copyState(s), moving.has(m)]);
  }
  function restore(saved) {
    for (const m of states.keys()) place(m, null, false);
    states.clear();
    moving.clear();
    for (const [m, s, active] of saved) {
      states.set(m, copyState(s));
      if (active) moving.add(m);
      place(m, s, false);
    }
  }
  function metrics() {
    return Array.from(states, ([m, s]) => [
      m.driver.index,
      m.driver.role,
      s.value,
      moving.has(m),
      m.driver.loose,
    ]);
  }
  return {
    strike,
    detach,
    step,
    captureRoom() {
      return snapshot().map(([m, s, active]) => [m.driver.index, { ...s,
        socket: s.socket?.p.index, wear: s.wear && Array.from(s.wear, ([p, w]) => [p.index, w]) }, active]);
    },
    installRoom(rows) {
      restore(rows.map(([index, s, active]) => {
        const m = drivers.get(room.parts[index]);
        if (!m) throw Error('Unknown mechanism');
        s.socket = m.sockets?.find(socket => socket.p.index === s.socket);
        if (s.wear) s.wear = new Map(s.wear.map(([i, w]) => [room.parts[i], w]));
        return [m, s, active];
      }));
      for (const m of states.keys()) for (const { p } of m.members) if (attached(p)) {
        const b = chips.world.getRigidBody(p.handle);
        b.setBodyType(R.RigidBodyType.KinematicVelocityBased, false);
        b.setTranslation(p.center, false);
        b.setRotation(rotation.setFromRotationMatrix(p.fit), false);
      }
    },
    snapshot,
    restore,
    metrics,
    get awake() {
      return moving.size > 0;
    },
  };
}
