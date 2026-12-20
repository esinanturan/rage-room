import * as T from 'three';
import { studioMaterial } from '../render/studio.js';
import { apartmentLight, vanityMirror } from '../render/daylight.js';
import { weaveOf } from '../textiles/textiles.js';
import { addOvenLining } from '../physics/brittle.js';
import { dressBedside } from './bedside.js';
import { turnPorcelain, exposeCuts } from '../physics/porcelain.js';
import { apartmentImages } from './apartment-images.js';
import { buildStep, loadingStep, roomAsset, roomDownloads, yieldToBrowser } from './apartment-load.js';
import { warmApartment } from './shader-warmup.js';
import { preset, textureSize } from './quality.js';
import { readPackedGeometry, cutCache } from './packed-geometry.js';

// Load the mesh and texture URLs only after the player enters the apartment.
const urls = import.meta.glob('../../packed/{flat.json,*.bin}', {
  eager: true,
  query: '?url',
  import: 'default',
});
const url = (name) => urls['../../packed/' + name];
// Five curled sepals grow out of the same little socket as the stalk.
// Fold the skirt of a closed profile, leaving the two stem rings round.
function shapeCalyx(g, seed) {
  const centre = g.boundingBox.getCenter(new T.Vector3());
  const rings = [
    [0, -2.3],
    [2.6, -1.4],
    [6.8, -0.19],
    [5.4, 0.3],
    [2.9, 0.64],
    [1.44, 1.16],
    [1.18, 2.73],
    [0, 2.78],
  ];
  const segments = 45,
    cap = new T.LatheGeometry(
      rings.map(([x, y]) => new T.Vector2(x, y)),
      segments,
    );
  const pos = cap.attributes.position;
  for (let i = 0; i <= segments; i++) {
    const angle = ((i % segments) * Math.PI * 2) / segments,
      phase = angle + seed;
    const tip = (0.5 + 0.5 * Math.cos(phase * 5 + 0.36 * Math.sin(3 * phase))) ** 2;
    const reach = 0.57 + 0.54 * tip + 0.09 * Math.sin(2 * phase);
    for (let j = 0; j < rings.length; j++) {
      const skirt = j === 2 || j === 3,
        [radius, height] = rings[j];
      const r = radius * (skirt ? reach : 1),
        lift = skirt ? tip * (0.09 + 0.33 * Math.cos(phase)) : 0;
      const lean = Math.max(0, height - 0.81);
      pos.setXYZ(
        i * rings.length + j,
        centre.x + 0.001 * (Math.sin(angle) * r + 0.24 * lean),
        centre.y + 0.001 * (height + lift + (radius > 0 ? 0.11 * lean * Math.cos(angle) : 0)),
        centre.z + 0.001 * (Math.cos(angle) * r - 0.17 * lean),
      );
    }
  }
  g.setAttribute('position', pos);
  g.setAttribute('uv', cap.attributes.uv);
  g.setIndex(cap.index);
  g.deleteAttribute('normal');
  g.computeVertexNormals();
  g.computeBoundingBox();
}

