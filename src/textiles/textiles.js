import * as T from 'three';
import { createRng } from '../util/rng.js';
import { prepareDrapes } from './drapes.js';
import { createRug } from './rug.js';
import { refine, refinedGeometry } from '../render/refine.js';
import { stitch } from './cloth-net.js';

// Only an actual mounting can fail. A slit through a blanket, however wide,
// never creates a rigid falling shell over the timber underneath it.
export function textileRelease(batch, p, hit, out) {
  if (!p.study) return;
  if (p.drape) {
    out.delete(p);
    return;
  }
  if (!p.loose && (p.weave === 'foam' || p.weave === 'down')) {
    const power = hit.tool === 'mallet' ? 2 : 1;
    if ((hit.textileLoad ?? hit.stage * power) >= (p.weave === 'down' ? 3 : 4)) {
      out.add(p);
      hit.effect = p.weave === 'down' ? 'Cushion freed' : 'Upholstery torn loose';
    }
  }
  if (!out.has(p)) return;
  if (p.profile === 'chair' && p.role === 'seat' && p.kind === 'wood') {
    for (const q of batch) if (!q.loose && q.role === 'seat' && q.weave === 'foam') out.add(q);
  }
  if (p.profile === 'sofa' && p.role === 'frame' && p.kind === 'wood') {
    for (const q of batch) if (!q.loose && q.weave === 'foam' && q.bay === p.bay) out.add(q);
  }
}

// These parts have their own continuous mesh. A contact belongs to the cloth at
// that point, not to a room-space grid cell or the entire metre-wide cushion.
export function weaveOf({ profile, kind, role }) {
  if (kind !== 'fabric') return;
  if (role === 'rug' || role === 'bathMat') return 'pile';
  if (role === 'duvet' || role === 'cushion' || profile === 'pillow') return 'down';
  if (profile === 'sofa' || role === 'mattress' || (profile === 'chair' && role === 'seat')) return 'foam';
  if (profile === 'cloth' && role !== 'hamper' && role !== 'shopper' && role !== 'webbing') return 'sheet';
}

// Work in metres on the original weave. Keep the centreline fixed
// as a cut grows: rebuilding the pile must never sew a hole back up.
const cuts = {
  saw: { reach: 0.095, kick: 1.18 },
  drill: { reach: 0.031, kick: 0.16 },
  pry: { reach: 0.085, kick: 1.32 },
};
const deepCut = (p) => p.weave === 'foam' || p.weave === 'down' || p.role === 'bedding';
// The coverlet draws farther back than the baffles, and the foam holds its
// shape. Leave each material visible around the next, narrower opening.
const bedCuts = {
  bedding: { width: 0.139, length: 0.407, pull: 0.053, kick: 1.65 },
  duvet: { width: 0.109, length: 0.362, pull: 0.042, kick: 1.54 },
  mattress: { width: 0.077, length: 0.322, pull: 0.017, kick: 1.31 },
};
const sawWidth = (p, stage) =>
  (bedCuts[p.role]?.width ?? (deepCut(p) ? 0.041 : p.weave === 'pile' ? 0.027 : 0.018)) + 0.011 * (stage - 1);
function opening(tool, stage, narrow, p) {
  const cut = cuts[tool];
  if (!cut) return;
  const drill = tool === 'drill',
    saw = tool === 'saw',
    pry = tool === 'pry';
  const width = drill ? 0.017 + 0.003 * stage : saw ? sawWidth(p, stage) : 0.023 + 0.005 * stage;
  const bed = saw && bedCuts[p.role];
  const length = drill
    ? width
    : (saw ? (bed?.length ?? (deepCut(p) ? 0.209 : 0.14)) + 0.044 * (stage - 1) : 0.058 + 0.014 * stage) *
      (narrow ? 0.72 : 1);
  // Teeth wander, then catch and rip out small scallops of yarn. Keep the
  // profile fixed in metres so the next pulse widens the same path.
  const axis = (y) =>
    pry
      ? 0.48 * Math.abs(y)
      : bed
        ? 0.009 * Math.sin(52 * y) + 0.005 * Math.sin(139 * y)
        : saw
          ? 0.0036 * Math.sin(113 * y) + 0.0022 * Math.sin(331 * y)
          : 0;
  function distanceSq(x, y) {
    if (
      Math.abs(y) > (bed ? length : 2 * length) ||
      (saw && Math.abs(x) > 1.25 * width + (bed ? 0.014 : 0.006))
    )
      return Infinity;
    const bank = bed
      ? width * (1 + 0.15 * Math.sin(71 * y) + 0.085 * Math.sin(173 * y))
      : saw
        ? width * (1 + 0.13 * Math.sin(173 * y) + 0.085 * Math.sin(419 * y))
        : width;
    return ((x - axis(y)) / bank) ** 2 + (y / length) ** 2;
  }
  return { tool, width, length, axis, distanceSq, bed, kick: bed?.kick ?? cut.kick, short: drill };
}

export function seamAt(hit, hits) {
  const local = hit.study && hit.weave === 'sheet' && hit.role !== 'curtain' && hit.role !== 'bedding';
  const cut = cuts[hit.tool],
    normal = (cut && hit.paintNormal) || hit.localNormal;
  let closest = Math.min(local ? 0.05 : hit.study ? 0.1 : 0.14, cut?.reach ?? Infinity) ** 2,
    anchor,
    load = 0;
  for (const h of hits) {
    // A bore beside a saw slit starts its own hole, not a replacement slit.
    if (h.piece !== hit.piece || !h.seam || cuts[h.tool] !== cut || h.seam.normal.dot(normal) < 0.48)
      continue;
    if (
      local &&
      Math.abs(h.seam.normal.dot(hit.localPoint) - h.seam.normal.dot(h.seam.origin)) >
        (hit.role === 'foldedTowel' ? 0.0085 : 0.0165)
    )
      continue;
    const d = h.seam.origin.distanceToSquared(hit.localPoint);
    // A fresh track beside the slot must cut under the teeth, not spend a
    // pulse widening a parallel track which cannot reach this stitch.
    if (cut === cuts.saw && d > (sawWidth(hit, Math.min(5, h.textileLoad ?? h.stage)) + 0.013) ** 2) continue;
    if (d < closest) {
      closest = d;
      anchor = h.seam;
      load = 0;
    }
    if (anchor === h.seam) load = Math.max(load, h.textileLoad ?? h.stage);
  }
  if (hit.study) hit.textileLoad = load + (hit.tool === 'mallet' ? 2 : 1);
  return (
    anchor ?? {
      origin: hit.localPoint,
      normal: hit.weave === 'pile' ? new T.Vector3(0, 1, 0) : normal,
      index: hit.ordinal ?? hits.length,
    }
  );
}

export const seamRadius = (stage) => 0.045 + 0.047 * Math.min(5, stage);

// The printed pattern is fixed even as the garment moves. Decode each
// stitch once, retaining double precision at the boundary of a cut.
function garmentPattern(p, uv) {
  if (!uv || (p.study !== 'shirt' && p.study !== 'jeans')) return;
  const coords = new Float64Array(3 * uv.count),
    v = new T.Vector3();
  for (let i = 0; i < uv.count; i++) {
    stitch(uv, i, v);
    v.toArray(coords, 3 * i);
  }
  return coords;
}

