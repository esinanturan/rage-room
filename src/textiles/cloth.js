// Vite inlines the small kernel into the same local chunk as the solver.
// Node's offline tests load those same bytes directly, without a web server.
const url = new URL('./cloth.wasm?inline', import.meta.url);
const module = await WebAssembly.compile(
  url.protocol === 'file:'
    ? process.getBuiltinModule('node:fs').readFileSync(url)
    : await (await fetch(url)).arrayBuffer(),
);

// Allocate once, before publishing typed views. Growing memory later would
// invalidate every BufferAttribute bound to it, including saved undo states.
function allocate(...layout) {
  const api = new WebAssembly.Instance(module).exports;
  let end = api.__heap_base.value;
  const offsets = layout.map(([Type, length]) => {
    const start = Math.ceil(end / 8) * 8;
    end = start + length * Type.BYTES_PER_ELEMENT;
    return start;
  });
  const pages = Math.ceil((end - api.memory.buffer.byteLength) / 65536);
  if (pages > 0) api.memory.grow(pages);
  return [api, ...layout.map(([Type, length], i) => new Type(api.memory.buffer, offsets[i], length))];
}
function storeBox(data, i, box) {
  box.min.toArray(data, 6 * i);
  box.max.toArray(data, 6 * i + 3);
}

const maxRails = 32, railStride = 44, movingStride = railStride + 18;
function storeRail(data, at, { reach, box, inverse, to }) {
  reach.min.toArray(data, at);
  reach.max.toArray(data, at + 3);
  box.min.toArray(data, at + 6);
  box.max.toArray(data, at + 9);
  inverse.toArray(data, at + 12);
  to.toArray(data, at + 28);
}

// The GPU and the picker read directly from the fitted garment. Reserve
// space for broken supports without growing memory under a live attribute.
export function garment(count, capacity) {
  const [api, xyz, ids, weights, points, supports, bounds] = allocate(
    [Float32Array, 3 * count],
    [Uint16Array, 4 * count],
    [Float32Array, 4 * count],
    [Float64Array, 6 * capacity],
    [Float64Array, railStride * maxRails],
    [Float64Array, 6],
  );
  function fit(nodes, rails, box) {
    if (rails.length > maxRails) return false;
    for (let i = 0; i < nodes.length; i++) {
      const { p, motion } = nodes[i];
      p.toArray(points, 6 * i);
      motion.toArray(points, 6 * i + 3);
    }
    for (let i = 0; i < rails.length; i++) storeRail(supports, i * railStride, rails[i]);
    api.garment(xyz.byteOffset, count, ids.byteOffset, weights.byteOffset,
      points.byteOffset, supports.byteOffset, rails.length, bounds.byteOffset);
    box.min.fromArray(bounds);
    box.max.fromArray(bounds, 3);
    return true;
  }
  return { xyz, ids, weights, fit };
}

// A position and normal stream per grid, shared by Three, picks and physics.
export function quilt(nodes, cols, rows, w, rest, uv) {
  const layer = cols * rows,
    n = rest.count;
  const [api, xyz, normals, cell, u, v, poses, line, points, box, flat] = allocate(
    [Float32Array, 3 * n],
    [Float32Array, 3 * n],
    [Uint16Array, n],
    [Float32Array, n],
    [Float32Array, n],
    [Float64Array, 12 * nodes.length],
    [Float64Array, 12 * w],
    [Float64Array, 3 * nodes.length],
    [Float64Array, 6],
    [Int32Array, 2 * layer],
  );
  const h = nodes.length / w;
  for (let i = 0; i < n; i++) {
    const x = uv.getX(i) * (w - 1),
      y = uv.getY(i) * (h - 1),
      ix = Math.min(w - 2, x | 0),
      iy = Math.min(h - 2, y | 0);
    cell[i] = iy * w + ix;
    u[i] = x - ix;
    v[i] = y - iy;
  }
  function deform() {
    api.skin(
      xyz.byteOffset,
      n,
      cols,
      layer,
      w,
      cell.byteOffset,
      u.byteOffset,
      v.byteOffset,
      poses.byteOffset,
      line.byteOffset,
    );
  }
  // Panel pressure moves both skins even when the knots themselves sleep.
  // Sweep from the live mid-surface after all offsets, including knit-on-down.
  function fit(supports) {
    for (let i = 0; i < nodes.length; i++) nodes[i].p.toArray(points, 3 * i);
    for (const support of supports)
      if (!support.loose) {
        storeBox(box, 0, support.box);
        api.support(
          xyz.byteOffset,
          n,
          w,
          cell.byteOffset,
          u.byteOffset,
          v.byteOffset,
          points.byteOffset,
          box.byteOffset,
        );
      }
    api.clampFloor(xyz.byteOffset, n);
  }
  function shade(bounds, original) {
    const count = api.shade(
      xyz.byteOffset,
      normals.byteOffset,
      n,
      cols,
      rows,
      box.byteOffset,
      flat.byteOffset,
    );
    for (let k = 0; k < count; k++) {
      const i = flat[k];
      normals[3 * i] = original.getX(i);
      normals[3 * i + 1] = original.getY(i);
      normals[3 * i + 2] = original.getZ(i);
    }
    bounds.min.fromArray(box);
    bounds.max.fromArray(box, 3);
  }
  return { xyz, normals, poses, deform, fit, shade };
}