// The original fruit has only six latitudes per hemisphere. Preserve the
// measured footprint, stem and cut height, but not the polygonal silhouette.
function shapeOrange(g, role, seed) {
  const centre = g.boundingBox.getCenter(new T.Vector3()),
    size = g.boundingBox.getSize(new T.Vector3());
  const half = role === 'orange',
    segments = 56;
  if (role === 'pulp') {
    // Keep the thin, separately paintable face flush with the closed half.
    const disc = new T.CylinderGeometry(0.496, 0.5, 1, segments);
    const height = 0.23 * size.y;
    disc.scale(size.x, height, size.z).translate(centre.x, g.boundingBox.min.y + 0.5 * height, centre.z);
    for (const name of ['position', 'normal', 'uv']) g.setAttribute(name, disc.attributes[name]);
    g.setIndex(disc.index);
    g.computeBoundingBox();
    return;
  }
  if (half) centre.y = g.boundingBox.max.y;
  const scale = new T.Vector4(2 / size.x, (half ? 1 : 2) / size.y, 2 / size.z, 0);
  const rows = half ? 13 : 26,
    stride = segments + 1,
    side = (rows + 1) * stride;
  const count = side + (half ? segments + 1 : 0);
  const position = new T.BufferAttribute(new Float32Array(3 * count), 3);
  const normal = new T.BufferAttribute(new Float32Array(3 * count), 3);
  const uv = new T.BufferAttribute(new Float32Array(2 * count), 2);
  const index = new Uint16Array((2 * rows - (half ? 0 : 2)) * segments * 3);
  let next = 0;
  for (let row = 0; row <= rows; row++) {
    const polar = ((row + (half ? 13 : 0)) * Math.PI) / 26;
    const pole = row === rows || (!half && !row),
      r = pole ? 0 : Math.sin(polar),
      h = Math.cos(polar);
    const dimple = half ? 0 : 0.025 * Math.exp(-74 * r * r) * Math.max(0, h);
    for (let col = 0; col <= segments; col++) {
      // Exact seam positions are important: both sides of a subsequent
      // fracture must meet even though the texture coordinates wrap.
      const i = row * stride + col,
        a = (2 * Math.PI * (col % segments)) / segments;
      const x = -Math.sin(a) * r,
        z = -Math.cos(a) * r;
      const swell = 1 + r * (0.005 * Math.sin(3 * a + seed) + 0.008 * Math.cos(2 * a + h * 2 + seed));
      position.setXYZ(
        i,
        centre.x + (x * swell) / scale.x,
        centre.y + (h - dimple) / scale.y,
        centre.z + (z * swell) / scale.z,
      );
      const slope = 1 - 148 * dimple * h;
      normal.setXYZ(i, x * scale.x * slope, h * scale.y, z * scale.z * slope);
      uv.setXY(i, col / segments, polar / Math.PI);
      if (col === segments || row === rows) continue;
      if (!pole) {
        index[next++] = i;
        index[next++] = i + stride;
        index[next++] = i + 1;
      }
      if (row < rows - 1) {
        index[next++] = i + 1;
        index[next++] = i + stride;
        index[next++] = i + stride + 1;
      }
    }
  }
  if (half) {
    // Separate top normals, identical perimeter. A cut creates two closed
    // volumes, not an empty shell when the painted disc is removed.
    const middle = side + segments;
    position.setXYZ(middle, centre.x, centre.y, centre.z);
    normal.setXYZ(middle, 0, 1, 0);
    uv.setXY(middle, 0.5, 0.5);
    for (let i = 0; i < segments; i++) {
      position.copyAt(side + i, position, i);
      normal.setXYZ(side + i, 0, 1, 0);
      uv.setXY(
        side + i,
        0.5 + 0.5 * (position.getX(i) - centre.x) * scale.x,
        0.5 + 0.5 * (position.getZ(i) - centre.z) * scale.z,
      );
      index[next++] = middle;
      index[next++] = side + i;
      index[next++] = side + ((i + 1) % segments);
    }
  }
  g.setAttribute('position', position);
  g.setAttribute('normal', normal);
  g.setAttribute('uv', uv);
  g.setIndex(new T.BufferAttribute(index, 1));
  g.normalizeNormals();
  g.computeBoundingBox();
  return { centre, scale };
}

// Native exterior surfaces are unlit. Roll off the sky and sun without
// flattening contrast in the rooflines or double-lighting the painted walls.
const radiance = { sun: 620, sky: 74, lit: 48, courtyard: 16, city: 9 };
function exterior(role, map, color) {
  const mat = new T.MeshBasicMaterial({
    map,
    color: color.multiplyScalar(radiance[role] / 15),
    side: T.DoubleSide,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 high=max(outgoingLight-.58,vec3(0.));
      outgoingLight=min(outgoingLight,vec3(.58))+.42*high/(.42+high);
      #include <opaque_fragment>`,
    );
  };
  return mat;
}
function profileOf(p) {
  if (p.profile === 'laptop') return 'monitor';
  if (p.profile === 'cloth' && p.role === 'cushion') return 'pillow';
  return p.profile;
}
function roleOf(p) {
  if (p.profile === 'table' && p.role === 'crown') return 'desk';
  if (p.profile === 'chair' && p.role === 'stool') return 'seat';
  if (p.profile === 'chair' && p.role === 'stile') return 'leg';
  if (p.role === 'screen' || (p.kind === 'screen' && p.profile === 'laptop')) return 'display';
  return p.role;
}
const labels = {
  desk: 'Tabletop',
  mug: 'Coffee mug',
  tile: 'Floor',
  roof: 'Ceiling',
  window: 'Window',
  wall: 'Plaster',
  fixture: 'Fitting',
  laptop: 'Laptop',
  tv: 'Television',
  shelf: 'Shelving',
  bed: 'Bed',
  sofa: 'Sofa',
  table: 'Table',
  pillow: 'Pillow',
  chair: 'Chair',
  lamp: 'Lamp',
  cabinet: 'Cabinet',
  cloth: 'Textile',
};
function title(p) {
  return (
    labels[p.role] ??
    labels[p.profile] ??
    p.role.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())
  );
}

