import * as T from 'three';
import { isAssembly } from '../physics/joints.js';
import { surfaceBounds } from '../render/surface-bounds.js';
import { trianglePages } from '../render/triangle-pages.js';

const names = {
  wood: 'Wood',
  glass: 'Glass',
  metal: 'Metal',
  screen: 'Display',
  plastic: 'Plastic',
  fabric: 'Fabric',
  paper: 'Paper',
  ceramic: 'Ceramic',
  unknown: 'Unknown material',
};
const width = 1600,
  height = 1000;
const inside = (x, y) => x >= 0 && x < width && y >= 0 && y < height;
const clamp = T.MathUtils.clamp;

// Clip [0, Infinity] against the three slabs. Strict comparisons leave a
// parallel ray on a face (0 * Infinity) unconstrained on that side.
function boxEntry({ min, max }, origin, ix, iy, iz) {
  let near = 0,
    far = Infinity;
  const x0 = ((ix >= 0 ? min : max).x - origin.x) * ix,
    x1 = ((ix >= 0 ? max : min).x - origin.x) * ix;
  if (x1 < 0) return -1;
  if (x0 > near) near = x0;
  if (x1 < far) far = x1;
  const y0 = ((iy >= 0 ? min : max).y - origin.y) * iy,
    y1 = ((iy >= 0 ? max : min).y - origin.y) * iy;
  if (y0 > far || y1 < near) return -1;
  if (y0 > near) near = y0;
  if (y1 < far) far = y1;
  const z0 = ((iz >= 0 ? min : max).z - origin.z) * iz,
    z1 = ((iz >= 0 ? max : min).z - origin.z) * iz;
  if (z0 > far || z1 < near) return -1;
  return z0 > near ? z0 : near;
}

export function nearestSurface(ray) {
  const candidates = [],
    pool = [],
    hits = [],
    entry = new T.Vector3(),
    bounds = new T.Box3();
  const byDistance = (a, b) => a.distance - b.distance;
  return function nearest(meshes) {
    // Bounds only order the work. A cut-out, gap or fold can still let
    // the ray through, so stop only behind a real triangle intersection.
    candidates.length = 0;
    const { origin, direction } = ray.ray,
      ix = 1 / direction.x,
      iy = 1 / direction.y,
      iz = 1 / direction.z;
    for (const mesh of meshes) {
      const box = mesh.geometry.boundingBox;
      let distance = 0;
      if (box) {
        const t = boxEntry(surfaceBounds(box, mesh.matrixWorld, bounds), origin, ix, iy, iz);
        if (t < 0) continue;
        if (t > 0) {
          // Keep Three's world-space rounding for far and equal-distance hits.
          distance = ray.ray.at(t, entry).distanceTo(origin);
          if (distance > ray.far) continue;
        }
      }
      const c = (pool[candidates.length] ??= {});
      c.mesh = mesh;
      c.distance = distance;
      candidates.push(c);
    }
    candidates.sort(byDistance);
    let front;
    for (const c of candidates) {
      if (front && c.distance > front.distance + 0.000001) break;
      hits.length = 0;
      const mesh = c.mesh;
      const hit =
        mesh.geometry.index?.count >= 24000 && mesh.userData.part?.weave
          ? trianglePages(mesh).intersect(ray, hits)
          : ray.intersectObject(mesh, false, hits)[0];
      if (hit && (!front || hit.distance < front.distance)) front = hit;
    }
    // The owner's remote picker may not run again after a restart. Reuse
    // the scratch records without keeping any old fragments reachable.
    for (const c of candidates) c.mesh = null;
    hits.length = 0;
    return front;
  };
}

