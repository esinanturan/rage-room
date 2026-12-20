import * as T from 'three';
import { article, knot, tension } from './cloth-net.js';
import { chairBearing, towelWrap } from './cloth-bearing.js';
import { clothSolver, quilt } from './cloth.js';

// flat_bed._sheet lays out two registered skins followed by split welt vertices.
// Solve a much coarser mid-surface; the texture, seams and both faces share it.
const roles = new Set(['duvet', 'bedding', 'throw']);
const solids = new Set([
  'mattress',
  'seat',
  'frame',
  'arm',
  'bolster',
  'back',
  'wall',
  'desk',
  'rail',
  'base',
  'board',
  'cushion',
  'breakfast',
  'linenShelf',
  'shelf',
  'worktop',
  'counter',
  'slat',
  'towelRail',
]);
const loose = new Set([
  'garment',
  'curtain',
  'bathTowel',
  'teaTowel',
  'foldedTowel',
  'sock',
  'dishRag',
  'faceCloth',
  'scarf',
  'washday',
  'washLoad',
]);
const slip = { teaTowel: 1.55, throw: 0.89, dishRag: 0.62, washday: 0.74 };
// Split the fixed tick so a hand cannot carry a fold through another in one solve.
const dt = 1 / 120;
const clamp = T.MathUtils.clamp;
function net(part) {
  const g = part.mesh.geometry,
    { fibreRest: rest, uv } = g.attributes;
  const cols = Math.round(1 / uv.getX(1)) + 1;
  if (!Number.isFinite(cols) || cols < 2 || cols >= uv.count) return;
  const rows = Math.round(1 / uv.getY(cols)) + 1;
  const layer = cols * rows,
    down = part.role === 'duvet';
  if (!Number.isInteger(layer) || rows < 2 || 2 * layer > rest.count || uv.getY(layer) !== 0) return;
  const w = Math.ceil((cols - 1) / 6) + 1,
    h = Math.ceil((rows - 1) / 6) + 1;
  const nodes = [],
    bottom = new T.Vector3();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = Math.round((y * (rows - 1)) / (h - 1)) * cols + Math.round((x * (cols - 1)) / (w - 1));
      const p = new T.Vector3().fromBufferAttribute(rest, i);
      bottom.fromBufferAttribute(rest, i + layer);
      const radius = down ? clamp(p.distanceTo(bottom) * 0.5, 0.024, 0.105) : 0.011;
      p.lerp(bottom, 0.5);
      const n = knot(p, part, x, y, radius);
      n.basis = new T.Matrix4();
      n.transform = new T.Matrix4();
      nodes.push(n);
    }
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3();
  function frame(i, m) {
    const { x, y } = nodes[i];
    a.subVectors(nodes[x === w - 1 ? i : i + 1].p, nodes[x ? i - 1 : i].p).normalize();
    b.subVectors(nodes[y === h - 1 ? i : i + w].p, nodes[y ? i - w : i].p);
    c.crossVectors(a, b).normalize();
    b.crossVectors(c, a);
    return m.makeBasis(a, b, c).setPosition(nodes[i].p);
  }
  const { join, links } = tension(nodes);
  for (const [i, n] of nodes.entries()) {
    frame(i, n.basis).invert();
    if (n.x) join(i, i - 1, 0.98);
    if (n.y) join(i, i - w, 0.98);
    if (n.x && n.y) {
      join(i, i - w - 1, 0.57);
      join(i - 1, i - w, 0.57);
    }
    if (n.x > 1) join(i, i - 2, down ? 0.31 : 0.12);
    if (n.y > 1) join(i, i - 2 * w, down ? 0.31 : 0.12);
    // Longer yarns spread a tug without resisting compression into folds.
    if (n.x >= 4) join(i, i - 4, 0.48, true);
    if (n.y >= 4) join(i, i - 4 * w, 0.48, true);
  }
  const grid = quilt(nodes, cols, rows, w, rest, uv),
    { poses } = grid;
  function skin() {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      frame(i, n.transform).multiply(n.basis);
    }
    // Smooth changes of orientation over a knot, not the stitched geometry.
    // Uniform and rest poses are unchanged, including the original wrinkles.
    for (let i = 0; i < nodes.length; i++) {
      const { x, y, transform } = nodes[i],
        center = transform.elements;
      const l = nodes[x ? i - 1 : i].transform.elements,
        r = nodes[x < w - 1 ? i + 1 : i].transform.elements;
      const t = nodes[y ? i - w : i].transform.elements,
        b = nodes[y < h - 1 ? i + w : i].transform.elements;
      for (let d = 0, k = i * 12; d < 3; d++)
        for (let j = d; j < 15; j += 4) poses[k++] = 0.5 * center[j] + 0.125 * (l[j] + r[j] + t[j] + b[j]);
    }
    grid.deform();
  }
  // Keep the same vertex layout at rest, during a pull and on rewind.
  // The two skins change normals, the split piping keeps its authored ones.
  const original = g.attributes.normal;
  const smooth = new T.BufferAttribute(grid.normals, 3).setUsage(T.DynamicDrawUsage);
  let deformed = false;
  function restoreNormals(count) {
    for (let i = 0; i < count; i++) smooth.setXYZ(i, original.getX(i), original.getY(i), original.getZ(i));
    smooth.needsUpdate = true;
    deformed = false;
  }
  restoreNormals(original.count);
  g.setAttribute('normal', smooth);
  function shade() {
    grid.shade(g.boundingBox, original);
    smooth.needsUpdate = true;
    deformed = true;
  }
  return {
    part,
    nodes,
    skin,
    links,
    xyz: grid.xyz,
    fit: grid.fit,
    cols,
    rows,
    layer,
    trim: [],
    changed: false,
    awake: 0,
    quiet: 0,
    shade,
    resetShade() {
      if (deformed) restoreNormals(2 * layer);
    },
  };
}

