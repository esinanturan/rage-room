import * as T from 'three';
import { bodyState, setBody, shapeNode, shapeLeaves, shapeHit } from './room-shapes.js';
import R from '@dimforge/rapier3d-compat';
import { createRng } from '../util/rng.js';
import { createJoints } from './joints.js';
import { createMobility } from './mobility.js';
import { createMechanisms } from './mechanisms.js';
import { motorThreshold } from './tool-contact.js';
import { stock, bodyWeight, surface, weigh, pointImpulse, obliqueHull } from './contact-stock.js';
import { fracturePiece } from './breakup.js';
import { furnitureBoard, gouge } from './timber.js';
import { paneFragments, paneCracks, paneLimit, releasePane, createPaneWaves } from './panes.js';
import { brittleRelease } from './brittle.js';
import { masonryRelease } from './masonry.js';
import { createLanding } from '../game/landing.js';
import { createBeds, pryBoard } from './floor.js';
import { collisionIndices } from './plaster.js';
import { createRestTracker } from './rest.js';
import { createClinks, earPan } from './clinks.js';
import { createLiquids } from './liquids.js';
export { stageKey } from './joints.js';

const density = {
  glass: 190,
  ceramic: 215,
  wood: 150,
  metal: 460,
  screen: 230,
  plastic: 120,
  fabric: 38,
  paper: 75,
};
const maxExtra = 192;
const glazed = (p) => p.role === 'window' || p.role === 'showerScreen';
const cutCount = (p) => p.cutCount ?? p.cuts?.length;

// Trace teeth along the bar, not just at the projection of a member's
// centre. On a grazing stroke only the last few centimetres may cross it.
// Stop at the next tier, and never propagate through a different assembly.
function crossMembers(batch, p, hit, release) {
  if (!hit.kerf || !hit.localNormal || p.kind !== 'wood' || p.free || !release.has(p) || batch.length === 1)
    return;
  const depth = hit.localNormal.clone().transformDirection(p.mesh.matrix).negate();
  const ray = new T.Raycaster(new T.Vector3(), depth, 0, 0.205),
    hits = [];
  const slatted = p.study === 'shoe-rack' || p.study === 'bed';
  const steps = slatted ? 18 : 14,
    limit = slatted ? 5 : 2;
  let cuts;
  for (const q of batch) {
    if (
      q.kind !== 'wood' ||
      q.loose ||
      q.free ||
      q.shards ||
      release.has(q) ||
      q.box.distanceToPoint(hit.point) > 0.29
    )
      continue;
    const { x, y, z } = q.size;
    if (Math.min(Math.max(x, y), Math.max(y, z), Math.max(z, x)) > 0.12) continue;
    q.mesh.updateMatrixWorld();
    // Start at the strike. Narrow rails between two slats still need a real
    // triangle intersection; the bounding box is only a rejection test.
    for (let i = 0; i <= 2 * steps; i++) {
      const along = (i & 1 ? i + 1 : -i) * 0.006;
      ray.ray.origin.copy(hit.point).addScaledVector(hit.kerf, along).addScaledVector(depth, -0.023);
      if (!ray.ray.intersectsBox(q.box)) continue;
      hits.length = 0;
      ray.intersectObject(q.mesh, false, hits);
      if (!hits.length) continue;
      const { point, face } = hits[0];
      (cuts ??= new Map()).set(q, {
        ...hit,
        piece: q.index,
        role: q.role,
        point,
        localNormal: face.normal,
        localPoint: point.clone().applyMatrix4(q.mesh.matrixWorld.clone().invert()),
      });
      release.add(q);
      break;
    }
    if (cuts?.size === limit) break;
  }
  return cuts;
}

// Bound checks alone pick the wrong cell at overlapping tips. Compare the
// actual surfaces, in the same rest coordinates used by subsequent picks.
const face = new T.Triangle(),
  closest = new T.Vector3();
function surfaceDistance(g, at, best) {
  if (g.boundingBox.distanceToPoint(at) >= best) return Infinity;
  const { position } = g.attributes,
    index = g.index?.array,
    count = index?.length ?? position.count;
  let d2 = Infinity;
  for (let i = 0; i < count && d2 > 0; i += 3) {
    face.setFromAttributeAndIndices(
      position,
      index ? index[i] : i,
      index ? index[i + 1] : i + 1,
      index ? index[i + 2] : i + 2,
    );
    d2 = Math.min(d2, face.closestPointToPoint(at, closest).distanceToSquared(at));
  }
  return Math.sqrt(d2);
}