// The outer face and the inside of the loose knit are both indexed. Remove
// only triangles crossed by the slit. Picking and shadow depth see the same gap.
function slit(p, patch, indices, rim, classified, coords) {
  const g = p.mesh.geometry,
    { fibreRest: rest, uv } = g.attributes,
    index = g.index;
  const { origin, normal, tangent, along, radius, depth, cut, slope = 0 } = patch;
  const center = new T.Vector3(),
    corner = new T.Vector3();
  // Match front and reverse in material space through the depth of the
  // eiderdown. On a shirt, keep a nearby cuff out of a tear in the body.
  const tailored = !!coords;
  const saw = cut?.tool === 'saw';
  const mapped =
    p.study &&
    uv &&
    (tailored || (!saw && p.role === 'duvet') || p.role === 'bathTowel' || p.role === 'curtain');
  const at = new T.Vector3();
  function pattern(i, v) {
    if (tailored) v.fromArray(coords, 3 * i);
    else v.set(uv.getX(i), uv.getY(i), 0);
    return v;
  }
  let width, length;
  if (mapped) {
    let nearest,
      dist = Infinity;
    for (const i of indices) {
      const d = corner.fromBufferAttribute(rest, i).distanceToSquared(origin);
      if (d < dist) {
        nearest = i;
        dist = d;
      }
    }
    pattern(nearest, at);
    if (tailored) {
      width = at.z ? 0.14 : p.study === 'shirt' ? 0.32 : 0.23;
      length = at.z ? 0.64 : p.study === 'shirt' ? 1.42 : 1.26;
    } else if (p.role === 'duvet') {
      width = 1.9;
      length = 1.78;
    } else if (p.role === 'bathTowel') {
      width = 0.49;
      length = 1.19;
    } else {
      width = Math.max(p.size.x, p.size.z);
      length = p.size.y;
    }
  }
  function inside(x, y) {
    if (cut) return cut.distanceSq(x, y) < 1;
    x /= radius;
    y /= radius;
    const bend = mapped ? 0.012 * Math.sin(y * 89) : 0.26 * y + 0.029 * Math.sin(y * 17);
    return (x + bend) ** 2 * 15 + y * y < 0.55;
  }
  // A coarse fold can cover an entire drill bit between three vertices.
  // Always remove the actual contact face, even if its centroid lies outside.
  const face = cut && new T.Triangle(),
    contact = patch.contact ?? origin;
  // Dense fabric can put thousands of neighbours within 15 cm of a
  // contact. Only a face within 10 microns on every axis can contain it.
  function touches(a, b, c) {
    face.setFromAttributeAndIndices(rest, a, b, c);
    const x = contact.x, y = contact.y, z = contact.z;
    const { a: u, b: v, c: w } = face;
    if (x < Math.min(u.x, v.x, w.x) - 1e-5 || x > Math.max(u.x, v.x, w.x) + 1e-5 ||
        y < Math.min(u.y, v.y, w.y) - 1e-5 || y > Math.max(u.y, v.y, w.y) + 1e-5 ||
        z < Math.min(u.z, v.z, w.z) - 1e-5 || z > Math.max(u.z, v.z, w.z) + 1e-5) return false;
    return face.closestPointToPoint(contact, corner).distanceToSquared(contact) < 1e-10;
  }
  // Keep only edges shared by a lost face and a surviving neighbour. A
  // later cut across an old bank removes its thread roots as well.
  const edges = saw || rim.size ? new Set() : null,
    n = rest.count;
  const key = (a, b) => (a < b ? a * n + b : b * n + a);
  function toggle(a, b) {
    const k = key(a, b);
    if (!edges.delete(k)) edges.add(k);
  }
  const bedMarks = cut?.bed && classified,
    stuffed = saw && (p.weave === 'foam' || p.weave === 'down'),
    marks = classified || (saw && new Uint8Array(n));
  function crossed(v) {
    const z = v.dot(normal);
    return Math.abs(z) < depth && inside(v.dot(tangent), v.dot(along) - z * slope);
  }
  let write = 0;
  const count = Math.min(index.count, g.drawRange.count);
  for (let i = 0; i < count; i += 3) {
    const a = index.getX(i),
      b = index.getX(i + 1),
      c = index.getX(i + 2);
    let lost;
    // Both bed skins are densely sampled. Their stitches were classified
    // once with the pulse, not again for every adjacent triangle centroid.
    if (bedMarks) lost = (marks[a] | marks[b] | marks[c]) & 1;
    else if (coords) {
      const u = a * 3,
        v = b * 3,
        w = c * 3;
      lost =
        (coords[u + 2] + coords[v + 2] + coords[w + 2]) * (1 / 3) === at.z &&
        inside(
          ((coords[u] + coords[v] + coords[w]) * (1 / 3) - at.x) * width,
          ((coords[u + 1] + coords[v + 1] + coords[w + 1]) * (1 / 3) - at.y) * length,
        );
    } else if (mapped) {
      pattern(a, center)
        .add(pattern(b, corner))
        .add(pattern(c, corner))
        .multiplyScalar(1 / 3)
        .sub(at);
      const x = center.x * width,
        y = center.y * length;
      const cross = p.role === 'duvet' ? y : x,
        run = p.role === 'duvet' ? x : y;
      lost = center.z === 0 && inside(cross, run);
    } else if (stuffed && ((marks[a] | marks[b] | marks[c]) & 1)) lost = true;
    else {
      center
        .fromBufferAttribute(rest, a)
        .add(corner.fromBufferAttribute(rest, b))
        .add(corner.fromBufferAttribute(rest, c))
        .multiplyScalar(1 / 3)
        .sub(origin);
      lost = crossed(center);
    }
    if (
      lost ||
      (face &&
        (classified
          ? marks[a] & 2
          : corner.fromBufferAttribute(rest, a).distanceToSquared(contact) < 0.15 ** 2) &&
        touches(a, b, c))
    ) {
      if (edges) {
        toggle(a, b);
        toggle(b, c);
        toggle(c, a);
      }
      continue;
    }
    if (write !== i) {
      index.array[write] = a;
      index.array[write + 1] = b;
      index.array[write + 2] = c;
    }
    write += 3;
  }
  g.setDrawRange(0, write);
  if (write !== count) index.needsUpdate = true;
  if (!edges?.size) return;
  const changed = new Set();
  for (const k of edges)
    if (rim.has(k)) {
      changed.add(rim.get(k).index);
      rim.delete(k);
      edges.delete(k);
    }
  if (saw && edges.size) {
    if (classified) marks.fill(0);
    for (const k of edges) marks[Math.floor(k / n)] = marks[k % n] = 1;
    for (let i = 0; i < write; i += 3)
      for (let j = 0; j < 3; j++) {
        const a = index.array[i + j];
        if (!marks[a]) continue;
        const b = index.array[i + ((j + 1) % 3)];
        if (marks[b] && edges.has(key(a, b))) rim.set(key(a, b), { a, b, index: patch.index });
      }
    changed.add(patch.index);
  }
  return changed;
}