// Fraction of the local hemisphere hidden by neighbouring folds. Measure
// signed edge slopes once on the unstrained garment. Only the inward slopes
// contribute, so a flat sheet or rounded piping doesn't acquire black seams.
function shadeFolds(g) {
  const { position, normal } = g.attributes,
    idx = g.index.array;
  const slope = new Float32Array(position.count),
    count = new Uint16Array(position.count);
  for (let i = 0; i < idx.length; i++) {
    const a = idx[i],
      b = idx[i % 3 === 2 ? i - 2 : i + 1];
    const x = position.getX(b) - position.getX(a),
      y = position.getY(b) - position.getY(a),
      z = position.getZ(b) - position.getZ(a);
    const rise = x * normal.getX(a) + y * normal.getY(a) + z * normal.getZ(a);
    if (rise > 0) slope[a] += rise / Math.sqrt(x * x + y * y + z * z);
    count[a]++;
  }
  const shade = new Uint8Array(position.count);
  for (let i = 0; i < shade.length; i++)
    shade[i] = Math.round(255 * Math.min(0.56, (2.9 * slope[i]) / Math.max(1, count[i])));
  g.setAttribute('foldShade', new T.BufferAttribute(shade, 1, true));
}

// Keep both skins of each blade together. Curl the margins and let older
// leaves droop; the petiole, the root used for picking and the UVs stay put.
function shapeBlade(g, part) {
  const { position, uv } = g.attributes;
  const phase = part * 2.39996;
  for (let i = 0; i < position.count; i++) {
    const u = uv.getX(i) * 2 - 1,
      v = uv.getY(i);
    const flare = Math.sin(Math.PI * v),
      wave = Math.sin(15 * v + phase + u);
    const cup = 0.011 * u * u + 0.0055 * u * wave + 0.004 * Math.exp(-35 * u * u);
    const fall = (0.019 + 0.026 * Math.sin(phase)) * v * v;
    position.setY(i, position.getY(i) + flare * cup - fall);
  }
  g.computeVertexNormals();
}

