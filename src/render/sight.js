import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Frustum, Matrix4, Vector3 } from 'three';
import { isIdentity, maxProjection, surfaceBounds } from './surface-bounds.js';
import { trianglePages } from './triangle-pages.js';

// The skyline is one indexed mesh per finish, in street order. While walking,
// select runs in the original index buffer without uploading any geometry.
function streets(mesh) {
  const g = mesh.geometry,
    index = g.index.array,
    position = g.attributes.position;
  const pages = [],
    point = new Vector3(),
    stride = 256 * 3;
  for (let i = 0; i < index.length; i += stride) {
    const box = new Box3(),
      end = Math.min(index.length, i + stride);
    for (let j = i; j < end; j++) box.expandByPoint(point.fromBufferAttribute(position, index[j]));
    pages.push(box.expandByScalar(0.001));
  }
  const material = mesh.material,
    materials = [material],
    original = g.groups,
    runs = [],
    pool = [];
  // A stationary eye often sees dozens of disjoint runs through the same
  // window. Pack those indices once, in order, sharing the original vertices.
  // Bound the extra storage and keep using runs for rapidly changing views.
  let packed;
  const capacity = Math.min(index.length, 384 * 1024);
  function pack(length) {
    if (!packed) {
      packed = new BufferGeometry();
      packed.attributes = g.attributes;
      packed.boundingSphere = g.boundingSphere;
      packed.setIndex(new BufferAttribute(new index.constructor(capacity), 1).setUsage(DynamicDrawUsage));
      g.addEventListener('dispose', () => packed.dispose());
    }
    const dst = packed.index;
    let offset = 0;
    for (const { start, count } of runs) {
      dst.array.set(index.subarray(start, start + count), offset);
      offset += count;
    }
    packed.setDrawRange(0, length);
    dst.clearUpdateRanges();
    dst.addUpdateRange(0, length);
    dst.needsUpdate = true;
  }
  const selected = new Uint8Array(pages.length);
  let ready = false;
  function select(visible, partial) {
    let count = 0,
      length = 0,
      same = partial,
      last;
    for (let i = 0; i < pages.length; i++) {
      const show = Number(visible(pages[i]));
      if (selected[i] !== show) same = false;
      selected[i] = show;
      if (!show) continue;
      const start = i * stride;
      if (!last || last.start + last.count !== start) {
        last = pool[count] ??= { materialIndex: 0 };
        last.start = start;
        last.count = 0;
        runs[count++] = last;
      }
      const size = Math.min(stride, index.length - start);
      last.count += size;
      length += size;
    }
    runs.length = count;
    if (!same) ready = false;
    if (same && count > 3 && length <= capacity) {
      if (!ready) pack(length);
      ready = true;
      mesh.geometry = packed;
      return;
    }
    g.groups = runs;
    mesh.material = materials;
  }
  function restore() {
    mesh.geometry = g;
    g.groups = original;
    mesh.material = material;
  }
  return { select, restore };
}