const key = (x, y, z) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) & 16383;

// Resolve fine quilting between knots against the actual deformed down. Sample
// both faces with overlapping balls just inside the skin. Unlike a height map
// these follow the sides, turned-under folds and blankets sliding off the bed.
function loftContact(duvet, knit) {
  const { cols, rows, layer } = knit,
    step = 2,
    w = Math.ceil((cols - 1) / step) + 1,
    h = Math.ceil((rows - 1) / step) + 1;
  const count = 2 * Math.ceil(duvet.cols / 3) * Math.ceil(duvet.rows / 3);
  const centers = new Float32Array(count * 3),
    next = new Int32Array(count),
    bins = new Int32Array(16384);
  const offsets = new Float32Array(w * h * 3),
    a = new T.Vector3(),
    b = new T.Vector3(),
    v = new T.Vector3();
  const radius = 0.048,
    scale = 1 / radius;
  // The knitting pattern is immutable, even after a slit changes the index.
  const uv = knit.part.mesh.geometry.attributes.uv;
  const locus = new Uint32Array(uv.count),
    s = new Float32Array(uv.count),
    t = new Float32Array(uv.count);
  for (let i = 0; i < uv.count; i++) {
    const x = Math.round(uv.getX(i) * (cols - 1)) / step,
      y = Math.round(uv.getY(i) * (rows - 1)) / step;
    const ix = Math.min(w - 2, x | 0),
      iy = Math.min(h - 2, y | 0);
    locus[i] = 3 * (iy * w + ix);
    s[i] = (x - ix) / Math.min(1, (cols - 1) / step - ix);
    t[i] = (y - iy) / Math.min(1, (rows - 1) / step - iy);
  }
  function insert(i, p) {
    const j = key(
      Math.floor(p.x * scale),
      knit.sliding ? Math.floor(p.y * scale) : 0,
      Math.floor(p.z * scale),
    );
    centers[3 * i] = p.x;
    centers[3 * i + 1] = p.y;
    centers[3 * i + 2] = p.z;
    next[i] = bins[j];
    bins[j] = i;
  }
  function project(p, index, above) {
    const x = Math.floor(p.x * scale),
      y = knit.sliding ? Math.floor(p.y * scale) : 0,
      z = Math.floor(p.z * scale);
    const range = knit.sliding ? 1 : 0;
    let depth = 0,
      sx = 0,
      sy = 0,
      sz = 0;
    for (let i = x - 1; i <= x + 1; i++)
      for (let j = y - range; j <= y + range; j++)
        for (let k = z - 1; k <= z + 1; k++) {
          for (let m = bins[key(i, j, k)]; m >= 0; m = next[m]) {
            const dx = p.x - centers[3 * m],
              dy = p.y - centers[3 * m + 1],
              dz = p.z - centers[3 * m + 2];
            // Before either layer is lifted, pressure can put the knit below
            // both ball centres. Keep their order on the deck, but resolve
            // hanging sides and upturned folds along their actual normals.
            if (above) {
              const h2 = radius * radius - dx * dx - dz * dz;
              if (h2 > 0 && dy < radius && dy > -0.134) depth = Math.max(depth, Math.sqrt(h2) - dy);
              continue;
            }
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= radius * radius) continue;
            const weight = radius * radius - d2;
            sx += weight * dx;
            sy += weight * dy;
            sz += weight * dz;
            depth = Math.max(depth, weight);
          }
        }
    if (above) v.set(0, depth, 0);
    else {
      v.set(sx, sy, sz);
      if (depth) v.setLength(radius - Math.sqrt(radius * radius - depth));
    }
    offsets[index] = v.x;
    offsets[index + 1] = v.y;
    offsets[index + 2] = v.z;
  }
  let version, attached, border;
  return (position) => {
    const g = duvet.part.mesh.geometry,
      skin = g.attributes.position;
    // The solver keeps its original grid, but the coverlet should not
    // float on missing down. Rebuild the support mask only on a recut.
    if (version !== g.index.version) {
      version = g.index.version;
      if (g.drawRange.count < g.index.count) {
        attached ??= new Uint8Array(2 * duvet.layer);
        attached.fill(0);
        for (let i = 0; i < g.drawRange.count; i++) attached[g.index.array[i]] = 1;
        // A cut can remove the sample at the middle of a three-stitch
        // cell without removing its lip. Move that sample to surviving down.
        border ??= new Map();
        border.clear();
        for (let y = 0; y < duvet.rows; y += 3)
          for (let x = 0; x < duvet.cols; x += 3) {
            const i = y * duvet.cols + x;
            if (attached[i]) continue;
            for (let j = Math.max(0, y - 1); j <= Math.min(y + 1, duvet.rows - 1); j++)
              for (let k = Math.max(0, x - 1); k <= Math.min(x + 1, duvet.cols - 1); k++) {
                const q = j * duvet.cols + k;
                if (attached[q]) border.set(i, q);
              }
          }
      } else attached = border = undefined;
    }
    bins.fill(-1);
    let n = 0;
    for (let j = 0; j < duvet.rows; j += 3)
      for (let i = 0; i < duvet.cols; i += 3) {
        const sample = j * duvet.cols + i,
          index = border?.get(sample) ?? sample;
        a.fromBufferAttribute(skin, index);
        b.fromBufferAttribute(skin, index + duvet.layer);
        v.subVectors(b, a).multiplyScalar(0.5);
        if (v.lengthSq() > 0.031 ** 2) v.setLength(0.031);
        if (!attached || attached[index]) insert(n++, a.add(v));
        if (!attached || attached[index + duvet.layer]) insert(n++, b.sub(v));
      }
    // A shared, interpolated offset for both skins and split welt vertices
    // keeps the knit thickness and torn lips intact, even on steep ridges.
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const index = Math.min(j * step, rows - 1) * cols + Math.min(i * step, cols - 1);
        a.fromBufferAttribute(position, index);
        b.fromBufferAttribute(position, index + layer);
        const above = !knit.sliding && a.y > b.y && (a.y - b.y) ** 2 > 0.5 * a.distanceToSquared(b);
        project(a.lerp(b, 0.5), 3 * (j * w + i), above);
      }
    const xyz = position.array;
    for (let i = 0, k = 0; i < position.count; i++, k += 3) {
      const j = locus[i];
      for (let c = 0; c < 3; c++) {
        const q = j + c,
          r = q + 3 * w;
        const lo = offsets[q] + (offsets[q + 3] - offsets[q]) * s[i];
        const hi = offsets[r] + (offsets[r + 3] - offsets[r]) * s[i];
        const value = xyz[k + c] + (lo + (hi - lo) * t[i]);
        xyz[k + c] = c === 1 ? Math.max(0.002, value) : value;
      }
    }
  };
}