// Roll the printed skin back on itself. Share the profile at every stitch
// so the cut reads as a continuous torn hem, not a comb of loose triangles.
// Match the lining to the surviving reverse bank in the bar's projection:
// a vertical skirt would hang across the sight line on an oblique pass.
function cutBanks(p, patch, rim, colors, tex, yarn, fill) {
  const { position, normal, fibreRest: rest, uv } = p.mesh.geometry.attributes;
  const { origin, tangent, along, slope, cut, index } = patch;
  const foam = p.role === 'mattress',
    stuffed = p.role !== 'bedding';
  const stitches = new Map(),
    reverse = [],
    skin = p.mesh.material.color;
  const a = new T.Vector3(),
    b = new T.Vector3(),
    n = new T.Vector3(),
    v = new T.Vector3();
  const wool = new T.Color(0xfff3dc),
    core = new T.Color(foam ? 0xe2aa58 : 0xf3e5c7);
  const curl = [0, 0.28, 0.75, 1, 0.76, 0.44],
    turn = [0, -0.22, -0.17, 0.14, 0.57, 0.81];
  const light = [0.55, 0.94, 1.18, 0.96, 0.67, 0.48],
    depth = [0, 0.056, 0.13, 0.21, 0.52, 0.82, 1];
  const shade = [0.42, 1, 0.88, 0.76, 0.52, 0.32, 0.14];
  function stitchAt(i) {
    if (stitches.has(i)) return stitches.get(i);
    v.fromBufferAttribute(rest, i).sub(origin);
    const x = v.dot(tangent),
      y = v.dot(along) - slope * v.dot(patch.normal);
    const side = x < 0 ? -1 : 1,
      phase = 51 * y + 15 * x + side;
    const lobe = 0.5 + 0.5 * Math.sin(phase + 0.52 * Math.sin(91 * y));
    const tip = Math.max(0, 1 - (y / cut.length) ** 2);
    const rng = createRng(i + index * 911 + p.index * 43);
    const size = (foam ? 0.049 : 0.086) * (0.41 + 0.59 * tip) * (0.38 + 0.87 * lobe + 0.19 * rng());
    const u = uv?.getX(i) ?? 0,
      t = uv?.getY(i) ?? 0,
      offset = colors.length / 3;
    for (let k = 0; k < curl.length; k++) {
      const f = light[k] * (0.89 + 0.17 * rng());
      colors.push(skin.r * f, skin.g * f, skin.b * f);
      tex.push(u + side * size * k * 0.12, t + size * k * 0.05);
    }
    if (stuffed)
      for (let k = 0; k < depth.length; k++) {
        const c = k < 3 ? wool : core,
          f = shade[k] * (0.79 + 0.35 * rng());
        colors.push(c.r * f, c.g * f, c.b * f);
        tex.push(0, 0);
      }
    const s = {
      i,
      x,
      y,
      side,
      offset,
      size,
      loft: (foam ? 0.013 : 0.028) * (0.52 + lobe),
      sin: Math.sin(phase),
      cos: Math.cos(phase),
      back: patch.layer ? i >= patch.layer : normal.getY(i) < 0,
    };
    stitches.set(i, s);
    if (s.back) reverse.push(s);
    return s;
  }
  function connect(list, i, j, rows) {
    for (let k = 1; k < rows; k++, i++, j++) list.push(i, j, i + 1, i + 1, j, j + 1);
  }
  for (const edge of rim.values())
    if (edge.index === index) {
      const i = stitchAt(edge.a).offset,
        j = stitchAt(edge.b).offset;
      connect(yarn, i, j, curl.length);
      if (stuffed) connect(fill, i + curl.length, j + curl.length, depth.length);
    }
  const roots = Array.from(stitches.values());
  if (stuffed)
    for (const s of roots)
      if (!s.back) {
        // Do not stitch across a missing bank after a crossing cut.
        let best = 0.087 ** 2;
        for (const r of reverse) {
          const d = (s.x - r.x) ** 2 + (s.y - r.y) ** 2;
          if (d < best) {
            best = d;
            s.other = r.i;
          }
        }
      }
  return (attr, age, kick) => {
    const open = T.MathUtils.smoothstep(age, 0, 0.15);
    const sin = kick * Math.sin(57 * age),
      cos = kick * Math.cos(57 * age);
    for (const s of roots) {
      a.fromBufferAttribute(position, s.i);
      n.fromBufferAttribute(normal, s.i);
      const flick = sin * s.cos + cos * s.sin;
      const roll = s.size * (0.48 + 0.52 * open + 0.35 * flick),
        drag = s.size * (0.22 + 0.38 * open + 0.23 * flick);
      let k = s.offset;
      for (let j = 0; j < curl.length; j++) {
        v.copy(a)
          .addScaledVector(n, roll * curl[j])
          .addScaledVector(tangent, s.side * roll * turn[j])
          .addScaledVector(along, (-drag * j) / (curl.length - 1));
        attr.setXYZ(k++, v.x, v.y, v.z);
      }
      if (!stuffed) continue;
      if (s.other !== undefined) b.fromBufferAttribute(position, s.other);
      else b.copy(a).addScaledVector(n, s.back ? -0.018 : foam ? -0.065 : -0.038);
      for (let j = 0; j < depth.length; j++) {
        const crown = j === 1 ? 1 : j === 2 ? 0.41 : 0;
        const bulge = j === 0 || j === depth.length - 1 ? 0 : j === 2 ? 1 : j === 4 ? 0.44 : 0.67;
        v.lerpVectors(a, b, depth[j])
          .addScaledVector(n, crown * s.loft * (open + 0.36 * flick))
          .addScaledVector(tangent, -s.side * bulge * (0.008 + s.loft * 0.61));
        attr.setXYZ(k++, v.x, v.y, v.z);
      }
    }
  };
}

// The winding of the last intact face points each strip into the cut. The
// backing follows the two live endpoints, even when the blanket turns over.
// Neither the pulled yarn nor the batting spans the hole after it snaps.
function shreds(p, patch, rim, fibreMaterial) {
  const { position, normal, fibreRest: rest, uv } = p.mesh.geometry.attributes;
  const down = p.weave === 'down',
    stuffed = down || p.weave === 'foam';
  const { cut, stage, index } = patch,
    skin = p.mesh.material;
  const scraps = [],
    colors = [],
    tex = [],
    yarn = [],
    fill = [];
  const color = new T.Color(),
    a = new T.Vector3(),
    b = new T.Vector3(),
    n = new T.Vector3();
  const edge = new T.Vector3(),
    inside = new T.Vector3(),
    v = new T.Vector3();
  function strip(list, i) {
    for (let j = i; j < i + 6; j += 2) list.push(j, j + 1, j + 2, j + 2, j + 1, j + 3);
  }
  for (const [key, bank] of rim) {
    if (bank.index !== index) continue;
    const { a: i, b: j } = bank,
      rng = createRng(key + p.index * 911 + index * 131);
    const length = a.fromBufferAttribute(rest, i).distanceTo(b.fromBufferAttribute(rest, j));
    const count = Math.min(6, Math.max(1, Math.round(length * 96)));
    const offset = colors.length / 3,
      phase = rng() * 6.28;
    const release = 0.008 + 0.058 * rng(),
      width = Math.min(0.48 * cut.width, 0.007 + 0.003 * stage + 0.009 * rng());
    const crest = (down ? 0.033 : 0.012) * (0.35 + rng()) * (0.86 + 0.14 * stage);
    const depth = (down ? 0.045 : 0.088) * (0.6 + 0.4 * rng());
    scraps.push({
      i,
      j,
      offset,
      sin: Math.sin(phase),
      cos: Math.cos(phase),
      release,
      width,
      crest,
      depth,
      count,
      curl: rng() - 0.5,
    });
    for (let k = 0; k < count; k++) {
      strip(yarn, colors.length / 3);
      color.copy(skin.color).multiplyScalar(0.48 + 0.75 * rng());
      const u = uv?.getX(i) ?? 0,
        t = uv?.getY(i) ?? 0;
      for (let m = 0; m < 8; m++) {
        tex.push(u, t);
        colors.push(color.r, color.g, color.b);
      }
    }
    if (stuffed && !cut.bed) {
      strip(fill, colors.length / 3);
      color.setHex(down ? 0xfff5dc : 0xe6b974).multiplyScalar(0.72 + 0.35 * rng());
      for (const light of [0.27, 0.96, 0.63, 0.095])
        for (let k = 0; k < 2; k++) {
          colors.push(color.r * light, color.g * light, color.b * light);
          tex.push(0, 0);
        }
    }
  }
  if (!scraps.length) return;
  const banks = cut.bed && cutBanks(p, patch, rim, colors, tex, yarn, fill);
  const geometry = new T.BufferGeometry(),
    materials = [fibreMaterial(skin.map)];
  const attr = new T.BufferAttribute(new Float32Array(colors.length), 3).setUsage(T.DynamicDrawUsage);
  geometry.setAttribute('position', attr);
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(tex, 2));
  geometry.setIndex(stuffed ? yarn.concat(fill) : yarn);
  geometry.addGroup(0, yarn.length, 0);
  if (stuffed) {
    geometry.addGroup(yarn.length, fill.length, 1);
    materials.push(fibreMaterial());
  }
  const mesh = new T.Mesh(geometry, materials);
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  p.mesh.add(mesh);
  function draw(age) {
    const kick = Math.exp(-age * 7),
      wave = kick * Math.sin(62 * age),
      lag = kick * Math.cos(62 * age);
    for (const { i, j, offset, sin, cos, release, width, crest, depth, count, curl } of scraps) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, j);
      edge.subVectors(b, a).normalize();
      n.fromBufferAttribute(normal, i).add(v.fromBufferAttribute(normal, j)).normalize();
      inside.crossVectors(edge, n).normalize();
      const snap = T.MathUtils.smoothstep(age - release, 0, 0.041);
      const flick = wave * cos + lag * sin;
      let k = offset;
      for (let f = 0; f < count; f++) {
        const wide = f === 0 && curl > 0.22;
        const run = wide ? 0.047 : 0.015 + 0.024 * Math.abs(curl * 2),
          fan = 0.5 + curl - f / count;
        for (let m = 0; m < 4; m++) {
          const t = m / 3,
            r = (wide ? 0.0055 : 0.0014) * (1 - 0.84 * t);
          v.lerpVectors(a, b, (f + 0.5) / count)
            .addScaledVector(inside, t * ((1 - snap) * cut.width + snap * (0.006 + fan * 0.019)))
            .addScaledVector(n, t * snap * (run * (1.59 - 0.97 * t) + 0.033 * flick))
            .addScaledVector(edge, t * snap * (0.034 * fan + 0.016 * flick));
          v.y -= snap * 0.017 * t * t;
          v.addScaledVector(edge, -r);
          attr.setXYZ(k++, v.x, v.y, v.z);
          v.addScaledVector(edge, 2 * r);
          attr.setXYZ(k++, v.x, v.y, v.z);
        }
      }
      if (!stuffed || banks) continue;
      const bloom = T.MathUtils.smoothstep(age, release, 0.18 + release);
      for (let m = 0; m < 4; m++) {
        const x = m === 0 ? 0 : width * (0.4 + 0.6 * bloom) * (m === 1 ? 0.62 : m === 2 ? 1 : 0.46);
        const y = m === 0 ? 0 : m === 1 ? crest * (bloom + flick * 0.38) : -(m === 2 ? 0.29 : 1) * depth;
        v.copy(a).addScaledVector(inside, x).addScaledVector(n, y);
        attr.setXYZ(k++, v.x, v.y, v.z);
        v.copy(b).addScaledVector(inside, x).addScaledVector(n, y);
        attr.setXYZ(k++, v.x, v.y, v.z);
      }
    }
    if (banks) banks(attr, age, kick);
    attr.needsUpdate = true;
  }
  return {
    patch,
    draw,
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
    },
  };
}

