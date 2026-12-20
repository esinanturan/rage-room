import * as T from 'three';
import { garment } from './cloth.js';

const { clamp } = T.MathUtils;

export function knot(p, part, x, y, radius) {
  return { p, part, x, y, radius, old: p.clone(), bind: p.clone(), free: false };
}

export function tension(nodes) {
  const links = [];
  function join(i, j, k, span = false) {
    const n = nodes[i],
      other = nodes[j];
    links.push({ i, j, k, span, length: n.p.distanceTo(other.p) });
  }
  return { join, links };
}

// Invert flat_work._Tailor.swatch. Buttons and dyed trim use short parallel
// strips of the same warp. The sleeves have independent pattern islands.
export function stitch(uv, i, out) {
  const u = uv.getX(i),
    v = uv.getY(i),
    panel = v > 0.81 ? 2 : v > 0.61 ? 1 : 0;
  out.x = u > 0.85 ? (((1024 * u - 878) % 30) - 4) / 16 : (u - 0.02) / (panel ? 0.4 : 0.802);
  out.y = panel ? (v - (panel === 1 ? 0.625 : 0.825)) / 0.175 : v / 0.6;
  out.z = panel;
}

// A sparse lattice for bundled laundry: folded towels can repeat the same
// printed UV four times. Hanging patterns use the same solver, but their
// coordinates follow the continuous path over the rail instead of crossing it.
export function article(part) {
  const { role, study } = part,
    { fibreRest: rest, uv } = part.mesh.geometry.attributes;
  const curtain = role === 'curtain',
    rail = role === 'bathTowel',
    tailored = study === 'jeans' || study === 'shirt';
  const pitch = role === 'sock' ? 0.035 : role === 'throw' ? 0.06 : 0.045;
  const pattern = curtain || rail || tailored;
  let w, h;
  if (curtain) {
    let interval = 1;
    for (let i = 0; i < uv.count; i++) if (uv.getX(i) > 0) interval = Math.min(interval, uv.getX(i));
    w = clamp(Math.round(1 / (17 * interval)), 3, 14);
    h = 36;
  } else if (rail) {
    w = 10;
    h = 36;
  } else if (tailored) {
    w = 8;
    h = 36;
  } else {
    w = Math.max(1, Math.round(part.size.x / pitch));
    h = Math.max(1, Math.round(part.size.y / pitch));
  }
  const d = pattern ? 0 : Math.max(1, Math.round(part.size.z / pitch)),
    slice = (w + 1) * (h + 1);
  const count = pattern ? 4 : 8,
    banks = tailored ? 3 : d + 1;
  const index = new Int32Array(banks * slice).fill(-1),
    nodes = [],
    hooks = [];
  const cloth = tailored ? garment(rest.count, index.length) : null;
  const ids = cloth?.ids ?? new Uint16Array(rest.count * count),
    weights = cloth?.weights ?? new Float32Array(ids.length);
  const grid = new T.Vector3(),
    point = new T.Vector3(),
    min = part.box.min;
  // _Tailor emits the continuous panel first in each island, followed
  // by its return and decorative patches. A high collar and rows of
  // repeated button UVs ride the cloth; they must not pull the mechanical
  // surface out of the fold and onto the other side of the chair.
  let bank = -1,
    row = 0,
    returns = 0;
  for (let i = 0; i < rest.count; i++) {
    point.fromBufferAttribute(rest, i);
    if (tailored) {
      stitch(uv, i, grid);
      if (grid.z === bank && row > 0.99 && grid.y < 0.01) returns |= 1 << bank;
      bank = grid.z;
      row = grid.y;
    } else if (pattern) grid.set(uv.getX(i), uv.getY(i), 0);
    else grid.subVectors(point, min).divide(part.size);
    const x = clamp(grid.x * w || 0, 0, w),
      y = clamp(grid.y * h || 0, 0, h),
      z = pattern ? grid.z : clamp(grid.z * d || 0, 0, d);
    const u = Math.min(w - 1, x | 0),
      v = Math.min(h - 1, y | 0),
      s = pattern ? z : Math.min(d - 1, z | 0);
    for (let j = 0; j < count; j++) {
      const a = u + (j & 1),
        b = v + ((j >> 1) & 1),
        c = s + (j >> 2),
        slot = a + b * (w + 1) + c * slice;
      let id = index[slot];
      if (id < 0) {
        id = index[slot] = nodes.length;
        const n = knot(new T.Vector3(), part, a, b + c * (h + 4), pattern ? 0.005 : 0.007);
        n.motion = new T.Vector3();
        n.mass = 0;
        n.low = Infinity;
        n.bank = c;
        if (curtain && !b) {
          n.pin = true;
          hooks[a] = n;
        }
        nodes.push(n);
      }
      const f = (1 - Math.abs(x - a)) * (1 - Math.abs(y - b)) * (1 - Math.abs(z - c)),
        n = nodes[id];
      weights[i * count + j] = f;
      ids[i * count + j] = id;
      if (returns & (1 << c)) continue;
      n.p.addScaledVector(point, 0.001 + f);
      n.mass += 0.001 + f;
      n.low = Math.min(n.low, point.y);
    }
  }
  const { join, links } = tension(nodes);
  for (const n of nodes) {
    n.p.divideScalar(n.mass);
    n.bind.copy(n.p);
    n.old.copy(n.p);
    if (!pattern) n.radius = clamp(n.p.y - n.low, 0.002, 0.42 * pitch);
  }
  for (let i = 0; i < index.length; i++) {
    const a = index[i];
    if (a < 0) continue;
    const x = i % (w + 1),
      y = Math.floor(i / (w + 1)) % (h + 1),
      z = Math.floor(i / slice);
    for (let dz = 0; dz <= (pattern ? 0 : 1); dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const other = i + dx + dy * (w + 1) + dz * slice;
          if (other <= i || other >= index.length || x + dx < 0 || x + dx > w || y + dy < 0 || y + dy > h)
            continue;
          const b = index[other];
          if (b < 0) continue;
          if (!pattern && nodes[a].p.distanceToSquared(nodes[b].p) > (pitch * 2.1) ** 2) continue;
          const axes = Math.abs(dx) + Math.abs(dy) + dz;
          if (tailored && axes === 1) {
            if (dx) nodes[a].weft = nodes[b];
            else nodes[a].warp = nodes[b];
          }
          join(a, b, pattern ? (axes === 1 ? 0.97 : 0.44) : axes === 1 ? 0.67 : axes === 2 ? 0.19 : 0.055);
        }
    if (!pattern) continue;
    if (tailored && x >= 2 && index[i - 2] >= 0) join(a, index[i - 2], 0.08);
    if (y >= 2 && index[i - 2 * (w + 1)] >= 0) join(a, index[i - 2 * (w + 1)], 0.13);
    if (y >= 5 && index[i - 5 * (w + 1)] >= 0) join(a, index[i - 5 * (w + 1)], 0.63, true);
    if (!z || y) continue;
    // Only the sleeve head is sewn to the torso. The free cuff never shares
    // a spring with a nearby patch of the opposite sleeve or the shirt tail.
    let closest,
      dist = Infinity;
    for (let j = 0; j < slice; j++)
      if (index[j] >= 0) {
        const d = nodes[a].p.distanceToSquared(nodes[index[j]].p);
        if (d < dist) {
          dist = d;
          closest = index[j];
        }
      }
    if (closest !== undefined) join(a, closest, 0.94);
  }
  function skin(position, bearing) {
    for (const n of nodes) n.motion.subVectors(n.p, n.bind);
    if (cloth && position.array === cloth.xyz && bearing &&
        cloth.fit(nodes, bearing.rails, part.mesh.geometry.boundingBox)) return true;
    for (let i = 0; i < rest.count; i++) {
      point.fromBufferAttribute(position, i);
      if (bearing) grid.set(0, 0, 0);
      for (let j = i * count; j < (i + 1) * count; j++) {
        const n = nodes[ids[j]];
        point.addScaledVector(n.motion, weights[j]);
        if (bearing) grid.addScaledVector(n.p, weights[j]);
      }
      // Pleats, buttons and raised hems can cross the bearing even with all
      // mechanical knots above it. Keep each on its own side of the contact.
      bearing?.fit(point, grid);
      position.setXYZ(i, point.x, Math.max(0.002, point.y), point.z);
    }
  }
  return {
    part,
    xyz: cloth?.xyz,
    nodes,
    skin,
    links,
    trim: [],
    hooks,
    pattern,
    tailored,
    article: true,
    changed: false,
    awake: 0,
    quiet: 0,
    strain: 0,
  };
}