// The foam can rebound above its rigid collision box. Gather only those
// crests, locally: lifting the whole bed to the tallest point would move
// untouched pleats and hems. Both blankets share this small contact map.
function mattressContact(part) {
  const { min, max } = part.box,
    step = 0.04,
    w = Math.ceil((max.x - min.x) / step) + 2,
    h = Math.ceil((max.z - min.z) / step) + 2;
  let heights, version;
  function gather(g) {
    const v = g.attributes.position;
    if (version === v.version) return;
    version = v.version;
    heights ??= new Float32Array(w * h);
    heights.fill(0);
    // The ticking still has some long triangles. Cover the whole projected
    // face, not just its corners, and respect the current cut index.
    const index = g.index.array,
      n = Math.min(g.drawRange.count, g.index.count);
    for (let i = 0; i < n; i += 3) {
      const a = index[i],
        b = index[i + 1],
        c = index[i + 2],
        y = Math.max(v.getY(a), v.getY(b), v.getY(c));
      if (y <= max.y) continue;
      const left = Math.max(0, Math.floor((Math.min(v.getX(a), v.getX(b), v.getX(c)) - min.x) / step)),
        right = Math.min(w - 1, 2 + Math.floor((Math.max(v.getX(a), v.getX(b), v.getX(c)) - min.x) / step)),
        top = Math.max(0, Math.floor((Math.min(v.getZ(a), v.getZ(b), v.getZ(c)) - min.z) / step)),
        bottom = Math.min(h - 1, 2 + Math.floor((Math.max(v.getZ(a), v.getZ(b), v.getZ(c)) - min.z) / step));
      for (let r = top; r <= bottom; r++)
        for (let k = r * w + left; k <= r * w + right; k++) heights[k] = Math.max(heights[k], y);
    }
  }
  return (sheet) => {
    if (part.loose) return;
    const g = part.mesh.geometry,
      raised = g.boundingBox.max.y > max.y + 0.0012;
    if (raised) gather(g);
    const { xyz, layer, sliding } = sheet;
    if (!raised && sliding) return;
    for (let i = 0; i < layer; i++) {
      const a = 3 * i,
        b = a + 3 * layer;
      // A pull can turn over just one fold. Choose the loaded face before
      // lifting it, or the rebounding foam can push it through its mate.
      const flipped = sliding && xyz[a + 1] < xyz[b + 1],
        bottom = flipped ? a : b,
        top = flipped ? b : a,
        y = xyz[bottom + 1];
      if (y < max.y || y > g.boundingBox.max.y + 0.01) continue;
      const x = xyz[bottom],
        z = xyz[bottom + 2];
      if (x < min.x || x > max.x || z < min.z || z > max.z) continue;
      if (raised) {
        const k = (1 + Math.floor((z - min.z) / step)) * w + 1 + Math.floor((x - min.x) / step);
        xyz[bottom + 1] = Math.max(y, heights[k] + 0.0012);
      }
      // Keep a compressed seam after a blow, but never thicken a fold
      // that's already almost vertical after a pull.
      const gap = sliding ? Math.min(0.003, xyz[top + 1] - y) : 0.003;
      xyz[top + 1] = Math.max(xyz[top + 1], xyz[bottom + 1] + gap);
    }
  };
}

