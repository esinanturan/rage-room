import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Vector3,
} from 'three';
import { displayFilm } from './display-film.js';
import { deviceContact, nativeDevice } from './device-failure.js';
import { deviceMounts } from './device-mounts.js';
import { ejectDevice } from './device-ejection.js';
import { deviceDetail } from './device-detail.js';

// One draw for the sockets exposed on this keyboard. Mount the scissor clips
// to the metal bed, not the disappearing cap triangles or the swinging lid.
function switches(bed, axis, rows) {
  const points = [],
    colors = [],
    tint = new Color();
  function strip(x, z, X, Z, w, y, Y, color) {
    const k = (0.5 * w) / Math.hypot(X - x, Z - z),
      dx = (Z - z) * k,
      dz = (x - X) * k;
    tint.setHex(color);
    for (const i of [0, 1, 2, 2, 3, 0]) {
      const end = i === 1 || i === 2,
        s = i < 2 ? -1 : 1;
      points.push(((end ? X : x) + s * dx) * 0.001, (end ? Y : y) * 0.001, ((end ? Z : z) + s * dz) * 0.001);
      colors.push(...tint);
    }
  }
  strip(-6, 0, 6, 0, 11, 0.09, 0.09, 0x090a0b);
  strip(-5, -3, 5, 3, 1.5, 0.26, 1.12, 0x95999b);
  strip(-5, 3, 5, -3, 1.5, 1.26, 0.31, 0xb0b1a7);
  strip(-1.6, 0, 1.6, 0, 3, 1.14, 1.14, 0xc78b48);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(points, 3));
  g.setAttribute('color', new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  const mat = new MeshStandardMaterial({
    vertexColors: true,
    side: DoubleSide,
    roughness: 0.46,
    metalness: 0.26,
  });
  const mesh = new InstancedMesh(
    g,
    mat,
    rows.reduce((n, row) => n + row.keys.length, 0),
  );
  // Prime the real instance layout off scene. Attach it to the keyboard
  // only when there is a missing cap, with bounds from the exposed sockets.
  mesh.count = 0;
  mesh.frustumCulled = false;
  const matrix = new Matrix4().makeRotationY(Math.atan2(-axis.z, axis.x)),
    at = new Vector3();
  return {
    mesh,
    add(loss) {
      if (!mesh.parent) {
        mesh.frustumCulled = true;
        bed.mesh.add(mesh);
      }
      for (const { key, row } of loss) {
        at.copy(row.center).addScaledVector(axis, (key.lo + key.hi) * 0.5 - row.across);
        at.y = bed.mesh.geometry.boundingBox.max.y;
        mesh.setMatrixAt(mesh.count++, matrix.setPosition(at));
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingSphere = null;
    },
    clear() {
      mesh.count = 0;
    },
  };
}

// Each row is a single packed mesh. Merge overlapping triangle intervals across
// its width, not vertex indices: the caps have UV seams and unequal widths.
function keyBank(batch, axis) {
  const rows = [],
    pt = new Vector3();
  for (const p of batch) {
    if (
      p.kind !== 'plastic' ||
      p.size.y > 0.005 ||
      p.size.lengthSq() < 0.13 ** 2 ||
      (p.study && p.role !== 'keyrow' && p.role !== 'body')
    )
      continue;
    const g = p.mesh.geometry,
      src = g.index.array,
      { position } = g.attributes;
    const spans = [];
    for (let i = 0; i < src.length; i += 3) {
      const a = axis.dot(pt.fromBufferAttribute(position, src[i])),
        b = axis.dot(pt.fromBufferAttribute(position, src[i + 1]));
      const c = axis.dot(pt.fromBufferAttribute(position, src[i + 2]));
      spans.push({ lo: Math.min(a, b, c), hi: Math.max(a, b, c), i });
    }
    spans.sort((a, b) => a.lo - b.lo);
    const keys = [];
    for (const { lo, hi, i } of spans) {
      if (!keys.length || lo > keys.at(-1).hi + 0.0002) keys.push({ lo, hi, starts: [], lost: false });
      const key = keys.at(-1);
      key.hi = Math.max(key.hi, hi);
      key.starts.push(i);
    }
    if (keys.length < 2) continue;
    const center = p.rest?.center ?? p.center;
    rows.push({ p, g, keys, center: center.clone(), across: center.dot(axis) });
  }
  const bed = batch.find((p) => p.role === 'keyboard');
  const sockets = bed && rows.length ? switches(bed, axis, rows) : null;
  function update(row) {
    const { keys, g } = row,
      index = g.index.array;
    const src = (row.src ??= index.slice());
    let next = 0;
    for (const key of keys)
      if (!key.lost)
        for (const i of key.starts) {
          index[next++] = src[i];
          index[next++] = src[i + 1];
          index[next++] = src[i + 2];
        }
    // Fracture reads the packed index directly, not Three's draw range. Do
    // not resurrect the lost caps if the chassis later splits in flight.
    index.fill(0, next);
    g.setDrawRange(0, next);
    g.index.needsUpdate = true;
  }
  function contact(hit) {
    const point = hit.localPoint,
      x = point.dot(axis),
      near = [];
    for (const row of rows) {
      if (row.p.loose) continue;
      const across = x - row.across;
      const d2 = Math.max(0, point.distanceToSquared(row.center) - across * across);
      if (d2 > 0.024 ** 2) continue;
      for (const key of row.keys) {
        if (key.lost) continue;
        const distance = d2 + Math.max(0, key.lo - x, x - key.hi) ** 2;
        if (distance < 0.024 ** 2) near.push({ row, key, distance });
      }
    }
    if (!near.length) return;
    near.sort((a, b) => a.distance - b.distance);
    hit.keyLoss = near.slice(0, 3);
    hit.keycaps = true;
    hit.scatter = 2 * hit.keyLoss.length;
    hit.effect = 'Keycaps knocked out';
    hit.deviceHeld = true;
  }
  function mark(loss) {
    for (const { key } of loss) key.lost = true;
    for (const row of new Set(loss.map((item) => item.row))) update(row);
    sockets?.add(loss);
  }
  function clear() {
    sockets?.clear();
    for (const { keys, g, src } of rows)
      if (src) {
        for (const key of keys) key.lost = false;
        g.index.array.set(src);
        g.index.needsUpdate = true;
        g.setDrawRange(0, src.length);
      }
  }
  return { contact, mark, clear, sockets: sockets?.mesh };
}

function remote(batch, hit) {
  if (hit.stage === 1) {
    const buttons = batch.filter((q) => q.role !== 'remoteCase' && !q.loose);
    buttons.sort((a, b) => a.center.distanceToSquared(hit.point) - b.center.distanceToSquared(hit.point));
    hit.deviceRelease = buttons
      .slice(0, 4)
      .filter((q, i) => !i || q.center.distanceToSquared(hit.point) < 0.029 ** 2);
    hit.effect = 'Remote keys torn loose';
    hit.scatter = 1;
  } else {
    hit.deviceRelease = batch.filter((q) => !q.loose);
    hit.remoteCells = true;
    hit.effect = 'Remote casing split';
    hit.scatter = 5;
  }
}

const circuits = new Set(['compressor', 'controls', 'tuner', 'remoteCase']);
const faultScale = { laptop: 0.78, fridge: 0.78, remote: 0.26, router: 0.49 };
function indicator(parts) {
  const base = parts[0].base,
    mat = base.clone();
  Object.assign(mat.defines, base.defines);
  mat.onBeforeCompile = base.onBeforeCompile;
  mat.customProgramCacheKey = base.customProgramCacheKey;
  mat.defaultAttributeValues = base.defaultAttributeValues;
  for (const p of parts) p.mesh.material = p.base = mat;
  const on = mat.color.clone(),
    bright = mat.emissiveIntensity;
  return (failed) => {
    if (failed) mat.color.setRGB(0.024, 0.005, 0.002);
    else mat.color.copy(on);
    mat.emissiveIntensity = failed ? 0 : bright;
  };
}

export function createDevices(parts) {
  const devices = new Map(),
    mounts = deviceMounts(),
    details = deviceDetail();
  let chips;
  for (const p of parts) {
    if (!p || !(nativeDevice(p) || (!p.study && (p.kind === 'screen' || circuits.has(p.role))))) continue;
    if (!devices.has(p.id)) devices.set(p.id, { study: p.study, batch: [], wear: new Map(), pressure: [] });
    const item = devices.get(p.id);
    if (!item.source || p.kind === 'screen') item.source = p;
  }
  for (const p of parts) if (p) devices.get(p.id)?.batch.push(p);
  for (const item of devices.values()) {
    const { source, batch } = item;
    if (source.kind === 'screen') item.panel = displayFilm(source, batch);
    if (item.study === 'laptop' && item.panel) item.keys = keyBank(batch, item.panel.axis);
    const lights = batch.filter((q) => q.role === 'indicator' || q.role === 'status' || q.role === 'scale');
    item.lights = Array.from(Map.groupBy(lights, (q) => q.base).values(), indicator);
    mounts.attach(item);
  }
  function prime(variants, triangle) {
    variants.add(new Mesh(triangle, details.material));
    for (const { keys } of devices.values()) if (keys?.sockets) variants.children.push(keys.sockets);
  }
  // Decide before the joint solver. Only mark commits a fault; replay never
  // fires particles, applies forces, or asks the *current* pose for old contacts.
  function contact(hit) {
    const item = devices.get(hit.id),
      p = parts[hit.piece];
    if (!item || hit.scoring || hit.tool === 'spray') return;
    const { source, panel, batch } = item,
      { stage } = hit;
    if (item.study) {
      deviceContact(item, p, hit);
      if (hit.electric)
        hit.faultScale = item.study === 'tv' && hit.film ? 0.19 : (faultScale[item.study] ?? 1);
      return;
    }
    if (p.loose || p.free) return;
    const tv = source.profile === 'tv',
      computer = source.profile === 'monitor';
    if (source.role === 'remoteCase') {
      remote(batch, hit);
      hit.electric = !item.failed && stage >= 2;
    } else if (p === source && panel) {
      if (stage <= (tv ? 4 : 2)) {
        panel.contact(hit);
        hit.deviceHeld = true;
        if (!hit.film) {
          hit.effect = 'Backing creased';
          hit.scatter = 2;
        }
        if (tv && stage === 4) {
          hit.dismount = true;
          hit.effect = 'Mount detached';
        }
      } else if (!tv && !computer) {
        hit.deviceRelease = batch.filter((q) => !q.loose);
        hit.effect = 'Phone split open';
      }
      hit.electric = !item.failed && stage >= 2;
    } else if (computer || tv) {
      if (computer && stage < 3) {
        item.keys ??= keyBank(batch, panel.axis);
        item.keys.contact(hit);
        if (!hit.keyLoss && p.role === 'base') {
          hit.deviceHeld = true;
          hit.effect = stage === 1 ? 'Palm rest dented' : 'Chassis buckled';
          hit.scatter = 2;
        }
      }
      hit.electric = !item.failed && stage === 2 && p.role !== 'stand';
    } else if (p === source) {
      hit.electric = !item.failed && stage >= 2;
      if (hit.electric) {
        hit.deviceHeld = true;
        hit.effect = 'Control board shorted';
        hit.scatter = 2;
      } else if (p.role === 'tuner' && stage === 1) {
        hit.deviceHeld = true;
        hit.effect = 'Tuner cracked';
        hit.scatter = 2;
      }
    }
    if (hit.electric && hit.deviceHeld && panel) hit.effect += ' · short circuit';
  }
  function mark(hit, now) {
    const item = devices.get(hit.id);
    if (!item) return false;
    if (hit.deviceWear) item.wear.set(hit.deviceWear, (item.wear.get(hit.deviceWear) ?? 0) + 1);
    if (hit.electric) {
      item.failed = true;
      for (const light of item.lights) light(true);
    }
    if (item.study) {
      if (hit.displayPressure) item.pressure.push(hit.localPoint);
      if (hit.film && (hit.perforated || hit.deviceCuts?.has(item.source))) item.hole = hit.localPoint;
      mounts.mark(hit, now);
      if (chips && now !== undefined) ejectDevice(chips.world, item, hit);
      if (hit.tool !== 'saw') details.mark(item, parts[hit.piece], hit, now);
      item.panel?.sync();
    }
    item.panel?.mark(hit, now);
    if (hit.keyLoss) item.keys.mark(hit.keyLoss);
    return !!(hit.film || hit.keyLoss);
  }
  function clear() {
    for (const item of devices.values()) {
      item.failed = false;
      item.hole = null;
      item.wear.clear();
      item.pressure.length = 0;
      for (const light of item.lights) light(false);
      item.panel?.clear();
      item.panel?.sync();
      item.keys?.clear();
    }
    mounts.clear();
    details.clear();
  }
  function tick(now) {
    mounts.tick(now);
    details.tick(now);
    for (const { panel } of devices.values()) panel?.tick(now);
  }
  return {
    prime,
    contact,
    mark,
    clear,
    tick,
    restoreKeys: h => devices.get(h.id)?.keys?.contact(h),
    frame: p => devices.get(p.id)?.panel?.frame,
    snapshot: mounts.snapshot,
    restore: mounts.restore,
    bind(value) {
      chips = value;
      mounts.bind(value);
    },
  };
}
