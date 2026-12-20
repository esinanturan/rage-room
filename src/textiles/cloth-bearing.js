import * as T from 'three';

const up = new T.Vector3(0, 1, 0),
  identity = new T.Matrix4();
const skinOf = (p) => p.mesh?.geometry.attributes.fibreRest ?? p.mesh?.geometry.attributes.position;
const center = (p) => p.rest?.center ?? p.center ?? p.box.getCenter(new T.Vector3());

// Recover the baked rake and azimuth from the two uprights. The ordinary
// frame AABB spans empty space between the seat and the garment's far drop.
function bases(parts) {
  const posts = parts.filter((p) => p.role === 'back' && p.kind === 'metal');
  if (posts.length < 2) return { seat: identity, back: identity };
  const across = new T.Vector3().subVectors(center(posts[1]), center(posts[0]));
  across.y = 0;
  across.normalize();
  const front = new T.Vector3().crossVectors(across, up),
    seat = new T.Matrix4().makeBasis(across, up, front);
  const p = posts[0],
    v = skinOf(p);
  if (!v) return { seat, back: seat };
  const high = new T.Box3(),
    low = new T.Box3(),
    point = new T.Vector3(),
    y = center(p).y;
  for (let i = 0; i < v.count; i++) {
    point.fromBufferAttribute(v, i);
    (point.y > y ? high : low).expandByPoint(point);
  }
  const axis = high.getCenter(point).sub(low.getCenter(new T.Vector3())).projectOnPlane(across).normalize();
  return { seat, back: new T.Matrix4().makeBasis(across, axis, front.crossVectors(across, axis)) };
}

// Sweep a material point from its previous position to the entry plane, not
// to the closest plane at the end. Both ends can be outside a thin board.
export function block(p, was, { min, max }, r, trim = false) {
  // Most of a sheet is above its support. Reject whole swept intervals
  // before solving for the entry face, including at thin vertical rails.
  if (
    (p.y >= max.y + r && was.y >= max.y + r) ||
    (p.y <= min.y - r && was.y <= min.y - r) ||
    (p.x >= max.x + r && was.x >= max.x + r) ||
    (p.x <= min.x - r && was.x <= min.x - r) ||
    (p.z >= max.z + r && was.z >= max.z + r) ||
    (p.z <= min.z - r && was.z <= min.z - r)
  )
    return false;
  let enter = -1,
    leave = 1,
    axis,
    plane,
    nearest = Infinity;
  for (let i = 0; i < 3; i++) {
    const a = was.getComponent(i),
      b = p.getComponent(i),
      lo = min.getComponent(i) - r,
      hi = max.getComponent(i) + r;
    const face = a - lo < hi - a ? lo : hi;
    if (a <= lo || a >= hi) {
      const t = (face - a) / (b - a);
      if (t > enter) {
        enter = t;
        axis = i;
        plane = face;
      }
    } else if (enter < 0 && Math.abs(a - face) < nearest) {
      nearest = Math.abs(a - face);
      axis = i;
      plane = face;
    }
    if (b < lo || b > hi) leave = Math.min(leave, ((b < lo ? lo : hi) - a) / (b - a));
    if (leave <= enter) return false;
  }
  // A pleat initially inside the margin can still escape it freely.
  if (enter < 0 && leave < 1) return false;
  // Knots slide along the plane; a decorative offset ends at the first
  // contact, otherwise a collar can stretch across the top of the board.
  if (trim && enter >= 0) p.lerp(was, 1 - enter);
  p.setComponent(axis, plane);
  return true;
}