// A broken pane admits a short pressure pulse. The pleats remain pinned to
// the rail, and the lower part of the wave arrives after the window-height
// part. Sample by height rather than integrating every vertex as a particle.
const gustTicks = 240;
function curtainVent(part, windows) {
  let pane,
    distance = 0.85;
  for (const w of windows) {
    const d = part.box.distanceToPoint(w.center);
    if (d < distance) {
      pane = w;
      distance = d;
    }
  }
  if (!pane) return;
  const { min, max } = part.box,
    rest = part.mesh.geometry.attributes.fibreRest;
  const axis = pane.size.x < pane.size.z ? 0 : 2;
  const side = Math.sign(part.center.getComponent(axis) - pane.center.getComponent(axis));
  const wave = new Float32Array(49);
  function skin(position, tick) {
    const age = tick / 60;
    for (let i = 0; i < wave.length; i++) {
      const drop = i / (wave.length - 1),
        y = max.y - drop * (max.y - min.y);
      const t = Math.max(0, age - 0.22 * Math.abs(y - pane.center.y));
      const push = (1 - Math.exp(-13 * t)) * Math.exp(-1.18 * t);
      const weight = drop * drop * (3 - 2 * drop);
      wave[i] =
        side *
        weight *
        push *
        (0.31 + 0.18 * Math.sin(6.6 * t + 0.9 * drop) + 0.05 * Math.sin(14 * t - 5 * drop));
    }
    for (let i = 0; i < rest.count; i++) {
      const y = rest.getY(i),
        s = ((max.y - y) / (max.y - min.y)) * (wave.length - 1);
      const j = Math.min(wave.length - 2, Math.max(0, Math.floor(s)));
      const along = rest.getComponent(i, 2 - axis) - pane.center.getComponent(2 - axis);
      const dx = (wave[j] + (s - j) * (wave[j + 1] - wave[j])) * Math.max(0.2, 1.32 - Math.abs(along));
      position.setComponent(i, axis, position.getComponent(i, axis) + dx);
      position.setY(i, position.getY(i) + 0.52 * dx * dx);
    }
  }
  return { pane, part, skin, tick: 0, open: false };
}