// Short strips sewn to actual vertices at the torn lip. The root follows the
// same spring as the cushion. Free tips sag and flutter longer than the fabric.
function threads(p, patch, indices) {
  const { tangent, along, normal, origin, stage, radius, cut } = patch;
  const g = p.mesh.geometry,
    { fibreRest: rest } = g.attributes;
  const roots = [],
    rng = createRng(p.index * 911 + stage * 131 + patch.index * 47),
    v = new T.Vector3();
  const point = new T.Vector3(),
    lateral = new T.Vector3(),
    colors = [],
    tris = [],
    uv = [];
  const sheet = p.weave === 'sheet',
    count = 5 * stage,
    depth = sheet ? 0.029 : 0.038;
  const terry = p.role === 'bathTowel' || p.role === 'foldedTowel' || p.role === 'faceCloth';
  const foam = p.weave === 'foam',
    native = !!p.study;
  const skin = p.mesh.material,
    tex = g.attributes.uv;
  // A cut vertex can survive in the position buffer after its last face was
  // removed. Sew the fringe only to triangles that still exist.
  let attached;
  if (patch.open) {
    attached = new Uint8Array(rest.count);
    for (let i = 0; i < g.drawRange.count; i++) attached[g.index.getX(i)] = 1;
  }
  for (let i = 0; i < count; i++) {
    const y = (cut ? 1.86 : 1.28) * ((i + 0.12 + 0.76 * rng()) / count - 0.5);
    const release = (terry ? 0.13 : 0.077) + ((terry ? 0.27 : 0.19) * i) / count;
    const first = roots.length,
      run = y * radius;
    const ripple = cut ? 0 : 0.029 * Math.sin(17 * y) * radius;
    const axis = cut ? cut.axis(run) : -0.26 * run - ripple;
    const bank = cut
      ? cut.width * Math.sqrt(1 - y * y)
      : radius *
        (attached
          ? Math.sqrt(Math.max(0, (0.55 - y * y) / 15))
          : (0.03 + 0.053 * stage) * Math.sqrt(1 - y * y));
    for (const side of [-1, 1]) {
      point
        .copy(origin)
        .addScaledVector(tangent, axis + side * bank)
        .addScaledVector(along, run);
      let nearest,
        dist = depth * depth;
      for (const j of indices) {
        if (attached && !attached[j]) continue;
        const d = v.fromBufferAttribute(rest, j).distanceToSquared(point);
        if (d >= dist || Math.abs(v.sub(origin).dot(normal)) > Math.min(depth, patch.depth)) continue;
        if (side * (v.dot(tangent) - (cut ? axis : -0.26 * v.dot(along) - ripple)) <= 0) continue;
        dist = d;
        nearest = j;
      }
      if (nearest === undefined) continue;
      const strip = cut ? cut.tool === 'pry' && side > 0 : stage >= 3 && i % 6 === 1,
        offset = roots.length * 8;
      const width = strip ? 0.004 + rng() * 0.005 : 0.0005 + rng() * 0.0007;
      const length =
        ((strip ? 0.027 : 0.008) + (0.008 + 0.007 * stage) * rng()) *
        (cut?.tool === 'pry' ? 1.65 : cut?.short ? 0.45 : 1);
      const color = skin.color.clone().multiplyScalar(0.64 + 0.55 * rng());
      const u = tex?.getX(nearest) ?? 0,
        v0 = tex?.getY(nearest) ?? 0;
      // Sample the original yarn at its stitch, including printed stripes.
      for (let k = 0; k < 8; k++) uv.push(u, v0);
      const direction = normal
        .clone()
        .multiplyScalar(0.48 + rng() * 0.33)
        .addScaledVector(tangent, side * (0.2 + rng() * 0.64));
      direction.y -= 0.34;
      direction.normalize().multiplyScalar(length);
      lateral.copy(along).multiplyScalar(width);
      roots.push({ nearest, direction, edge: lateral.clone(), phase: rng() * 6.28, release });
      for (let k = 0; k < 8; k++) colors.push(color.r, color.g, color.b);
      for (let a = offset; a < offset + 6; a += 2) tris.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
    if (roots.length === first + 2 && !cut?.short) {
      roots[first].other = roots[first + 1].nearest;
      roots[first + 1].other = roots[first].nearest;
    }
  }
  const geometry = new T.BufferGeometry();
  const yarn = tris.length,
    fill = [];
  // Span consecutive stitches with one irregular ribbon of batting. The
  // edges retreat into the seam; loose fibres break the outline at its crest.
  if (!sheet && !cut && stage >= (native ? 2 : 3)) {
    const down = p.weave === 'down',
      rows = Math.ceil(radius * 190),
      cols = 12;
    const color = new T.Color(down ? 0xfff6e6 : 0xd9bd8b),
      base = new T.Vector3();
    let last;
    for (let i = 0; i <= rows; i++) {
      const y = (native && down ? 0.62 : 1.32) * (i / rows - 0.5);
      const bank = patch.open ? 0.19 * radius : 0;
      point
        .copy(origin)
        .addScaledVector(along, y * radius)
        .addScaledVector(tangent, bank - (0.26 * y + 0.029 * Math.sin(17 * y)) * radius);
      let nearest,
        dist = 0.032 ** 2;
      for (const j of indices) {
        if (attached && !attached[j]) continue;
        const d = v.fromBufferAttribute(rest, j).distanceToSquared(point);
        if (d < dist) {
          dist = d;
          nearest = j;
        }
      }
      if (nearest === undefined) {
        last = undefined;
        continue;
      }
      const offset = colors.length / 3,
        shape = [];
      const taper = Math.sqrt(Math.max(0, 1 - (y / (native && down ? 0.32 : 0.67)) ** 2));
      const width = (native && down ? 0.012 : 0.014 + 0.009 * Math.max(0, stage - 3)) * taper;
      const loft =
        (down ? 0.026 : 0.019) * taper * (0.82 + 0.24 * Math.sin(21 * y) + 0.16 * Math.sin(44 * y));
      // Retain the smooth run between stitches even on a coarse seat mesh.
      base.fromBufferAttribute(rest, nearest).sub(point);
      base.addScaledVector(normal, -base.dot(normal));
      function vertex(v, tone) {
        shape.push(v.x, v.y, v.z);
        colors.push(color.r * tone, color.g * tone, color.b * tone);
        uv.push(0, 0);
      }
      for (let j = 0; j <= cols; j++) {
        const x = (2 * j) / cols - 1,
          crown = 1 - x * x;
        const grain = rng() - 0.5;
        const lift =
          (foam && native ? 0.005 - 0.018 * crown : loft * crown - 0.009 * x * x) +
          0.005 * grain +
          0.003 * Math.sin(9 * x + 19 * y);
        v.copy(tangent)
          .multiplyScalar(width * x)
          .addScaledVector(normal, lift)
          .sub(base);
        vertex(v, 0.18 + 0.44 * crown + 0.26 * grain);
        if (j && last !== undefined) {
          const a = last + j,
            b = offset + j;
          tris.push(a - 1, b - 1, b, a - 1, b, a);
        }
      }
      if (down || rng() < 0.72) {
        for (let k = 0; k < (down ? 6 : 3); k++) {
          const j = 1 + Math.floor(rng() * (cols - 1)),
            a = colors.length / 3;
          v.fromArray(shape, 3 * j);
          vertex(v, 0.59);
          v.addScaledVector(along, 0.0006 + rng() * 0.0008);
          vertex(v, 0.64);
          v.addScaledVector(normal, 0.002 + rng() * (down ? 0.014 : 0.006))
            .addScaledVector(tangent, (rng() - 0.5) * 0.018)
            .addScaledVector(along, 0.005);
          vertex(v, 0.88);
          tris.push(a, a + 1, a + 2);
        }
      }
      last = offset;
      fill.push({ nearest, shape, offset, phase: 4 * y });
    }
  }
  // A raised cord follows one bank. The pale lining initially spans the
  // exposed pit, then peels back towards that cord as the stitches snap.
  const welts = [];
  if (foam && native && !cut) {
    let previous;
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      if (root.other === undefined || (i && roots[i - 1].other === root.nearest)) continue;
      const offset = colors.length / 3;
      for (let j = 0; j < 6; j++) {
        const light = j < 2 ? 0.45 : j === 2 ? 0.86 : 0.72;
        colors.push(light, light * 0.945, light * 0.8);
        uv.push(0, 0);
      }
      if (previous !== undefined)
        for (const j of [0, 1, 2, 4]) {
          const a = previous + j,
            b = offset + j;
          tris.push(a, a + 1, b, a + 1, b + 1, b);
        }
      welts.push({ root, offset });
      previous = offset;
    }
  }
  const attr = new T.BufferAttribute(new Float32Array(colors.length), 3).setUsage(T.DynamicDrawUsage);
  geometry.setAttribute('position', attr);
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geometry.setIndex(tris);
  const fabric = { vertexColors: true, side: T.DoubleSide, roughness: 0.95, flatShading: true };
  const materials = [new T.MeshStandardMaterial({ ...fabric, map: skin.map })];
  if (yarn) geometry.addGroup(0, yarn, 0);
  if (fill.length || welts.length) {
    geometry.addGroup(yarn, tris.length - yarn, 1);
    geometry.setAttribute(
      'normal',
      new T.BufferAttribute(new Float32Array(colors.length), 3).setUsage(T.DynamicDrawUsage),
    );
    materials.push(new T.MeshStandardMaterial({ ...fabric, flatShading: false }));
  }
  const mesh = new T.Mesh(geometry, materials);
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  p.mesh.add(mesh);
  const across = new T.Vector3();
  function draw(age) {
    let k = 0;
    const swing = Math.exp(-age * 3.7) * 0.021;
    for (const { nearest, direction, edge, phase, release, other } of roots) {
      point.fromBufferAttribute(g.attributes.position, nearest);
      const recoil = other === undefined ? 1 : T.MathUtils.smoothstep(age - release, 0, 0.047);
      if (recoil < 1) across.fromBufferAttribute(g.attributes.position, other).sub(point).multiplyScalar(0.5);
      for (let j = 0; j <= 3; j++) {
        const t = j / 3;
        v.copy(point).addScaledVector(direction, t * recoil);
        if (recoil < 1) v.addScaledVector(across, t * (1 - recoil));
        const lift =
          0.006 * t * (2 - t) + recoil * t * (0.023 * (1 - t) + swing * Math.sin(23 * age + phase - 2 * t));
        v.addScaledVector(normal, lift);
        v.y -= 0.015 * t * t * recoil;
        for (const sign of [-1, 1]) {
          lateral.copy(v).addScaledVector(edge, sign * (1 - 0.78 * t));
          attr.setXYZ(k++, lateral.x, lateral.y, lateral.z);
        }
      }
    }
    for (const { nearest, shape, offset, phase } of fill) {
      point.fromBufferAttribute(g.attributes.position, nearest);
      const bloom = T.MathUtils.smoothstep(age, 0.045 + 0.018 * phase, 0.25 + 0.033 * phase);
      point.addScaledVector(normal, Math.sin(age * 22 + phase) * swing * 0.15 - (1 - bloom) * 0.011);
      for (let j = 0; j < shape.length; j += 3) {
        v.fromArray(shape, j);
        v.addScaledVector(normal, (bloom - 1) * 0.85 * v.dot(normal));
        v.add(point);
        attr.setXYZ(offset + j / 3, v.x, v.y, v.z);
      }
    }
    for (const { root, offset } of welts) {
      point.fromBufferAttribute(g.attributes.position, root.nearest);
      across.fromBufferAttribute(g.attributes.position, root.other).sub(point);
      const peel = T.MathUtils.smoothstep(age - root.release, 0, 0.16);
      for (let j = 0; j < 6; j++) {
        const f = j / 3;
        v.copy(point);
        if (j < 4)
          v.addScaledVector(normal, 0.003 + 0.007 * Math.sin(f * Math.PI)).addScaledVector(
            tangent,
            0.009 * f - 0.005,
          );
        else
          v.addScaledVector(normal, 0.004 + peel * 0.006).addScaledVector(
            across,
            j === 4 ? 0 : 1 - peel * 0.94,
          );
        attr.setXYZ(offset + j, v.x, v.y, v.z);
      }
    }
    if (fill.length || welts.length) geometry.computeVertexNormals();
    attr.needsUpdate = true;
  }
  return {
    draw,
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      for (const mat of materials) mat.dispose();
    },
  };
}

