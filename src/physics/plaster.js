import * as T from 'three';

// The apartment has axis-aligned, separately textured wall panels. Keep damage
// in the original plane, not the sloping normal of an already chipped edge.
const axes = ['x', 'y', 'z'];
const step = 0.005,
  course = 0.08,
  brick = 0.24;
const clamp = (x) => Math.max(0, Math.min(1, x));
const radius = (level) => 0.021 + 0.056 * Math.min(5, level);

export function mineralLayer(p) {
  if ((p.study === 'wall' && p.role === 'wall') || (p.study === 'ceiling' && p.role === 'roof'))
    return 'lime';
  if (p.study === 'screed' && p.role === 'screed') return 'screed';
  if (p.study === 'wall-tile' && p.role === 'grout') return 'grout';
}

function thinAxis({ min, max }) {
  const x = max.x - min.x,
    y = max.y - min.y,
    z = max.z - min.z;
  return x < y && x < z ? 'x' : y < z ? 'y' : 'z';
}

export function plasterContact(part, hit, hits) {
  const { min, max } = part.box,
    point = (hit.localPoint ?? hit.point).clone(),
    layer = mineralLayer(part);
  // A hit at the bottom of a cavity may be closer to the next panel than
  // to its original surface. Remeshed triangles carry their original face.
  let code = hit.wallFace,
    best = Infinity;
  if (layer) {
    // A return at a window can be only 20 mm thick and face along Y.
    // Always excavate across the thickness, even on an exposed end grain.
    const k = thinAxis(part.box),
      i = axes.indexOf(k) + 1;
    if (Math.abs(code) !== i) {
      const side = Math.sign(hit.localNormal?.[k]) || (point[k] * 2 < min[k] + max[k] ? -1 : 1);
      code = side * i;
    }
  }
  if (!code)
    for (let i = 0; i < 3; i++) {
      const k = axes[i];
      for (const s of [-1, 1]) {
        const d = Math.abs(point[k] - (s > 0 ? max : min)[k]);
        if (d < best || (d === best && hit.localNormal?.[k] * s > 0)) {
          code = s * (i + 1);
          best = d;
        }
      }
    }
  const sign = Math.sign(code),
    axis = axes[Math.abs(code) - 1];
  point[axis] = (sign > 0 ? max : min)[axis];
  const normal = new T.Vector3();
  normal[axis] = sign;
  let index = hit.ordinal ?? hits.length,
    distance = (layer === 'screed' ? 0.072 : 0.115) ** 2,
    anchor = point,
    lip = false;
  for (let i = hits.length - 1; i >= 0; i--) {
    const old = hits[i].plaster;
    if (
      !old ||
      old.layer !== layer ||
      old.normal[axis] !== sign ||
      Math.abs(old.point[axis] - point[axis]) > 0.0001
    )
      continue;
    if (layer && old.open && point.distanceToSquared(old.point) < (layer === 'lime' ? 0.21 : 0.09) ** 2) {
      // The broken patch cannot transfer its full load to an intact lip.
      lip = layer === 'lime';
      break;
    }
    // A trail of taps cannot carry one patch's wear down the entire wall.
    const origin = old.anchor ?? old.point,
      d = point.distanceToSquared(origin);
    if (d < distance) {
      index = old.index;
      distance = d;
      anchor = origin;
    }
  }
  return layer
    ? { normal, point, index, axis, layer, native: true, anchor, lip }
    : { normal, point, index, axis };
}

// Bed and head joints are cut into the mesh, not just drawn onto a bowl.
// Coordinates match the running bond in sideScars, including negative Z.
function masonry(x, y, grit, stamp) {
  const row = Math.floor(y / course),
    along = x + 0.04 + row * brick * 0.5,
    col = Math.floor(along / brick);
  const joint = Math.min(
    course * 0.5 - Math.abs(y - (row + 0.5) * course),
    brick * 0.5 - Math.abs(along - (col + 0.5) * brick),
  );
  const edge = clamp((0.009 + 0.002 * grit - joint) / 0.006);
  let depth = 0.026 + 0.008 * edge + 0.0014 * grit;
  // Later blows spall one brick, not the whole course or the opposite skin.
  if (stamp.level >= 5 && row === stamp.row && col === stamp.col)
    depth += clamp((joint - 0.004) * 115) * (0.031 + 0.004 * grit);
  return depth;
}