function shadowPool(scene, count, direction = new T.Vector2(0.15, -0.11)) {
  // All contacts share one instanced draw. The umbra shrinks and the penumbra widens with height.
  const plane = new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const fade = new T.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(T.DynamicDrawUsage);
  plane.setAttribute('fade', fade);
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `attribute vec4 fade;varying vec4 footprint;varying vec2 core;
      void main(){footprint=vec4(uv*2.-1.,fade.xy);core=fade.zw;
        gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec4 footprint;varying vec2 core;
      void main(){
        float shadow;
        if(core.x>0.){
          vec2 edge=max(abs(footprint.xy)-core,vec2(0.))/(1.-core);
          float d=dot(edge,edge);
          shadow=exp(-4.2*d)*(1.-smoothstep(.68,1.,d));
        }else{
          float r2=dot(footprint.xy,footprint.xy),a=footprint.z;
          vec2 square=footprint.xy*footprint.xy;
          shadow=(.45*exp(-24.*dot(square,square))*a+.31*exp(-3.8*r2))*a;
          shadow*=1.-smoothstep(.72,1.,r2);
        }
        gl_FragColor=vec4(vec3(.024,.014,.008),shadow*footprint.w);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new T.InstancedMesh(plane, material, count);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  scene.add(mesh);
  const matrix = new T.Matrix4();
  function add(position, rotation, size, glass, level = 0) {
    // Project three oriented edges onto the floor; a thin diagonal plank should cast a
    // thin diagonal shadow, not the shadow of its axis-aligned bounding box.
    matrix.makeRotationFromQuaternion(rotation);
    const m = matrix.elements;
    const height = Math.max(
      0,
      position.y -
        level -
        0.5 * (Math.abs(m[1]) * size.x + Math.abs(m[5]) * size.y + Math.abs(m[9]) * size.z),
    );
    const extent = Math.max(size.x, size.y, size.z),
      range = Math.min(0.66, 0.09 + extent * 0.82);
    if (height >= range) return;
    let xx = 0,
      zz = 0,
      xz = 0;
    for (let i = 0; i < 3; i++) {
      const x = m[i * 4] * size.getComponent(i),
        z = m[i * 4 + 2] * size.getComponent(i);
      xx += x * x;
      zz += z * z;
      xz += x * z;
    }
    const sum = xx + zz,
      diff = Math.hypot(xx - zz, 2 * xz),
      angle = -0.5 * Math.atan2(2 * xz, xx - zz);
    const spread = 0.012 + height * 0.98;
    const w = Math.sqrt((sum + diff) * 0.5) * 1.53 + spread,
      d = Math.sqrt(Math.max(0, (sum - diff) * 0.5)) * 1.53 + spread;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    matrix.set(
      c * w,
      0,
      s * d,
      position.x + height * direction.x,
      0,
      1,
      0,
      level + (level ? 0.001 : 0.004),
      -s * w,
      0,
      c * d,
      position.z + height * direction.y,
      0,
      0,
      0,
      1,
    );
    fade.setXYZW(mesh.count, 1 - height / range, glass ? 0.38 : extent < 0.14 ? 0.76 : 0.84, 0, 0);
    mesh.setMatrixAt(mesh.count++, matrix);
  }
  // The wide penumbra under furniture or behind a speaker is larger than
  // the screen-space contact kernel. Keep it attached to the remaining body.
  function nearPlane(axis, level, side, x, y, w, h, gap, opacity) {
    const range = Math.min(0.68, 0.1 + 0.85 * Math.sqrt(w * h));
    if (gap >= range || w < 0.055 || h < 0.055) return;
    gap = Math.max(0, gap);
    const blur = 0.053 + Math.min(0.22, 0.24 * Math.sqrt(w * h)) + 0.51 * gap;
    const width = w + 2 * blur,
      height = h + 2 * blur;
    if (axis === 'y') matrix.set(width, 0, 0, x, 0, 1, 0, level, 0, 0, height, y, 0, 0, 0, 1);
    else if (axis === 'z') matrix.set(width, 0, 0, x, 0, 0, -height, y, 0, 1, 0, level, 0, 0, 0, 1);
    else matrix.set(0, side, 0, level, 0, 0, -height, y, -side * width, 0, 0, x, 0, 0, 0, 1);
    fade.setXYZW(mesh.count, 0, opacity * (1 - gap / range) ** 2, (0.72 * w) / width, (0.72 * h) / height);
    mesh.setMatrixAt(mesh.count++, matrix);
  }
  const box = new T.Box3(),
    center = new T.Vector3(),
    size = new T.Vector3();
  function enclosure(batch, [left, right, back]) {
    box.makeEmpty();
    let solid = 0;
    for (const p of batch) {
      if (p.loose || p.free) continue;
      box.union(p.box);
      solid++;
    }
    if (!solid) return;
    box.getSize(size);
    if (Math.max(size.x, size.y, size.z) < 0.19) return;
    box.getCenter(center);
    const weight = Math.sqrt(solid / batch.length);
    if (size.y > 0.1) {
      nearPlane('y', 0.003, 1, center.x, center.z, size.x, size.z, box.min.y, 0.45 * weight);
    }
    nearPlane('z', back + 0.003, 1, center.x, center.y, size.x, size.y, box.min.z - back, 0.54 * weight);
    nearPlane('x', left + 0.003, 1, center.z, center.y, size.z, size.y, box.min.x - left, 0.54 * weight);
    nearPlane('x', right - 0.003, -1, center.z, center.y, size.z, size.y, right - box.max.x, 0.54 * weight);
  }
  return {
    begin(start) {
      mesh.count = start;
    },
    get count() {
      return mesh.count;
    },
    add,
    enclosure,
    end(start) {
      if (mesh.count <= start) return;
      // A restore and a draw can precede the same GPU upload. Include any
      // earlier edits that Three hasn't consumed yet.
      for (const attr of [mesh.instanceMatrix, fade]) {
        const first = Math.min(start * attr.itemSize, attr.updateRanges[0]?.start ?? Infinity);
        attr.clearUpdateRanges();
        attr.addUpdateRange(first, mesh.count * attr.itemSize - first);
        attr.needsUpdate = true;
      }
    },
  };
}

// The visible foot of a splayed leg is not under the centre of its collision box.
// Measure the sole once in bind space. Its contact travels with this joint until release.
function floorContacts(parts, byId) {
  const contacts = [],
    point = new T.Vector3(),
    bounds = new T.Box3();
  for (const p of parts) {
    if (!p || p.foot || p.profile === 'architecture') continue;
    if (p.parent != null) {
      // Only the feet at the bottom of the object cast contact shadows on a
      // counter. A shade or a shard half-way up a vase is not another foot.
      const bearing = byId.get(p.parent)?.find((q) => q.contents.includes(p));
      if (bearing && Math.abs(p.box.min.y - bearing.box.max.y) < 0.018 && Math.max(p.size.x, p.size.z) < 0.48)
        contacts.push({ p, size: p.size, level: p.box.min.y + 0.0015, bearing });
      continue;
    }
    if (p.mount !== 'floor' || p.box.min.y > 0.019) continue;
    const { position } = p.mesh.geometry.attributes;
    bounds.makeEmpty();
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(p.fit);
      if (point.y < 0.024) bounds.expandByPoint(point);
    }
    if (bounds.isEmpty()) continue;
    const size = bounds.getSize(new T.Vector3());
    // Never turn separated wheels or a pair of feet into a filled black rectangle.
    if (Math.max(size.x, size.z) > 0.62) continue;
    size.set(Math.max(0.032, size.x) + 0.039, 0.012, Math.max(0.032, size.z) + 0.039);
    const offset = bounds.getCenter(new T.Vector3()).sub(p.center);
    contacts.push({ p, size, offset });
  }
  return contacts;
}

// A mounted finish inside a solid room boundary remains a pickable mesh
// but cannot be a second contact surface. Keep interior partitions intact.
function finish(p) {
  return p.apartment && (p.role === 'screed' || (p.role === 'tile' && p.kind === 'wood') ||
    (p.role === 'wall' && p.study === 'wall') || (p.role === 'roof' && p.study === 'ceiling'));
}

export function createStructure(scene, room, chips, audio, camera) {
  const { parts, byId, fallen } = room;
  const clinks = createClinks(audio, camera, room.box),
    cracks = new Map();
  const joints = createJoints(byId);
  const liquids = parts.some((p) => p?.apartment) ? createLiquids(scene, room, audio) : null;
  const motion = createMobility(room, chips, audio, clinks),
    trees = new Map(),
    splits = new Set(),
    bores = new Map(),
    active = [];
  const mechanisms = createMechanisms(room, chips, motion, audio);
  let physicsTime = 0;
  const settle = room.shared ? createRestTracker() : null;
  let tick = 0;
  const waves = createPaneWaves(kick, (hit) => {
    strike(hit);
    chips.emit(hit, physicsTime);
    audio?.impact(hit);
  });
  const soles = floorContacts(parts, byId),
    upright = new T.Quaternion();
  // Reserve one cut per architectural pane. A wrecked sofa must not reduce
  // a previously cracked window to one solid rectangular projectile.
  const paneBudget = parts.reduce(
    (n, p) =>
      n +
      (p?.apartment && glazed(p)
        ? paneLimit - 1
        : (p?.role === 'toilet' || p?.role === 'lens') && cutCount(p) != null
          ? cutCount(p) - 1
          : 0),
    0,
  );
  const shadows = shadowPool(
    scene,
    parts.length + chips.maxBodies + maxExtra + paneBudget + 4 * byId.size,
    room.shadowDirection,
  );
  // Fixed furniture occupies a stable prefix. Loose debris and falling
  // assemblies write the tail without rebuilding every contact in the flat.
  let fixedShadows = -1,
    shellVisible;
  const footprints = parts.filter((p) => p?.foot);
  for (const { foot } of footprints)
    foot.rotation = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), foot.angle);
  let extra = 0,
    glazing = 0;
  const identity = new T.Matrix4(),
    matrix = new T.Matrix4(),
    q = new T.Quaternion(),
    point = new T.Vector3();
  const beds = createBeds(scene, room.box);
  // A raised rim is not the playing surface. Use the registered contacts on the
  // same table so that a released ball does not start inside a solid tabletop.
  const deckLevels = new Map();
  for (const p of parts)
    if (p?.role === 'ball' && p.parent != null) {
      const level = p.box.min.y;
      deckLevels.set(p.parent, Math.min(level, deckLevels.get(p.parent) ?? level));
    }
  // Group 1: room; 2: furniture; 4: chips. Fixed and dynamic furniture share a single Rapier world.
  for (const [x, y, z, w, h, d] of room.sills ?? []) {
    chips.world.createCollider(
      R.ColliderDesc.cuboid(w * 0.5, h * 0.5, d * 0.5)
        .setTranslation(x, y, z)
        .setFriction(0.75)
        .setCollisionGroups(0x00010006),
    );
  }
  for (const p of parts) {
    if (!p) continue;
    p.loose = false;
    if (p.drape) continue; // No invisible rigid slab after the sheet has slid away.
    const { center: c, size: s } = p;
    const body = chips.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(c.x, c.y, c.z));
    const scale =
      p.role === 'leg'
        ? 0.27
        : p.role === 'spindle'
          ? 0.37
          : p.profile === 'chair'
            ? 0.405
            : p.role === 'pane'
              ? 0.31
              : 0.445;
    const half = s
      .clone()
      .multiplyScalar(scale)
      .max(new T.Vector3(0.006, 0.006, 0.006));
    // Open bays are voids: the sides alone can collide, not an invisible solid desk or cupboard.
    const shape = (x, y, z, offset = 0, depth = 0) => {
      const desc = R.ColliderDesc.cuboid(x, y, z)
        .setTranslation(offset, 0, depth)
        .setCollisionGroups(0x00020003)
        .setDensity(density[p.kind] ?? 84)
        .setFriction(0.69)
        .setRestitution(p.kind === 'fabric' ? 0.045 : 0.16);
      chips.world.createCollider(desc, body);
    };
    // The moulding and rubber seals are closed loops with empty centres.
    // A box around a whole loop traps every falling shard behind the frame.
    const opening =
      p.role === 'fixture' &&
      room.windows?.find(
        (q) =>
          s.x < 0.06 &&
          s.y >= q.size.y &&
          s.z >= q.size.z &&
          Math.abs(q.center.x - c.x) < 0.06 &&
          Math.abs(q.center.y - c.y) < 0.06 &&
          Math.abs(q.center.z - c.z) < 0.06,
      );
    const bank = p.profile === 'shelf' || p.profile === 'cabinet';
    if (p.study === 'oven' && ['ovenDoor', 'gasket', 'oven'].includes(p.role)) {
      // The door trim surrounds two independently breakable sheets. Leave
      // both the aperture and the cavity behind it physically open.
      const shell = p.role === 'oven',
        w = shell ? 0.021 : 0.016,
        h = shell ? 0.052 : 0.014;
      const x = s.x * 0.5,
        y = s.y * 0.5,
        z = s.z * 0.5;
      for (const side of [-1, 1]) {
        shape(w, y, z, side * (x - w));
        const lip = R.ColliderDesc.cuboid(x - 2 * w, h, z).setTranslation(0, side * (y - h), 0);
        chips.world.createCollider(lip.setCollisionGroups(0x00020003), body);
      }
      if (shell) shape(x - 2 * w, y - 2 * h, 0.012, 0, z - 0.012);
    } else if (p.apartment && p.role === 'drawerBox') {
      // The native tray is hollow. A solid AABB ejects the contents before
      // the runner even starts. Match the 14 mm base and four inner walls.
      const wall = 0.007,
        x = s.x * 0.5,
        y = s.y * 0.5,
        z = s.z * 0.5;
      chips.world.createCollider(
        R.ColliderDesc.cuboid(x, wall, z)
          .setTranslation(0, wall - y, 0)
          .setCollisionGroups(0x00020003),
        body,
      );
      for (const side of [-1, 1]) {
        shape(wall, y, z, side * (x - wall));
        shape(x - 2 * wall, y, wall, 0, side * (z - wall));
      }
    } else if (opening) {
      const w = Math.max(0.001, (s.z - opening.size.z) * 0.25),
        h = Math.max(0.001, (s.y - opening.size.y) * 0.25);
      for (const sign of [-1, 1]) {
        shape(half.x, half.y, w, 0, sign * (s.z * 0.5 - w));
        const edge = R.ColliderDesc.cuboid(half.x, h, opening.size.z * 0.5).setTranslation(
          0,
          sign * (s.y * 0.5 - h),
          0,
        );
        chips.world.createCollider(edge.setCollisionGroups(0x00020003).setFriction(0.7), body);
      }
    } else if (p.footed && p.role === 'leg') {
      // The bounds often include a wide apron or a sloping strut. Contact
      // must occur at the actual sole, not at a corner of that bounding box.
      const vertices = p.mesh.geometry.attributes.position,
        points = new Float32Array(vertices.count * 3);
      for (let i = 0; i < vertices.count; i++)
        point
          .fromBufferAttribute(vertices, i)
          .applyMatrix4(p.local)
          .toArray(points, 3 * i);
      const hull = R.ColliderDesc.convexHull(points);
      if (hull)
        chips.world.createCollider(
          hull
            .setDensity(density[p.kind] ?? 84)
            .setFriction(0.76)
            .setRestitution(0.045)
            .setCollisionGroups(0x00020003),
          body,
        );
      else shape(half.x, s.y * 0.5, half.z);
    } else if (
      p.apartment &&
      ((p.profile === 'chair' && p.role === 'back') || (p.profile === 'monitor' && p.role === 'display'))
    ) {
      const hull = obliqueHull(p, 0.94);
      if (hull) chips.world.createCollider(hull.setCollisionGroups(0x00020003), body);
      else shape(half.x, half.y, half.z);
    } else if (p.role === 'ball') {
      chips.world.createCollider(
        R.ColliderDesc.ball(Math.min(s.x, s.y, s.z) * 0.5)
          .setCollisionGroups(0x00020003)
          .setDensity(260)
          .setFriction(0.35)
          .setRestitution(0.56),
        body,
      );
    } else if (p.role === 'desk' && p.profile === 'table' && deckLevels.has(p.id)) {
      const top = T.MathUtils.clamp(deckLevels.get(p.id) - c.y, -s.y * 0.5 + 0.012, s.y * 0.5);
      const h = (top + s.y * 0.5) * 0.5;
      chips.world.createCollider(
        R.ColliderDesc.cuboid(s.x * 0.5, h, s.z * 0.5)
          .setTranslation(0, top - h, 0)
          .setCollisionGroups(0x00020003)
          .setDensity(density[p.kind] ?? 84)
          .setFriction(0.69)
          .setRestitution(0.16),
        body,
      );
    } else if (
      bank &&
      (p.role === 'support' || p.role === 'upright') &&
      Math.max(s.x, s.z) > 0.45 &&
      Math.min(s.x, s.z) > 0.12
    ) {
      for (const side of [-1, 1]) {
        if (s.x > s.z) shape(0.025, half.y, half.z, side * (half.x - 0.025));
        else shape(half.x, half.y, 0.025, 0, side * (half.z - 0.025));
      }
    } else shape(half.x, half.y, half.z);
    if (p.apartment && p.role !== 'ball') {
      const material = stock(p);
      let kg = 0;
      for (let i = 0; i < body.numColliders(); i++) {
        const collider = body.collider(i);
        surface(collider, material);
        collider.setDensity(material.density);
        kg += collider.mass();
      }
      p.weight = bodyWeight(p, kg);
      if (p.weight !== kg) weigh(body, p.weight);
    }
    p.handle = body.handle;
    if (finish(p) && chips.coveredBySlab(p.box)) body.collider(0).setEnabled(false);
    else if (p.study && ['wall', 'roof', 'screed', 'grout'].includes(p.role))
      p.onRemesh = (g, thin) => {
        // Use the baked rest-frame coordinates. Undo swaps the Rapier world,
        // so resolve the live collider by handle, not by a captured body.
        const collider = chips.world.getRigidBody(p.handle).collider(0);
        if (!g.index.count) {
          collider.setEnabled(false);
          return;
        }
        const shape = new R.TriMesh(g.attributes.position.array, collisionIndices(g, thin));
        collider.setShape(shape);
        collider.setTranslationWrtParent({ x: -c.x, y: -c.y, z: -c.z });
      };
  }
  room.devices?.bind?.(chips);
  const landing = room.scenery?.length ? createLanding(room, chips, motion) : null;
  room.landing = landing;
  // One contact target per intact vessel or folded frame. A TV only listens
  // on the actual front sheet, not the housing, bezel or nearby wall.
  const impacts = new Map(),
    normal = new T.Vector3(),
    contact = new T.Vector3();
  const fragile = [],
    fixedKinds = new Map(),
    hulls = new WeakMap();
  for (const batch of byId.values()) {
    const p = batch[0];
    if (
      p.study === 'glasses' ||
      (p.profile === 'prop' &&
        (p.kind === 'glass' || p.kind === 'ceramic') &&
        batch.every((q) => q.kind === p.kind))
    )
      fragile.push(batch);
    for (const part of batch) {
      if (part.study === 'tv' && part.kind === 'screen' && room.devices) fragile.push([part]);
      if (!part.drape) fixedKinds.set(part.handle, part.kind);
    }
  }
  // Cook expensive hulls under the reticle, never every dormant cell. An
  // unanticipated impact takes the identical synchronous path in shard().
  if (room.cutCache)
    room.cutCache.prepare = (part, cuts) => {
      for (const g of cuts) {
        if (!(g.userData.hullIndices?.length > 128)) continue;
        if (!g.boundingBox) g.computeBoundingBox();
        const center = g.boundingBox.getCenter(new T.Vector3()),
          size = g.boundingBox.getSize(new T.Vector3());
        hulls.set(g, cellProxy(part, g, center, size));
      }
    };
  // A CCD rebound can leave zero impulse in the last solver manifold. Measure
  // the change in normal velocity across the step instead, never total speed.
  const incoming = new WeakMap(),
    velocity = new T.Vector3();
  function rememberSpeed(body) {
    let v = incoming.get(body);
    if (!v) {
      v = new T.Vector3();
      incoming.set(body, v);
    }
    body.linvel(v);
  }
  const vesselBroken = (p) => p.loose && p.role !== 'mugHandle';
  function contacts(world) {
    clinks.sample(world, incoming, fixedKinds);
    for (const batch of fragile) {
      const first = batch[0];
      if (batch.some(vesselBroken)) continue;
      const free = motion.handleOf(first.id),
        display = first.kind === 'screen';
      if ((display && free !== undefined) || (first.study === 'glasses' && free === undefined)) continue;
      for (const part of batch) {
        if (part.loose) continue;
        const body = world.getRigidBody(free ?? part.handle);
        const collider = body.collider(0);
        world.contactPairsWith(collider, (other) => {
          const b = other.parent();
          if (!body.isDynamic() && !b?.isDynamic()) return;
          const material =
            b &&
            (fixedKinds.get(b.handle) ??
              motion.kindOf(b.handle) ??
              active.find((p) => p.handle === b.handle)?.kind);
          if (material === 'fabric' || material === 'paper') return;
          const own = incoming.get(body),
            otherSpeed = incoming.get(b);
          world.contactPair(collider, other, (m, flipped) => {
            if (!m.numSolverContacts()) return;
            m.normal(normal);
            if (!flipped) normal.negate();
            const speed = (otherSpeed?.dot(normal) ?? 0) - (own?.dot(normal) ?? 0);
            if (
              speed < (display ? 3.25 : first.kind === 'glass' ? 2.15 : 2.55) ||
              speed <= (impacts.get(first.id)?.speed ?? 0)
            )
              return;
            const after = (b ? normal.dot(b.linvel(velocity)) : 0) - normal.dot(body.linvel(velocity));
            // Ignore speculative contacts, grazes and impacts with negligible energy.
            if (
              after > speed * 0.6 ||
              speed * speed < (display ? 1.1 : 0.12) * (body.invMass() + (b?.invMass() ?? 0))
            )
              return;
            m.solverContactPoint(0, contact);
            impacts.set(first.id, { part, at: contact.clone(), normal: normal.clone(), speed });
          });
        });
        if (free !== undefined) break;
      }
    }
  }
  function cellProxy(p, geometry, center, size) {
    const { position } = geometry.attributes;
    if (geometry.userData.lever) {
      // A hull bridges the serrations and traps the strip inside the neighbouring
      // curled end. Use an inset core aligned with the actual pried-up strip.
      const { tilt, thickness } = geometry.userData;
      const x = p.axis === 0;
      const rotation = new T.Quaternion().setFromAxisAngle(
        x ? normal.set(0, 0, 1) : normal.set(1, 0, 0),
        x ? -tilt : tilt,
      );
      return R.ColliderDesc.cuboid(
        size.x * (x ? 0.32 : 0.4),
        thickness * 0.45,
        size.z * (x ? 0.4 : 0.32),
      ).setRotation(rotation);
    }
    const thin = Math.min(size.x, size.y, size.z);
    if (thin < 1e-6 || (thin <= 0.008 && p.kind !== 'glass' && p.study !== 'tv')) return cellBox(size);
    // A sparse sample can miss the tip of a prepared glass cell.
    const indices = geometry.userData.hullIndices;
    const n = indices?.length ?? (cutCount(p) != null ? position.count : Math.min(64, position.count));
    if (n < 4) return cellBox(size);
    const sample = new Float32Array(3 * n);
    // Convex proxies bridge the serrated seams of masonry. Give the cores
    // clearance so gravity and the strike can separate a fractured panel.
    const inset = (p.role === 'tile' && p.kind === 'ceramic') || furnitureBoard(p);
    const skin = p.partition ? 0.89 : p.role === 'toilet' ? 0.87 : inset ? 0.94 : 1;
    for (let i = 0; i < n; i++)
      point
        .fromBufferAttribute(position, indices ? indices[i] : Math.floor((i * position.count) / n))
        .sub(center)
        .multiplyScalar(skin)
        .toArray(sample, i * 3);
    // convexHull only constructs a descriptor. Rapier can reject an edge
    // or a planar cut later, when the descriptor enters the physics world.
    const shape = R.ColliderDesc.convexHull(sample).shape.intoRaw();
    if (!shape) return cellBox(size);
    try {
      const mesh = shape.convexMeshData();
      if (!mesh) return cellBox(size);
      try {
        return R.ColliderDesc.convexMesh(mesh.vertices, mesh.indices);
      } finally {
        mesh.free();
      }
    } finally {
      shape.free();
    }
  }
  function cellBox(size) {
    return R.ColliderDesc.cuboid(
      Math.max(0.004, size.x * 0.37),
      Math.max(0.004, size.y * 0.37),
      Math.max(0.004, size.z * 0.37),
    );
  }
  // Preserve the actual scanned skin, interior, and rest-coordinate marks. Only collision
  // uses a simplified convex hull. The original collider never coexists with its children.
  function shard(p, source, geometry, index) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const center = geometry.boundingBox.getCenter(new T.Vector3()),
      size = geometry.boundingBox.getSize(new T.Vector3());
    const local = new T.Matrix4().makeTranslation(-center.x, -center.y, -center.z);
    const proxy = hulls.get(geometry) ?? cellProxy(p, geometry, center, size);
    center.applyMatrix4(source.matrix);
    q.setFromRotationMatrix(source.matrix);
    const body = chips.world.createRigidBody(
      R.RigidBodyDesc.fixed().setTranslation(center.x, center.y, center.z).setRotation(q),
    );
    const glass = p.kind === 'glass',
      ceramic = p.kind === 'ceramic';
    proxy.setCollisionGroups(0x00020003);
    if (p.apartment) {
      const material = stock(p);
      surface(proxy, material);
      proxy.setDensity(material.density);
    } else
      proxy
        .setDensity(density[p.kind] ?? 84)
        .setFriction(glass ? 0.24 : ceramic ? 0.33 : 0.74)
        .setRestitution(glass ? 0.17 : ceramic ? 0.19 : p.kind === 'fabric' ? 0.035 : 0.13);
    const collider = chips.world.createCollider(proxy, body);
    // Some coplanar clouds cook as a two-sided hull with zero volume.
    // They still need positive inertia before the impulse and mass split.
    if (!collider.mass()) collider.setShape(cellBox(size).shape);
    if (finish(p) && source.matrix.equals(identity) && chips.coveredBySlab(geometry.boundingBox))
      collider.setEnabled(false);
    const material = p.glazing ?? p.mesh.material;
    const mesh = new T.Mesh(geometry, material.forFragment?.(size) ?? material);
    if (p.apartment && !mesh.material.transparent) mesh.renderOrder = -1;
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(source.matrix);
    mesh.matrixWorldNeedsUpdate = true;
    mesh.userData.part = p;
    mesh.userData.shard = index;
    mesh.receiveShadow = true;
    // A 2 cm piece of porcelain still spans several texels in the sun map.
    mesh.castShadow = !!p.apartment && !material.transparent && size.lengthSq() > 0.0004;
    scene.add(mesh);
    return {
      id: p.id,
      kind: p.kind,
      profile: p.profile,
      role: p.role,
      index: p.index,
      axis: p.axis,
      handle: body.handle,
      mesh,
      local,
      size,
      apartment: p.apartment,
      stockKind: p.stockKind,
      study: p.study,
      motion: p.motion,
      weight: collider.mass(),
    };
  }
  function retire(leaf) {
    leaf.mesh.removeFromParent();
    leaf.mesh.geometry.dispose();
  }
  function eraseCrack(p) {
    const { mesh } = cracks.get(p);
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
    cracks.delete(p);
  }
  // Preserve the intact mesh for rewind; a dent and a bore may share a board.
  function replaceStock(p, geometry, weight = p.weight, pierced = false) {
    const old = bores.get(p);
    bores.set(p, {
      nodes: old?.nodes ?? [],
      original: old?.original ?? p.mesh.geometry,
      initial: old?.initial ?? p.weight,
      geometry,
      weight,
      pierced: pierced || old?.pierced,
    });
    if (old) old.geometry.dispose();
    p.bored = true;
    p.weight = weight;
    p.mesh.geometry = geometry;
  }
  // A round hole does not sever the entire board or any of its fasteners.
  // Keep the bearing, its collider and its ID. Only the core becomes debris.
  function boreBoard(p, hit, rng) {
    if (extra - glazing >= maxExtra) return false;
    const [stock, plug] = fracturePiece(p, hit, 2);
    if (!plug?.userData.plug) {
      // An edge breakout is not a closed bore. Keep the scored edge.
      stock?.dispose();
      plug?.dispose();
      return false;
    }
    const core = shard(p, p.mesh, plug, -1);
    core.boreCore = true;
    const remaining = p.weight - Math.min(core.weight, p.weight * 0.5);
    core.weight = p.weight - remaining;
    weigh(chips.world.getRigidBody(core.handle), core.weight);
    weigh(chips.world.getRigidBody(p.handle), remaining);
    replaceStock(p, stock, remaining, true);
    if (room.shared) bores.get(p).nodes.push({ ...shapeNode(p, hit, 'bore'), remaining });
    extra++;
    kick(core, hit, rng, false, null, plug.userData.plug);
    room.refresh();
    return true;
  }
  function divide(p, hit, rng, limit, held = false) {
    if (p.weave) return 0;
    const slot = p.shards ? (hit.shard ?? 0) : 0,
      source = p.shards?.[slot] ?? p,
      g = source.mesh.geometry;
    const precise = hit.tool === 'saw' || hit.tool === 'drill';
    const floor = p.role === 'tile' && p.kind === 'wood' && (hit.timber?.floor || precise) && !source.loose;
    const bowl = held && p.role === 'toilet';
    if (
      hit.tool === 'pry' &&
      !floor &&
      !bowl &&
      !glazed(p) &&
      p.role !== 'tile' &&
      hit.masonryRadius === undefined &&
      !hit.deviceCuts?.has(p)
    )
      return 0;
    if (limit < 2 || !g.attributes.outside || !g.attributes.partId) return 0;
    // Never show a partial pre-fracture: every volume must have a new owner.
    const intact = source === p && p.apartment;
    const oak = intact && hit.localOak && p.role === 'desk';
    const secondary = !precise && g.userData.children;
    let chunks =
      oak || bowl ? p.cuts : secondary || (intact ? (hit.deviceCuts?.get(p) ?? hit.masonryCuts) : null);
    let recipe = hit;
    let shape = secondary ? 'children' : 'stock';
    if (hit.deviceCuts?.has(p) && chunks !== p.cuts) shape = chunks?.[0]?.userData.footprint || hit.film ? 'screen' : 'live';
    if (intact && glazed(p)) {
      shape = 'pane';
      recipe = p.study ? hit : (cracks.get(p)?.hit ?? hit);
      chunks = paneFragments(p, recipe, limit);
      if (cracks.has(p)) eraseCrack(p);
    }
    const tile = intact && p.role === 'tile' && p.kind === 'ceramic';
    const board =
      intact && p.kind === 'wood' && ['desk', 'worktop', 'board', 'shelf', 'tile'].includes(p.role);
    const masonry =
      intact &&
      (hit.masonryRadius !== undefined || (p.partition && (hit.tool === 'drill' || hit.tool === 'mallet')));
    const count = source === p && !p.bored ? cutCount(p) : 0;
    const prepared = count >= 2 && count <= limit;
    if (tile && !precise) {
      shape = 'pane';
      chunks = paneFragments(p, hit, limit);
    }
    else if (!chunks?.length) {
      // Prepared cells are a complete alternative, never mixed with a live
      // cut. A saw must follow this stroke, not the original baked fracture.
      const live = precise || board || furnitureBoard(p) || (hit.tool === 'mallet' && p.kind === 'wood');
      if (prepared && (masonry || !live)) chunks = p.cuts;
      else {
        shape = 'live';
        chunks = fracturePiece(source, hit, limit);
        if (!chunks.length && tile) {
          shape = 'pane';
          chunks = paneFragments(p, hit, limit);
        }
        if (!chunks.length && prepared && (!floor || precise)) {
          shape = 'stock';
          chunks = p.cuts;
        }
      }
    }
    if (!chunks?.length) return 0;
    if (intact && glazed(p)) hit.pane = true;
    if (
      secondary ||
      oak ||
      (intact && (glazed(p) || p.role === 'toilet' || p.role === 'lens' || hit.deviceCuts?.has(p) || masonry))
    )
      glazing += chunks.length - 1;
    const localBreach = oak || masonry || (intact && glazed(p) && hit.tool === 'drill');
    if (floor && !precise) {
      if (chunks.length < 3) return 0;
      pryBoard(chunks, p.axis, hit.timber);
    }
    if (room.shared) {
      if (!trees.has(p)) trees.set(p, []);
      trees.get(p).push(shapeNode(source, recipe, shape, limit, chunks.length, slot, floor && !precise));
    }
    const bondedTile = precise && p.role === 'tile' && !source.loose;
    if (source.loose) {
      active.splice(active.indexOf(source), 1);
      fallen.splice(fallen.indexOf(source.mesh), 1);
    }
    const body = chips.world.getRigidBody(source.handle);
    const inherited = body.isDynamic()
      ? { v: body.linvel(), w: body.angvel(), center: body.worldCom() }
      : null;
    if (source === p) {
      body.setEnabled(false);
      p.loose = true;
      p.mesh.visible = false;
      splits.add(p);
    } else {
      chips.world.removeRigidBody(body);
      retire(source);
    }
    // Copy on write: older undo snapshots keep the previous leaves and their stable pick slots.
    const leaves = p.shards ? p.shards.slice() : [];
    if (tile || floor) beds.expose(p, hit);
    let released = 0,
      total = 0,
      nearest,
      largest,
      distance = Infinity;
    const appendAt = Math.max(1, leaves.length); // Slot 0 belongs to the first child of an intact part.
    for (const [i, chunk] of chunks.entries()) {
      const index = i ? leaves.length : slot;
      const leaf = shard(p, source.mesh, chunk, index);
      leaves[index] = leaf;
      total += leaf.weight;
      if (localBreach) {
        const d = surfaceDistance(chunk, hit.localPoint ?? hit.point, distance);
        if (d < distance) {
          distance = d;
          nearest = leaf;
        }
      }
      if (bondedTile && (!largest || leaf.weight > largest.weight)) largest = leaf;
    }
    // Normalize just the new leaves, including the ones still in the frame.
    // A second cut divides the selected leaf, not the whole original pane.
    for (const [i, chunk] of chunks.entries()) {
      const leaf = leaves[i ? appendAt + i - 1 : slot];
      if (p.apartment && source.weight !== undefined) {
        leaf.weight *= source.weight / total;
        weigh(chips.world.getRigidBody(leaf.handle), leaf.weight);
      }
      const rail =
        chunk.userData.rail &&
        byId
          .get(p.id)
          .find((q) => q.role === 'channel' && Math.sign(q.center.y - p.center.y) === chunk.userData.rail);
      const radius = oak ? (hit.tool === 'mallet' ? 0.137 : 0.081) : (hit.masonryRadius ?? 0.28);
      const bonded =
        localBreach &&
        leaf !== nearest &&
        (hit.tool === 'drill' ||
          radius === 0 ||
          surfaceDistance(chunk, hit.localPoint ?? hit.point, distance + radius) > distance + radius);
      if (held || bonded || leaf === largest || (leaf !== nearest && chunk.userData.seated && !rail?.loose)) {
        if (rail) leaf.rail = rail;
        leaf.fit = source.mesh.matrix.clone();
        leaf.loose = false;
      } else {
        kick(leaf, hit, rng, false, inherited, chunk.userData.plug);
        released++;
      }
    }
    p.shards = leaves;
    if (intact) room.cutCache?.split(p.index, glazed(p) && chunks);
    extra += chunks.length - 1;
    if (intact && p.study && glazed(p) && !precise && hit.tool !== 'pry') waves.schedule(p, hit);
    if (tile || floor) {
      p.loose = !held;
      room.refresh();
    }
    return released;
  }
  const impulse = new T.Vector3(),
    lever = new T.Vector3(),
    com = new T.Vector3(),
    spin = new T.Vector3();
  function activate(p) {
    const b = chips.world.getRigidBody(p.handle);
    if (!p.loose) {
      if (finish(p)) b.collider(0).setEnabled(true);
      if (!b.isDynamic()) b.setBodyType(R.RigidBodyType.Dynamic, true);
      b.enableCcd(true);
      const material = p.apartment ? stock(p) : null;
      const tail = p.motion?.tail ?? 1;
      b.setLinearDamping(
        (material?.drag ?? (p.kind === 'fabric' ? 0.95 : p.kind === 'glass' ? 0.12 : 0.24)) / tail,
      );
      b.setAngularDamping(
        (material?.spinDrag ?? (p.kind === 'fabric' ? 2.5 : p.kind === 'glass' ? 0.83 : 0.69)) / tail,
      );
      p.loose = true;
      active.push(p);
      fallen.push(p.mesh);
    }
    return b;
  }
  function kick(p, hit, rng, direct, inherited, plug) {
    const b = activate(p);
    clinks.arm(b, p);
    b.worldCom(com);
    if (inherited) {
      // The parent may already be tumbling. Each child starts at the velocity
      // of its own centre on that moving body, not at the parent's centre.
      lever.subVectors(com, inherited.center);
      b.setLinvel(impulse.crossVectors(inherited.w, lever).add(inherited.v), true);
      b.setAngvel(inherited.w, true);
    }
    const { nx, nz } = hit,
      ball = p.role === 'ball',
      radius = Math.max(0.025, p.size.length() * 0.5);
    const mass = b.mass(),
      gain = Math.sqrt(p.motion?.kick ?? 1) / (1 + 0.18 * Math.sqrt(mass));
    if (!inherited && hit.hardwareLaunch?.(p, b)) return;
    if (p.role === 'brick' && !direct && !inherited) {
      // Free only the selected stretcher. Start its near edge clear of the
      // broken lip rather than letting penetration resolution eject the wall.
      normal.copy(hit.localNormal).normalize();
      const depth = Math.abs(normal.x) * p.size.x + Math.abs(normal.z) * p.size.z;
      point.copy(b.translation()).addScaledVector(normal, Math.min(0.145, 0.027 + depth));
      b.setTranslation(point, true);
      b.setLinvel(
        impulse
          .copy(normal)
          .multiplyScalar(0.63 * gain)
          .setY(0.13),
        true,
      );
      b.setAngvel(spin.set(normal.z * 3.8, 0.6 - rng() * 1.2, -normal.x * 3.8), true);
      return;
    }
    if (hit.paneDrop || (p.role === 'ovenPane' && !direct)) {
      if (hit.localNormal) normal.copy(hit.localNormal).transformDirection(p.mesh.matrix);
      else normal.set(nx, 0, nz);
      lever.subVectors(com, hit.point).clampLength(0, 0.24);
      impulse
        .copy(normal)
        .multiplyScalar(hit.paneDrop ? 0.09 : 0.65)
        .addScaledVector(lever, 0.78);
      impulse.y -= 0.18 + 0.24 * rng();
      b.setLinvel(impulse, true);
      b.setAngvel(spin.crossVectors(lever, normal).multiplyScalar(26), true);
      return;
    }
    if (plug) {
      // The remaining stock has a real hole, but its collision hull spans
      // that void. Clear the face before the solver can eject the core.
      lever.copy(plug).applyQuaternion(q.copy(b.rotation()));
      b.setTranslation(point.copy(b.translation()).add(lever), true);
      b.applyImpulse(lever.setLength(0.86 * mass), true);
      return;
    }
    if (direct && p.footed && p.role === 'leg' && hit.tool === 'pry' && p.box.min.y < 0.025 && !inherited) {
      // The lever has already pulled the tenon sideways when it lets go.
      // Pivot about the foot; an upward launch just wedges it under the top.
      const top = byId.get(p.id).find((t) => !t.loose && (t.role === 'desk' || t.role === 'seat'));
      if (top) {
        impulse.subVectors(p.center, top.center);
        impulse.y = 0;
        if (impulse.lengthSq() < 1e-6) impulse.set(nx, 0, nz);
        impulse.normalize();
        spin.set(impulse.z, 0, -impulse.x);
        const tilt = T.MathUtils.clamp(0.115 / p.size.y, 0.13, 0.33);
        q.setFromAxisAngle(spin, tilt);
        lever.set(0, p.size.y * 0.5, 0).applyQuaternion(q);
        point.copy(com);
        point.y = p.box.min.y + 0.001 + Math.sin(tilt) * Math.min(0.05, Math.max(p.size.x, p.size.z) * 0.5);
        b.setTranslation(point.add(lever), true);
        b.setRotation(upright.copy(b.rotation()).premultiply(q), true);
        upright.identity();
        b.setLinvel(impulse.multiplyScalar(1.4 * gain), true);
        b.setAngvel(spin.multiplyScalar(3.6 * gain), true);
        return;
      }
    }
    if (p.role === 'tile' && p.kind === 'wood' && !direct && !inherited) {
      // Lift clear of the continuous walking plane before enabling the
      // first solver step. Otherwise it adds its own depenetration impulse.
      point.copy(b.translation());
      point.y = p.size.y * 0.5 + 0.002;
      b.setTranslation(point, true);
      const x = p.axis === 0,
        side = Math.sign(x ? com.z - hit.point.z : com.x - hit.point.x) || 1;
      const along = (rng() - 0.5) * 0.77,
        across = side * (0.87 + 0.43 * rng());
      impulse.set(x ? along : across, (1.26 + 0.48 * rng()) * gain, x ? across : along);
      b.setLinvel(impulse, true);
      spin.set(x ? side * 8 : rng() * 5 - 2.5, rng() * 3 - 1.5, x ? rng() * 5 - 2.5 : -side * 8);
      b.setAngvel(spin, true);
      return;
    }
    if (hit.plaster && parts[p.index].partition && !direct && !inherited) {
      // A blow punches the nearby core through the partition. The heavier
      // pieces above it tip into the opening instead of jamming in the reveal.
      const face = hit.plaster.normal;
      lever.subVectors(com, hit.point).projectOnPlane(face);
      const near = 1 / (1 + lever.lengthSq() * 11);
      impulse
        .copy(face)
        .multiplyScalar(-(0.46 + 3.1 * near) * gain)
        .addScaledVector(lever, 0.28);
      b.setLinvel(impulse, true);
      b.setAngvel(spin.crossVectors(lever, face).multiplyScalar(5.6).clampLength(0, 3.6), true);
      return;
    }
    if (p.role === 'tile' && p.kind === 'ceramic' && parts[p.index].backing && !direct && !inherited) {
      // Chips flake towards the room, never through the wall or down
      // through the continuous walking plane beneath the terrazzo.
      const face = parts[p.index].backing;
      normal.set(0, 0, 1).applyQuaternion(face.quaternion);
      lever.subVectors(com, hit.point).projectOnPlane(normal).clampLength(0, 0.14);
      // Once the glaze lets go, clear the edge of the surrounding tile.
      const tile = parts[p.index].size;
      point.copy(b.translation()).addScaledVector(normal, Math.min(tile.x, tile.y, tile.z) + 0.001);
      b.setTranslation(point, true);
      impulse
        .copy(normal)
        .multiplyScalar((1.34 + 0.85 * rng()) * gain)
        .addScaledVector(lever, 9);
      b.setLinvel(impulse, true);
      b.setAngvel(spin.crossVectors(normal, lever).multiplyScalar(83).clampLength(0, 9), true);
      return;
    }
    if (p.stockKind === 'citrus' && !direct && !inherited) {
      // The blade parts a wet wedge; only the light shavings follow the
      // return chain. Roll each piece away from the uncut fruit's axis.
      normal.subVectors(com, parts[p.index].center).normalize();
      const speed = (hit.tool === 'mallet' ? 1.36 : hit.tool === 'drill' ? 0.23 : 0.72) * gain;
      const carry = hit.tool === 'saw' ? 0.31 : -0.15;
      impulse.set(normal.x + carry * nx, 0.27 + 0.59 * normal.y, normal.z + carry * nz).multiplyScalar(speed);
      b.setLinvel(impulse, true);
      b.setAngvel(spin.set(normal.z, rng() * 0.68 - 0.34, -normal.x).multiplyScalar(speed * 12), true);
      return;
    }
    if (glazed(p) && !direct && !inherited) {
      // Small tips carry the strike. Large panes rock about the contact arm
      // and fall under their own weight instead of spinning like glitter.
      lever.subVectors(com, hit.point);
      const d = lever.length(),
        near = 1 / (1 + Math.max(0, d - radius) / 0.32);
      const speed = near * T.MathUtils.clamp(Math.sqrt(0.28 / (mass + 0.038)), 0.45, 1.68);
      const back = d < 0.12 && !p.fit ? -0.74 : 1.33 + 0.48 * rng();
      impulse.copy(lever).multiplyScalar(0.49 / Math.max(0.06, d));
      impulse.addScaledVector(hit.localNormal ?? normal.set(nx, 0, nz), back).multiplyScalar(speed);
      b.setLinvel(impulse, true);
      spin.crossVectors(impulse, lever.clampLength(0, radius)).multiplyScalar(0.85 / (radius * radius));
      spin.x += ((rng() - 0.5) * 0.42 * speed) / radius;
      spin.z += ((rng() - 0.5) * 0.42 * speed) / radius;
      b.setAngvel(spin.clampLength(0, 22), true);
      return;
    }
    if (
      !direct &&
      p.id === hit.id &&
      ((hit.tool === 'mallet' && !furnitureBoard(p)) ||
        hit.tool === 'saw' ||
        hit.tool === 'drill' ||
        hit.tool === 'pry')
    ) {
      // Breakout speed is local, not a second full blow on every fastening.
      // Apply at the cut so the sides fold apart with opposite angular motion.
      lever.subVectors(com, hit.point);
      const heavy = hit.tool === 'mallet',
        spread = 1 / (1 + 2.5 * lever.length());
      const saw = hit.tool === 'saw',
        bite = saw ? Math.min(2.55, 1.96 / (0.56 + Math.sqrt(mass))) : 0;
      impulse.copy(lever).setLength(heavy ? 1.44 : saw ? 0.72 + 0.63 * bite : 0.12);
      if (saw) {
        // Light offcuts ride up the return chain. The heavy end folds away.
        impulse.addScaledVector(normal.set(nx - 0.23 * nz, 0.68, nz + 0.23 * nx), bite * spread);
        impulse.y -= 0.36 * (1 - Math.min(1, bite));
      } else
        impulse.addScaledVector(
          hit.inward ?? normal.set(-nx, 0, -nz),
          (heavy ? 4.1 : hit.tool === 'pry' ? -0.8 : 0.27) * spread,
        );
      if (hit.tool === 'pry') impulse.y += 0.82;
      lever
        .negate()
        .clampLength(0, radius * 0.63)
        .add(com);
      b.applyImpulseAtPoint(impulse.multiplyScalar(mass * gain), lever, true);
    } else if (direct && !hit.landing) {
      if (!ball && (p.apartment || (hit.tool && hit.tool !== 'axe'))) return pointImpulse(b, p, hit, radius);
      // A hit through the centre adds no spin. Constrain the lever for thin scan
      // proxies; an old pick point can lie outside the new collision hull.
      const speed = (ball ? 3.65 : 3.15) * gain;
      impulse.set(-nx, ball ? 0.045 : 0.2, -nz).multiplyScalar(mass * speed);
      lever.subVectors(hit.point, com).clampLength(0, radius).add(com);
      b.applyImpulseAtPoint(impulse, lever, true);
    } else {
      // Nearby fragments carry the stroke. Parts losing only their support drop
      // under gravity; they must not all launch back towards the camera.
      lever.subVectors(com, hit.point);
      const distance = lever.length(),
        spread = 1 / (1 + distance * 3);
      const slab = p.kind === 'wood' && (p.role === 'desk' || p.role === 'worktop') && !hit.landing;
      const speed =
        gain *
        (hit.landing
          ? Math.min(1.65, hit.speed * 0.27)
          : p.profile === 'architecture'
            ? 0.65
            : slab
              ? 0.83
              : p.role === 'rail' && hit.role === 'desk'
                ? 0.32
                : p.id === hit.id
                  ? 2.55
                  : 0.28);
      const push = hit.landing ? 0.22 : -spread;
      impulse.copy(lever).multiplyScalar((0.82 * (p.motion?.spread ?? 1)) / Math.max(0.06, distance));
      impulse.x += nx * push + (rng() - 0.5) * 0.46;
      impulse.z += nz * push + (rng() - 0.5) * 0.46;
      impulse.y =
        (hit.landing ? 0.14 + rng() * 0.34 : impulse.y * 0.48 + rng() * 0.24) * (p.motion?.lift ?? 1);
      if (slab) {
        // A short plug under the contact goes down first. The heavy ends
        // fold about their supports, rather than receiving the same speed.
        const reach = 1 / (1 + Math.max(0, distance - 0.75 * radius) * 5);
        const down =
          Math.min(2.65, 1.54 / Math.sqrt(0.42 + mass)) * reach * (hit.tool === 'mallet' ? 1.37 : 1);
        impulse.set(impulse.x * 0.25, -down, impulse.z * 0.14).multiplyScalar(mass * speed);
        lever
          .subVectors(hit.point, com)
          .clampLength(0, radius * 0.85)
          .add(com);
        b.applyImpulseAtPoint(impulse, lever, true);
        return;
      }
      b.applyImpulse(impulse.multiplyScalar(mass * speed), true);
      const tumble = Math.min(12, (speed * 0.7) / radius);
      b.angvel(spin);
      spin.x += (rng() - 0.5) * tumble;
      spin.y += (rng() - 0.5) * tumble;
      spin.z += (rng() - 0.5) * tumble;
      b.setAngvel(spin, true);
    }
    b.angvel(spin);
    if (spin.lengthSq() > 32 * 32) b.setAngvel(spin.setLength(32), true);
  }
  function settleFrame(p, hit, rng) {
    motion.balance(p.id);
    if (motion.handleOf(p.id) === undefined) return;
    for (const top of byId.get(p.id))
      if (top.role === 'desk' && top.shards) {
        for (const strip of top.shards)
          if (!strip.loose) {
            kick(strip, hit, rng, false);
            hit.broken++;
          }
      }
  }
  // Split the casting once, retaining fixed contact bodies right up to the
  // edge of the hole. The detached cells themselves record the damage stage.
  function breakBowl(p, hit, rng) {
    if (!p.shards) {
      divide(p, hit, rng, p.cuts.length, true);
      p.loose = false;
    }
    const target = p.shards[hit.shard];
    // A loose chip may still be wedged in the opening. The blade can catch
    // the lip beside it, but never transfer a blow from debris on the floor.
    // The chip's local point belongs to its moving frame, not the casting.
    const radius = hit.tool === 'mallet' ? 0.065 : hit.tool === 'axe' ? 0.045 : 0;
    const at = target?.loose
      ? point.copy(hit.point).applyMatrix4(matrix.copy(p.fit).invert())
      : (hit.localPoint ?? hit.point);
    const held = [];
    for (const leaf of p.shards)
      if (!leaf.loose) {
        let distance = leaf === target ? -1 : surfaceDistance(leaf.mesh.geometry, at, Infinity);
        if (hit.localKerf && !target?.loose && leaf !== target) {
          // Follow the blade across the bowl instead of punching a round chip.
          for (const d of [-0.12, -0.06, 0.06, 0.12])
            distance = Math.min(
              distance,
              surfaceDistance(leaf.mesh.geometry, point.copy(at).addScaledVector(hit.localKerf, d), distance),
            );
        }
        held.push({ leaf, distance });
      }
    held.sort((a, b) => a.distance - b.distance);
    if (target?.loose) {
      kick(target, hit, rng, true);
      if (held[0].distance >= radius) {
        hit.broken = hit.scatter = 0;
        hit.effect = 'Debris moved';
        return;
      }
    }
    const total = p.shards.length,
      gone = total - held.length;
    const heavy = hit.tool === 'mallet',
      end = gone >= Math.ceil(total * 0.4) || ((heavy || hit.tool === 'saw') && gone > 0);
    const fraction =
      hit.tool === 'saw'
        ? 0.38
        : heavy
          ? 0.34
          : hit.tool === 'drill'
            ? 0.06
            : hit.tool === 'pry'
              ? 0.18
              : gone
                ? 0.28
                : 0.13;
    const count = end ? held.length : Math.min(held.length - 1, Math.ceil(total * fraction));
    for (let i = 0; i < count; i++) kick(held[i].leaf, hit, rng, false);
    hit.broken = count;
    hit.scatter = end ? 20 : gone ? 13 : 8;
    hit.reach = end ? 0.3 : gone ? 0.21 : 0.14;
    hit.effect = end ? 'Bowl collapsed' : gone ? 'Porcelain split open' : 'Porcelain chipped out';
    if (end) {
      p.loose = true;
      const mounts = new Set(byId.get(p.id).filter((q) => q !== p && !q.loose));
      mechanisms.detach(mounts);
      for (const q of mounts) {
        motion.detach(q, mounts);
        kick(q, hit, rng, false);
        hit.broken++;
      }
    }
    room.refresh();
  }
  function strike(hit) {
    const target = parts[hit.piece],
      rng = createRng(hit.seed + 517);
    // A cut half has a thin, individually paintable pulp skin. Carry the
    // same stroke through the solid below it, not a flying cardboard disc.
    const p =
      target.role === 'pulp' && !target.loose
        ? (byId.get(target.id).find((q) => q.role === 'orange' && !q.loose) ?? target)
        : target;
    hit.motion = p.motion;
    hit.study = p.study;
    const { tool } = hit,
      heavy = tool === 'mallet',
      pry = tool === 'pry',
      saw = tool === 'saw',
      drill = tool === 'drill';
    const precise = saw || drill;
    const pane = p.apartment && glazed(p),
      tile = p.apartment && p.role === 'tile' && p.kind === 'ceramic';
    if (tool === 'spray') {
      hit.broken = hit.scatter = 0;
      hit.effect = 'Paint applied';
      return;
    }
    // A partial cut leaves swarf but cannot trip a mechanism or a circuit.
    if (precise && !(hit.pressure >= motorThreshold(tool, p.kind, p.study))) {
      hit.broken = 0;
      hit.scatter = saw ? 3 : 1;
      hit.effect = saw ? 'Kerf deepened' : 'Bore deepened';
      return;
    }
    // Paint and shallow motor cuts leave all fixed contacts in place.
    fixedShadows = -1;
    if (saw && p.apartment && !p.loose && !p.free && motion.rake(p, hit)) {
      room.refresh();
      if (p.study === 'glasses' && p.free) {
        hit.effect = 'Glasses flung clear';
        hit.broken = hit.scatter = 0;
        return;
      }
    }
    if (
      drill &&
      p.apartment &&
      !p.loose &&
      !p.free &&
      !p.shards &&
      p.kind === 'wood' &&
      p.study !== 'photo' &&
      p.study !== 'print' &&
      (p.role === 'desk' || p.role === 'worktop' || p.role === 'shelf' || p.role === 'board')
    ) {
      if (boreBoard(p, hit, rng)) {
        hit.broken = 1;
        hit.scatter = 4;
        hit.effect = 'Drilled through';
        return;
      }
      // An edge cannot surround a core. Let the next pass shear the ligament
      // or free the fixing, even if the live cutting budget is exhausted.
      if (hit.stage === 1) {
        hit.broken = 0;
        hit.scatter = 2;
        hit.effect = 'Edge chipped';
        return;
      }
    }
    if (p.apartment && p.role === 'toilet' && !p.loose && cutCount(p) >= 3) {
      breakBowl(p, hit, rng);
      return;
    }
    if (tile && hit.shard === -1) {
      hit.broken = 0;
      hit.scatter = 3;
      hit.effect = 'Mortar chipped';
      return;
    }
    if (tile && !p.loose) {
      hit.broken =
        hit.stage > 1 || heavy || precise || pry
          ? divide(p, hit, rng, Math.min(16, maxExtra + glazing - extra + 1))
          : 0;
      if (!hit.broken && (precise || pry || hit.stage > 1)) {
        // Even a tile too small to section can come off its adhesive.
        kick(p, hit, rng, true);
        hit.broken = 1;
        room.refresh();
      }
      hit.scatter = drill ? 2 : hit.broken ? 15 : 5;
      hit.reach = drill ? 0.036 : hit.broken ? 0.22 : 0.14;
      hit.effect = !hit.broken
        ? 'Glaze chipped'
        : drill
          ? 'Tile drilled through'
          : saw
            ? 'Tile sawn through'
            : pry
              ? 'Tile lifted'
              : 'Tile shattered';
      return;
    }
    if (
      p.apartment &&
      p.role === 'tile' &&
      p.kind === 'wood' &&
      !p.loose &&
      !hit.timber &&
      (precise || heavy || pry)
    ) {
      hit.timber = p.shards?.[hit.shard ?? 0]?.mesh.geometry.userData.lever ?? {
        floor: true,
        seed: hit.seed,
        origin: hit.localPoint ?? hit.point.clone().applyMatrix4(p.mesh.matrix.clone().invert()),
      };
    }
    if (hit.timber?.floor) {
      // The second blow has already made the final cut. The third only
      // releases its raised centre; distant sections keep their own wear.
      const stage = heavy || precise ? 3 : pry ? hit.stage + 1 : hit.stage;
      let released = 0;
      if (stage >= 3 && p.shards && !precise) {
        for (const leaf of p.shards)
          if (!leaf.loose && leaf.mesh.geometry.userData.lever === hit.timber) {
            kick(leaf, hit, rng, false);
            released++;
          }
        if (released) {
          p.loose = true;
          room.refresh();
        }
      }
      if (!released && stage >= 2) {
        released = divide(p, hit, rng, Math.min(4, maxExtra + glazing - extra + 1), stage === 2);
      }
      if (stage >= 3 && !released) {
        const strip = p.shards?.[hit.shard ?? 0] ?? p;
        if (!strip.loose) {
          kick(strip, hit, rng, true);
          released = 1;
          p.loose = true;
          room.refresh();
        }
      }
      hit.broken = released;
      hit.scatter = drill ? 2 : released ? 17 : Math.min(9, 2 + stage * 2);
      hit.effect = released
        ? drill
          ? 'Floorboard drilled through'
          : 'Floorboard split'
        : stage === 1
          ? 'Oak chipped'
          : p.shards
            ? 'Floorboard pried up'
            : 'Grain split';
      return;
    }
    const device = p.study && (hit.deviceRelease || hit.deviceHeld);
    if (p.shards && !device) {
      hit.pane = pane;
      const leaf = p.shards[hit.shard ?? 0];
      if (pane && p.study && !leaf.loose && !precise && !pry) {
        hit.broken = releasePane(p, hit, (q) => kick(q, hit, rng, false));
        room.refresh();
        return;
      }
      if (!leaf.loose && leaf.mesh.geometry.userData.children && !precise) {
        kick(leaf, hit, rng, false);
        hit.broken = 1;
        hit.scatter = 14;
        hit.effect = 'Oak strip freed';
        motion.loseSupport(p.id, new Set([p]));
        settleFrame(p, hit, rng);
        room.refresh();
        return;
      }
      if (!leaf.loose && (p.role === 'brick' || (!precise && !heavy))) {
        kick(leaf, hit, rng, false);
        hit.broken = 1;
        hit.scatter = 7;
        hit.effect = pane
          ? 'Glass freed'
          : tile
            ? 'Tile freed'
            : p.partition || p.role === 'brick'
              ? 'Masonry loosened'
              : 'Floorboard lifted';
        room.refresh();
        return;
      }
    }
    if (p.role === 'ball') {
      const first = !p.loose;
      if (first) motion.detach(p, new Set([p]));
      kick(p, hit, rng, true);
      hit.broken = Number(first);
      hit.scatter = 0;
      hit.effect = 'Ball struck';
      if (first) room.refresh();
      return;
    }
    if (p.loose && !p.weave && !device) {
      const leaf = p.shards?.[hit.shard ?? 0] ?? p,
        attached = !leaf.loose;
      const n = divide(
        p,
        hit,
        rng,
        (!precise && leaf.mesh.geometry.userData.children?.length) ||
          Math.min(heavy ? 7 : 4, maxExtra + glazing - extra + 1),
      );
      if (n) hit.effect = 'Split into smaller pieces';
      else {
        kick(leaf, hit, rng, !attached);
        hit.effect = attached ? 'Fragment freed' : 'Debris moved';
      }
      hit.broken = n ? n - Number(!attached) : Number(attached);
      hit.scatter = drill ? 2 : n ? 12 : 3;
      if (attached && p.role === 'desk') {
        motion.loseSupport(p.id, new Set([p]));
        settleFrame(p, hit, rng);
      }
      if (n || attached) room.refresh();
      return;
    }
    const batch = byId.get(p.id);
    const bonded = p.study && !device ? masonryRelease(p, hit, batch) : undefined;
    const spectacles = p.study === 'glasses' && !precise && !pry;
    const brittle = spectacles
      ? new Set(batch.filter((q) => !q.loose))
      : p.study && !device && !bonded && !precise && !pry
        ? brittleRelease(p, hit, batch)
        : undefined;
    if (spectacles) {
      hit.effect = 'Frames snapped · lenses shattered';
      hit.scatter = 8;
    }
    if (hit.ovenDelay) waves.schedule(p, hit);
    if (brittle && p.role === 'ovenPane' && !hit.ovenDrop) mechanisms.strike(p, hit);
    const mechanism =
      !device && !bonded && !brittle ? (landing?.strike(p, hit) ?? mechanisms.strike(p, hit)) : undefined;
    const fibreImpact = !mechanism && furnitureBoard(p) && (heavy || tool === 'axe');
    // The first heavy blow crushes fibres instead of dropping the entire
    // span with every item on it. A second blow can break through.
    const release =
      fibreImpact && heavy && hit.stage === 1
        ? new Set()
        : (bonded ?? brittle ?? mechanism ?? joints.release(p, hit));
    let dent;
    if (fibreImpact && !release.size) {
      dent = gouge(p, hit);
      if (dent) {
        replaceStock(p, dent);
        if (room.shared) bores.get(p).nodes.push({ ...shapeNode(p, hit, 'dent'), stage: hit.stage });
      }
      hit.effect = heavy ? 'Wood crushed' : hit.stage === 1 ? 'Surface chipped' : 'Fibers split';
      hit.reach = (p.profile === 'chair' ? 0.113 : 0.16) + (hit.stage - 1) * 0.025;
    }
    if (p.study && release.has(p)) {
      if (fibreImpact && !p.free && !bores.get(p)?.pierced && p.cuts?.some((g) => g.userData.children)) {
        // The first through-break removes a patch. Keep the apron and the
        // remaining span until the frame itself can no longer carry them.
        hit.localOak = true;
        release.clear();
        release.add(p);
        hit.effect = 'Oak split along the grain';
      }
      if (p.role === 'orange' || p.role === 'pulp') {
        for (const q of batch) if (!q.loose) release.add(q);
        hit.consume = batch.find((q) => q.role === 'pulp');
      }
      if (p.study === 'citrus' && p.role !== 'calyx') {
        hit.scatter = 0;
        hit.effect = 'Peel torn · juice spilled';
        hit.spill = { kind: p.role === 'orange' ? 'pulp' : 'peel', origin: hit.point };
      } else if (p.study === 'plant') {
        for (const q of release)
          if (q.stockKind === 'stone') {
            hit.consume = q;
            hit.spill = { kind: 'soil', origin: q.center.clone() };
          }
      } else if (p.role === 'shopper' || p.role === 'baton' || p.role === 'soap') {
        hit.spill = { kind: p.role === 'soap' ? 'shaving' : 'crumb', origin: hit.point };
        hit.scatter = 0;
      } else if (p.study === 'sticky-notes' && !batch.some((q) => q.loose)) {
        hit.spill = { kind: 'note', origin: hit.point };
        hit.scatter = 0;
      } else if (['volume', 'binding', 'cover'].includes(p.role)) {
        // Bound covers and the underlying page block share one supply.
        const parent = p.role === 'volume' ? p : byId.get(p.parent)?.find((q) => q.role === 'volume');
        if (
          parent &&
          !parent.loose &&
          !parent.contents.some((q) => q.loose && (q.role === 'binding' || q.role === 'cover'))
        ) {
          hit.spill = { kind: 'page', origin: hit.point };
          hit.scatter = 0;
        }
      }
    }
    const crossed = saw && p.apartment ? crossMembers(batch, p, hit, release) : null;
    landing?.detach(release);
    mechanisms.detach(release);
    if (pane && !release.size && !cracks.has(p)) {
      const mesh = paneCracks(p, hit);
      if (mesh) {
        scene.add(mesh);
        cracks.set(p, { hit, mesh });
        hit.pane = true;
      }
    }
    if (release.size) {
      if (p.profile !== 'entry' && !hit.localOak) motion.loseSupport(p.id, release);
      room.textiles?.drapes.lostSupport(release);
    }
    const dismounted =
      !mechanism &&
      !bonded &&
      !brittle &&
      (!device || hit.dismount) &&
      !release.size &&
      !p.weave &&
      !precise &&
      !pry &&
      motion.hit(p, hit);
    hit.broken = release.size;
    // Direct contact gets priority over a cascading shelf. Bound both the per-hit work
    // and the number of extra simulated bodies, independently of the photo's complexity.
    const primaryLimit = pane
      ? paneLimit
      : fibreImpact
        ? p.profile === 'chair'
          ? 10
          : 13
        : heavy
          ? Math.max(cutCount(p) ?? 0, 7)
          : (cutCount(p) ?? (p.apartment ? 6 : 5));
    let budget = pane
        ? paneLimit - 1
        : Math.max(0, Math.min(Math.max(8, primaryLimit - 1), maxExtra + glazing - extra)),
      attempts = 0;
    function releasePart(item) {
      // A perforated device can release more of the original rim, but not
      // the hidden parent shell or a second copy of a previously loose cell.
      if (item.mesh.userData.shard != null) {
        if (!item.loose) kick(item, hit, rng, false);
        return;
      }
      motion.detach(item, release);
      if (item === hit.consume) {
        // The debris pool owns every loose card or swab. An empty split
        // participates in normal rewind without a second, solid stack.
        chips.world.getRigidBody(item.handle).setEnabled(false);
        item.loose = true;
        item.mesh.visible = false;
        item.shards = [];
        splits.add(item);
        return;
      }
      const direct = item === p;
      let n = 0;
      const cuts = hit.deviceCuts?.get(item);
      const hinged = item.study && ['cupboard', 'door', 'ovenDoor'].includes(item.role);
      if (spectacles && item.role === 'lens' && item.cuts) n = divide(item, hit, rng, item.cuts.length);
      else if (budget && crossed?.has(item)) {
        n = divide(item, crossed.get(item), rng, 2);
        if (n) budget -= n - 1;
      } else if (direct && hit.localOak) n = divide(item, hit, rng, item.cuts.length);
      else if (cuts || (direct && hit.masonryRadius !== undefined)) {
        n = divide(
          item,
          hit,
          rng,
          Math.max(2, cuts?.length ?? hit.masonryCuts?.length ?? cutCount(item) ?? 4),
        );
      } else if (
        budget &&
        (!pry || (pane && direct)) &&
        item.id === p.id &&
        (!device || direct) &&
        (precise ? direct : !mechanism || hinged || item.role === 'drawer' || item.role === 'drawerBox') &&
        (precise || item.role !== 'mugHandle') &&
        (direct || item.size.lengthSq() > 0.09) &&
        attempts++ < 4
      ) {
        // Bonded children also consume a slot, even before their first fall.
        const before = extra;
        n = divide(item, hit, rng, Math.min(budget + 1, direct ? primaryLimit : 3));
        budget -= extra - before;
      }
      if (n || item.shards) {
        hit.broken += n - 1;
        if (direct && saw && p.study !== 'citrus') hit.effect = 'Sawn through';
        if (direct && drill) hit.effect = 'Drilled through';
      } else kick(item, hit, rng, direct);
    }
    if (release.has(p)) releasePart(p);
    if (hit.localOak) motion.loseSupport(p.id, release);
    for (const item of release) if (item !== p) releasePart(item);
    if (p.role === 'channel' && release.has(p)) {
      const screen = byId.get(p.id).find((q) => q.role === 'showerScreen');
      for (const leaf of screen?.shards ?? [])
        if (!leaf.loose && leaf.rail === p) {
          kick(leaf, hit, rng, false);
          hit.broken++;
        }
    }
    if (p.footed && release.size) settleFrame(p, hit, rng);
    liquids?.hit(hit.vessel ?? p, hit);
    if (hit.kind === 'glass' && !release.size) hit.scatter = 0;
    if (p.weave) {
      hit.scatter = hit.filling ? [0, 2, 7, 13, 9][Math.min(hit.stage, 5) - 1] : 0;
    } else if (hit.filling) {
      hit.scatter =
        p.profile === 'pillow'
          ? hit.stage > 1
            ? 28
            : 17
          : release.size
            ? 42
            : hit.stage === 1
              ? 4
              : hit.stage === 2
                ? 13
                : 26;
    } else if (hit.kind === 'wood' && hit.scatter === undefined) {
      hit.scatter = fibreImpact
        ? release.size
          ? 32
          : heavy
            ? 26
            : 12 + hit.stage * 3
        : release.size
          ? 23
          : Math.min(14, 2 + hit.stage * 3);
    }
    if (pry || drill) hit.scatter = release.size ? 3 : 1;
    else if (saw)
      hit.scatter = p.weave
        ? hit.filling
          ? 16
          : 8
        : p.kind === 'wood'
          ? crossed
            ? 24
            : 17
          : p.kind === 'glass' || p.kind === 'ceramic'
            ? 13
            : p.kind === 'metal'
              ? 6
              : 9;
    if (p.profile === 'lamp' && hit.electric) hit.scatter = 32;
    if (dent || mechanism || release.size || dismounted) room.refresh();
  }
  function shatter({ part, at, normal, speed }, now) {
    const batch = byId.get(part.id);
    const display = part.kind === 'screen';
    if (display ? part.loose || part.free : batch.some(vesselBroken)) return;
    const p =
      part.study === 'glasses'
        ? (batch.find((q) => q.role === 'lens') ?? part)
        : part.free
          ? batch.reduce(
              (a, b) => (!b.loose && b.box.distanceToPoint(at) < a.box.distanceToPoint(at) ? b : a),
              part,
            )
          : part;
    const length = Math.hypot(normal.x, normal.z);
    const inverse = p.fit.clone().invert();
    const hit = {
      piece: p.index,
      id: p.id,
      profile: p.profile,
      role: p.role,
      kind: p.kind,
      point: at,
      stage: 2,
      landing: true,
      speed,
      localPoint: at.clone().applyMatrix4(inverse),
      localNormal: normal.clone().transformDirection(inverse),
      seed: (Math.imul(p.index, 7919) ^ Math.round(1000 * speed)) >>> 0,
      pan: earPan(at, camera, room.box),
      nx: length > 0.01 ? normal.x / length : 0,
      nz: length > 0.01 ? normal.z / length : 1,
    };
    if (display) {
      hit.tool = 'impact';
      hit.stage = 1;
      hit.unmapped = true;
      hit.electric = false;
      hit.label = p.label;
      hit.localNormal.negate();
      room.devices.contact(hit);
      if (!hit.film) return;
    }
    strike(hit);
    if (display) room.onImpact?.(hit, now);
    chips.emit(hit, now);
    audio?.impact(hit);
  }
  function step(player, now = 0) {
    physicsTime = now;
    const door = landing?.step(player),
      moving = mechanisms.step(player),
      sliding = motion.advance(player);
    const shed = waves.step();
    if (door || moving || sliding || shed) fixedShadows = -1;
    if (shed) room.refresh();
    const watch = (fragile.length || clinks.listening) && (motion.free || active.length);
    if (watch) {
      motion.eachFalling(rememberSpeed);
      for (const p of active) rememberSpeed(chips.world.getRigidBody(p.handle));
    }
    chips.step(watch ? contacts : null);
    const falling = motion.sync(settle, ++tick);
    clinks.finish(impacts);
    // Never change colliders inside Rapier callbacks. Fold both substeps into
    // one break per object and let the player's existing snapshot own the chain.
    for (const impact of impacts.values()) shatter(impact, now);
    const broken = impacts.size > 0;
    impacts.clear();
    liquids?.step();
    let movingShadow = false;
    for (const p of active) {
      const body = chips.world.getRigidBody(p.handle);
      if (body.isSleeping()) continue;
      if (p.mesh.castShadow) movingShadow = true;
      // Bounds from unseen or nested solids can overlap. Limit solver ejection without
      // changing ordinary falls, even when several shelves release into the same gap.
      body.linvel(point);
      if (point.lengthSq() > 100) body.setLinvel(point.setLength(10), true);
      else settle?.(body, p.size, tick);
    }
    return moving || sliding || falling || broken || movingShadow || !!door || !!shed;
  }
  function drawFixedShadows() {
    if (shellVisible)
      for (const batch of byId.values())
        if (batch[0].profile !== 'architecture') shadows.enclosure(batch, room.box);
    if (shellVisible)
      for (const { p, size, offset, level, bearing } of soles) {
        if (p.loose || p.free || bearing?.loose) continue;
        if (level) shadows.add(p.center, upright, size, false, level);
        else {
          point.addVectors(p.center, offset);
          point.y = 0.006;
          shadows.add(point, upright, size, false);
        }
      }
    for (const p of footprints)
      if (!p.loose && !p.free) shadows.add(p.center, p.foot.rotation, p.foot.size, false, p.foot.level);
  }
  function draw(now = 0) {
    if (shellVisible !== room.shell?.visible) {
      shellVisible = room.shell?.visible;
      fixedShadows = -1;
    }
    const start = Math.max(0, fixedShadows);
    shadows.begin(start);
    if (fixedShadows < 0) {
      drawFixedShadows();
      fixedShadows = shadows.count;
    }
    chips.draw(now, shadows);
    motion.draw(shadows);
    liquids?.draw();
    for (const p of active) {
      const body = chips.world.getRigidBody(p.handle);
      body.translation(point);
      body.rotation(q);
      matrix.makeRotationFromQuaternion(q);
      matrix.setPosition(point);
      p.mesh.matrix.multiplyMatrices(matrix, p.local);
      p.mesh.matrixWorldNeedsUpdate = true;
      shadows.add(point, q, p.size, p.kind === 'glass');
    }
    shadows.end(start);
  }
  // Geometry is immutable across snapshots. Only current fragments occupy GPU memory;
  // three.js uploads the previous geometry again if a secondary cut is undone.
  function snapshot() {
    const leaves = new Map();
    for (const p of splits) leaves.set(p, p.shards);
    return {
      chips: chips.snapshot(),
      motion: motion.snapshot(),
      liquids: liquids?.snapshot(),
      active: active.slice(),
      leaves,
      clinks: clinks.snapshot(),
      mechanisms: mechanisms.snapshot(),
      landing: landing?.snapshot(),
      devices: room.devices?.snapshot?.(),
      waves: waves.snapshot(),
      cracks: new Map(cracks),
      bores: new Map(bores),
      glazing,
      extra,
    };
  }
  function restore(state) {
    fixedShadows = -1;
    chips.restore(state.chips);
    trees.clear();
    room.cutCache?.clear();
    clinks.restore(state.clinks);
    glazing = state.glazing;
    extra = state.extra;
    for (const p of cracks.keys()) if (!state.cracks.has(p)) eraseCrack(p);
    for (const [p, entry] of state.cracks)
      if (!cracks.has(p)) {
        scene.add(entry.mesh);
        cracks.set(p, entry);
      }
    for (const [p, entry] of bores) {
      const prior = state.bores.get(p);
      if (prior === entry) continue;
      entry.geometry.dispose();
      p.mesh.geometry = prior?.geometry ?? entry.original;
      p.weight = prior?.weight ?? entry.initial;
      p.bored = !!prior;
      if (prior) bores.set(p, prior);
      else bores.delete(p);
    }
    for (const p of active) if (p.boreCore && !state.active.includes(p)) retire(p);
    for (const p of active) {
      if (!p.fit) continue;
      p.loose = false;
      p.mesh.matrix.copy(p.fit);
      p.mesh.matrixWorldNeedsUpdate = true;
    }
    for (const p of splits) {
      const previous = state.leaves.get(p);
      if (previous === p.shards) continue;
      for (const [i, child] of p.shards.entries()) if (previous?.[i] !== child) retire(child);
      if (previous) {
        for (const [i, child] of previous.entries()) if (p.shards[i] !== child) scene.add(child.mesh);
        p.shards = previous;
      } else {
        splits.delete(p);
        p.shards = null;
        room.cutCache?.release(p.index);
        p.loose = false;
        p.mesh.visible = true;
        if (p.backing) {
          p.backing.removeFromParent();
          p.backing.geometry.dispose();
          p.backing = null;
        }
        p.mesh.matrix.copy(p.fit);
        p.mesh.matrixWorldNeedsUpdate = true;
      }
    }
    beds.restore(splits);
    active.length = fallen.length = 0;
    for (const p of state.active) {
      p.loose = true;
      active.push(p);
      fallen.push(p.mesh);
    }
    for (const p of splits) {
      if (p.role === 'tile' && p.kind === 'wood') p.loose = p.shards.some((leaf) => leaf.loose);
      if (p.role === 'toilet') p.loose = p.shards.every((leaf) => leaf.loose);
    }
    motion.restore(state.motion);
    mechanisms.restore(state.mechanisms);
    landing?.restore(state.landing);
    room.devices?.restore?.(state.devices);
    waves.restore(state.waves);
    liquids?.restore(state.liquids);
    room.refresh();
    draw();
  }
  // No impulses, intermediate fracture bodies, contact simulation or old
  // particles on join. The final slots are the ones used by future picks.
  function captureRoom() {
    const entry = landing?.snapshot();
    if (entry) entry.wear = Array.from(entry.wear, ([p, w]) => [p.index, w]);
    return {
      extra, glazing, entry,
      motion: motion.captureRoom(), mechanisms: mechanisms.captureRoom(),
      cracks: Array.from(cracks, ([p, c]) => [p.index, shapeNode(p, c.hit)]),
      splits: Array.from(splits, p => [p.index, p.loose, trees.get(p) ?? [],
        p.shards.map(q => [q.weight, q.rail?.index])]),
      bodies: active.map(p => [p.index, p.mesh.userData.shard, bodyState(chips.world.getRigidBody(p.handle))]),
      stock: Array.from(bores, ([p, b]) => [p.index, b.nodes]),
    };
  }
  function* installRoom(state) {
    const cores = new Map();
    for (const [index, nodes] of state.stock) {
      const p = parts[index];
      for (const node of nodes) {
        const h = shapeHit(node);
        if (node.type === 'dent') replaceStock(p, gouge(p, h));
        else {
          const [stock, plug] = fracturePiece(p, h, 2);
          const core = shard(p, p.mesh, plug, -1);
          core.boreCore = true;
          if (!cores.has(p)) cores.set(p, []);
          cores.get(p).push(core);
          core.weight = p.weight - node.remaining;
          weigh(chips.world.getRigidBody(core.handle), core.weight);
          weigh(chips.world.getRigidBody(p.handle), node.remaining);
          replaceStock(p, stock, node.remaining, true);
        }
        yield;
      }
    }
    for (const [index, loose, nodes, sizes] of state.splits) {
      const p = parts[index];
      if (!p || p.shards || !Number.isInteger(index) || nodes.length > 2048) throw Error('Invalid room part');
      const cells = shapeLeaves(p, nodes, room.devices);
      if (cells.length !== sizes.length) throw Error('Missing room shape');
      chips.world.getRigidBody(p.handle).setEnabled(false);
      p.mesh.visible = false;
      p.loose = loose;
      p.shards = [];
      splits.add(p);
      if (p.role === 'tile' && nodes.length) beds.expose(p, shapeHit(nodes[0]));
      for (const [i, cell] of cells.entries()) {
        const [weight, rail] = sizes[i];
        if (!Number.isFinite(weight) || weight < 0) throw Error('Invalid shard weight');
        const leaf = shard(p, p.mesh, cell, i);
        leaf.weight = weight;
        leaf.rail = parts[rail];
        leaf.fit = p.mesh.matrix.clone();
        leaf.loose = false;
        p.shards.push(leaf);
        weigh(chips.world.getRigidBody(leaf.handle), weight);
      }
      room.cutCache?.split(p.index, glazed(p) && cells);
      yield;
    }
    for (const [index, slot, pose] of state.bodies) {
      const p = parts[index];
      const leaf = slot === -1 ? cores.get(p)?.shift() : slot == null ? p : p.shards?.[slot];
      if (!leaf || leaf.loose || leaf.shards || leaf.handle === undefined) throw Error('Invalid loose body');
      setBody(activate(leaf), pose);
      yield;
    }
    for (const [index, node] of state.cracks) {
      const p = parts[index], hit = shapeHit(node), mesh = paneCracks(p, hit);
      scene.add(mesh);
      cracks.set(p, { hit, mesh });
    }
    extra = state.extra;
    glazing = state.glazing;
    fixedShadows = -1;
    motion.installRoom(state.motion);
    mechanisms.installRoom(state.mechanisms);
    if (state.entry) {
      state.entry.wear = new Map(state.entry.wear.map(([i, w]) => [parts[i], w]));
      landing.restore(state.entry, true);
    }
    room.textiles?.drapes.lostSupport(new Set([...active, ...splits]));
    room.refresh();
    draw();
  }
  function metrics() {
    const moves = [];
    let minY = Infinity,
      maxVelocity = 0;
    for (const p of active) {
      const body = chips.world.getRigidBody(p.handle);
      const { x, y, z } = body.translation();
      minY = Math.min(minY, y);
      maxVelocity = Math.max(maxVelocity, point.copy(body.linvel()).length());
      moves.push([p.index, p.id, p.role, x, y, z]);
    }
    return {
      moves,
      minY,
      maxVelocity,
      shifted: motion.metrics(),
      mechanisms: mechanisms.metrics(),
      landing: landing?.metrics(),
      extra,
      liquids: liquids?.metrics(),
    };
  }
  return {
    captureRoom, installRoom,
    snapshot,
    restore,
    strike,
    step,
    draw,
    metrics,
    squeeze: liquids?.squeeze,
    get count() {
      return active.length;
    },
    get awakeCount() {
      let n = 0;
      function count(body) {
        if (!body.isSleeping()) n++;
      }
      motion.eachFalling(count);
      for (const p of active) count(chips.world.getRigidBody(p.handle));
      return n;
    },
    get free() {
      return motion.free;
    },
    kindOf(handle) {
      return motion.kindOf(handle) ?? active.find((p) => p.handle === handle)?.kind;
    },
    get lightLevel() {
      return joints.lightLevel;
    },
    get lit() {
      return joints.lightLevel > 0;
    },
    get awake() {
      return (
        landing?.awake ||
        waves.awake ||
        mechanisms.awake ||
        motion.awake ||
        liquids?.awake ||
        active.some((p) => !chips.world.getRigidBody(p.handle).isSleeping())
      );
    },
  };
}