// Sample the travelling tooth impulse at 240 Hz of propagation delay, not
// once per vertex per frame. Thousands of stitches share these few phases.
const delayRate = 240;
function sawResponse(w, age, tail, lift) {
  const { chain, tangent, normal, response } = w;
  for (let j = 0; j < response.length; j += 6) {
    const t = age - j / (6 * delayRate);
    if (t <= 0) break;
    const decay = Math.exp((-t * 9.2) / tail),
      tooth = t * 56;
    const jump = decay * lift * (0.84 * Math.sin(tooth) + 0.27 * Math.sin(2.47 * tooth));
    const pull = decay * 0.53 * Math.sin(tooth * 0.78),
      shear = decay * 0.22 * Math.sin(1.76 * tooth);
    response[j] = normal.x * jump + chain.x * pull;
    response[j + 1] = normal.y * jump + chain.y * pull;
    response[j + 2] = normal.z * jump + chain.z * pull;
    response[j + 3] = tangent.x * shear;
    response[j + 4] = tangent.y * shear;
    response[j + 5] = tangent.z * shear;
  }
}

function needsPadding(p) {
  return p.study && !p.drape && p.weave === 'foam';
}

function padding(g) {
  // The moulded seat has a dense rounded edge but only a few long triangles
  // across the centre. Refine the closed skin once, never the rigid body.
  const change = refine(g, 0.017, 18000, () => true);
  if (!change.parents.length) return g;
  const skin = refinedGeometry(g, change);
  skin.computeBoundingBox();
  return skin;
}