export function* prepareDrapes(parts, redraw) {
  const sheets = new Map(),
    obstacles = [],
    bounds = new T.Box3(),
    near = [],
    footprint = new T.Box3();
  const chairs = new Map(),
    loads = new Map(),
    drawers = [];
  const windows = parts.filter((p) => p?.role === 'window'),
    vents = new Map();
  for (const p of parts) {
    if (!p) continue;
    if (p.weave === 'pile') {
      p.drape = true;
      continue;
    }
    if (p.weave && p.role === 'curtain') {
      const vent = curtainVent(p, windows);
      if (vent) vents.set(p, vent);
    }
    let sheet;
    if (p.weave) {
      if (roles.has(p.role) && p.mesh.geometry.attributes.uv?.getY(0) === 0) sheet = net(p);
      if (!sheet && p.study && (roles.has(p.role) || loose.has(p.role))) sheet = article(p);
    }
    if (sheet) {
      p.drape = true;
      sheets.set(p, sheet);
      yield;
      if (p.parent) {
        if (!loads.has(p.parent)) loads.set(p.parent, []);
        loads.get(p.parent).push(sheet);
      }
    } else if (solids.has(p.role) && p.size.lengthSq() > 0.08) obstacles.push(p);
  }
  const all = [...sheets.values()],
    mattresses = new Map();
  for (const sheet of all) {
    yield;
    const p = sheet.part;
    sheet.drag = sheet.article ? 1 - (sheet.pattern ? 0.015 : 0.036) / (p.motion?.tail ?? 1) : 0.99;
    sheet.range = sheet.article ? 0 : 0.025;
    for (const n of sheet.nodes) {
      sheet.range = Math.max(sheet.range, n.radius + (sheet.article ? 0 : 0.012));
    }
    if (sheet.tailored) {
      if (!chairs.has(p.parent)) {
        const frame = parts.filter((q) => q?.id === p.parent && (q.role === 'seat' || q.role === 'back'));
        chairs.set(p.parent, { frame, bearing: chairBearing(frame) });
      }
      const { frame, bearing } = chairs.get(p.parent);
      sheet.supports = frame;
      sheet.bearing = bearing;
    } else {
      footprint.copy(p.box).expandByScalar(0.065);
      sheet.supports = obstacles.filter(
        (q) =>
          q.id === p.parent &&
          (p.role === 'bathTowel'
            ? q.role === 'towelRail'
            : (sheet.article || q.role === 'mattress' || q.role === 'seat') &&
              footprint.intersectsBox(q.box)),
      );
    }
    if (sheet.fit) {
      const pad = sheet.supports.find((q) => q.role === 'mattress' && q.weave === 'foam');
      if (pad) {
        if (!mattresses.has(pad)) mattresses.set(pad, mattressContact(pad));
        sheet.mattress = mattresses.get(pad);
      }
    }
    if (p.study === 'folded-clothes')
      drawers.push({ sheet, previous: new T.Vector3(), shift: new T.Vector3() });
    if (p.role === 'bathTowel' && sheet.supports.length) sheet.wrap = towelWrap(sheet, sheet.supports[0]);
    if (p.role === 'foldedTowel' || p.role === 'washday') {
      sheet.under = [];
      let support = p.parent;
      while (support) {
        const base = all.find(
          (s) => s.part.id === support && (s.part.role === 'foldedTowel' || s.part.role === 'washLoad'),
        );
        if (!base || base === sheet) break;
        base.deck ??= base.part.box.clone();
        sheet.under.push(base.deck);
        support = base.part.parent;
      }
    }
    if (p.role === 'bedding') {
      const lower = all.find((q) => q.part.parent === p.parent && q.part.role === 'duvet');
      if (lower && !sheet.article && !lower.article) sheet.loft = loftContact(lower, sheet);
    }
    for (const fringe of parts)
      if (fringe?.parent === p.id && fringe.role === 'fringe') {
        fringe.drape = true;
        const rest = p.mesh.geometry.attributes.fibreRest,
          point = new T.Vector3();
        let best = Infinity,
          root = 0;
        for (let i = 0; i < rest.count; i++) {
          const d = point.fromBufferAttribute(rest, i).distanceToSquared(fringe.center);
          if (d < best) {
            best = d;
            root = i;
          }
        }
        sheet.trim.push({ fringe, root, anchor: point.fromBufferAttribute(rest, root) });
      }
  }
  const solver = all.length ? clothSolver(all, obstacles.length, updateDeck) : null;
  const hand = new T.Vector3(),
    velocity = new T.Vector3(),
    delta = new T.Vector3();
  let held, pinch;
  function wake(sheet, full) {
    sheet.changed = true;
    sheet.quiet = 0;
    sheet.awake = 300;
    if (full) {
      sheet.sliding = true;
      for (const n of sheet.nodes) n.free = !n.pin;
    }
    for (const upper of loads.get(sheet.part.id) ?? [])
      if (upper !== sheet && !upper.awake) wake(upper, true);
  }
  function shake(parent, hit) {
    for (const s of loads.get(parent) ?? [])
      if (s.tailored) {
        wake(s, true);
        const kick = 0.008 * (s.part.motion?.kick ?? 1);
        for (const n of s.nodes) {
          const w = kick * clamp((n.p.y - 0.33) * 1.7, 0, 1);
          n.old.x += w * (hit?.nx ?? 0);
          n.old.z += w * (hit?.nz ?? 0);
          n.old.y -= w * 0.47;
        }
      }
  }
  function tear(s, n) {
    n.pin = false;
    n.free = true;
    n.pulled = true;
    redraw(s.part).hook(n);
  }
  function tug(s, target) {
    const hooks = s.hooks;
    if (!hooks?.length) return;
    let over = 0,
      hook,
      pins = 0;
    for (const n of hooks)
      if (n.pin) {
        pins++;
        const pull = n.p.distanceTo(target) - 1.02 * n.p.distanceTo(held.anchor.bind) - 0.09;
        if (pull > over) {
          over = pull;
          hook = n;
        }
      }
    s.strain = Math.max(0, s.strain + dt * (hook ? Math.min(1, over / 0.24) : -2));
    if (hook && s.strain >= (pins === hooks.length ? 0.22 : 0.095)) {
      s.strain = 0;
      tear(s, hook);
    }
  }
  function grab(p, hit) {
    if (p.weave === 'pile') {
      held = pinch = { part: p, origin: hit.localPoint, lift: 0 };
      redraw(p).gather(pinch);
      return true;
    }
    const sheet = sheets.get(p);
    if (!sheet) return false;
    const anchor = sheet.nodes.reduce((a, b) =>
      a.bind.distanceToSquared(hit.localPoint) < b.bind.distanceToSquared(hit.localPoint) ? a : b,
    );
    // Share tension across a pinch rather than stretching a single vertex.
    const reach = sheet.pattern ? 0.079 : 0.14;
    const grip = sheet.nodes
      .filter(
        (n) =>
          (!sheet.pattern || (n.bank === anchor.bank && Math.abs(n.y - anchor.y) <= 3)) &&
          n.bind.distanceToSquared(anchor.bind) < reach ** 2,
      )
      .map((n) => ({
        n,
        offset: n.p.clone().sub(anchor.p),
        weight: 0.64 * (1 - n.bind.distanceTo(anchor.bind) / reach),
      }));
    hand.copy(anchor.p);
    velocity.set(0, 0, 0);
    held = { sheet, grip, anchor };
    wake(sheet, true);
    if (p.role === 'duvet' || p.role === 'bedding')
      for (const q of all)
        if (
          q.part.parent === p.parent &&
          (q.part.role === 'bedding' || q.part.role === 'duvet') &&
          q !== sheet
        )
          wake(q, true);
    return true;
  }
  function release() {
    if (held?.sheet) held.sheet.strain = 0;
    held = null;
  }
  function impact(p, hit, strength = 1) {
    const sheet = sheets.get(p);
    if (!sheet) return;
    wake(sheet, sheet.sliding || sheet.article || (p.study && p.role === 'throw'));
    const { kick = 1, lift = 1, spread = 1 } = p.motion ?? {};
    const knit = p.role === 'sock' || p.role === 'scarf' || p.role === 'faceCloth';
    const radius = (knit ? 0.12 : sheet.article ? 0.17 : 0.31) * spread;
    const force = kick * strength * (0.55 + 0.22 * Math.min(hit.stage, 4));
    const saw = hit.tool === 'saw',
      feed = hit.seam?.feed;
    if (sheet.hooks?.length && hit.stage >= 2 && p.box.max.y - hit.localPoint.y < 0.12) {
      const hook = sheet.hooks.reduce((a, b) =>
        a.bind.distanceToSquared(hit.localPoint) < b.bind.distanceToSquared(hit.localPoint) ? a : b,
      );
      if (hook.pin && sheet.hooks.filter((n) => n.pin).length > 1) {
        hook.pin = false;
        hook.free = true;
      }
    }
    // Slip follows the gravity bias of the current fold, not the side of
    // the original board. A towel that has already landed no longer drifts.
    const drift = delta.set(0, 0, 0);
    if (slip[p.role] && p.study) {
      const mean = new T.Vector3();
      for (const n of sheet.nodes) mean.add(n.p);
      mean.divideScalar(sheet.nodes.length);
      for (const { p: q } of sheet.nodes) {
        const dy = mean.y - q.y;
        drift.x += (q.x - mean.x) * dy;
        drift.z += (q.z - mean.z) * dy;
        drift.y += dy * dy;
      }
      const fall = Math.sqrt(drift.y / sheet.nodes.length);
      drift.y = 0;
      drift.setLength(slip[p.role] * force * dt * T.MathUtils.smoothstep(fall, 0.009, 0.034));
    }
    for (const n of sheet.nodes) {
      if (n.pin) continue;
      n.old.sub(drift);
      const d = n.bind.distanceTo(hit.localPoint);
      if (d > radius) continue;
      n.free = true;
      const f = (1 - (d * d) / (radius * radius)) ** 2 * dt * force;
      if (saw) {
        // One short tooth catch, not continuous acceleration. Pull back
        // towards the operator and loft alternate folds at different rates.
        const pull = Math.min(f, 0.014),
          snag = 0.94 + 0.37 * Math.sin(43 * n.bind.x + 29 * n.bind.z + hit.stage);
        n.old.x += pull * (feed?.x ?? -(hit.nx ?? 0)) * snag;
        n.old.z += pull * (feed?.z ?? -(hit.nz ?? 0)) * snag;
        n.old.y -= Math.min(0.017, pull * lift * snag * (sheet.article ? 0.83 : 1.42));
      } else {
        n.old.x += (hit.nx ?? 0) * f * (knit ? 0.84 : 0.63);
        n.old.z += (hit.nz ?? 0) * f * (knit ? 0.84 : 0.63);
        n.old.y -= f * lift * (knit ? 1.06 : sheet.article ? 0.52 : 1.15);
      }
    }
  }
  function substep(target, first) {
    for (const { bearing } of chairs.values()) bearing.advance(first);
    if (held?.sheet) {
      velocity.lerp(delta.subVectors(target, hand).multiplyScalar(0.18).clampLength(0, 0.0265), 0.4);
      hand.add(velocity);
      tug(held.sheet, target);
    }
    solver.predict(bounds, 9.81 * dt * dt);
    bounds.expandByScalar(0.16);
    near.length = 0;
    for (const p of obstacles) {
      if (p.loose || !bounds.intersectsBox(p.box)) continue;
      if (chairs.has(p.id) && (p.role === 'seat' || p.role === 'back')) continue;
      near.push(p.box);
    }
    solver.constrain(
      bounds,
      near,
      held,
      hand,
      held?.sheet && velocity.lengthSq() > 0.0001 ** 2 ? held.sheet : null,
    );
    for (const s of all) if (s.disturbed) wake(s, true);
  }
  function updateDeck(s) {
    s.deck.makeEmpty();
    for (const n of s.nodes) s.deck.expandByPoint(n.p);
    s.deck.expandByScalar(0.006);
  }
  function step(target) {
    for (const [id, { bearing }] of chairs)
      if (bearing.update()) {
        for (const s of loads.get(id)) if (s.tailored) wake(s, true);
      }
    for (const item of drawers) {
      const { sheet, previous, shift } = item;
      const support = sheet.supports.find((q) => q.contents?.includes(sheet.part));
      if (!support || support.loose) continue;
      shift.setFromMatrixPosition(support.fit).sub(previous);
      previous.setFromMatrixPosition(support.fit);
      if (!shift.lengthSq()) continue;
      const b = support.box;
      for (const n of sheet.nodes) {
        if (
          n.p.x + shift.x < b.min.x ||
          n.p.x + shift.x > b.max.x ||
          n.p.z + shift.z < b.min.z ||
          n.p.z + shift.z > b.max.z ||
          n.p.y < b.max.y - 0.02 ||
          n.p.y > b.max.y + sheet.part.size.y + 0.05
        )
          continue;
        n.p.add(shift);
        n.old.add(shift);
      }
      wake(sheet, true);
    }
    for (const vent of vents.values()) {
      if (vent.open !== !!vent.pane.loose) {
        vent.open = !!vent.pane.loose;
        vent.tick = 0;
        redraw(vent.part);
      }
      if (vent.open && vent.tick < gustTicks) {
        vent.tick++;
        redraw(vent.part);
      }
    }
    // A heavy floor covering gathers a little slack, rather than dragging
    // the entire room-scale sheet (and the low table) towards the hand.
    if (pinch) {
      const { part, origin } = pinch;
      const lift = held === pinch ? clamp(target.y - origin.y, 0, 0.15) : 0;
      pinch.lift += 0.19 * (lift - pinch.lift);
      if (!lift && pinch.lift < 0.0001 && held !== pinch) pinch = undefined;
      redraw(part).gather(pinch);
    }
    if (!all.some((s) => s.awake)) return;
    substep(target, true);
    substep(target, false);
    for (const sheet of all)
      if (sheet.awake) {
        redraw(sheet.part);
        if (held?.sheet === sheet) continue;
        let peak = 0,
          energy = 0,
          count = 0;
        for (const n of sheet.nodes)
          if (n.free) {
            const d2 = n.p.distanceToSquared(n.old);
            peak = Math.max(peak, d2);
            energy += d2;
            count++;
          }
        sheet.quiet = peak < 0.0012 ** 2 && energy < count * 0.0004 ** 2 ? sheet.quiet + 1 : 0;
        if (--sheet.awake === 0 || sheet.quiet >= 18) {
          sheet.awake = 0;
          for (const n of sheet.nodes) {
            n.free = false;
            n.old.copy(n.p);
          }
        }
      }
  }
  function skin(p, position) {
    if (p.role === 'curtain') {
      const vent = vents.get(p);
      if (vent?.open && vent.tick < gustTicks) vent.skin(position, vent.tick);
    }
    const sheet = sheets.get(p);
    // The tailored kernel also measures the final float positions.
    const fitted = (sheet?.changed || sheet?.bearing) && sheet.skin(position, sheet.bearing);
    sheet?.loft?.(position);
    sheet?.fit?.(sheet.supports);
    sheet?.mattress?.(sheet);
    if (sheet?.shade) sheet.shade();
    else if (!fitted) p.mesh.geometry.computeBoundingBox();
    if (!sheet?.changed) return;
    for (const { fringe, root, anchor } of sheet.trim) {
      delta.fromBufferAttribute(position, root).sub(anchor);
      delta.y = Math.max(0.002 - fringe.box.min.y, delta.y);
      fringe.mesh.matrix.setPosition(delta);
      fringe.mesh.matrixWorldNeedsUpdate = true;
    }
  }
  function snapshot() {
    const result = [];
    if (pinch) result.push({ pinch: { ...pinch } });
    for (const vent of vents.values()) if (vent.open) result.push({ vent, tick: vent.tick });
    for (const s of all)
      if (s.changed) {
        // Rounding the affine grid's knots changes the fitted skin on undo.
        const data = s.layer ? new Float64Array(s.nodes.length * 7) : new Float32Array(s.nodes.length * 7);
        s.nodes.forEach((n, i) => {
          n.p.toArray(data, 7 * i);
          n.old.toArray(data, 7 * i + 3);
          data[7 * i + 6] = +n.free;
        });
        result.push({
          s,
          data,
          awake: s.awake,
          quiet: s.quiet,
          sliding: s.sliding,
          pins: s.hooks?.map((n) => (n.pin ? 1 : n.pulled ? 2 : 0)),
          strain: s.strain,
        });
      }
    return result;
  }
  function clear() {
    release();
    pinch = undefined;
    for (const { bearing } of chairs.values()) bearing.update(true);
    for (const { sheet, previous } of drawers) {
      const support = sheet.supports.find((q) => q.contents?.includes(sheet.part));
      if (support) previous.setFromMatrixPosition(support.fit);
    }
    for (const vent of vents.values()) {
      vent.open = false;
      vent.tick = 0;
    }
    for (const s of all) s.resetShade?.();
    for (const s of all)
      if (s.changed) {
        s.changed = false;
        s.sliding = false;
        s.awake = 0;
        s.strain = 0;
        if (s.hooks)
          for (const n of s.hooks) {
            n.pin = true;
            n.pulled = false;
          }
        if (s.deck) s.deck.copy(s.part.box);
        for (const n of s.nodes) {
          n.free = false;
          n.p.copy(n.bind);
          n.old.copy(n.bind);
        }
        for (const { fringe } of s.trim) {
          fringe.mesh.matrix.identity();
          fringe.mesh.matrixWorldNeedsUpdate = true;
        }
      }
  }
  function restore(state) {
    for (const { s, data, awake, quiet, sliding, pinch: saved, vent, tick, pins, strain } of state) {
      if (vent) {
        vent.open = true;
        vent.tick = tick;
        redraw(vent.part);
        continue;
      }
      if (saved) {
        pinch = { ...saved };
        redraw(pinch.part).gather(pinch);
        continue;
      }
      s.nodes.forEach((n, i) => {
        n.p.fromArray(data, 7 * i);
        n.old.fromArray(data, 7 * i + 3);
        n.free = !!data[7 * i + 6];
      });
      s.awake = awake;
      s.quiet = quiet;
      s.changed = true;
      s.sliding = sliding;
      s.strain = strain;
      const panel = redraw(s.part);
      if (s.deck) updateDeck(s);
      s.hooks?.forEach((n, i) => {
        n.pin = pins[i] === 1;
        n.pulled = pins[i] === 2;
        if (n.pulled) panel.hook(n, true);
      });
    }
  }
  function lostSupport(released) {
    for (const s of all) if (s.supports.some((p) => released.has(p))) wake(s, true);
  }
  function metrics() {
    return all.map(({ part, awake }) => ({
      role: part.role,
      held: held?.sheet?.part === part,
      awake: !!awake,
      min: part.mesh.geometry.boundingBox.min.toArray(),
      max: part.mesh.geometry.boundingBox.max.toArray(),
    }));
  }
  return {
    grab,
    release,
    step,
    impact,
    shake,
    skin,
    snapshot,
    clear,
    restore,
    lostSupport,
    metrics,
    vertices: (p) => sheets.get(p)?.xyz,
    layer: (p) => sheets.get(p)?.layer,
    get held() {
      return !!held;
    },
    get awake() {
      return !!pinch || all.some((s) => s.awake);
    },
  };
}