// One contiguous knot array per room. Only awake or neighbouring sheets
// enter a substep. Keep the intermediate states in this array for all four
// passes, except for towel wraps and oversized or custom supports.
export function clothSolver(sheets, obstacleCount, updateDeck) {
  const stride = 23,
    total = sheets.reduce((n, s) => n + s.nodes.length, 0),
    links = sheets.reduce((n, s) => n + s.links.length, 0),
    tailored = sheets.reduce((n, s) => n + (s.tailored ? s.nodes.length : 0), 0);
  const [api, points, meta, yarns, bins, boxes, seams, supports] = allocate(
    [Float64Array, stride * total],
    [Int32Array, 4 * sheets.length],
    [Float64Array, 3 * links],
    [Int32Array, 16384],
    [Float64Array, 6 * (obstacleCount + sheets.length)],
    [Int32Array, 4 * tailored],
    [Float64Array, tailored ? movingStride * maxRails : 0],
  );
  const ints = new Int32Array(points.buffer, points.byteOffset, 2 * points.length);
  const ids = new Int32Array(yarns.buffer, yarns.byteOffset, 2 * yarns.length);
  let cursor = 0, seam = 0,
    link = 0;
  for (let i = 0; i < sheets.length; i++) {
    const s = sheets[i];
    meta[4 * i] = cursor;
    s.address = points.byteOffset + 8 * cursor * stride;
    s.linkAddress = yarns.byteOffset + 24 * link;
    s.linkCount = s.links.length;
    for (const l of s.links) {
      ids[6 * link] = cursor + l.i;
      ids[6 * link + 1] = cursor + l.j;
      yarns[3 * link + 1] = l.span ? -l.k : l.k;
      yarns[3 * link + 2] = l.length;
      link++;
    }
    s.links = null;
    for (const n of s.nodes) {
      const at = (n.at = cursor++ * stride);
      n.bind.toArray(points, at + 6);
      points[at + 18] = n.radius;
      ints[2 * at + 40] = i;
      ints[2 * at + 41] = n.x;
      ints[2 * at + 42] = n.y;
    }
    // Preserve node order and weft-before-warp, since each edge projects
    // its endpoints in place. The topology is fixed even after a cut.
    if (s.tailored) {
      s.seamAddress = seams.byteOffset + 4 * seam;
      const first = seam;
      for (const n of s.nodes)
        for (const m of [n.weft, n.warp]) if (m) {
          seams[seam++] = n.at / stride;
          seams[seam++] = m.at / stride;
        }
      s.seamCount = (seam - first) / 2;
    }
    meta[4 * i + 1] = cursor;
    s.flags =
      (s.tailored ? 4 : 0) | (s.article ? 8 : 0) | (s.pattern ? 16 : 0) | (s.part.role === 'duvet' ? 32 : 0);
  }
  function pack(s) {
    for (const { at, p, old, free } of s.nodes) {
      points[at] = p.x;
      points[at + 1] = p.y;
      points[at + 2] = p.z;
      points[at + 3] = old.x;
      points[at + 4] = old.y;
      points[at + 5] = old.z;
      ints[2 * at + 43] = +free;
    }
  }
  function unpack(s) {
    for (const { at, p, old } of s.nodes) {
      p.set(points[at], points[at + 1], points[at + 2]);
      old.set(points[at + 3], points[at + 4], points[at + 5]);
    }
  }
  function predict(bounds, fall) {
    // Before the obstacle list is filled its first slot is scratch space.
    storeBox(boxes, 0, bounds.makeEmpty());
    for (const s of sheets)
      if (s.awake) {
        pack(s);
        api.predict(s.address, s.nodes.length, s.drag, fall, boxes.byteOffset);
      }
    bounds.min.fromArray(boxes);
    bounds.max.fromArray(boxes, 3);
  }
  function constrain(bounds, near, held, hand, moving) {
    let radius = 0.018;
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i],
        inRange = s.awake || bounds.intersectsBox(s.part.mesh.geometry.boundingBox);
      meta[4 * i + 2] =
        s.flags | (inRange ? 1 : 0) | (s.awake ? 2 : 0) | (s.sliding ? 64 : 0) | (moving === s ? 128 : 0);
      meta[4 * i + 3] = 0;
      if (!inRange) continue;
      radius = Math.max(radius, s.range);
      if (!s.awake) pack(s);
    }
    for (let i = 0; i < near.length; i++) storeBox(boxes, i, near[i]);
    for (let pass = 0; pass < 4; pass++) {
      if (held?.sheet)
        for (const { n, offset, weight } of held.grip)
          if (n.free) {
            const k = n.at;
            points[k] += (hand.x + offset.x - points[k]) * weight;
            points[k + 1] += (hand.y + offset.y - points[k + 1]) * weight;
            points[k + 2] += (hand.z + offset.z - points[k + 2]) * weight;
          }
      for (const s of sheets) if (s.awake) api.relax(points.byteOffset, s.linkAddress, s.linkCount, pass % 2);
      if (pass === 2)
        api.separate(points.byteOffset, meta.byteOffset, sheets.length, bins.byteOffset, radius);
      for (const s of sheets)
        if (s.awake) {
          if (s.wrap) {
            unpack(s);
            s.wrap();
            pack(s);
          }
          if (!(pass & 1)) continue;
          const rails = s.tailored && s.bearing?.rails;
          const batched = rails && rails.length <= maxRails;
          if (batched) {
            for (let i = 0; i < rails.length; i++) {
              const rail = rails[i], at = i * movingStride;
              storeRail(supports, at, rail);
              rail.previousInverse.toArray(supports, at + railStride);
              supports[at + 60] = +(rail.previousInverse !== rail.inverse);
              supports[at + 61] = +(rail.part.role === 'seat');
            }
            api.fold(points.byteOffset, s.seamAddress, s.seamCount, supports.byteOffset, rails.length);
          } else if (s.bearing) {
            unpack(s);
            s.bearing.fold(s.nodes);
            pack(s);
          }
          api.collide(s.address, s.nodes.length, boxes.byteOffset, near.length);
          if (s.under?.length) {
            for (let i = 0; i < s.under.length; i++) storeBox(boxes, near.length + i, s.under[i]);
            api.collide(s.address, s.nodes.length, boxes.byteOffset + 48 * near.length, s.under.length);
          }
          if (batched) {
            api.chair(s.address, s.nodes.length, supports.byteOffset, rails.length, pass === 3);
          } else if (s.bearing) {
            unpack(s);
            for (const n of s.nodes) if (n.free) s.bearing.collide(n, true, pass === 3);
            pack(s);
          }
          if (pass === 3) api.friction(s.address, s.nodes.length);
          if (s.deck || pass === 3) unpack(s);
          if (s.deck) updateDeck(s);
        }
    }
    for (let i = 0; i < sheets.length; i++) sheets[i].disturbed = !!meta[4 * i + 3];
  }
  return { predict, constrain };
}