function panel(p, drapes, fibreMaterial, prepared) {
  let g = p.mesh.geometry;
  if (needsPadding(p)) p.mesh.geometry = g = prepared ?? padding(g);
  const rest = g.attributes.fibreRest;
  const position = new T.BufferAttribute(drapes.vertices(p) ?? new Float32Array(3 * rest.count), 3).setUsage(
    T.DynamicDrawUsage,
  );
  const v = new T.Vector3(),
    shift = new T.Vector3(),
    base = new T.Vector3();
  for (let i = 0; i < rest.count; i++) position.setXYZ(i, rest.getX(i), rest.getY(i), rest.getZ(i));
  g.setAttribute('position', position);
  const coords = garmentPattern(p, g.attributes.uv),
    settled = position.array.slice(),
    trim = new Map(),
    rim = new Map(),
    waves = [];
  const original = g.index;
  let torn = false,
    lastTime = 0,
    rewind;
  const foam = p.weave === 'foam',
    sheet = p.weave === 'sheet',
    limit = foam ? 0.091 : 0.134;
  let slip;
  function slide(seat, time) {
    if (slip) return;
    const seatBox = seat.rest?.box ?? seat.box;
    const center = seatBox.getCenter(new T.Vector3());
    const base = seatBox.max.y;
    const target = new Float32Array(settled.length);
    // Fold the high hanging section onto the cushion. The hems that
    // already drape over the edge stay down rather than lifting as a block.
    for (let i = 0; i < rest.count; i++) {
      const x = rest.getX(i),
        y = rest.getY(i),
        z = rest.getZ(i);
      const height = Math.max(0, y - base),
        fall = T.MathUtils.smoothstep(height, 0, 0.46);
      const fold = height * 32 + 5 * x + 9 * z;
      target[3 * i] = fall * ((center.x - x) * 0.37 + 0.044 * Math.sin(fold));
      target[3 * i + 1] = Math.min(0, 0.105 * height + 0.017 * (1 + Math.cos(fold)) + 0.011 - height);
      target[3 * i + 2] = fall * ((center.z - z) * 0.71 + 0.065 * Math.cos(fold * 0.84));
    }
    slip = { target, time: time ?? -Infinity };
  }
  const backing = p.role === 'seat' || p.role === 'mattress' ? g.boundingBox.min.y : 0;
  const { kick = 1, spread: width = 1, lift = 1, peak, tail = 1, echo = 0 } = p.motion ?? {};
  const tempo = peak ? T.MathUtils.clamp(0.092 / peak, 0.64, 1.42) : 1;
  // Thin textiles can crumple upward but cannot travel through their support.
  const floorAt = (y) => Math.min(y, backing + 0.002 + Math.max(0, y - backing) * 0.22);
  // Repeated saw cuts superimpose several waves on the same stitches.
  // Read the original float stream in place, including packed apartment
  // vertices. Keep the Float32 write between waves and the exact clamp.
  function sawWave(wave, age) {
    const { indices, delays, weights, folds, response } = wave;
    sawResponse(wave, age, tail, lift);
    const end = age * 6 * delayRate;
    const xyz = position.array, source = !rest.normalized && rest.array instanceof Float32Array ? rest.array : null;
    const stride = rest.isInterleavedBufferAttribute ? rest.data.stride : rest.itemSize;
    const offset = rest.isInterleavedBufferAttribute ? rest.offset : 0;
    for (let j = 0; j < indices.length; j++) {
      const k = delays[j];
      if (k >= end) continue;
      const i = indices[j], dst = 3 * i, src = offset + stride * i;
      const weight = weights[j], fold = folds[j];
      const x = source ? source[src] : rest.getX(i),
        y = source ? source[src + 1] : rest.getY(i),
        z = source ? source[src + 2] : rest.getZ(i);
      const dx = (response[k] + response[k + 3] * fold) * weight + xyz[dst] - x;
      const dy = (response[k + 1] + response[k + 4] * fold) * weight + xyz[dst + 1] - y;
      const dz = (response[k + 2] + response[k + 5] * fold) * weight + xyz[dst + 2] - z;
      const lengthSq = dx * dx + dy * dy + dz * dz;
      if (lengthSq > limit * limit) {
        v.set(dx, dy, dz).setLength(limit);
        position.setXYZ(i, v.x + x, Math.max(floorAt(y), v.y + y), v.z + z);
      } else {
        xyz[dst] = dx + x;
        xyz[dst + 1] = Math.max(floorAt(y), dy + y);
        xyz[dst + 2] = dz + z;
      }
    }
  }
  if (!g.boundingSphere) g.computeBoundingSphere();
  g.boundingSphere.radius += limit;
  function apply(patch, time, primary) {
    const { origin, normal, along, tangent, stage, radius, cut } = patch;
    const saw = cut?.tool === 'saw';
    if (saw && !primary && time === undefined) return;
    const spread = saw
      ? radius + 0.16 * width
      : (cut ? radius + 0.09 : foam ? 0.32 : p.drape && p.study && sheet ? 0.32 : 0.53) * width;
    const amplitude =
      (foam ? 0.061 : sheet ? 0.112 : 0.087) * kick * (cut?.kick ?? 1) * (saw && !primary ? 0.46 : 1);
    const indices = [],
      delays = [],
      weights = [],
      folds = [];
    const bed = primary && cut?.bed,
      stuffed = primary && saw && (foam || p.weave === 'down'),
      marks = primary && saw && (bed || stuffed || coords) && new Uint8Array(rest.count);
    const spread2 = spread * spread;
    let samples = 0;
    for (let i = 0; i < rest.count; i++) {
      base.fromBufferAttribute(rest, i);
      v.subVectors(base, origin);
      const d = v.lengthSq();
      // Bit 1 marks a cut stitch, bit 2 a potential contact face.
      // Padding can be cut through both skins, even beyond the wave.
      if (marks && (!bed || d < 0.25 ** 2) && base.distanceToSquared(patch.contact ?? origin) < 0.15 ** 2)
        marks[i] = 2;
      if (!bed && !stuffed && d >= spread2) continue;
      const x = v.dot(tangent),
        z = v.dot(normal),
        y = v.dot(along) - (bed ? z * patch.slope : 0);
      if (bed || stuffed) {
        // Follow the same projected path through the reverse skin, even
        // beyond the radius of the impact wave on a shallow approach.
        if (Math.abs(z) < patch.depth && cut.distanceSq(x, bed ? y : y - z * patch.slope) < 1) marks[i] |= 1;
        if (d >= spread2) continue;
      }
      const falloff = (1 - d / spread2) ** 2;
      const fold = Math.sin(47 * x + 4 * Math.sin(13 * y) + 9 * z) * Math.sin(27 * y + 13 * x);
      const pressure = Math.exp(-d / (foam ? 0.013 : 0.028));
      // A pulse underneath a saw cut shakes the backing without making a
      // second crease. Only evaluate the tooth profile on the struck layer.
      if (!saw || primary) {
        const across = cut ? x - cut.axis(y) : x + 0.26 * y;
        const run2 = (y * y) / (radius * radius);
        const bank = bed ? cut.width * Math.sqrt(Math.max(0, 1 - run2)) : (cut?.width ?? 0.23 * radius);
        const lip = primary
          ? Math.exp(-((Math.abs(across) - bank) ** 2 / (bed ? 0.0036 : 0.00075) + run2 + (z * z) / 0.006))
          : 0;
        shift
          .fromArray(settled, i * 3)
          .sub(base)
          .multiplyScalar(1 - falloff);
        if (saw) {
          const pull = bed
            ? bed.pull + 0.004 * stage
            : sheet && p.role !== 'bedding'
              ? 0.003 + 0.004 * stage
              : 0.019 + 0.004 * stage;
          const ridge = bed && !foam ? 0.033 + 0.024 * fold : 0.014 + 0.011 * fold;
          shift
            .addScaledVector(tangent, Math.tanh(across * 84) * pull * lip)
            .addScaledVector(normal, lip * (ridge + 0.004 * stage) - 0.009 * pressure)
            .addScaledVector(along, lip * (bed ? -0.024 - 0.017 * fold : 0.013 + 0.009 * fold));
        } else {
          const open = patch.open && primary;
          const pit =
            !open && foam && primary && p.study && stage >= 2
              ? Math.exp(-((x * x) / 0.0013 + (y * y) / 0.006 + (z * z) / 0.0016)) * 0.021
              : 0;
          const sink = open ? 0.004 : foam ? (p.study ? 0.008 : 0.014) * stage + pit : 0.016 + stage * 0.005;
          const snag = cut?.tool === 'pry' && across > 0,
            stress = cut?.kick ?? 1;
          shift.addScaledVector(
            normal,
            snag
              ? 0.045 * lip
              : stress * (-sink * pressure + 0.003 * stage * lip + falloff * fold * (foam ? 0.002 : 0.012)),
          );
          const pull = open ? 0.013 * Math.tanh(across * 67) : -0.085 * x;
          shift.addScaledVector(tangent, stress * falloff * ((foam ? 0.003 : 0.006) * fold + pull));
          shift.y -= stress * falloff * (1 - Math.abs(normal.y)) * (sheet ? 0.018 : 0.004);
        }
        const max = foam ? 0.066 : 0.074;
        if (shift.lengthSq() > max * max) shift.setLength(max);
        shift.add(base);
        shift.y = Math.max(floorAt(base.y), shift.y);
        shift.toArray(settled, i * 3);
      }
      if (time === undefined && bed) continue;
      indices.push(i);
      const delay = Math.sqrt(d) / (saw ? 4.1 : foam ? 3.3 : 1.92);
      if (saw) {
        const k = 6 * Math.round(delay * delayRate);
        delays.push(k);
        samples = Math.max(samples, k + 6);
      } else delays.push(delay);
      weights.push(falloff * amplitude * (0.62 + 0.38 * pressure + 0.19 * fold));
      folds.push(fold);
    }
    if (!indices.length && !bed) return;
    if (primary) {
      if (patch.open) {
        if (!torn) {
          g.setIndex(original.clone());
          torn = true;
        }
        const changed = slit(p, patch, indices, rim, marks, coords);
        if (changed)
          for (const index of changed) {
            const old = trim.get(index),
              fresh = index === patch.index;
            const tuft = shreds(p, fresh ? patch : old.patch, rim, fibreMaterial);
            old?.dispose();
            if (tuft) {
              tuft.time = fresh ? time : old.time;
              trim.set(index, tuft);
            } else trim.delete(index);
          }
      }
      if (!saw && (stage >= 2 || cut)) {
        trim.get(patch.index)?.dispose();
        const tuft = threads(p, patch, indices);
        tuft.time = time;
        trim.set(patch.index, tuft);
      }
    }
    if (time !== undefined && indices.length)
      waves.push({
        time,
        normal,
        tangent,
        chain: saw && along,
        indices,
        delays,
        weights,
        folds,
        response: saw && new Float32Array(samples),
      });
  }
  function hook(n, restore) {
    const index = -1 - n.x;
    if (trim.has(index)) return;
    const normal = p.size.x < p.size.z ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 0, 1);
    const tangent = new T.Vector3().crossVectors(normal, new T.Vector3(0, 1, 0));
    const along = new T.Vector3().crossVectors(normal, tangent);
    apply(
      { origin: n.bind, normal, tangent, along, index, stage: 2, radius: 0.063, depth: 0.036, open: true },
      restore ? undefined : lastTime,
      true,
    );
  }
  function draw(now) {
    if (rewind) {
      for (const w of rewind.waves) waves.push({ ...w, time: now - w.age });
      for (const [index, age] of rewind.ages) if (trim.has(index)) trim.get(index).time = now - age;
      rewind = null;
    }
    lastTime = now;
    position.array.set(settled);
    for (let w = waves.length - 1; w >= 0; w--) {
      const { time, normal, tangent, chain, indices, delays, weights, folds } = waves[w];
      const age = now - time;
      if (age > (chain ? 0.82 : 1.64) * tail) {
        waves.splice(w, 1);
        continue;
      }
      if (chain) {
        sawWave(waves[w], age);
        continue;
      }
      for (let j = 0; j < indices.length; j++) {
        const i = indices[j];
        const t = age - delays[j];
        if (t <= 0) continue;
        const decay = weights[j] * Math.exp((-t * (foam ? 8.2 : 4.4)) / tail);
        const phase = t * tempo * (foam ? 29 : 18) + folds[j] * t * 3;
        v.fromBufferAttribute(position, i)
          .sub(base.fromBufferAttribute(rest, i))
          .addScaledVector(normal, -decay * lift * (Math.sin(phase) + echo * 0.17 * Math.sin(phase * 2.37)))
          .addScaledVector(tangent, 0.15 * decay * Math.sin(1.44 * phase));
        if (v.lengthSq() > limit * limit) v.setLength(limit);
        v.add(base);
        position.setXYZ(i, v.x, Math.max(floorAt(base.y), v.y), v.z);
      }
    }
    if (slip) {
      const age = now - slip.time;
      for (let i = 0; i < rest.count; i++) {
        const t = T.MathUtils.clamp((age - 0.09 * Math.abs(slip.target[3 * i + 1])) / 0.42, 0, 1);
        const f = t * t * (2.6 - 1.6 * t);
        for (let j = 3 * i; j < 3 * i + 3; j++) position.array[j] += f * slip.target[j];
      }
    }
    if (p.drape || p.role === 'curtain') drapes.skin(p, position);
    else g.computeBoundingBox();
    position.needsUpdate = true;
    if (p.drape || slip) g.boundingBox.getBoundingSphere(g.boundingSphere);
    let pulling = false;
    for (const tuft of trim.values()) {
      const bed = tuft.patch?.cut.bed;
      const age = tuft.time === undefined ? 2 : Math.min(2, now - tuft.time);
      tuft.draw(bed ? Math.min(0.79, age) : age);
      if (age < (bed ? 0.79 : 1.64)) pulling = true;
    }
    return pulling || waves.length > 0 || (!!slip && now - slip.time < 0.56);
  }
  function snapshot() {
    const ages = [];
    for (const [index, tuft] of trim)
      if (lastTime - tuft.time < 1.64) ages.push([index, lastTime - tuft.time]);
    if (ages.length || waves.length)
      return { ages, waves: waves.map((w) => ({ ...w, age: lastTime - w.time })) };
  }
  function clear() {
    for (const tuft of trim.values()) tuft.dispose();
    trim.clear();
    rim.clear();
    waves.length = 0;
    slip = null;
    rewind = null;
    for (let i = 0; i < rest.count; i++) position.setXYZ(i, rest.getX(i), rest.getY(i), rest.getZ(i));
    settled.set(position.array);
    if (p.drape && p.role === 'garment') drapes.skin(p, position);
    else g.computeBoundingBox();
    position.needsUpdate = true;
    if (p.drape || p.role === 'garment') g.boundingBox.getBoundingSphere(g.boundingSphere);
    if (torn) {
      g.index.array.set(original.array);
      g.index.needsUpdate = true;
      g.setDrawRange(0, original.count);
    }
  }
  return {
    apply,
    draw,
    clear,
    slide,
    hook,
    snapshot,
    restore(saved) {
      rewind = saved;
    },
    duvet: p.role === 'duvet',
    cover: p.role === 'bedding',
  };
}