// A fixed world-space field keeps chips irregular without producing a
// periodic crosshatch in grazing light. Both sides of a seam sample it.
function grain(i, j) {
  let h = Math.imul(i, 73856093) ^ Math.imul(j, 19349663);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  return (h ^ (h >>> 15)) / 2147483648;
}
function aggregate(a, b) {
  const x = a * 68,
    y = b * 68,
    i = Math.floor(x),
    j = Math.floor(y),
    u = x - i,
    v = y - j;
  return (
    (1 - v) * ((1 - u) * grain(i, j) + u * grain(i + 1, j)) +
    v * ((1 - u) * grain(i, j + 1) + u * grain(i + 1, j + 1))
  );
}

function erode({ axis, u, v }, a, b, stamp) {
  const { point, r, phase, level } = stamp;
  const x = (a - point[u]) / r,
    y = (b - point[v]) / r;
  if (x * x + y * y > 1.96) return 0;
  const angle = Math.atan2(y, x) + phase;
  const grit = aggregate(a, b);
  const edge =
    1 +
    0.14 * Math.sin(5 * angle) +
    0.09 * Math.cos(9 * angle + phase) +
    0.07 * Math.sin(19 * angle) +
    0.09 * grit;
  let d = Math.hypot(x, y) / edge;
  if (stamp.layer) {
    if (stamp.kerf) {
      const along = stamp.kerf[u] * x + stamp.kerf[v] * y,
        across = stamp.kerf[u] * y - stamp.kerf[v] * x;
      d = Math.hypot(along, across * 6.8) / (0.89 + 0.11 * edge + 0.055 * Math.sin(along * 56));
    } else if (stamp.tool === 'drill') d = Math.hypot(x, y) / (0.94 + 0.06 * edge);
    else if (stamp.tool === 'axe' || stamp.tool === 'pry') {
      // The face lattice rotates at a corner. Keep the blade upright on
      // either wall and the pry teeth below the flake they lever away.
      const across = axis === 'x' ? y : x,
        along = axis === 'x' ? x : y;
      if (stamp.tool === 'axe') {
        const bevel = (across + 0.2 * along) * (3.65 - 1.65 * stamp.wear);
        d = Math.hypot(bevel, 0.9 * along) / (0.86 + 0.14 * edge + 0.065 * grit);
      } else {
        const fan = Math.hypot(across / Math.max(0.16, 0.5 + 0.42 * along), (along - 0.17) * 1.16);
        const teeth = Math.hypot((Math.abs(across) - 0.125) * 10, (along + 0.6) * 2.25);
        d = Math.min(fan / (0.59 + 0.41 * edge), teeth);
      }
    }
  }
  if (d >= 1) return 0;
  if (stamp.layer) {
    // Separate paint, chalk and sand. At breakthrough the ragged haunch
    // continues down to the back skin, rather than drawing a brick there.
    const { wear, open, thickness } = stamp;
    const peel = 0.083 * clamp((1 - d) * 17);
    const lime = (0.09 + 0.38 * wear) * clamp((0.89 - d) * 12);
    const bed = (open ? 1 : 0.91 * wear) * clamp((0.79 + 0.042 * grit - d) * 5.7);
    return thickness * Math.max(peel, lime * (1 + 0.17 * grit), bed);
  }
  const paint = (0.004 + 0.001 * grit) * clamp((1 - d) * 16);
  const coat = (level === 1 ? 0.013 : 0.019) + 0.002 * grit;
  const depth = Math.max(paint, coat * clamp((0.87 + 0.035 * grit - d) * 15));
  if (level < 3 || d > 0.82) return depth;
  const bed = axis === 'z' ? masonry(a, b, grit, stamp) : masonry(b, a, grit, stamp);
  return Math.max(depth, bed * clamp((0.77 + 0.045 * grit - d) * 28));
}

// Use the same world lattice either side of a join. Store the maximum cut
// once per sample; a new impact only has to visit its own footprint.
function lattice(lo, hi) {
  const data = [lo];
  for (let i = Math.ceil(lo / step); i * step < hi - 0.0001; i++)
    if (i * step > lo + 0.0001) data.push(i * step);
  data.push(hi);
  return data;
}

