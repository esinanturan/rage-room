import * as T from 'three';
import R from '@dimforge/rapier3d-compat';
import { createRng } from '../util/rng.js';
import { chipMaterial, particleVertex, particleFragment } from './fragments.js';
import { isAcrylic, isCloth, isDown } from './joints.js';
import { createSpill } from './contents.js';

const maxBodies = 224,
  denseBurst = 64,
  maxPoints = 2048;
const profiles = {
  wood: [16, [0.007, 0.074, 0.005], 0xd49856, 0.34],
  glass: [19, [0.024, 0.046, 0.004], 0xb9e6ed, 0.17],
  ceramic: [14, [0.026, 0.037, 0.006], 0xe8dfce, 0.28],
  plaster: [12, [0.036, 0.031, 0.008], 0xe4d8c6, 0.37],
  screen: [8, [0.014, 0.023, 0.004], 0x79868e, 0.35],
  metal: [3, [0.002, 0.014, 0.003], 0xbcbac3, 0.13],
  fabric: [13, [0.029, 0.034, 0.028], 0xf4e9cd, 2.2],
  plastic: [10, [0.013, 0.024, 0.006], 0x403a3b, 0.44],
  paper: [9, [0.081, 0.105, 0.002], 0xebe2c0, 2.55],
};

function particlePool(scene, power) {
  const geom = new T.BufferGeometry(),
    time = { value: 0 };
  const layout = { position: 3, motion: 3, timing: 4, shade: 4 };
  for (const [name, n] of Object.entries(layout))
    geom.setAttribute(
      name,
      new T.BufferAttribute(new Float32Array(n * maxPoints), n).setUsage(T.DynamicDrawUsage),
    );
  const attr = geom.attributes;
  const mat = new T.ShaderMaterial({
    uniforms: { time, power },
    transparent: true,
    depthWrite: false,
    vertexShader: particleVertex,
    fragmentShader: particleFragment,
  });
  const points = new T.Points(geom, mat);
  points.frustumCulled = false;
  points.renderOrder = 4;
  scene.add(points);
  let cursor = 0,
    until = 0;
  const end = new Float32Array(maxPoints);
  function puff(p, now, kind, electric, rng, nx, nz, filling, amount, keys, cloth, plaster, fault, saw) {
    const n = keys
      ? 18
      : electric
        ? Math.round(390 * fault)
        : filling
          ? Math.min(310, 47 + amount * 9)
          : kind === 'metal'
            ? 32
            : kind === 'wood'
              ? 49 + amount * 9
              : plaster
                ? 33 + amount * 8
                : kind === 'plastic'
                  ? 55
                  : kind === 'glass' && !amount
                    ? 9
                    : 155;
    const tint = new T.Color(cloth ? 0x938f89 : profiles[kind][2]);
    for (let j = 0; j < n; j++) {
      const i = cursor++ % maxPoints,
        smoke = electric && j < 62 * fault,
        spark = electric && !smoke;
      const fibre = filling && j % 3 !== 0,
        dust = kind === 'wood' && j % 5 === 0,
        chalk = kind === 'plaster' && j % 3 === 0;
      const speed = smoke
        ? 0.39 * fault
        : chalk
          ? 0.34 + rng() * 0.68
          : dust
            ? 0.58
            : spark
              ? 3.2 * fault
              : fibre
                ? 1.76
                : keys
                  ? 1.21
                  : 1.9;
      const trickle = plaster ? (j / n) ** 3 : 0;
      const start =
        now + rng() * (smoke ? 0.7 : spark ? 0.12 : fibre ? 0.14 : chalk ? 0.18 : 0.03) + 0.31 * trickle;
      const life = smoke
        ? 1.4 + rng() * 0.8
        : chalk
          ? 1.1 + rng() * 1.15
          : dust
            ? 0.7 + rng() * 0.58
            : spark
              ? 0.17 + rng() * 0.56
              : fibre
                ? 0.74 + rng() * 0.8
                : 0.32 + rng() * 0.51;
      const stream = saw && !electric && !plaster && !dust ? (1.2 + 1.9 * rng()) * (fibre ? 0.76 : 1) : 0;
      const vx = (rng() - 0.5) * speed - 0.23 * stream,
        vy = (rng() - 0.25) * speed + (smoke ? 0.36 : fibre ? 0.48 : 0) + stream * 0.52,
        vz = (rng() * 0.72 + 0.07) * speed + stream;
      if (plaster) {
        // The powder lifts from the torn lip; the last crumbs sift almost
        // straight down instead of repeating the initial fan from the centre.
        const a = rng() * Math.PI * 2,
          r = plaster.radius * (0.23 + 0.64 * rng()),
          across = r * Math.cos(a);
        const fan = (1 - 0.88 * trickle) * (chalk ? 0.83 : 0.64);
        const ny = plaster.normal.y;
        if (ny) {
          attr.position.setXYZ(i, p.x + across, p.y + 0.014 * ny, p.z + r * Math.sin(a));
          attr.motion.setXYZ(i, vx * fan, vz * ny * fan - 0.26 * trickle, vy * fan);
        } else {
          attr.position.setXYZ(
            i,
            p.x + 0.014 * nx + across * nz,
            p.y + r * Math.sin(a),
            p.z + 0.014 * nz - across * nx,
          );
          attr.motion.setXYZ(
            i,
            (vx * nz + vz * nx) * fan,
            vy * fan - 0.26 * trickle,
            (vz * nz - vx * nx) * fan,
          );
        }
      } else {
        attr.position.setXYZ(i, p.x + 0.008 * nx, p.y, p.z + 0.008 * nz);
        attr.motion.setXYZ(i, vx * nz + vz * nx, vy, vz * nz - vx * nx);
      }
      // The fourth shade channel selects the sprite shader without extra draws or allocations.
      const style = smoke
        ? 1
        : spark
          ? 2
          : fibre
            ? 3
            : chalk
              ? 8
              : dust
                ? 6
                : kind === 'wood'
                  ? 4
                  : (kind === 'glass' || kind === 'screen') && j % 4 === 0
                    ? 5
                    : kind === 'fabric' || kind === 'paper'
                      ? 0
                      : 7;
      const size = smoke
        ? 66 + rng() * 94
        : chalk
          ? 54 + rng() * 79
          : dust
            ? 32 + rng() * 51
            : fibre
              ? 11 + rng() * 18
              : style === 4
                ? 6 + rng() * 13
                : style === 5
                  ? 5 + rng() * 12
                  : 2 + rng() * (spark ? 11 : 6);
      attr.timing.setXYZW(
        i,
        start,
        life,
        electric ? size * fault : size,
        smoke ? 0.18 : chalk ? -0.16 : dust ? -0.42 : fibre ? -0.92 : kind === 'fabric' ? -1.82 : -4.63,
      );
      const b = 0.26 + rng() * 0.74;
      if (smoke) attr.shade.setXYZW(i, 0.057 * b, 0.069 * b, 0.082 * b, style);
      else if (spark) attr.shade.setXYZW(i, 1, 0.31 + 0.62 * b, 0.08 + 0.24 * b, style);
      else if (kind === 'plastic' && j % 4 === 0) attr.shade.setXYZW(i, 0.48 * b, 0.46 * b, 0.41 * b, style);
      else if (plaster?.brick && j % 4 === 0) attr.shade.setXYZW(i, 0.49 * b, 0.149 * b, 0.057 * b, style);
      else attr.shade.setXYZW(i, tint.r * b, tint.g * b, tint.b * b, style);
      end[i] = start + life;
      until = Math.max(until, end[i]);
    }
    for (const key in layout) attr[key].needsUpdate = true;
  }
  function update(now) {
    time.value = now;
    points.visible = now < until;
    geom.setDrawRange(0, Math.min(cursor, maxPoints));
  }
  function clear() {
    cursor = until = 0;
    end.fill(0);
    update(0);
  }
  function count(now) {
    let n = 0;
    for (let i = 0; i < Math.min(cursor, maxPoints); i++) if (attr.timing.getX(i) <= now && now < end[i]) n++;
    return n;
  }
  // Compile the particle shader in the initial room pass, with no vertices.
  geom.setDrawRange(0, 0);
  return { puff, update, clear, count };
}