export async function loadApartment(colors, renderer, lifetime, cache, entered) {
  const compatible = new URLSearchParams(location.search).get('compat') === '1';
  const cold = !cache?.has(url('flat.json'));
  loadingStep('Downloading apartment layout…');
  const { pieces: source, lower, upper, eye, look, fov, studies, compression, assetBytes, texturePacks } = await roomAsset(
    url('flat.json'), async (response) => {
      const data = await response.json();
      if (!Array.isArray(data.pieces) || !data.assetBytes || !data.texturePacks) throw new TypeError('Invalid apartment layout');
      return data;
    }, lifetime, null, { cache, enter: entered },
  );
  const textures = new Map(),
    normals = new Set(),
    files = new Set(),
    scenery = [];
  const patina = 'patina.webp', relief = 'contact-relief.webp', grain = 'grain.webp';
  textures.set(grain, T.NoColorSpace);
  textures.set(patina, T.NoColorSpace);
  textures.set(relief, T.NoColorSpace);
  for (const p of source) {
    files.add(p.file);
    if (p.shard) continue;
    // Workwear stores packed material channels, not display colours.
    if (p.texture) textures.set(p.texture, p.texture === 'workwear.webp' ? T.NoColorSpace : T.SRGBColorSpace);
    if (typeof p.relief === 'string' && p.relief) {
      textures.set(p.relief, T.NoColorSpace);
      normals.add(p.relief);
    }
  }
  // The arm and tools use their own shader family, not the room's materials.
  for (const p of source) if (!p.shard && p.profile === 'instrument') normals.delete(p.relief);
  const layout = {
    box: [lower[1] / 100, upper[1] / 100, -upper[0] / 100, -lower[0] / 100, upper[2] / 100],
    camera: [eye[1] / 100, eye[2] / 100, -eye[0] / 100],
    focal: 800 / Math.tan(T.MathUtils.degToRad(fov * 0.5)),
    rotation: new T.Quaternion()
      .setFromEuler(new T.Euler(T.MathUtils.degToRad(look[0]), -T.MathUtils.degToRad(look[1]), 0, 'YXZ'))
      .toArray(),
    placed: {},
  };
  const rig = new T.Group();
  const light = apartmentLight(rig, layout.box);
  const batch = new AbortController();
  let limit, groups, mirror;
  function texturePack(name) {
    const variant = limit + '/' + name;
    return texturePacks[variant] ?? texturePacks[name];
  }
  const images = apartmentImages(textures, texturePack, normals);
  let warming, meter;
  function warm() {
    warming = warmApartment({
      renderer, lifetime, signal: batch.signal, source, colors, cold,
      samples: preset(document.querySelector('#quality').value).samples,
      material, rig, light, textures, normals,
    }).finally(() => {
      warming = null;
      meter?.preparingGraphics(false);
    });
  }
  // A saved layout describes all shader variants. Texture resolution is
  // independent and remains selectable right up to the actual Play click.
  const inLobby = !document.querySelector('#lobby').inert;
  if (inLobby) warm();
  if ((await entered).range) {
    batch.abort();
    await warming?.catch(() => {});
    return null;
  }
  limit = textureSize(document.querySelector('#quality').value, navigator.deviceMemory);
  cache?.prune(new Set(Object.values(urls)));
  for (const name of textures.keys()) files.add(texturePack(name)[0]);
  const keys = [...files];
  const sizes = new Map(keys.map((key) => [url(key), assetBytes[key]]));
  const total = keys.reduce((sum, key) => sum + assetBytes[key], 0);
  meter = roomDownloads(total, keys.length, batch.signal, cache, sizes);
  function readMesh(file, sealed, readSurfaces) {
    return meter.download(url(file), (response) => {
      if (sealed || !compression) return response.arrayBuffer();
      const body = response.body.pipeThrough(new DecompressionStream(compression));
      return readSurfaces ? readSurfaces(body) : new Response(body).arrayBuffer();
    });
  }
  try {
    const transfers = Promise.all([
      readPackedGeometry(source, readMesh, (p) => p.profile === 'exterior' && Object.hasOwn(radiance, p.role)),
      images.fetch((file, consume) => meter.download(url(file), consume)),
    ]);
    if (!inLobby) warm();
    meter.preparingGraphics(!!warming);
    [groups] = await transfers;
  } finally {
    meter.stop();
    batch.abort();
  }
  await buildStep('Setting up furniture…');
  const model = new T.Group(),
    pieces = new Map(),
    fragments = cutCache(),
    finishes = new Map();
  const objects = new Map(),
    regions = [],
    parts = [],
    view = [],
    fruit = new Map();
  for (const p of source)
    if (!p.shard && p.profile !== 'exterior' && p.profile !== 'instrument' && !objects.has(p.object))
      objects.set(p.object, objects.size + 1);
  const key = (id) => 'src-' + String(id).padStart(2, '0');
  let slice = performance.now(), assembled = 0;
  for (const p of source) {
    if (p.shard) continue;
    if (++assembled % 32 === 0 && performance.now() - slice >= 10) {
      await yieldToBrowser();
      slice = performance.now();
    }
    const g = p.geometry,
      map = textures.get(p.texture) ?? null,
      color = new T.Color(...p.color);
    const normalMap = textures.get(p.relief) ?? null;
    if (p.profile === 'exterior') {
      if (Object.hasOwn(radiance, p.role)) {
        const city = new T.Mesh(g, exterior(p.role, map, color));
        // Opaque interior finishes write depth first. Only shade the courtyard
        // through real openings; transparent panes still draw after both.
        city.renderOrder = 2;
        city.name = p.role;
        model.add(city);
        continue;
      }
      // Native "exterior" also contains the solid stair, door jamb and
      // concrete behind the brick. These are lit, occluding, static surfaces.
      const mat = new T.MeshStandardMaterial({
        color,
        map,
        normalMap,
        metalness: p.metallic,
        roughness: p.roughness,
      });
      mat.normalScale.set(0.8, -0.8);
      if (p.role === 'bulb') mat.emissive.setRGB(2, 1.35, 0.68);
      const mesh = new T.Mesh(g, mat);
      g.computeBoundingBox();
      mesh.name = p.name;
      mesh.userData.role = p.role;
      mesh.userData.bay = p.bay;
      // The concrete backing is normally hidden by plaster, brick or parquet.
      if (p.role === 'masonryCore' || p.role === 'slabCore') mesh.renderOrder = 1;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      scenery.push(mesh);
      model.add(mesh);
      continue;
    }
    if (p.profile === 'instrument') {
      view.push({ ...p, geometry: g, map, normalMap });
      continue;
    }
    const id = objects.get(p.object),
      profile = profileOf(p),
      role = roleOf(p);
    // The glass channels attach to masonry, not to the removable tray below.
    const wallMounted = role === 'showerScreen' || role === 'channel' || role === 'jamb';
    const parent = wallMounted ? undefined : objects.get(p.support);
    const kind = p.kind === 'stone' ? 'ceramic' : p.kind === 'bread' ? 'paper' : p.kind;
    if (!regions[id - 1]) {
      regions[id - 1] = { label: title(p), profile, rect: [0, 0, 1600, 1000] };
      layout.placed[key(id)] = {
        idx: id,
        parent: parent ? key(parent) : wallMounted || profile === 'architecture' ? 'wall' : 'floor',
      };
    }
    const pane = kind === 'glass' && role !== 'bulb' && role !== 'mirror';
    // Never share emissive materials between independently switched lamps.
    const luminous =
      profile === 'lamp' &&
      (role === 'bulb' || role === 'pendant' || (role === 'shade' && kind === 'fabric'));
    const weave = weaveOf({ profile, kind, role, study: p.study }),
      parquet = role === 'tile' && kind === 'wood';
    const plant = p.study === 'plant' ? p.kind : '';
    if (plant === 'fabric') shapeBlade(g, p.part);
    if (!g.boundingBox) g.computeBoundingBox();
    if (plant === 'wood' && g.boundingBox.max.y - g.boundingBox.min.y < 0.1 && p.color[0] > p.color[1]) {
      // Closed, copper-red stipules protect the unfurling tips of a rubber plant.
      color.setHex(0x9e4629);
    }
    if (parquet) {
      // Each board has its own staggered ends. Bind the edge distance to
      // its geometry, not a world grid that slides underneath a raised board.
      const { min, max } = g.boundingBox,
        pos = g.attributes.position;
      const uv = new T.BufferAttribute(new Uint16Array(pos.count * 2), 2, true);
      for (let i = 0; i < pos.count; i++)
        uv.setXY(i, (pos.getX(i) - min.x) / (max.x - min.x), (pos.getZ(i) - min.z) / (max.z - min.z));
      g.setAttribute('boardUV', uv);
    }
    if (weave) {
      g.setAttribute('fibreRest', g.attributes.position);
      shadeFolds(g);
    }
    if (role === 'calyx') {
      shapeCalyx(g, p.part);
      color.setHex(0x786329);
    }
    const citrus = p.study === 'citrus' && role !== 'calyx';
    if (citrus) {
      const shape = shapeOrange(g, role, p.part);
      if (shape) fruit.set(id, shape);
    }
    const coat = !!p.study && role === 'wall';
    const porcelain = p.kind === 'ceramic' && profile === 'prop' && p.roughness < 0.4;
    const banded = role === 'vase' || role === 'mug' || role === 'mugHandle';
    const quilt = role === 'duvet' || role === 'bedding' || role === 'throw';
    if (kind === 'metal' && (role === 'pull' || role === 'pullSocket')) turnPorcelain(g, false);
    // The axis of a turned ring and the grip zone belong to the original
    // part. Share a program, but not its centre, between adjacent burners.
    const turnedMetal =
      role === 'hobRing' || role === 'hotplate' || (role === 'pull' && p.study === 'fridge');
    const wet = (p.study === 'sink' && role === 'basin') || (p.study === 'tap' && kind === 'metal');
    const detail =
      kind === 'screen'
        ? 'TOUCH_GLASS'
        : p.kind === 'bread'
          ? 'OPEN_CRUMB'
          : role === 'circuit' && map
            ? 'SOLDER_MASK'
            : role === 'cerealBox' || (role === 'cover' && p.study === 'magazine')
              ? 'OFFSET_INK'
              : role === 'bathTowel' || role === 'foldedTowel' || role === 'faceCloth' || role === 'bathMat'
                ? 'LOOP_PILE'
                : '';
    const ply =
      kind === 'wood' &&
      (role === 'board' || role === 'shelf') &&
      ['dresser', 'shoe-rack', 'cupboard'].includes(p.study);
    const finish = [
      ply,
      p.texture,
      p.relief,
      ...p.color,
      p.metallic,
      p.roughness,
      pane,
      role === 'window',
      luminous ? id : 0,
      role === 'mirror',
      weave,
      quilt,
      parquet,
      coat,
      porcelain,
      banded,
      plant,
      turnedMetal || citrus ? p.part : 0,
      wet,
      detail,
    ].join('/');
    if (!finishes.has(finish)) {
      const mat = new T.MeshStandardMaterial({
        color,
        map,
        normalMap,
        metalness: p.metallic,
        roughness: p.roughness,
      });
      mat.normalScale.set(0.8, -0.8);
      mat.defines.APARTMENT = 1;
      if (detail) mat.defines[detail] = 1;
      if (citrus) mat.defines.CITRUS = 1;
      if (plant === 'fabric') mat.defines.WAX_LEAF = 1;
      if (plant === 'wood') mat.defines.BARK = 1;
      if (plant === 'stone') mat.defines.POTTING_SOIL = 1;
      if (plant === 'ceramic') mat.defines.PLANTER = 1;
      if (porcelain) {
        mat.defines.FIRED_GLAZE = 1;
        mat.normalScale.set(0.28, -0.28);
        if (banded) mat.defines.PAINTED_BAND = 1;
      }
      if (coat) mat.defines.LIME_COAT = 1;
      if (p.texture === 'TGalleyCeladon.webp' || p.texture === 'TBathFaience.webp') mat.defines.CELADON = 1;
      if (p.texture === 'TBathTerrazzo.webp') mat.defines.TERRAZZO = 1;
      if (wet) mat.defines.WATER_SCALE = 1;
      if (turnedMetal) {
        mat.userData.centre = g.boundingBox.getCenter(new T.Vector3());
        mat.defines[role === 'pull' ? 'RUBBED_PULL' : role === 'hotplate' ? 'CAST_IRON' : 'TURNED_RING'] = 1;
      }
      if (role === 'mirror') mat.defines.WALL_MIRROR = 1;
      if (parquet) mat.defines.PARQUET = 1;
      if (ply) mat.defines.PLY_EDGE = 1;
      if (weave) mat.defines.SOFT_WEAVE = 1;
      if (quilt) mat.defines.QUILT_GRID = 1;
      if (weave === 'down') mat.defines.DOWN_FILL = 1;
      if (weave === 'sheet') mat.defines.THIN_WEAVE = 1;
      if (weave === 'pile') mat.defines.RUG_PILE = 1;
      if (p.relief === true) mat.defines.PACKED_HEIGHT = 1;
      if (pane) {
        mat.defines.CLEAR_GLASS = 1;
        // Both interfaces of the six-millimetre window contribute to opacity.
        Object.assign(mat, {
          transparent: true,
          opacity: role === 'window' ? 0.032 : 0.16,
          depthWrite: false,
          side: T.DoubleSide,
          forceSinglePass: true,
          roughness: role === 'window' ? p.roughness : 0.11,
        });
      }
      if (luminous) {
        mat.emissive.setRGB(1, 0.55, 0.19);
        if (role === 'shade') mat.emissive.multiplyScalar(0.78);
      }
      finishes.set(finish, mat);
    }
    const b = g.boundingBox;
    const partition =
      !p.study &&
      role === 'wall' &&
      b.min.z > layout.box[2] - 0.001 &&
      b.max.z < layout.box[3] + 0.001 &&
      b.min.x >= layout.box[0] - 0.001 &&
      b.max.x <= layout.box[1] + 0.001;
    const slot = parts.push({
      id,
      role,
      kind,
      stockKind: citrus ? 'citrus' : p.kind,
      profile,
      bay: p.bay,
      partition,
      apartment: true,
      weave,
      nativePart: p.part,
      nativeObject: p.object,
      study: p.study,
      motion: studies?.[p.study],
    });
    const group = groups.get(p.part);
    if (group) fragments.pack(slot, group);
    pieces.set(slot, { geometry: g, material: finishes.get(finish) });
    if (role === 'mirror') mirror = vanityMirror(slot, b);
  }
  // The scene and fracture groups now own their data. Long-lived material
  // callbacks share this scope with warm(), which captured the manifest.
  source.length = 0;
  const turned = new Set([
    'vase',
    'dish',
    'plate',
    'saucer',
    'basin',
    'toilet',
    'crock',
    'tumbler',
    'fruitDish',
    'oatBowl',
  ]);
  for (const [index, { material, geometry }] of pieces) {
    if (index % 32 === 0 && performance.now() - slice >= 10) {
      await yieldToBrowser();
      slice = performance.now();
    }
    if (material.defines.CITRUS) {
      // A pre-cut half and its thin coloured face share one radial pattern.
      const { id, role } = parts[index - 1],
        { centre, scale } = fruit.get(id);
      if (role === 'pulp') scale.w = index;
      material.userData.centre = centre;
      material.userData.citrusShape = scale;
    }
    if (!material.defines.FIRED_GLAZE && !material.defines.PLANTER && !material.defines.OPEN_CRUMB) continue;
    const { role } = parts[index - 1],
      smooth = turned.has(role) || !!material.defines.PLANTER;
    if (smooth) turnPorcelain(geometry, role === 'vase');
    const group = groups.get(parts[index - 1].nativePart);
    if (group) group.finish = (cuts) => exposeCuts(geometry, cuts, smooth);
  }
  await yieldToBrowser();
  addOvenLining(parts, pieces, fragments);
  dressBedside(parts, pieces, fragments, regions, layout.placed, key);
  fragments.clear();
  model.add(...rig.children);
  for (const { material } of scenery) {
    material.onBeforeCompile = light.shade;
    images.bindNormal(material);
  }
  function material(source, shared, helpers, reflection = mirror) {
    const mat = studioMaterial(source, shared, helpers),
      base = mat.onBeforeCompile;
    if (compatible) mat.defines.SIMPLE_DAMAGE = 1;
    mat.onBeforeCompile = (shader) => {
      base(shader);
      light.shade(shader);
      shader.uniforms.finishGrain = { value: textures.get(grain) };
      if (source.userData.centre || mat.defines.SCULPTED_FINISH || mat.defines.METAL_DETAIL)
        shader.uniforms.finishCentre = { value: source.userData.centre ?? new T.Vector3() };
      if (source.userData.citrusShape) shader.uniforms.citrusShape = { value: source.userData.citrusShape };
      if (mat.defines.TILED_FINISH || mat.defines.METAL_DETAIL)
        shader.uniforms.patinaMap = { value: textures.get(patina) };
      if (mat.defines.SOFT_WEAVE || mat.defines.OPEN_CRUMB || mat.defines.TOUCH_GLASS)
        shader.uniforms.contactRelief = { value: textures.get(relief) };
      if (mat.defines.WALL_MIRROR) reflection.shade(shader);
    };
    images.bindNormal(mat);
    return mat;
  }
  const studio = {
    cold,
    model,
    pieces,
    fragments,
    images,
    warmCuts: (index) => fragments.warm(index),
    material,
    view,
    scenery,
    continuous: true,
    prepare: light.prepare,
    capture: light.capture,
    resizeSun: light.resizeSun,
    updateLight: light.update,
    reflect: light.reflect(mirror),
  };
  return {
    world: { title: 'Rage Room', layout, recipe: { colors, parts }, regions },
    media: { model, studio, empty: textures.get('TDuskVault.webp') },
  };
}