// The simulator can construct a small fixture immediately. The full room
// yields between authored garments, never halfway through a cloth solve.
export function createTextiles(parts, yieldWork) {
  const setup = prepareTextiles(parts);
  function run() {
    const start = performance.now();
    for (;;) {
      const step = setup.next();
      if (step.done) return step.value;
      if (yieldWork && performance.now() - start >= 10) return yieldWork().then(run);
    }
  }
  return run();
}

function* prepareTextiles(parts) {
  const panels = new Map(),
    active = new Set(),
    soft = parts.filter((p) => p?.weave);
  const drapes = yield* prepareDrapes(parts, redraw);
  yield;
  const wet = new Set();
  const { snapshot, restore } = drapes;
  drapes.snapshot = () => {
    const state = snapshot();
    for (const cloth of active) {
      const movement = cloth.snapshot?.();
      if (movement) state.push({ cloth, movement });
    }
    return state;
  };
  drapes.restore = (state) => {
    restore(state.filter((s) => !s.cloth));
    for (const { cloth, movement } of state)
      if (cloth) {
        cloth.restore(movement);
        active.add(cloth);
      }
  };
  // Cuts own their strips, not their finishes. Keep the two shader variants
  // alive across recuts and undo, with a separate binding per fabric print.
  const fibres = new Map();
  function fibreMaterial(map = null) {
    if (!fibres.has(map))
      fibres.set(
        map,
        new T.MeshStandardMaterial({
          map,
          vertexColors: true,
          side: T.DoubleSide,
          roughness: 0.98,
          flatShading: true,
        }),
      );
    return fibres.get(map);
  }
  // Prepare the seat off-scene. Keep the authored surface for rendering
  // and picking until an actual hit activates the deformable skin.
  const cushions = new WeakMap();
  async function prime(variants, triangle, yieldWork) {
    let start = performance.now();
    for (const p of soft) {
      if (panels.has(p) || !needsPadding(p)) continue;
      const g = p.mesh.geometry;
      if (!cushions.has(g)) cushions.set(g, padding(g));
      if (yieldWork && performance.now() - start >= 10) {
        await yieldWork();
        start = performance.now();
      }
    }
    const printed = soft.find((p) => p.mesh.material.map);
    if (printed) variants.add(new T.Mesh(triangle, fibreMaterial(printed.mesh.material.map)));
    variants.add(new T.Mesh(triangle, fibreMaterial()));
  }
  function redraw(p) {
    if (!panels.has(p)) {
      const g = p.mesh.geometry;
      panels.set(p, p.weave === 'pile' ? createRug(p) : panel(p, drapes, fibreMaterial, cushions.get(g)));
      cushions.delete(g);
    }
    const cloth = panels.get(p);
    active.add(cloth);
    return cloth;
  }
  // Even the first touch of the cover moves the mattress. Refine its skin
  // alongside the two-skin grids before uploading their vertex streams.
  for (const p of soft)
    if (drapes.vertices(p) || p.role === 'mattress') {
      panels.set(p, panel(p, drapes, fibreMaterial));
      yield;
    }
  // The authored pleats already dip into the cushion. Publish a fitted
  // query/render skin before the first hit, without changing pattern space.
  for (const p of soft)
    if (p.study === 'shirt' || p.study === 'jeans') {
      const cloth = redraw(p);
      cloth.draw(0);
      active.delete(cloth);
      yield;
    }
  function shake(parent, time, h) {
    if (time !== undefined) drapes.shake(parent, h);
    const seat = soft.find((p) => p.id === parent && p.role === 'seat');
    if (!seat || seat.study || (h && !h.broken)) return;
    for (const q of soft)
      if (q.role === 'garment' && !q.drape && q.parent === parent) redraw(q).slide(seat, time);
  }
  function hit(p, h, time) {
    const { origin, index } = h.seam;
    const stage = Math.min(h.textileLoad ?? h.stage + (p.study && h.tool === 'mallet' ? 1 : 0), 5);
    if (p.study) {
      if (p.role === 'dishRag' && !wet.has(p)) {
        wet.add(p);
        h.wetRag = true;
      }
      if (h.tool !== 'saw') {
        if (p.weave === 'sheet' || p.weave === 'pile') h.scatter = stage > 1 ? Math.min(12, stage * 3) : 0;
        else if (stage > 1) h.scatter = Math.min(14, stage * 3);
      }
    }
    const narrow =
      p.study &&
      (p.role === 'bathTowel' || p.role === 'sock' || p.role === 'faceCloth' || p.role === 'foldedTowel');
    const cut = opening(h.tool, stage, narrow, p),
      saw = h.tool === 'saw';
    const feed =
      saw &&
      h.inward &&
      (h.seam.feed ??= h.inward.clone().transformDirection(p.mesh.matrixWorld.clone().invert()));
    if (p.weave === 'pile') {
      redraw(p).apply({ origin, index, stage, cut, feed }, time);
      return;
    }
    // A wrinkle can face sideways even on a level mattress. Project all
    // three cuts through a common deck plane, not each fold's face normal.
    const normal =
      cut?.bed && feed && Math.abs(feed.y) > 0.24 ? new T.Vector3(0, -Math.sign(feed.y), 0) : h.seam.normal;
    const tangent = new T.Vector3()
      .crossVectors(normal, Math.abs(normal.y) > 0.91 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0))
      .normalize();
    const along = new T.Vector3().crossVectors(normal, tangent);
    let slope = 0;
    // Carry the bar's oblique path through the reverse skin, not vertically
    // beneath the entry wound. Freeze the first approach for replay and growth.
    if (feed) {
      const dot = feed.dot(normal);
      if (Math.abs(dot) < 0.995) {
        along.copy(feed).addScaledVector(normal, -dot).normalize();
        tangent.crossVectors(along, normal);
        slope = feed.dot(along) / (Math.sign(dot || -1) * Math.max(cut.bed ? 0.24 : 0.4, Math.abs(dot)));
      }
    }
    const open = p.study ? p.drape && stage >= 2 : p.weave === 'sheet' && stage >= 4;
    const depth =
      saw && (p.weave === 'down' || p.weave === 'foam')
        ? 0.29
        : saw && p.role === 'bedding'
          ? 0.095
          : p.role === 'duvet'
            ? 0.25
            : p.role === 'foldedTowel'
              ? 0.009
              : p.drape && p.study
                ? 0.019
                : 0.065;
    const patch = {
      origin,
      normal,
      index,
      tangent,
      along,
      slope,
      contact: h.localPoint,
      stage,
      cut,
      layer: drapes.layer(p),
      radius: cut?.length ?? seamRadius(stage) * (narrow ? 0.57 : 1),
      depth,
      open: !!cut || open,
    };
    // Record which layers touched at impact. On undo they may since have
    // moved with a chair, or an entire garment may have lost its support.
    h.layers ??= soft
      .filter((q) => {
        if (q === p) return true;
        if (q.weave === 'pile' || q.loose || p.loose || q.role === 'fringe') return false;
        const linked = q.parent === p.id || q.id === p.parent || (q.parent != null && q.parent === p.parent);
        return (
          linked &&
          !q.moved &&
          !p.moved &&
          q.box.distanceToPoint(origin) <= 0.53 &&
          (!h.point ||
            (q.mesh.geometry.boundingBox.distanceToPoint(h.point) < 0.21 &&
              h.point.distanceTo(origin) < 0.22))
        );
      })
      .map((q) => q.index);
    for (const q of soft) {
      if (!h.layers.includes(q.index)) continue;
      redraw(q).apply(patch, time, q === p);
    }
    if (time !== undefined) drapes.impact(p, stage === h.stage ? h : { ...h, stage }, cut?.kick);
    if (p.role === 'garment' && !p.drape && (h.tool === 'mallet' || stage >= 2)) shake(p.parent, time);
  }
  function tick(now) {
    if (!active.size) return false;
    // Fit from the mattress outwards, independent of which layer woke first.
    for (const cloth of active) if (!cloth.duvet && !cloth.cover && !cloth.draw(now)) active.delete(cloth);
    for (const cloth of active) if (cloth.duvet && !cloth.draw(now)) active.delete(cloth);
    for (const cloth of active) if (cloth.cover && !cloth.draw(now)) active.delete(cloth);
    return true;
  }
  function clear() {
    drapes.clear();
    wet.clear();
    active.clear();
    for (const cloth of panels.values()) cloth.clear();
  }
  return { hit, tick, clear, drapes, shake, prime };
}