function shardShape() {
  const shape = new T.Shape();
  shape.moveTo(-0.5, -0.44);
  shape.lineTo(0.21, -0.5);
  shape.lineTo(0.5, 0.15);
  shape.lineTo(-0.34, 0.5);
  shape.closePath();
  return new T.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5);
}
function fibreShape() {
  const shape = new T.Shape();
  shape.moveTo(-0.44, -0.23);
  for (const [x, y] of [
    [-0.19, -0.5],
    [0.08, -0.24],
    [0.32, -0.4],
    [0.49, 0.19],
    [0.17, 0.5],
    [0.04, 0.27],
    [-0.42, 0.43],
  ])
    shape.lineTo(x, y);
  shape.closePath();
  const g = new T.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) * (1 - 0.94 * Math.abs(pos.getY(i) * 2)));
  return g;
}
function flakeShape() {
  const shape = new T.Shape();
  shape.moveTo(-0.5, -0.23);
  for (const [x, y] of [
    [-0.28, -0.48],
    [0.1, -0.36],
    [0.28, -0.42],
    [0.49, 0.04],
    [0.29, 0.18],
    [0.23, 0.45],
    [-0.17, 0.48],
    [-0.4, 0.27],
  ])
    shape.lineTo(x, y);
  shape.closePath();
  return new T.ExtrudeGeometry(shape, {
    depth: 0.82,
    bevelSize: 0.018,
    bevelThickness: 0.09,
    bevelSegments: 1,
  }).translate(0, 0, -0.41);
}
// A tapered skirt and bevel catch light as a tile tumbles. Share the plastic shader;
// the separate instance list only draws when there are ejected keys.
function keyShape() {
  const outline = new T.Shape();
  outline.moveTo(-0.39, -0.45);
  for (const [x, y] of [
    [0.39, -0.45],
    [0.45, -0.39],
    [0.45, 0.39],
    [0.39, 0.45],
    [-0.39, 0.45],
    [-0.45, 0.39],
    [-0.45, -0.39],
  ])
    outline.lineTo(x, y);
  outline.closePath();
  const g = new T.ExtrudeGeometry(outline, {
    depth: 0.66,
    bevelSize: 0.05,
    bevelThickness: 0.17,
    bevelSegments: 1,
  }).translate(0, 0, -0.33);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const taper = 1 - 0.084 * (p.getZ(i) + 0.5);
    p.setXY(i, p.getX(i) * taper, p.getY(i) * taper);
  }
  return g;
}
export async function debris(scene, box, returnWall, optics, windows = []) {
  await R.init();
  let world = new R.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / 120;
  world.maxCcdSubsteps = 3;
  const [left, right, back, near, top] = box;
  const slabs = [];
  function slab(x, y, z, w, h, d, yaw = 0) {
    // Remember exact solid coverage, including the gaps left for windows.
    // Allow for the float32 rounding of an imported panel at the boundary.
    if (!yaw) slabs.push(new T.Box3(
      new T.Vector3(x - w, y - h, z - d), new T.Vector3(x + w, y + h, z + d),
    ).expandByScalar(1e-6));
    const desc = R.ColliderDesc.cuboid(w, h, d)
      .setTranslation(x, y, z)
      .setFriction(0.82)
      .setCollisionGroups(0x00010007);
    if (yaw) desc.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
    world.createCollider(desc);
  }
  // Window recesses extend behind the walkable box. Close the room around
  // them rather than spawning the whole fractured sheet inside a solid slab.
  const edge = windows.reduce((x, p) => Math.min(x, p.box.min.x - 0.055), left);
  const cx = (edge + right) / 2,
    cz = (back + near) / 2,
    halfWidth = (right - edge) / 2,
    halfDepth = (near - back) / 2;
  slab(cx, -0.08, cz, halfWidth, 0.08, halfDepth);
  slab(cx, top + 0.08, cz, halfWidth, 0.08, halfDepth);
  for (const x of [edge - 0.08, right + 0.08]) slab(x, top / 2, cz, 0.08, top / 2, halfDepth);
  if (edge < left) {
    const mid = (edge + left) / 2,
      w = (left - edge) / 2;
    let from = back;
    for (const { min, max } of windows.map((p) => p.box).sort((a, b) => a.min.z - b.min.z)) {
      if (min.z > from) slab(mid, top / 2, (from + min.z) / 2, w, top / 2, (min.z - from) / 2);
      const z = (min.z + max.z) / 2,
        d = (max.z - min.z) / 2;
      slab(mid, min.y / 2, z, w, min.y / 2, d);
      slab(mid, (top + max.y) / 2, z, w, (top - max.y) / 2, d);
      from = max.z;
    }
    if (from < near) slab(mid, top / 2, (from + near) / 2, w, top / 2, (near - from) / 2);
  }
  for (const z of [back - 0.08, near + 0.08]) slab(cx, top / 2, z, halfWidth, top / 2, 0.08);
  if (returnWall) {
    const { x, z, width, yaw } = returnWall;
    slab(x, top / 2, z, width / 2, top / 2, 0.02, yaw);
  }
  // Query real rotated colliders, including sleeping chips. A soft horizontal impulse moves
  // the pile; the solver can never bounce the camera or pin it between a board and a wall.
  const torso = new R.Cylinder(1, 0.2),
    center = new T.Vector3(),
    upright = new T.Quaternion();
  const contacts = new Set(),
    impulse = new T.Vector3();
  function collect(collider) {
    contacts.add(collider.parent());
    return true;
  }
  function sweep(pos, dx, dz, radius, level = 0) {
    const distance = Math.hypot(dx, dz);
    if (!distance) return;
    torso.halfHeight = (pos.y - level + 0.12) * 0.5;
    torso.radius = radius + 0.018;
    center.set(pos.x, level + torso.halfHeight - 0.015, pos.z);
    contacts.clear();
    world.intersectionsWithShape(center, upright, torso, collect, R.QueryFilterFlags.ONLY_DYNAMIC);
    const ux = dx / distance,
      uz = dz / distance;
    let loudest = 0,
      handle;
    for (const b of contacts) {
      const p = b.translation(),
        v = b.linvel(),
        mass = b.mass();
      const x = p.x - pos.x,
        z = p.z - pos.z;
      if (x * ux + z * uz < -0.06) continue;
      const across = T.MathUtils.clamp((ux * z - uz * x) / radius, -1, 1);
      impulse.set(ux - uz * across * 1.4, 0, uz + ux * across * 1.4).normalize();
      const speed = (mass < 0.05 ? 2.55 : 2.05) / (1 + 0.023 * mass);
      const change = Math.min(speed - impulse.x * v.x - impulse.z * v.z, distance * 64);
      if (change <= 0.015) continue;
      b.applyImpulse(impulse.multiplyScalar(change * mass), true);
      const strength = change * Math.sqrt(0.01 + mass);
      if (strength > loudest) {
        loudest = strength;
        handle = b.handle;
      }
    }
    return handle;
  }
  const groups = {};
  for (const key of [...Object.keys(profiles), 'keycap']) {
    const shape =
      key === 'fabric'
        ? new T.IcosahedronGeometry(0.59, 1)
        : key === 'paper'
          ? new T.BoxGeometry(1, 1, 1, 5, 2, 1)
          : key === 'keycap'
            ? keyShape()
            : key === 'plaster'
              ? flakeShape()
              : key === 'wood'
                ? fibreShape()
                : shardShape();
    if (key === 'plastic' || key === 'keycap') {
      const tile = new Uint8Array(shape.attributes.position.count);
      if (key === 'keycap') tile.fill(1);
      shape.setAttribute('tile', new T.BufferAttribute(tile, 1));
    }
    const material = key === 'keycap' ? groups.plastic.material : chipMaterial(key, optics);
    const mesh = new T.InstancedMesh(shape, material, maxBodies);
    mesh.count = 0;
    mesh.frustumCulled = false;
    if (key === 'keycap') mesh.visible = false;
    mesh.setColorAt(0, new T.Color());
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    groups[key] = mesh;
    scene.add(mesh);
  }
  const fx = particlePool(scene, optics?.power ?? { value: 1 });
  let bodies = [],
    colorsChanged = false,
    frame = 0,
    nextBirth = Infinity;
  function add(chip) {
    colorsChanged = true;
    if (bodies.length === maxBodies) world.removeRigidBody(world.getRigidBody(bodies.shift().handle));
    if (chip.born > frame) nextBirth = Math.min(nextBirth, chip.born);
    bodies.push(chip);
  }
  const spill = createSpill(scene, groups, maxBodies, add);
  function emit(hit, now) {
    if (
      hit.role === 'ball' ||
      hit.role === 'crisp' ||
      hit.role === 'playingCard' ||
      hit.role === 'toastedLoop'
    )
      return;
    if (hit.spill) {
      spill(world, hit, frame);
      if (hit.spill.kind === 'peel')
        spill(world, { ...hit, spill: { kind: 'pulp', origin: hit.point } }, frame);
      if (!hit.scatter && !hit.electric) return;
    }
    // The packing palette calls fruit plastic. Peel and pulp above are
    // its only solid ejecta, including the scoring tick and later recuts.
    if (hit.study === 'citrus') return;
    const rng = createRng(hit.seed + 63),
      { point: p, plaster, filling } = hit;
    const keys = hit.keycaps === true,
      kind = keys ? 'plastic' : filling ? 'fabric' : plaster ? 'plaster' : hit.kind;
    const origin = plaster?.point ?? p;
    const nx = plaster?.normal.x ?? hit.nx,
      nz = plaster?.normal.z ?? hit.nz;
    const topChip = kind === 'wood' && !hit.rehit && hit.localNormal?.y > 0.85;
    const ny = topChip ? 1 : plaster?.normal.y;
    const motion = hit.motion,
      brick = hit.role === 'brick';
    const grain =
      kind === 'wood' && hit.axis !== undefined && !hit.rehit
        ? new T.Quaternion().setFromUnitVectors(yAxis, grainAxis.set(0, 0, 0).setComponent(hit.axis, 1))
        : null;
    const foam =
      !keys && filling && (hit.profile === 'sofa' || hit.profile === 'chair' || hit.role === 'mattress');
    const [amount, dims, tint, drag] = profiles[kind];
    // Mesh cloth sheds fibres, not foam balls. The actual torn pieces are scan geometry.
    const cloth = isCloth(hit),
      clear = isAcrylic(hit),
      down = kind === 'fabric' && isDown(hit);
    const saw = hit.tool === 'saw';
    const n = cloth ? 0 : keys ? Math.min(8, hit.scatter ?? 7) : (hit.scatter ?? amount);
    const caps = keys ? Math.min(Math.ceil(n / 2), 2 + Math.floor(rng() * 3)) : 0;
    const cols = kind === 'paper' ? 1 : Math.ceil(Math.sqrt(n));
    for (let j = 0; j < n; j++) {
      const keycap = j < caps,
        fine = keys || (kind !== 'paper' && kind !== 'fabric' && j % 3 === 2),
        r = rng();
      const clay = brick
        ? hit.masonry?.bed
          ? j % 3 === 0
          : j % 4 !== 0
        : plaster?.brick && j % (hit.stage >= 5 ? 2 : 5) === 0;
      const size = new T.Vector3(...dims).multiplyScalar(0.47 + 0.96 * r);
      if (keycap) size.set(0.0156, 0.0156, 0.0054);
      else if (keys) size.multiplyScalar(0.4);
      else if (foam) {
        size.x *= 0.54 + 1.18 * rng();
        size.y *= 0.38 + 1.29 * rng();
        size.z *= 0.46 + 0.87 * rng();
        size.multiplyScalar(Math.min(1, 0.32 + n * 0.026));
      } else if (filling) size.multiplyScalar(0.78);
      else if (kind === 'wood') {
        const peel = j % 6 === 0;
        size.y *= peel ? 0.95 + 0.55 * rng() : 0.22 + 0.6 * rng();
        size.x *= peel ? 1.18 + rng() * 0.82 : 0.56 + rng() * 0.64;
        size.z *= peel ? 0.81 : 0.57;
        if (fine) size.multiplyScalar(0.54);
      } else if (plaster) {
        const span =
          (fine ? 0.011 : j % 4 === 0 ? 0.081 : 0.049) *
          (0.61 + 0.65 * r) *
          Math.min(1, 0.49 + 0.19 * hit.stage);
        const thickness = clay ? 0.03 : hit.stage === 1 ? 0.006 : hit.stage === 2 ? 0.013 : 0.021;
        size.set(
          span,
          span * (0.52 + 0.54 * rng()),
          Math.min(0.55 * span, thickness * (0.74 + 0.46 * rng())),
        );
      } else if (kind !== 'paper' && kind !== 'fabric') {
        size.multiplyScalar(fine ? 0.48 : 1);
        size.x = Math.max(0.0014, size.x * (0.62 + 0.59 * r));
        size.z *= 1.17 - 0.5 * r;
      }
      if (hit.cut && !hit.broken) size.multiplyScalar(saw ? 0.32 : 0.19);
      else if (saw && kind === 'wood') size.multiplyScalar(0.62);
      const a = 2 * Math.PI * (j / n + rng() * 0.036);
      const t = keycap
        ? 1.26
        : keys
          ? 1.61
          : foam
            ? 2.12
            : kind === 'fabric' || kind === 'paper'
              ? 1.28
              : plaster
                ? (fine ? 1.1 : 0.36) + rng() * (fine ? 1.03 : 0.42)
                : fine
                  ? 2.39
                  : kind === 'glass'
                    ? 2.08
                    : 1.84;
      const dx = Math.cos(a),
        dy = Math.sin(a),
        dz = 0.12 + rng() * 0.84;
      // Start neighbouring proxies apart. The solver must not eject an overlapping stack at high speed.
      const row = Math.floor(j / cols);
      const ring = plaster ? plaster.radius * (clay ? 0.24 : 0.52 + 0.35 * rng()) : topChip ? 0.032 : 0;
      const across = plaster ? dx * ring : ((j % cols) - (cols - 1) / 2) * (keys ? 0.019 : dims[0] * 1.55);
      const front = keys
        ? 0.004 + row * 0.019
        : plaster
          ? 0.018 + size.z
          : 0.025 + (kind === 'fabric' ? 0 : row * Math.max(0.008, dims[2] * 1.55));
      const x = T.MathUtils.clamp(
        origin.x + (ny ? across : across * nz + front * nx),
        hit.role === 'window' ? edge + 0.01 : left + 0.045,
        right - 0.045,
      );
      const rise = topChip
        ? 0.008 + row * 0.003
        : plaster
          ? ny
            ? front * ny
            : ring * dy
          : kind === 'fabric'
            ? (row - (cols - 1) / 2) * dims[1] * 1.55
            : (keys ? 0.014 : 0) + 0.007 * dy;
      const y = T.MathUtils.clamp(origin.y + rise, 0.047, top - 0.045);
      const z = T.MathUtils.clamp(
        origin.z + (ny ? ring * dy : front * nz - across * nx),
        back + 0.035,
        near - 0.035,
      );
      const vx = dx * (0.23 + 0.72 * rng()),
        vy = (keycap ? 1.23 : plaster && !fine ? -0.28 : 0.55) + dy * rng();
      const spin = keycap ? 32 : fine ? 24 : 16;
      // Measured relative release windows, not frame-rate dependent timers.
      // Keep a short initial burst and let only fines follow the second peak.
      const phase = j / Math.max(1, n - 1),
        window = plaster ? 0.27 : kind === 'paper' ? 0.15 : keys ? 0.03 : 0.061;
      const echo = motion && phase > 0.79 && (brick || plaster || kind === 'glass') ? motion.echo : 0;
      const duration = motion ? window * motion.tail + 0.48 * Math.min(window, motion.peak) : 0;
      const stuffing =
        filling && motion
          ? down
            ? j < 5
              ? 0.19 + 0.004 * j
              : 0.24 + 0.24 * phase
            : 0.18 + 0.13 * phase
          : 0;
      const born = frame + Math.round(60 * Math.max(stuffing, phase * phase * duration, echo));
      const speed = t * (motion?.kick ?? 1) * (echo ? 0.62 : 1),
        side = vx * (motion?.spread ?? 1);
      const pull = saw && !plaster && !keys ? (fine ? 2.75 : 1.54) * (0.61 + 0.75 * r) : 0;
      const desc = R.RigidBodyDesc.dynamic()
        .setCcdEnabled(true)
        .setTranslation(x, y, z)
        .setLinvel(
          speed * (ny ? side : side * nz + dz * nx) + pull * (nx - 0.23 * nz),
          speed * (ny ? dz * ny : vy) * (motion?.lift ?? 1) + pull * 0.54,
          speed * (ny ? vy : dz * nz - side * nx) + pull * (nz + 0.23 * nx),
        )
        .setAngvel({ x: spin * (rng() - 0.5), y: spin * (rng() - 0.5), z: spin * (rng() - 0.5) })
        .setLinearDamping(down ? 3.7 : foam ? 1.44 : fine ? drag * 1.42 : drag)
        .setAngularDamping(kind === 'fabric' ? 3 : 0.58)
        .setGravityScale(kind === 'paper' ? 0.28 : foam ? 0.62 : kind === 'fabric' ? 0.43 : 1);
      if (keycap) desc.setRotation({ x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 });
      else if (grain) desc.setRotation(grain);
      else if (hit.plaster) desc.setRotation(chipRotation.setFromUnitVectors(zAxis, hit.plaster.normal));
      const b = world.createRigidBody(desc);
      // Deliberately simplified convex proxies. Tiny pieces never need triangle-mesh collisions.
      const shape =
        kind === 'fabric'
          ? R.ColliderDesc.ball(size.x * 0.49)
          : R.ColliderDesc.cuboid(size.x * 0.46, size.y * 0.46, Math.max(0.003, size.z * 0.5));
      // Chips are visual secondary bodies. They cannot launch furniture or each other out of a shelf.
      world.createCollider(
        shape
          .setCollisionGroups(0x00040001)
          .setFriction(0.73)
          .setRestitution(kind === 'glass' ? 0.39 : keycap ? 0.31 : kind === 'screen' ? 0.25 : 0.14),
        b,
      );
      const color = new T.Color(
        clay
          ? 0xbc5e39
          : keycap
            ? 0x32343a
            : clear
              ? 0xdde6ec
              : down
                ? 0xf4f0e6
                : foam && j % 3
                  ? 0xf2ca82
                  : kind === 'wood' && j % 4 === 0
                    ? 0x8b502a
                    : kind === 'plastic' && fine
                      ? 0x706d69
                      : tint,
      ).multiplyScalar(0.65 + 0.57 * rng());
      if (born > frame) b.setEnabled(false);
      add({ handle: b.handle, kind, keycap, clear, size, color, born });
    }
    fx.puff(
      origin,
      now,
      kind,
      !keys && hit.electric,
      rng,
      nx,
      nz,
      (!keys && filling) || cloth,
      n,
      keys,
      cloth,
      plaster,
      hit.faultScale ?? 1,
      saw,
    );
  }
  const dummy = new T.Object3D(),
    chipRotation = new T.Quaternion();
  const zAxis = new T.Vector3(0, 0, 1),
    yAxis = new T.Vector3(0, 1, 0),
    grainAxis = new T.Vector3();
  function draw(now, shadows) {
    for (const k in groups) groups[k].count = 0;
    for (const o of bodies) {
      if (o.born > frame) continue;
      const mesh = groups[o.key ?? (o.keycap ? 'keycap' : o.clear ? 'glass' : o.kind)],
        b = world.getRigidBody(o.handle);
      b.translation(dummy.position);
      b.rotation(chipRotation);
      dummy.quaternion.copy(chipRotation);
      if (o.key) dummy.scale.setScalar(o.scale);
      else dummy.scale.copy(o.size);
      dummy.updateMatrix();
      if (o.local) dummy.matrix.multiply(o.local);
      if (colorsChanged) mesh.setColorAt(mesh.count, o.color);
      mesh.setMatrixAt(mesh.count++, dummy.matrix);
      if (dummy.position.y < 0.34) shadows.add(dummy.position, dummy.quaternion, o.size, o.kind === 'glass');
    }
    groups.keycap.visible = groups.keycap.count > 0;
    for (const k in groups) {
      const mesh = groups[k];
      if (!mesh.count) continue;
      // Slots stay in birth-list order until a spawn, eviction or undo.
      upload(mesh.instanceMatrix, mesh.count);
      if (colorsChanged) upload(mesh.instanceColor, mesh.count);
    }
    colorsChanged = false;
    fx.update(now);
  }
  function upload(attribute, count) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * attribute.itemSize);
    attribute.needsUpdate = true;
  }
  function snapshot() {
    return { physics: world.takeSnapshot(), bodies: bodies.slice(), frame, nextBirth };
  }
  // Count only live chips. A room full of sleeping splinters should get
  // the same collision budget as a fresh room on its next strike.
  function awake(limit = Infinity) {
    let n = 0;
    for (const o of bodies) {
      if (o.born > frame || world.getRigidBody(o.handle).isSleeping()) continue;
      if (++n >= limit) break;
    }
    return n;
  }
  function restore(saved) {
    contacts.clear();
    world.free();
    world = R.World.restoreSnapshot(saved.physics);
    bodies = saved.bodies.slice();
    colorsChanged = true;
    frame = saved.frame;
    nextBirth = saved.nextBirth;
    fx.clear();
  }
  return {
    emit,
    maxBodies,
    sweep,
    coveredBySlab: bounds => slabs.some(slab => slab.containsBox(bounds)),
    kindOf: (handle) => bodies.find((o) => o.handle === handle)?.kind,
    get world() {
      return world;
    },
    step(contacts) {
      // Keep delayed portions in the same immutable snapshot list. Only the
      // Rapier enabled bit and the fixed-step clock change as a stream unfolds.
      if (++frame === nextBirth) {
        colorsChanged = true;
        nextBirth = Infinity;
        for (const o of bodies) {
          if (o.born === frame) world.getRigidBody(o.handle).setEnabled(true);
          else if (o.born > frame) nextBirth = Math.min(nextBirth, o.born);
        }
      }
      // Keep both 120 Hz steps and continuous collision detection. In a
      // dense burst, clamp fast bodies at first impact and let the next
      // step continue their bounce instead of re-solving the whole island.
      world.maxCcdSubsteps = bodies.length >= denseBurst && awake(denseBurst) === denseBurst ? 1 : 3;
      // A rebound can already be clear of the surface in the second half of the frame.
      for (let i = 0; i < 2; i++) {
        // World.step in Rapier 0.21 also enumerates every body and collider
        // to reconcile topology generated by soft bodies. Our cloth runs
        // separately; all rigid additions/removals use the JS world API.
        if (world.softBodies.len()) world.step();
        else
          world.physicsPipeline.step(
            world.gravity,
            world.integrationParameters,
            world.islands,
            world.broadPhase,
            world.narrowPhase,
            world.bodies,
            world.colliders,
            world.softBodies,
            world.impulseJoints,
            world.multibodyJoints,
            world.ccdSolver,
          );
        contacts?.(world);
      }
    },
    draw,
    snapshot,
    restore,
    get size() {
      return bodies.length;
    },
    active: fx.count,
    get fluttering() {
      // Paper's vertex shader keeps folding even when its body is asleep.
      return groups.paper.count > 0;
    },
    get awake() {
      return awake();
    },
    get lowest() {
      let m = Infinity;
      for (const o of bodies) m = Math.min(m, world.getRigidBody(o.handle).translation().y);
      return m;
    },
  };
}
