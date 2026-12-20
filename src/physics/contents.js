import * as T from 'three';
import R from '@dimforge/rapier3d-compat';
import { createRng } from '../util/rng.js';

// Portion, release window (60 Hz steps), drag, rebound. One finite helping
// per package within the shared debris budget, not another physics world.
const portions = {
  crisp: [12, 4, 1.83, 0.21],
  playingCard: [9, 11, 1.13, 0.01],
  cereal: [44, 34, 0.91, 0.28],
  oat: [28, 18, 0.91, 0.16],
  swab: [16, 4, 1.47, 0.13],
  cell: [2, 0, 0.21, 0.37],
  soil: [61, 14, 0.87, 0.09],
  crumb: [31, 10, 1.65, 0.12],
  shaving: [8, 5, 1.33, 0.08],
  note: [5, 22, 1.43, 0.03],
  page: [9, 11, 1.37, 0.03],
  peel: [5, 4, 0.86, 0.09],
  pulp: [11, 6, 1.24, 0.03],
};

// Width, thickness and length of loose material in metres. Thin leaves
// keep their curl in flight, with an independent orientation per body.
const fillings = {
  note: [0.068, 0.0006, 0.071, 0xf3df75],
  page: [0.113, 0.0006, 0.15, 0xf6efd8],
  peel: [0.016, 0.0028, 0.033, 0xf98c0b],
  pulp: [0.006, 0.0045, 0.013, 0xffab20],
  shaving: [0.009, 0.001, 0.026, 0xf8e5c2],
  crumb: [0.008, 0.005, 0.007, 0xdba860],
  soil: [0.011, 0.009, 0.01, 0x523724],
};

function looseShape([w, h, d], kind) {
  if (kind === 'pulp') {
    // A wet clump tapers into the membrane at one end.
    const g = new T.IcosahedronGeometry(0.54, 1),
      p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i),
        taper = 0.89 + 0.47 * z;
      p.setXYZ(i, w * p.getX(i) * taper, h * (p.getY(i) * taper + 0.41 * z * z), d * z);
    }
    g.computeVertexNormals();
    return g;
  }
  if (h > 0.004) return new T.IcosahedronGeometry(0.55).scale(w, h, d);
  const g = new T.BoxGeometry(w, h, d, 3, 1, 7),
    pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) / w,
      z = pos.getZ(i) / d;
    pos.setY(i, pos.getY(i) + d * (0.51 * z * z + 0.16 * x * z - 0.058));
  }
  if (kind === 'peel') {
    const color = new T.Color(),
      tints = new T.BufferAttribute(new Float32Array(3 * pos.count), 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) / w,
        z = pos.getZ(i) / d;
      const inner = g.attributes.normal.getY(i) > 0.5;
      color.setHex(inner ? 0xffe2ab : 0xf88407);
      tints.setXYZ(i, color.r, color.g, color.b);
      pos.setXYZ(i, x * w * (0.86 + 0.22 * Math.sin(z * 22)), pos.getY(i) + d * 0.23 * x * x, d * z);
    }
    g.setAttribute('color', tints);
  }
  g.computeVertexNormals();
  return g;
}

// The swabs in the pot are a single welded bundle. A loose stem and its two
// cotton ends form one lathed mesh; the cells have a raised positive terminal.
function turned(cell) {
  const profile = cell
    ? [
        [0, -22],
        [5, -22],
        [5, -16],
        [5, 18],
        [5, 21],
        [2, 21],
        [2, 22],
        [0, 22],
      ]
    : [
        [0, -37],
        [2, -36],
        [2.6, -33],
        [2.2, -28],
        [1, -26],
        [1, 26],
        [2.2, 28],
        [2.6, 33],
        [2, 36],
        [0, 37],
      ];
  const g = new T.LatheGeometry(
    profile.map(([x, y]) => new T.Vector2(x * 0.001, y * 0.001)),
    cell ? 12 : 7,
  );
  const pos = g.attributes.position,
    c = new T.Color(),
    colors = new T.BufferAttribute(new Float32Array(pos.count * 3), 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    c.setHex(
      cell
        ? y > 0.019
          ? 0xe0e3d9
          : y > 0.014
            ? 0xd88737
            : 0x283345
        : Math.abs(y) > 0.026
          ? 0xfff4dc
          : 0x6cb2b0,
    );
    colors.setXYZ(i, c.r, c.g, c.b);
  }
  g.setAttribute('color', colors);
  return g;
}

function batch(kind, sample, limit) {
  // Reuse the authored card faces, bent crisps and toasted rings in bind
  // coordinates. The exemplar may already be elsewhere, loose or broken.
  const cell = kind === 'cell',
    src = sample?.mesh.material;
  const stock = fillings[kind];
  const geometry = sample ? sample.mesh.geometry : stock ? looseShape(stock, kind) : turned(cell);
  const mat = new T.MeshStandardMaterial(
    src
      ? { map: src.map, color: src.color, roughness: src.roughness }
      : stock
        ? {
            color: kind === 'peel' ? 0xffffff : stock[3],
            vertexColors: kind === 'peel',
            roughness: kind === 'pulp' ? 0.16 : kind === 'peel' ? 0.39 : 0.81,
          }
        : { vertexColors: true, roughness: cell ? 0.36 : 0.84, metalness: cell ? 0.47 : 0 },
  );
  const mesh = new T.InstancedMesh(geometry, mat, limit);
  mesh.name = kind;
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  return mesh;
}