function panelFor(part) {
  const original = part.mesh.geometry,
    { min, max } = part.box;
  const layer = mineralLayer(part),
    thin = layer && thinAxis(part.box);
  const grid = axes.map((k) => lattice(min[k], max[k])),
    faces = new Map();
  const { position, normal } = original.attributes;
  const p = new T.Vector3(),
    n = new T.Vector3();
  for (let j = 0; j < position.count; j++) {
    n.fromBufferAttribute(normal, j);
    p.fromBufferAttribute(position, j);
    const i = axes.findIndex((k) => Math.abs(n[k]) > 0.999);
    if (i < 0) continue; // Ignore the submillimetre bevel strips on kitchen grout.
    const axis = axes[i],
      sign = Math.sign(n[axis]);
    const code = sign * (i + 1),
      a = (i + 1) % 3,
      b = (i + 2) % 3,
      u = axes[a],
      v = axes[b];
    if (!faces.has(code)) {
      const cols = new Uint8Array(grid[a].length),
        rows = new Uint8Array(grid[b].length);
      cols[0] = cols[cols.length - 1] = rows[0] = rows[rows.length - 1] = 1;
      faces.set(code, { code, axis, sign, a, b, u, v, cols, rows, corners: [] });
    }
    faces.get(code).corners[+(2 * p[u] > min[u] + max[u]) + 2 * (2 * p[v] > min[v] + max[v])] = j;
  }
  if (thin) {
    // Register both grids so the back and front close on identical samples.
    const code = axes.indexOf(thin) + 1,
      front = faces.get(code),
      back = faces.get(-code);
    back.cols = front.cols;
    back.rows = front.rows;
  }
  return { original, grid, faces, thin };
}

function chip({ faces, grid }, code, stamp) {
  const face = faces.get(code),
    { a, b, u, v, cols, rows } = face;
  const us = grid[a],
    vs = grid[b],
    w = us.length,
    h = vs.length;
  const depth = (face.depth ??= new Float32Array(w * h));
  const { point, r } = stamp;
  let changed = false;
  for (let j = 0; j < h; j++) {
    if (Math.abs(vs[j] - point[v]) > 1.4 * r) continue;
    for (let i = 0; i < w; i++) {
      if (Math.abs(us[i] - point[u]) > 1.4 * r) continue;
      const k = j * w + i,
        value = Math.fround(erode(face, us[i], vs[j], stamp));
      if (value <= depth[k]) continue;
      depth[k] = value;
      changed = true;
      cols.fill(1, Math.max(0, i - 1), i + 2);
      rows.fill(1, Math.max(0, j - 1), j + 2);
      // Fold the return face back with the cut. Leaving its old rectangle
      // standing produces a paper-thin fin when looking along a panel seam.
      if (i === 0 || i === w - 1) faces.get((i ? 1 : -1) * (a + 1)).cols.fill(1, Math.max(0, j - 1), j + 2);
      if (j === 0 || j === h - 1) faces.get((j ? 1 : -1) * (b + 1)).rows.fill(1, Math.max(0, i - 1), i + 2);
    }
  }
  return changed;
}

function active(mask) {
  const indices = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) indices.push(i);
  return indices;
}