function bearing(q, basis, base) {
  const box = new T.Box3(),
    inverse = basis.clone().invert(),
    to = new T.Matrix4(),
    last = new T.Matrix4();
  const reach = new T.Box3(),
    pose = new T.Matrix4(),
    before = new T.Matrix4(),
    middle = new T.Matrix4();
  const rotation = new T.Quaternion(),
    turn = new T.Quaternion(),
    normal = new T.Matrix3();
  const local = new T.Vector3(),
    prior = new T.Vector3(),
    carry = new T.Vector3(),
    delta = new T.Vector3();
  const a = new T.Vector3(),
    b = new T.Vector3(),
    fix = new T.Vector3();
  const v = skinOf(q);
  if (v) {
    for (let i = 0; i < v.count; i++)
      box.expandByPoint(local.fromBufferAttribute(v, i).applyMatrix4(inverse));
  } else box.copy(q.rest?.box ?? q.box).applyMatrix4(inverse);
  const { min, max } = box,
    own = base && box.clone();
  // The cushion and plywood touch. A cuff wrapping their edge should not
  // be pushed into the seam by two contradictory internal faces.
  let joined = false,
    moved = false;
  function place(matrix) {
    to.multiplyMatrices(matrix, basis);
    normal.setFromMatrix4(to);
    reach.copy(box).applyMatrix4(to).expandByScalar(0.065);
    inverse.copy(to).invert();
  }
  function update(reset, previous) {
    const now = q.fit ?? q.mesh?.matrix ?? identity;
    const join =
      !!base &&
      !base.part.loose &&
      !base.part.shards &&
      now.equals(base.part.fit ?? base.part.mesh?.matrix ?? identity);
    if (!reset && !previous && joined === join && pose.equals(now)) {
      moved = false;
      return false;
    }
    if (join !== joined) {
      joined = join;
      box.copy(own);
      if (joined) box.union(base.box);
    }
    before.copy(previous ?? pose);
    pose.copy(now);
    moved = !reset && !before.equals(pose);
    if (moved) last.multiplyMatrices(before, basis).invert();
    place(pose);
    return true;
  }
  // The chair advances once per fixed tick, the cloth twice. Interpolate
  // rigid poses, including the first tick of a surviving piece of the back.
  function advance(first) {
    if (!moved) return;
    if (first) {
      rotation.setFromRotationMatrix(before).slerp(turn.setFromRotationMatrix(pose), 0.5);
      local.setFromMatrixPosition(before).lerp(prior.setFromMatrixPosition(pose), 0.5);
      place(middle.makeRotationFromQuaternion(rotation).setPosition(local));
    } else {
      last.copy(inverse);
      place(pose);
    }
  }
  function fit(p, anchor) {
    if (!reach.containsPoint(p) && !reach.containsPoint(anchor)) return;
    local.copy(p).applyMatrix4(inverse);
    prior.copy(anchor).applyMatrix4(inverse);
    const touched = block(local, prior, box, 0.0012, true);
    // Triangles adjoining a sharp corner cut the chord between two
    // different faces. Round the return over roughly one stitch, leaving
    // the broad contact patch (and the opening under a loose cuff) alone.
    const x = Math.min(local.x - min.x, max.x - local.x),
      y = Math.min(local.y - min.y, max.y - local.y);
    const z = Math.min(local.z - min.z, max.z - local.z);
    const edge = Math.max(Math.min(x, y), Math.min(Math.max(x, y), z));
    if (edge < 0.045 && Math.min(x, y, z) > -0.008) {
      const radius = 0.008 - 0.0068 * T.MathUtils.smoothstep(edge, 0.011, 0.045);
      fix.copy(local).clamp(min, max);
      delta.subVectors(local, fix);
      if (delta.lengthSq() < radius * radius) {
        p.copy(fix).add(delta.setLength(radius)).applyMatrix4(to);
        return;
      }
    }
    if (touched) p.copy(local).applyMatrix4(to);
  }
  function collide(n, sweep, final) {
    const { p, old, radius } = n;
    if (!(moved && sweep) && !reach.containsPoint(p) && !reach.containsPoint(old)) return;
    local.copy(p).applyMatrix4(inverse);
    prior.copy(old).applyMatrix4(moved && sweep ? last : inverse);
    fix.copy(local);
    if (!block(local, prior, box, radius)) return;
    if (final) {
      // Resolve normal velocity in the moving support frame. Grip is
      // proportional to load; a hand can always pull the cloth free.
      fix.subVectors(local, fix);
      const depth = fix.length(),
        seat = q.role === 'seat' && fix.y > 0;
      if (depth > 0) {
        fix.divideScalar(depth);
        delta.subVectors(local, prior);
        delta.addScaledVector(fix, -delta.dot(fix)).clampLength(0, depth * (seat ? 0.94 : 0.18));
        local.sub(delta);
        carry.subVectors(local, prior);
        delta.copy(fix).multiplyScalar(carry.dot(fix));
        carry.sub(delta);
        old.add(delta.addScaledVector(carry, seat ? 0.37 : 0.04).applyMatrix3(normal));
      }
    }
    p.copy(local).applyMatrix4(to);
  }
  // The warp can cut through a corner even with both knots clear. Find
  // the part of each short interval inside, and sweep that material point
  // from the same fraction of last tick's interval, not from a fixed side.
  function fold(n, m) {
    if (!reach.containsPoint(n.p) && !reach.containsPoint(m.p)) return;
    a.copy(n.p).applyMatrix4(inverse);
    b.copy(m.p).applyMatrix4(inverse);
    let start = 0,
      end = 1;
    const r = 0.0048;
    for (let i = 0; i < 3; i++) {
      const x = a.getComponent(i),
        y = b.getComponent(i),
        lo = min.getComponent(i) - r,
        hi = max.getComponent(i) + r;
      if ((x <= lo && y <= lo) || (x >= hi && y >= hi)) return;
      if (x < lo || x > hi) start = Math.max(start, ((x < lo ? lo : hi) - x) / (y - x));
      if (y < lo || y > hi) end = Math.min(end, ((y < lo ? lo : hi) - x) / (y - x));
      if (start >= end) return;
    }
    const t = 0.5 * (start + end),
      s = 1 - t;
    prior.lerpVectors(n.old, m.old, t).applyMatrix4(moved ? last : inverse);
    local.lerpVectors(a, b, t);
    fix.copy(local);
    if (!block(local, prior, box, r)) return;
    fix
      .subVectors(local, fix)
      .applyMatrix3(normal)
      .divideScalar(s * s + t * t);
    n.p.addScaledVector(fix, s);
    m.p.addScaledVector(fix, t);
  }
  update(true);
  return {
    part: q,
    box,
    reach,
    inverse,
    to,
    get previousInverse() {
      return moved ? last : inverse;
    },
    pose,
    update,
    advance,
    fit,
    collide,
    fold,
    get joined() {
      return joined;
    },
  };
}