export function createSpill(scene, groups, limit, add) {
  const euler = new T.Euler(),
    rotation = new T.Quaternion();
  // The book uses plain instanced stock, unlike the fluttering paper chips.
  // Include the colour stream in the apartment's one-pixel warm-up draw.
  const pages = (groups.page0 = batch('page', null, limit));
  pages.setColorAt(0, new T.Color());
  scene.add(pages);
  return function spill(world, hit, frame) {
    const { kind, origin, samples } = hit.spill,
      { nx, nz } = hit;
    const [count, window, drag, bounce] = portions[kind],
      rng = createRng(hit.seed + 109);
    const stock = fillings[kind],
      card = kind === 'playingCard' || kind === 'page' || kind === 'note',
      swab = kind === 'swab',
      cell = kind === 'cell';
    const motion = hit.motion,
      kick = motion?.kick ?? 1;
    const pour = kind === 'cereal',
      grain = pour || kind === 'oat';
    for (let j = 0; j < count; j++) {
      const variant = card && samples ? j % samples.length : 0,
        sample = samples?.[variant];
      const key = (grain ? 'toastedLoop' : kind) + variant;
      if (!groups[key]) {
        groups[key] = batch(kind, sample, limit);
        scene.add(groups[key]);
      }
      const phase = j / (count - 1),
        fan = 2 * phase - 1,
        angle = 2 * Math.PI * rng();
      const scale = card || cell || swab ? 1 : stock ? 0.44 + 0.89 * rng() : 0.81 + 0.35 * rng();
      const size = stock
        ? new T.Vector3(...stock).multiplyScalar(scale)
        : sample
          ? sample.size.clone().multiplyScalar(scale)
          : cell
            ? new T.Vector3(0.01, 0.044, 0.01)
            : new T.Vector3(0.0052, 0.074, 0.0052);
      // A deck fans out across the contact. The carton pours down in a
      // narrowing stream; a broken bowl throws the top layer up first.
      const drift = grain ? (1 - 0.74 * phase) * (0.63 + 0.55 * rng()) : 1;
      const spread = grain ? (pour ? 0.32 : 0.79) * drift : 0.48 + rng() * (swab ? 1.05 : 0.69);
      const side = (card ? fan * 1.82 : cell ? fan * 1.02 : Math.cos(angle) * spread) * (motion?.spread ?? 1);
      const forward = card
        ? 0.92 + Math.sin(angle) * 0.73
        : cell
          ? 0.28
          : (grain ? (pour ? 0.54 : 0.65) * drift : 0.35) + Math.sin(angle) * spread;
      const lift = grain
        ? (pour ? -0.28 : 1.57) * drift - 0.42 * phase
        : card
          ? 1.13 + rng() * 0.83
          : cell
            ? 0.87 + 0.23 * phase
            : (swab ? 0.75 : 0.34) + rng() * 1.15;
      const radius = card ? 0.043 : grain && !pour ? 0.051 : swab ? 0.018 : 0.012;
      const across = radius * (card || cell ? fan : Math.cos(angle)),
        out = radius * Math.sin(angle);
      const spin = card ? 12 : 35;
      rotation.setFromEuler(
        euler.set(
          swab ? 0.3 * rng() : cell ? 1.57 : card ? 0.2 * fan : rng() * 2,
          angle,
          card ? 0.25 * fan : 0,
        ),
      );
      const body = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setCcdEnabled(true)
          .setTranslation(
            origin.x + nx * out + nz * across,
            Math.max(0.04, origin.y + size.y * 0.5 + 0.005),
            origin.z + nz * out - nx * across,
          )
          .setRotation(rotation)
          .setLinvel(
            (nx * forward + nz * side) * kick,
            lift * kick * (motion?.lift ?? 1),
            (nz * forward - nx * side) * kick,
          )
          .setAngvel({ x: spin * (rng() - 0.5), y: spin * (rng() - 0.5), z: spin * (rng() - 0.5) })
          .setLinearDamping(drag)
          .setAngularDamping(card ? 0.86 : 1.33)
          .setGravityScale(card ? 0.44 : 1),
      );
      const shape =
        cell || swab
          ? R.ColliderDesc.cylinder(size.y * 0.5, size.x * 0.5)
          : R.ColliderDesc.cuboid(size.x * 0.44, Math.max(0.002, size.y * 0.47), size.z * 0.44);
      world.createCollider(
        shape.setCollisionGroups(0x00040003).setFriction(0.68).setRestitution(bounce),
        body,
      );
      const born = frame + Math.round(window * phase * (motion?.tail ?? 1));
      if (born > frame) body.setEnabled(false);
      add({
        handle: body.handle,
        kind: card ? 'paper' : cell ? 'metal' : swab ? 'fabric' : 'plastic',
        born,
        key,
        scale,
        local: sample?.local,
        size,
        color: new T.Color().multiplyScalar(card ? 1 : 0.78 + 0.38 * rng()),
      });
    }
  };
}