function remesh(part, panel) {
  const { original, faces, grid, thin } = panel,
    { uv } = original.attributes,
    { min, max } = part.box;
  const plane = axes.indexOf(thin) + 1,
    front = faces.get(plane),
    back = faces.get(-plane);
  let count = 0,
    triangles = 0;
  for (const f of faces.values()) {
    f.us = active(f.cols);
    f.vs = active(f.rows);
    count += f.us.length * f.vs.length;
    triangles += 2 * (f.us.length - 1) * (f.vs.length - 1);
  }
  const vertices = new Float32Array(3 * count),
    texels = new Float32Array(2 * count),
    codes = new Int8Array(count);
  const indices = thin || count > 65535 ? new Uint32Array(3 * triangles) : new Uint16Array(3 * triangles);
  const open = thin && new Uint8Array(count);
  const point = new T.Vector3();
  let k = 0,
    t = 0;
  for (const { axis, u, v, a, b, sign, depth, code, us, vs, corners } of faces.values()) {
    const xs = grid[a],
      ys = grid[b],
      start = k;
    const left = faces.get(-a - 1),
      right = faces.get(a + 1),
      bottom = faces.get(-b - 1),
      top = faces.get(b + 1);
    const row = sign > 0 ? (left.rows.length - 1) * left.cols.length : 0,
      col = sign > 0 ? bottom.cols.length - 1 : 0;
    const [o, e, n] = corners;
    const s = uv.getX(o),
      d = uv.getY(o),
      sx = uv.getX(e) - s,
      sy = uv.getX(n) - s,
      dx = uv.getY(e) - d,
      dy = uv.getY(n) - d;
    for (const j of vs)
      for (const i of us) {
        const x = xs[i],
          y = ys[j],
          fx = (x - min[u]) / (max[u] - min[u]),
          fy = (y - min[v]) / (max[v] - min[v]);
        if (thin) {
          point[axis] = (sign > 0 ? max : min)[axis];
          point[u] = x;
          point[v] = y;
          // Return faces share the corresponding boundary sample of the sheet.
          const width = front.cols.length;
          const cell =
            axis === thin
              ? j * width + i
              : u === thin
                ? (sign > 0 ? front.rows.length - 1 : 0) * width + j
                : i * width + (sign > 0 ? width - 1 : 0);
          const lo = min[thin] + (back.depth?.[cell] ?? 0),
            hi = max[thin] - (front.depth?.[cell] ?? 0);
          if (hi - lo < 0.00001) {
            point[thin] = Math.min(max[thin], lo);
            open[k] = 1;
            panel.open = true;
          } else point[thin] = point[thin] === max[thin] ? hi : lo;
        } else {
          point[axis] = (sign > 0 ? max : min)[axis] - sign * (depth?.[j * xs.length + i] ?? 0);
          point[u] =
            x +
            (left.depth?.[row + j] ?? 0) * clamp(1 - (x - min[u]) / 0.08) -
            (right.depth?.[row + j] ?? 0) * clamp(1 - (max[u] - x) / 0.08);
          point[v] =
            y +
            (bottom.depth?.[i * bottom.cols.length + col] ?? 0) * clamp(1 - (y - min[v]) / 0.08) -
            (top.depth?.[i * top.cols.length + col] ?? 0) * clamp(1 - (max[v] - y) / 0.08);
        }
        point.toArray(vertices, 3 * k);
        texels[2 * k] = s + sx * fx + sy * fy;
        texels[2 * k + 1] = d + dx * fx + dy * fy;
        codes[k++] = code;
      }
    for (let j = 1; j < vs.length; j++)
      for (let i = 1; i < us.length; i++) {
        const c = start + j * us.length + i,
          p = c - us.length - 1,
          q = p + 1,
          r = c - 1;
        // Omit both skins inside the aperture. On the four returns, omit
        // just the triangles with a collapsed edge (important for trimesh).
        if (!thin || !(axis === thin ? open[p] && open[q] && open[c] : open[u === thin ? p : c])) {
          indices[t++] = p;
          indices[t++] = sign > 0 ? q : c;
          indices[t++] = sign > 0 ? c : q;
        }
        if (!thin || !(axis === thin ? open[p] && open[r] && open[c] : open[u === thin ? c : p])) {
          indices[t++] = p;
          indices[t++] = sign > 0 ? c : r;
          indices[t++] = sign > 0 ? r : c;
        }
      }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.BufferAttribute(vertices, 3));
  g.setAttribute('uv', new T.BufferAttribute(texels, 2));
  g.setAttribute('wallFace', new T.BufferAttribute(codes, 1));
  g.setAttribute('partId', new T.BufferAttribute(new Uint16Array(count).fill(part.index), 1));
  g.setAttribute('outside', new T.BufferAttribute(new Uint8Array(count).fill(1), 1));
  g.setIndex(new T.BufferAttribute(indices.subarray(0, t), 1));
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

// The face grid spans the whole panel, including undamaged stretches
// between distant cuts. Join only consecutive, complete, level quads in
// one row. Keep the visual mesh, chipped rims and single triangles at the
// edge of a hole exactly as remesh emitted them.
export function collisionIndices(g, thin) {
  const src = g.index.array, dst = new Uint32Array(src.length);
  const code = g.attributes.wallFace.array, xyz = g.attributes.position.array;
  const axis = axes.indexOf(thin);
  let end = 0, right = -1;
  for (let i = 0; i < src.length;) {
    const p = src[i];
    if (Math.abs(code[p]) !== axis + 1 || src[i + 3] !== p) {
      right = -1;
      dst[end++] = src[i++];
      dst[end++] = src[i++];
      dst[end++] = src[i++];
      continue;
    }
    // Positive faces use p,q,c / p,c,r. Negative faces wind backwards.
    const q = code[p] > 0 ? 1 : 2, c = 3 - q;
    const depth = xyz[3 * p + axis];
    const flat = xyz[3 * src[i + q] + axis] === depth &&
      xyz[3 * src[i + c] + axis] === depth && xyz[3 * src[i + 3 + c] + axis] === depth;
    if (flat && p === right) {
      dst[end - 6 + q] = src[i + q];
      dst[end - 6 + c] = dst[end - 3 + q] = src[i + c];
    } else {
      for (let j = 0; j < 6; j++) dst[end++] = src[i + j];
    }
    right = flat ? src[i + q] : -1;
    i += 6;
  }
  return dst.subarray(0, end);
}

export function createPlaster(parts, marks) {
  const walls = parts.filter((p) => p?.apartment && (p.role === 'wall' || mineralLayer(p))),
    panels = new Map(),
    dirty = new Set();
  function mark(hit) {
    const level = Math.min(5, hit.stage);
    const {
      point,
      axis,
      normal,
      index,
      layer,
      open = level >= 3,
      wear = Math.min(1, level / 3),
    } = hit.plaster;
    const sign = normal[axis],
      code = sign * (axes.indexOf(axis) + 1);
    const r = !layer
      ? radius(level)
      : hit.cut
        ? hit.cut.radius * (hit.tool === 'saw' ? 1.17 : 1.62)
        : (layer === 'lime' ? 0.14 : layer === 'screed' ? 0.088 : 0.071) * (0.33 + 0.67 * wear);
    const reach = r * 2.22;
    const x = axis === 'x' ? point.z : point.x,
      y = axis === 'y' ? point.z : point.y;
    const row = Math.floor(y / course),
      col = Math.floor((x + 0.04 + row * brick * 0.5) / brick);
    const stamp = {
      point,
      r,
      level,
      row,
      col,
      layer,
      open,
      wear,
      tool: hit.tool,
      phase: index * 2.399 + point[axis] * 0.37,
    };
    if (hit.localKerf) {
      const line = hit.localKerf.clone().projectOnPlane(normal);
      if (line.lengthSq() < 0.001) line[axes[(axes.indexOf(axis) + 1) % 3]] = 1;
      stamp.kerf = line.normalize();
    }
    hit.plaster.radius = r;
    hit.plaster.brick = !layer && level >= 3;
    // On undo the physics snapshot is already at the end of the history.
    // Reapply older marks to their original panels, even if now fragmented.
    const prior = hit.plaster.panels;
    if (!prior) hit.plaster.panels = [];
    for (const p of prior ?? walls) {
      if (
        !prior &&
        (p.loose ||
          mineralLayer(p) !== layer ||
          (layer && thinAxis(p.box) !== axis) ||
          Math.abs((sign > 0 ? p.box.max : p.box.min)[axis] - point[axis]) > 0.0001)
      )
        continue;
      const distance = p.box.distanceToPoint(point);
      if (distance > reach) continue;
      if (!prior) hit.plaster.panels.push(p);
      marks.add({
        ...hit,
        piece: p.index,
        id: p.id,
        localPoint: point,
        localNormal: normal,
        axis: !layer || layer === 'lime' ? 3 : 0,
        reach,
      });
      if (p.loose || distance > r * 1.4) continue;
      if (layer) stamp.thickness = p.box.max[axis] - p.box.min[axis];
      if (!panels.has(p)) panels.set(p, panelFor(p));
      if (chip(panels.get(p), code, stamp)) dirty.add(p);
    }
  }
  function flush() {
    for (const p of dirty) {
      const panel = panels.get(p);
      if (p.mesh.geometry !== panel.original) p.mesh.geometry.dispose();
      p.mesh.geometry = remesh(p, panel);
      if (panel.open) p.onRemesh?.(p.mesh.geometry, panel.thin);
    }
    dirty.clear();
  }
  function clear() {
    for (const [p, { original }] of panels) {
      if (p.mesh.geometry !== original) p.mesh.geometry.dispose();
      p.mesh.geometry = original;
    }
    dirty.clear();
    panels.clear();
  }
  return { mark, flush, clear };
}