export function chairBearing(parts) {
  const frames = bases(parts),
    cache = new WeakMap(),
    rails = [];
  const wood = parts.find((p) => p.role === 'seat' && p.kind === 'wood');
  const pad = parts.find((p) => p.role === 'seat' && p.kind === 'fabric');
  const base = wood && bearing(wood, frames.seat);
  if (wood) cache.set(wood, base);
  if (pad) cache.set(pad, bearing(pad, frames.seat, base));
  function update(reset = false) {
    let changed = false,
      count = 0;
    function add(q, p) {
      if (q.loose) return;
      let b = cache.get(q);
      if (!b) {
        b = bearing(q, frames[p.role]);
        cache.set(q, b);
        if (q !== p) b.update(reset, cache.get(p)?.pose);
      } else if (b.update(reset)) changed = true;
      if (b !== rails[count]) changed = true;
      rails[count++] = b;
    }
    if (pad && !pad.shards) add(pad, pad);
    const joined = pad && !pad.loose && !pad.shards && cache.get(pad).joined;
    if (joined) base.update(reset); // retain the true prior pose if the pad detaches next tick
    for (const p of parts) {
      if (p.shards) {
        for (const q of p.shards) add(q, p);
      } else if (p !== pad && !(p === wood && joined)) add(p, p);
    }
    if (count !== rails.length) changed = true;
    rails.length = count;
    return changed;
  }
  function advance(first) {
    for (const b of rails) b.advance(first);
  }
  function fit(point, anchor) {
    for (const b of rails) b.fit(point, anchor);
  }
  function collide(n, sweep, final = true) {
    for (const b of rails) b.collide(n, sweep, final);
  }
  function fold(nodes) {
    for (const b of rails)
      for (const n of nodes) {
        if (n.weft) b.fold(n, n.weft);
        if (n.warp) b.fold(n, n.warp);
      }
  }
  update(true);
  return { update, advance, fit, collide, fold, rails };
}

// Project the entire yarn segment in the plane normal to the towel bar.
// Resolving its end points alone lets the crown slip straight through a
// 22 mm bar between two 33 mm intervals.
export function towelWrap(sheet, rail) {
  const { min, max } = rail.box,
    axis = rail.size.x > rail.size.z ? 'x' : 'z',
    across = axis === 'x' ? 'z' : 'x';
  const radius = 0.005 + 0.5 * rail.size[across],
    pairs = [],
    byColumn = new Map();
  for (const n of sheet.nodes) byColumn.set(n.y * 32 + n.x, n);
  for (const n of sheet.nodes) {
    const m = byColumn.get((n.y + 1) * 32 + n.x);
    if (m) pairs.push({ n, m });
  }
  return () => {
    if (rail.loose) return;
    const a = (min[across] + max[across]) * 0.5,
      b = (min.y + max.y) * 0.5;
    for (const { n, m } of pairs) {
      const x = n.p[across] - a,
        y = n.p.y - b,
        dx = m.p[across] - n.p[across],
        dy = m.p.y - n.p.y;
      const t = T.MathUtils.clamp(-(x * dx + y * dy) / Math.max(1e-10, dx * dx + dy * dy), 0, 1);
      const u = n.p[axis] + t * (m.p[axis] - n.p[axis]);
      if (u < min[axis] || u > max[axis]) continue;
      const px = x + t * dx,
        py = y + t * dy,
        dist = px * px + py * py;
      if (dist >= radius * radius || dist < 1e-12) continue;
      const s = radius / Math.sqrt(dist) - 1;
      n.p[across] += px * s;
      n.p.y += py * s;
      m.p[across] += px * s;
      m.p.y += py * s;
      n.old.lerp(n.p, 0.38);
      m.old.lerp(m.p, 0.38);
    }
  };
}
