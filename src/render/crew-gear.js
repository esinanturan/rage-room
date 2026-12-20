import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { handTools, indexToolPart } from './hand-tools.js';

// Reuse the apartment's resident maps. Each triangle selects a finish, so
// handles, blades, paint and visors can all use the same physical material.
function surface(stock, label) {
  const material = new T.MeshStandardMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      grainMap: { value: stock.get('Ash')?.map },
      oxideMap: { value: stock.get('Oxide')?.map },
      gripMap: { value: stock.get('Grip')?.map },
      alloyMap: { value: stock.get('Alloy')?.map },
      printMap: { value: label },
    });
    shader.vertexShader = `
      attribute vec3 finish;
      flat varying vec3 vFinish;
      varying vec2 vStockUv;
    ` + shader.vertexShader.replace('#include <color_vertex>', `
      #include <color_vertex>
      vStockUv = uv;
      vFinish = finish;
      // Only the printed barrel takes the player's paint colour.
      if (finish.z < 4.5) vColor = color;
    `);
    shader.fragmentShader = `
      flat varying vec3 vFinish;
      varying vec2 vStockUv;
      uniform sampler2D grainMap, oxideMap, gripMap, alloyMap, printMap;
    ` + shader.fragmentShader
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 dx = dFdx(vStockUv), dy = dFdy(vStockUv);
        float stock = vFinish.z;
        if (stock > 4.5) {
          vec3 ink = textureGrad(printMap, vStockUv, dx, dy).rgb;
          diffuseColor.rgb = ink.ggg + diffuseColor.rgb * max(0., ink.r - ink.g);
        } else if (stock > .5) {
          vec4 texel;
          if (stock < 1.5) texel = textureGrad(grainMap, vStockUv, dx, dy);
          else if (stock < 2.5) texel = textureGrad(oxideMap, vStockUv, dx, dy);
          else if (stock < 3.5) texel = textureGrad(gripMap, vStockUv, dx, dy);
          else texel = textureGrad(alloyMap, vStockUv, dx, dy);
          diffuseColor.rgb *= texel.rgb;
        }
      `)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFinish.y;');
  };
  return material;
}

const maps = { Ash: 1, Dark: 1, Oxide: 2, Grip: 3, Alloy: 4, Edge: 4, Dull: 4, Guide: 4, Lacquer: 5 };
const finishes = { Visor: [0.18, 0.55], Guide: [0.57, 0.56], Lacquer: [0.235, 0.16] };
const white = new T.Color();

// Flatten once at room load. Never clone a tool for another player or touch
// the first-person meshes, their moving parts or the local can's canvas.
export function crewGear(view, capsule) {
  const stock = new Map();
  for (const piece of view) {
    if (piece.role === 'gear') stock.set(piece.name.split('_').pop(), piece);
  }
  const geometries = [], models = new Map();
  function piece(source, kind, matrix, tint = white) {
    const g = indexToolPart(source.clone());
    if (matrix) g.applyMatrix4(matrix);
    const count = g.attributes.position.count;
    const rgb = g.attributes.color ?? new T.BufferAttribute(new Float32Array(count * 3).fill(1), 3);
    const finish = new T.BufferAttribute(new Float32Array(count * 3), 3);
    const native = stock.get(kind === 'Guide' ? 'Alloy' : kind);
    const [rough, metal] = finishes[kind] ?? [native?.roughness ?? 0.48, native?.metallic ?? 0.025];
    const map = native?.map || kind === 'Lacquer' ? maps[kind] ?? 0 : 0;
    for (let i = 0; i < count; i++) {
      rgb.setXYZ(i, rgb.getX(i) * tint.r, rgb.getY(i) * tint.g, rgb.getZ(i) * tint.b);
      finish.setXYZ(i, rough, metal, map);
    }
    g.setAttribute('color', rgb);
    g.setAttribute('finish', finish);
    return g;
  }
  function store(parts) {
    const g = parts.length === 1 ? parts[0] : mergeGeometries(parts);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return geometries.push(g) - 1;
  }
  const visor = store([piece(capsule, 'Visor', null, new T.Color(0x75cedb))]);
  const axe = [];
  // The imported axe is in wrist space, including the yaw of the glove.
  const palm = new T.Matrix4().makeScale(1.2, 1.2, 1.2)
    .multiply(new T.Matrix4().makeRotationZ(0.0624))
    .multiply(new T.Matrix4().makeTranslation(-0.0107, -0.032, 0.082))
    .multiply(new T.Matrix4().makeRotationY(-0.2166));
  for (const [kind, p] of stock) {
    const g = piece(p.geometry, kind, palm, new T.Color(...p.color));
    axe.push(g);
    // The overlay only models the bevel and badge facing the camera.
    // Reflect those inserts across the handle and reverse the winding.
    if (kind === 'Alloy' || kind === 'Edge' || kind === 'Enamel') {
      const reflected = g.clone().scale(-1, 1, 1);
      const faces = reflected.index.array;
      for (let i = 0; i < faces.length; i += 3) {
        const b = faces[i + 1];
        faces[i + 1] = faces[i + 2];
        faces[i + 2] = b;
      }
      axe.push(reflected);
    }
  }
  if (!axe.length) {
    // Legacy rooms without the apartment view pack.
    axe.push(piece(new T.CylinderGeometry(0.015, 0.018, 0.39).translate(0, 0.07, 0), 'Ash', null, new T.Color(0xbf8955)));
    axe.push(piece(new T.BoxGeometry(0.055, 0.094, 0.19).translate(0, 0.22, -0.06), 'Oxide', null, new T.Color(0xb63721)));
  }
  function model(name, body, tip, extra = {}) {
    const id = store(body);
    const box = geometries[id].boundingBox.clone();
    for (const index of extra.moving ?? []) box.union(geometries[index].boundingBox);
    const size = box.getSize(new T.Vector3()).addScalar(0.008);
    const bounds = new T.Matrix4().makeScale(size.x, size.y, size.z).setPosition(box.getCenter(new T.Vector3()));
    models.set(name, { id, bounds, tip, ...extra });
  }
  model('axe', axe, stock.size ? [0.243, 0.201] : [0.22, 0.155]);

  const build = handTools(new Map(), true);
  let label;
  for (const name of ['mallet', 'pry', 'drill', 'saw', 'spray']) {
    const { root, tip, drive, pitch } = build(name);
    const end = tip.clone().sub(root.position);
    // Fit the larger work gloves while keeping the working edge on -Z.
    const scale = name === 'spray' ? 1.4 : 1.2;
    root.position.set(0, name === 'spray' ? 0.061 : 0, 0);
    root.rotation.set(-(pitch ?? 0), Math.atan2(end.x, -end.z), 0, 'YXZ');
    root.scale.multiplyScalar(scale);
    root.updateMatrixWorld();
    end.multiplyScalar(scale).applyQuaternion(root.quaternion).add(root.position);
    const body = [], rotor = [], moving = [];
    let pivot;
    root.traverse((node) => {
      if (!node.isMesh) return;
      const kind = node.material.name;
      if (kind === 'Lacquer') label = node.material.map;
      if (node.isInstancedMesh) {
        // Four positions cover a pair of alternating chain links. At this
        // scale a bevel on every link costs more triangles than the saw.
        const link = new T.BoxGeometry(15, 10, 9);
        const matrix = new T.Matrix4(), tint = new T.Color();
        for (let frame = 0; frame < 4; frame++) {
          drive(frame / 76, 0);
          const links = [];
          for (let i = 0; i < node.count; i++) {
            node.getMatrixAt(i, matrix);
            node.getColorAt(i, tint);
            links.push(piece(link, kind, matrix.premultiply(node.matrixWorld), tint));
          }
          moving.push(store(links));
        }
      } else if (node.parent.name === 'drill-rotor') {
        pivot = node.parent.position.y * root.scale.y;
        rotor.push(piece(node.geometry, kind, node.matrixWorld));
      } else body.push(piece(node.geometry, kind, node.matrixWorld));
    });
    if (rotor.length) moving.push(store(rotor));
    const grip = name === 'saw' ? new T.Vector3(-78, 52, -112).applyMatrix4(root.matrixWorld)
      : name === 'drill' ? new T.Vector3(-18, 71, -48).applyMatrix4(root.matrixWorld) : null;
    model(name, body, [end.y, -end.z], { moving, pivot, grip });
  }

  const vertices = geometries.reduce((sum, g) => sum + g.attributes.position.count, 0);
  const indices = geometries.reduce((sum, g) => sum + g.index.count, 0);
  const mesh = new T.BatchedMesh(24, vertices, indices, surface(stock, label));
  mesh.name = 'Crew equipment';
  mesh.sortObjects = false;
  mesh.visible = false;
  mesh.boundingSphere = new T.Sphere();
  for (const g of geometries) mesh.addGeometry(g);
  geometries.length = 0;
  let count = 0, previous = 0;
  const matrix = new T.Matrix4(), tints = [];
  function put(id, world, color = white) {
    if (count === mesh.maxInstanceCount) mesh.setInstanceCount(count * 2);
    if (count === mesh.instanceCount) mesh.addInstance(id);
    else {
      mesh.setGeometryIdAt(count, id);
      mesh.setVisibleAt(count, true);
    }
    mesh.setMatrixAt(count, world);
    if (tints[count] !== color) {
      mesh.setColorAt(count, color);
      tints[count] = color;
    }
    count++;
  }
  function draw(player) {
    const { model, wrist, phaseTime, tint } = player;
    if (!model) return;
    const world = wrist.matrixWorld;
    put(model.id, world, tint);
    if (model.pivot) {
      const angle = -phaseTime * 36, y = model.pivot;
      matrix.makeRotationZ(angle).setPosition(y * Math.sin(angle), y * (1 - Math.cos(angle)), 0);
      put(model.moving[0], matrix.premultiply(world));
    } else if (model.moving?.length) {
      put(model.moving[Math.floor(phaseTime * 76) % model.moving.length], world);
    }
  }
  function finish(suits) {
    for (let i = count; i < previous; i++) mesh.setVisibleAt(i, false);
    mesh.visible = count > 0;
    mesh.boundingSphere.copy(suits);
    previous = count;
    count = 0;
  }
  return { mesh, models, draw, finish, visor(world) { put(visor, world); } };
}