// Each view gets its own selection. The sun and the reflection probe need
// the complete scene. Never remove the original meshes from picking.
export function apartmentSight(parts, model, scenery) {
  const frustum = new Frustum(),
    clip = new Matrix4();
  const hidden = [],
    outside = [],
    fixed = [...scenery],
    panels = [];
  const openings = [],
    portals = [],
    city = [],
    batches = new Set();
  let player, partial;
  const excluded = [],
    candidates = [];
  let cached = false;
  // Three draws the shadow map before it calls onBeforeRender. Select only
  // for the player's eye, even when the same mesh is in the mirror or probe.
  function paged(mesh) {
    if (!(mesh.geometry.index?.count >= 24000)) return;
    const pages = trianglePages(mesh);
    mesh.onBeforeRender = (_renderer, _scene, camera, g) => {
      if (camera === player) pages.select(g, clip);
    };
    mesh.onAfterRender = pages.restore;
  }
  for (const mesh of model.children)
    if (mesh.name === 'city' || mesh.name === 'sky' || mesh.name === 'courtyard') outside.push(mesh);
  for (const mesh of outside) {
    if (mesh.name === 'city' && mesh.geometry.index?.count >= 24000) city.push(streets(mesh));
    else paged(mesh);
  }
  for (const p of parts) {
    if (!p) continue;
    if (p.weave) paged(p.mesh);
    // Write furniture depth before the expensive plaster and parquet shaders.
    // Keep glass in the existing back-to-front transparent pass.
    if (p.profile !== 'architecture' && !p.mesh.material.transparent) p.mesh.renderOrder = -1;
    if (p.role === 'window' || p.role === 'entryDoor') {
      // Include reveals, top lights and the space around the door leaf. Keep
      // the original opening even when the pane/door has left its frame.
      openings.push({ box: p.box.clone().expandByScalar(0.24), side: Math.sign(p.center.x) });
    }
    if (p.role !== 'brick') fixed.push(p.mesh);
    if (p.mesh.userData.batch) batches.add(p.mesh.userData.batch);
    if (p.role !== 'wall' || p.box.min.y >= 0.01 || p.mesh.material.transparent) continue;
    const { min, max } = p.box;
    // Keep the window wall and the wall behind the virtual mirror eye out
    // of the occluders. The two sides of a doorway are separate solid spans.
    const side = p.size.x < 0.05 && p.size.z > 0.05 && min.x > 0;
    if (!side && !(p.size.z < 0.05 && p.size.x > 0.3 && min.z >= 0 && max.z <= 8)) continue;
    const upper = parts.find(
      (q) =>
        q?.role === 'wall' &&
        !q.mesh.material.transparent &&
        Math.abs(q.box.min.y - max.y) < 0.0001 &&
        q.box.min.x === min.x &&
        q.box.max.x === max.x &&
        q.box.min.z === min.z &&
        q.box.max.z === max.z,
    );
    if (!upper) continue;
    panels.push({
      side,
      plane: side ? p.center.x : p.center.z,
      left: side ? min.z : min.x,
      right: side ? max.z : max.x,
      top: upper.box.max.y,
      lower: p.mesh,
      upper: upper.mesh,
      first: p.mesh.geometry,
      second: upper.mesh.geometry,
    });
  }
  for (const mesh of batches) fixed.push(mesh);
  panels.sort((a, b) => a.side - b.side || a.plane - b.plane || a.left - b.left);
  const spans = [],
    bounds = new Box3(),
    eye = new Vector3();
  function inView({ min, max }) {
    for (const { normal, constant } of frustum.planes) {
      if (maxProjection(min, max, normal.x, normal.y, normal.z, constant) < 0) return false;
    }
    return true;
  }
  // Slopes from the eye through all eight corners of each reveal. Use
  // both depths, so even an oblique view along a jamb remains conservative.
  function streetVisible(box) {
    if (!inView(box)) return false;
    const { min, max } = box;
    for (const p of portals) {
      const far = p.side > 0 ? max.x - eye.x : eye.x - min.x;
      if (far < p.near) continue;
      if (p.near <= 0) return true;
      const near = Math.max(p.near, p.side > 0 ? min.x - eye.x : eye.x - max.x);
      if (
        min.z - eye.z > p.right * (p.right > 0 ? far : near) ||
        max.z - eye.z < p.left * (p.left < 0 ? far : near)
      )
        continue;
      if (
        min.y - eye.y > p.top * (p.top > 0 ? far : near) ||
        max.y - eye.y < p.bottom * (p.bottom < 0 ? far : near)
      )
        continue;
      return true;
    }
    return false;
  }
  function hide(mesh) {
    mesh.visible = false;
    hidden.push(mesh);
  }
  function occluded({ min, max }) {
    // Project the full box onto a surviving wall. Both near and far corners
    // must be covered; a sliver through an open doorway stays visible.
    for (const wall of spans) {
      const { side, plane, distance, origin, across } = wall;
      const lo = side ? min.x : min.z,
        hi = side ? max.x : max.z;
      if (distance > 0 ? lo <= plane : hi >= plane) continue;
      const a = distance / (lo - origin),
        b = distance / (hi - origin);
      const x0 = (side ? min.z : min.x) - across,
        x1 = (side ? max.z : max.x) - across;
      if (
        across + Math.min(x0 * a, x0 * b) <= wall.left + 0.002 ||
        across + Math.max(x1 * a, x1 * b) >= wall.right - 0.002
      )
        continue;
      const y0 = min.y - eye.y,
        y1 = max.y - eye.y;
      if (eye.y + Math.min(y0 * a, y0 * b) > 0.002 && eye.y + Math.max(y1 * a, y1 * b) < wall.top - 0.002)
        return true;
    }
    return false;
  }
  const crop = new Matrix4();
  function prepare(camera, frame) {
    player = camera;
    partial = !!frame;
    if (!partial) cached = false;
    eye.copy(camera.position);
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (partial && !cached) frustum.setFromProjectionMatrix(clip);
    if (!partial || !cached) prepareWalls();
    if (partial) {
      if (!cached) {
        // Only suits move until the next full draw. Classify the stationary
        // apartment once, then test just the survivors against each crop.
        excluded.length = candidates.length = 0;
        for (const mesh of fixed) {
          if (!mesh.visible || !mesh.geometry.boundingBox) continue;
          const b = surfaceBounds(mesh.geometry.boundingBox, mesh.matrix, bounds);
          if (!inView(b) || occluded(b)) excluded.push(mesh);
          else candidates.push(mesh);
        }
        cached = true;
      }
      // Narrow the culling planes only. Rasterization keeps the original
      // projection, pixel coordinates, material derivatives and MSAA grid.
      const { width, height, scissor } = frame;
      const { x, y, z: w, w: h } = scissor;
      crop.makeScale(width / w, height / h, 1);
      crop.setPosition((width - 2 * x - w) / w, (height - 2 * y - h) / h, 0);
      clip.premultiply(crop);
    }
    frustum.setFromProjectionMatrix(clip);
  }
  function prepareWalls() {
    spans.length = 0;
    for (const w of panels) {
      const origin = w.side ? eye.x : eye.z,
        distance = w.plane - origin;
      if (
        Math.abs(distance) <= 0.06 ||
        !(w.lower.visible || w.lower.userData.batch) ||
        !(w.upper.visible || w.upper.userData.batch) ||
        w.lower.geometry !== w.first ||
        w.upper.geometry !== w.second ||
        !isIdentity(w.lower.matrix) ||
        !isIdentity(w.upper.matrix)
      )
        continue;
      const prev = spans.at(-1);
      if (
        prev &&
        prev.side === w.side &&
        prev.plane === w.plane &&
        prev.right === w.left &&
        prev.top === w.top
      )
        prev.right = w.right;
      else {
        const span = (w.span ??= { side: w.side, plane: w.plane, left: w.left, top: w.top });
        span.origin = origin;
        span.across = w.side ? eye.z : eye.x;
        span.distance = distance;
        span.right = w.right;
        spans.push(span);
      }
    }
  }
  function cull(shadows) {
    // The solid backing behind plaster and brick is permanent. From inside
    // the flat the skyline is reachable only through a bay or the stairwell.
    if (
      eye.x > -2.15 &&
      eye.x < 2.15 &&
      eye.z > -4.6 &&
      eye.z < 8.8 &&
      eye.y > 0.05 &&
      eye.y < 2.69 &&
      openings.length
    ) {
      portals.length = 0;
      for (const p of openings) {
        if (!inView(p.box) || occluded(p.box)) continue;
        const { min, max } = p.box;
        p.near = p.side > 0 ? min.x - eye.x : eye.x - max.x;
        const far = p.side > 0 ? max.x - eye.x : eye.x - min.x;
        p.left = (min.z - eye.z) / (min.z < eye.z ? p.near : far);
        p.right = (max.z - eye.z) / (max.z > eye.z ? p.near : far);
        p.bottom = (min.y - eye.y) / (min.y < eye.y ? p.near : far);
        p.top = (max.y - eye.y) / (max.y > eye.y ? p.near : far);
        portals.push(p);
      }
      if (portals.length) {
        for (const street of city) street.select(streetVisible, partial);
      } else for (const mesh of outside) if (mesh.visible) hide(mesh);
    }
    if (partial) {
      for (const mesh of excluded) if (mesh.visible) hide(mesh);
      for (const mesh of candidates)
        if (mesh.visible && !inView(surfaceBounds(mesh.geometry.boundingBox, mesh.matrix, bounds))) hide(mesh);
    } else if (!shadows) cullSurfaces(false);
  }
  function cullSurfaces(keepCasters) {
    for (const mesh of fixed) {
      if (!mesh.visible || (keepCasters && mesh.castShadow)) continue;
      const box = mesh.geometry.boundingBox;
      if (!box) continue;
      const b = surfaceBounds(box, mesh.matrix, bounds);
      if (!inView(b) || occluded(b)) hide(mesh);
    }
  }
  function restore() {
    for (const mesh of hidden) mesh.visible = true;
    hidden.length = 0;
    for (const street of city) street.restore();
  }
  return { prepare, occluded, cull, cullSurfaces, restore };
}