export function createPicker(room, camera, regions) {
  const { parts, atlas, offsets, lens, colors, depthStep, projected = new Map() } = room;
  const depthTolerance = Math.max(0.036, depthStep * 0.65);
  const ray = new T.Raycaster(),
    ndc = new T.Vector2(),
    nearest = nearestSurface(ray);
  const local = new T.Vector3(),
    view = new T.Vector3();
  const inverse = new T.Matrix4();
  const keyRows = room.keyRows ?? [],
    keyHits = [];

  function describe(p, x, y, kind, point, mode) {
    const index = colors.indexOf(kind);
    if (!names[kind]) return null;
    const [x0, y0, x1, y1] = regions[p.id - 1].rect;
    view.copy(point).project(camera);
    const layer = mode === 'photo' && projected.get(p.id)?.shift;
    const photo = mode === 'photo' && !p.loose && (!p.moved || layer);
    const u = photo ? ((x + 0.5) / width) * (layer?.z ?? 1) + (layer?.x ?? 0) : view.x * 0.5 + 0.5;
    const v = photo ? ((y + 0.5) / height) * (layer?.z ?? 1) + (layer?.y ?? 0) : 0.5 - view.y * 0.5;
    // Project the member's long axis into the original photo, not the current view.
    let grain = 0;
    if (kind === 'wood') {
      const a = 4 * p.axis,
        m = p.fromModel.elements;
      grain = Math.atan2(
        -lens * m[a + 1] + (y - height / 2) * m[a + 2],
        lens * m[a] + (x - width / 2) * m[a + 2],
      );
    }
    return {
      x,
      y,
      kind,
      index,
      id: p.id,
      piece: p.index,
      bay: p.bay,
      role: p.role,
      profile: p.profile,
      axis: p.axis,
      grain,
      study: p.study,
      motion: p.motion,
      label: p.label,
      span: Math.max(x1 - x0, y1 - y0),
      point,
      u: clamp(u, 0, 1),
      v: clamp(v, 0, 1),
      pan: clamp(u * 2 - 1, -1, 1),
    };
  }

  function pixel(x, y, mode) {
    if (!inside(x, y)) return null;
    const k = (y * width + x) * 4,
      p = parts[atlas[k + 2]];
    if (!p || p.loose) return null;
    const kind = isAssembly(p) ? p.kind : colors[atlas[k + 1]];
    let u = x,
      v = y;
    // Invert the small calibration field, especially the displaced glass doors.
    const field = p.field;
    for (let i = 0; i < 4 && field >= 0 && inside(u, v); i++) {
      const n = (v * width + u) * 4 + field;
      u = x + 128 - offsets[n];
      v = y + 128 - offsets[n + 1];
    }
    const z = atlas[k + 3] * depthStep;
    const point = new T.Vector3(((u + 0.5 - width / 2) * z) / lens, ((height / 2 - v - 0.5) * z) / lens, -z);
    point.applyMatrix4(p.toRoom);
    p.box.clampPoint(point, point);
    return describe(p, x, y, kind, point, mode);
  }

  function fromRay(contact, mode) {
    const { object, point } = contact,
      p = object.userData.part;
    local.copy(point).applyMatrix4(inverse.copy(object.matrixWorld).invert());
    const fabric =
      p.clothHeight &&
      Math.abs(local.y - p.clothHeight) < 0.014 &&
      Math.abs(contact.face.normal.y) > 0.85 &&
      object.geometry.attributes.outside.getX(contact.face.a) === 1;
    local.applyMatrix4(p.fromModel);
    const sx = Math.floor(width / 2 - (local.x * lens) / local.z),
      sy = Math.floor(height / 2 + (local.y * lens) / local.z);
    const field = p.field,
      n = (sy * width + sx) * 4 + field,
      warped = field >= 0 && inside(sx, sy);
    const x = warped ? sx + offsets[n] - 128 : sx,
      y = warped ? sy + offsets[n + 1] - 128 : sy;
    const j = (y * width + x) * 4;
    const mapped =
      !p.authored &&
      object.geometry.attributes.outside.getX(contact.face.a) === 1 &&
      inside(x, y) &&
      atlas[j + 2] === p.index &&
      Math.abs(atlas[j + 3] * depthStep + local.z) < depthTolerance;
    let kind = mapped ? colors[atlas[j + 1]] : (p.kind ?? 'unknown');
    // A profile describes what is under the skin. It must never transfer a screen onto its back,
    // a pane onto an adjacent timber, or photo material from an object obstructing the original view.
    if (p.apartment) kind = p.kind;
    else if (fabric) kind = 'fabric';
    else if (p.role === 'pane') kind = 'glass';
    else if (p.profile === 'cabinet') kind = kind === 'metal' ? 'metal' : (p.kind ?? 'wood');
    else if (p.role === 'display') kind = mapped && kind === 'screen' ? 'screen' : 'plastic';
    else if (p.role === 'stand') kind = 'plastic';
    else if (p.profile === 'lamp') kind = p.kind;
    else if (p.profile === 'printer')
      kind = p.role === 'feed' || (p.role === 'lid' && kind === 'paper') ? 'paper' : p.kind;
    else if (isAssembly(p)) kind = p.kind;
    else if (p.profile === 'sofa') kind = !mapped && p.role === 'frame' ? 'wood' : 'fabric';
    else if (p.profile === 'pillow') kind = 'fabric';
    const uv = mapped ? [x, y] : (p.photo ?? [sx, sy]);
    const result = describe(p, ...uv, kind, point.clone(), mode);
    if (result) {
      result.unmapped = !mapped;
      if (p.shards) result.shard = object.userData.shard;
      if (!mapped) {
        if (p.weave) {
          // Pick the displaced face, but keep damage anchored to its original yarn.
          const { a, b, c } = contact.face,
            { fibreRest, normal } = object.geometry.attributes;
          result.weave = p.weave;
          result.paintNormal = new T.Triangle()
            .setFromAttributeAndIndices(fibreRest, a, b, c)
            .getNormal(new T.Vector3());
          result.localPoint = T.Triangle.getInterpolatedAttribute(
            fibreRest,
            a,
            b,
            c,
            contact.barycoord,
            new T.Vector3(),
          );
          result.localNormal = T.Triangle.getInterpolatedAttribute(
            normal,
            a,
            b,
            c,
            contact.barycoord,
            new T.Vector3(),
          ).normalize();
        } else {
          result.localPoint = point.clone().applyMatrix4(inverse);
          result.localNormal = contact.face.normal.clone();
          result.cutFace = object.geometry.attributes.outside?.getX(contact.face.a) === 0;
          if (p.role === 'wall') result.wallFace = object.geometry.attributes.wallFace?.getX(contact.face.a);
        }
      }
    }
    return result;
  }

  function at(u, v, mode, reticle = false) {
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
    ray.setFromCamera(ndc.set(u * 2 - 1, 1 - v * 2), camera);
    if (mode === 'photo') {
      const x = Math.floor(u * width),
        y = Math.floor(v * height),
        k = (y * width + x) * 4;
      const owner = parts[atlas[k + 2]];
      const vacated = owner?.loose || owner?.moved;
      let depth = !owner || vacated ? 30 : atlas[k + 3] * depthStep;
      let px = vacated ? -1 : x,
        py = y;
      for (const [id, { shift, support }] of projected) {
        const a = Math.floor(((u - shift.x) * width) / shift.z),
          b = Math.floor(((v - shift.y) * height) / shift.z);
        if (!inside(a, b)) continue;
        const i = (b * width + a) * 4;
        if (atlas[i] !== id) continue;
        let z = atlas[i + 3] * depthStep + shift.w;
        if (atlas[k] === support || atlas[k] === id)
          z = Math.min(z, atlas[k + 3] * depthStep * (atlas[k] === id ? 0.9 : 0.99));
        if (z < depth) {
          px = a;
          py = b;
          depth = Math.max(0.1, z);
        }
      }
      // The mesh under a projected layer must never compete with its own photographed face.
      const front = ray
        .intersectObjects(vacated ? room.selected : room.fallen, false)
        .find(({ object, face }) => {
          const p = object.userData.part;
          return (
            !projected.has(p.id) &&
            (p.loose ||
              p.moved ||
              p.id !== atlas[k] ||
              p.profile === 'bed' ||
              p.profile === 'lamp' ||
              !object.geometry.attributes.outside.getX(face.a))
          );
        });
      if (front && -local.copy(front.point).applyMatrix4(room.originalView).z < depth)
        return fromRay(front, mode);
      return px < 0 ? null : pixel(px, py, mode);
    }
    if (reticle) ray.far = 2.2;
    let contact = room.scenery ? nearest(room.selected) : ray.intersectObjects(room.selected, false)[0],
      key;
    ray.far = Infinity;
    // A shallow ray through the top of a raised key can miss the keyboard
    // entirely. Compare actual surfaces so the case and any occluders still win.
    for (const row of keyRows) {
      if (!row.mesh.visible) continue;
      keyHits.length = 0;
      const front = ray.intersectObject(row.mesh, false, keyHits)[0];
      keyHits.length = 0;
      if (front && (!contact || front.distance < contact.distance)) {
        contact = front;
        key = row.instances[front.instanceId];
      }
    }
    if (!contact) return null;
    if (mode === 'walk' && contact.distance > 2.2) return { far: true };
    // A cast slab or stair tread stops the ray even though it is not a prop.
    if (room.scenery?.length) {
      ray.far = contact.distance - 0.0002;
      const blocked = nearest(room.scenery);
      ray.far = Infinity;
      if (blocked) return null;
    }
    if (key) {
      const { part, rest, joint } = key;
      const hit = describe(part, ...(part.photo ?? [0, 0]), part.kind, contact.point, mode);
      hit.unmapped = true;
      hit.keyJoint = joint;
      hit.localPoint = contact.point.clone().applyMatrix4(inverse.copy(part.mesh.matrixWorld).invert());
      hit.localNormal = contact.face.normal.clone().transformDirection(rest);
      return hit;
    }
    const hit = fromRay(contact, mode);
    if (keyRows.length && hit?.role === 'keys') hit.keyJoint = 0;
    return hit;
  }
  return { at, describe };
}
