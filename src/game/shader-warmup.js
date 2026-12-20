import * as T from 'three';
import { apartmentShader } from './room.js';
import { finishDraw, linkPrograms } from './apartment-images.js';
import { yieldToBrowser } from './apartment-load.js';
import { lightSources } from '../physics/joints.js';
import { surfaceShader } from '../materials/surfaces.js';
import { shadeDisplay } from '../devices/display-film.js';
import { vanityMirror } from '../render/daylight.js';

// The same programs serve hundreds of surfaces. One triangle per layout is
// sufficient to exercise the driver without decoding a single room texture.
function samplesFor({ material, colors, textures, normals }) {
  const helpers = apartmentShader(surfaceShader(colors));
  // Every active sampler needs a unit, including the empty 2D, array and
  // volume maps. Leaving one at zero can alias a different sampler type.
  const shared = {
    activity: { value: null }, localHits: { value: null },
    sprayPaint: { value: null }, filmMask: { value: null },
  };
  const normal = textures.get(normals.values().next().value) ?? null;
  const color = new T.Texture();
  const mirror = vanityMirror(0, new T.Box3(new T.Vector3(), new T.Vector3(1, 1, 1)));
  const samples = [];
  function add(map, detail, laminate = false, tint = false) {
    const source = new T.MeshStandardMaterial({ map: map ? color : null, normalMap: map === 2 ? normal : null });
    source.defines.APARTMENT = 1;
    if (detail) source.defines[detail] = 1;
    if (detail === 'CLEAR_GLASS') {
      source.transparent = source.forceSinglePass = true;
      source.side = T.DoubleSide;
      source.depthWrite = false;
    }
    const mat = material(source, shared, helpers, mirror);
    mat.vertexColors = tint;
    if (laminate) {
      const key = mat.customProgramCacheKey(), base = mat.onBeforeCompile;
      mat.customProgramCacheKey = () => key + '-laminate';
      mat.onBeforeCompile = (s) => { base(s); shadeDisplay(s); };
    }
    samples.push(mat);
  }
  // 0: untextured, 1: colour only, 2: colour and split relief.
  for (const flag of [null, 'LIME_COAT', 'SOFT_WEAVE', 'PARQUET', 'CELADON', 'WAX_LEAF']) add(2, flag);
  for (const flag of [null, 'CITRUS', 'OPEN_CRUMB', 'CLEAR_GLASS']) add(1, flag);
  for (const flag of [null, 'SOFT_WEAVE', 'CAST_IRON', 'WATER_SCALE', 'WALL_MIRROR', 'CLEAR_GLASS']) add(0, flag);
  add(2, 'PARQUET', false, true);
  add(0, null, true);
  add(0, 'TOUCH_GLASS', true);
  add(1, 'TOUCH_GLASS', true);
  return samples;
}

function triangle() {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute([-1, -1, -2, 1, -1, -2, 0, 1, -2], 3));
  g.setAttribute('normal', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  g.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  g.setAttribute('outside', new T.Uint8BufferAttribute([1, 1, 1], 1));
  g.setAttribute('partId', new T.Uint16BufferAttribute([1, 1, 1], 1));
  g.setAttribute('fibreRest', g.attributes.position);
  g.setAttribute('foldShade', new T.Uint8BufferAttribute([0, 0, 0], 1, true));
  g.setAttribute('boardUV', new T.Uint16BufferAttribute(new Uint16Array(6), 2, true));
  g.setAttribute('color', new T.Float32BufferAttribute(new Float32Array(9), 3));
  g.setIndex([0, 1, 2]);
  return g;
}

// The downloads own the time budget. The launch owns the materials until
// Three has acquired the programs for the real meshes on the same context.
export async function warmApartment(options) {
  const { renderer, rig, light, samples, source, lifetime } = options;
  const canvas = renderer.domElement;
  const loss = new AbortController();
  const signal = AbortSignal.any([options.signal, lifetime, loss.signal]);
  const scene = new T.Scene(), camera = new T.PerspectiveCamera();
  const geometry = triangle(), targets = [], materials = [];
  function release() {
    canvas.removeEventListener('webglcontextlost', release);
    lifetime.removeEventListener('abort', release);
    loss.abort();
    for (const mat of materials) mat.dispose();
  }
  canvas.addEventListener('webglcontextlost', release);
  lifetime.addEventListener('abort', release);
  try {
    if (renderer.getContext().isContextLost()) return;
    const lamps = new Map();
    for (const p of source) {
      if (p.shard || p.profile !== 'lamp') continue;
      if (!lamps.has(p.object)) lamps.set(p.object, []);
      lamps.get(p.object).push(p);
    }
    scene.add(rig);
    scene.add(new T.PointLight()); // impact flash
    for (const parts of lamps.values()) {
      const count = lightSources(parts).length;
      for (let i = 0; i < count; i++) scene.add(new T.PointLight());
    }
    light.prepare(renderer, scene);
    materials.push(...samplesFor(options));
    const meshes = materials.map((mat) => new T.Mesh(geometry, mat));
    const type = renderer.extensions.has('EXT_color_buffer_float') ? T.HalfFloatType : T.UnsignedByteType;
    targets.push(new T.WebGLCubeRenderTarget(1, { type }), new T.WebGLRenderTarget(1, 1, {
      samples: Math.min(samples, renderer.capabilities.maxSamples),
      colorSpace: T.SRGBColorSpace, depthTexture: new T.DepthTexture(1, 1),
    }));
    const previous = renderer.getRenderTarget();
    const parallel = renderer.extensions.has('KHR_parallel_shader_compile');
    // A fresh driver cache can start a compiler job for every material at
    // once. Leave CPU time for the network, mesh decoder and the host page.
    const batch = options.cold ? 4 : meshes.length;
    for (let i = 0; i < meshes.length; i += batch) {
      signal.throwIfAborted();
      const group = meshes.slice(i, i + batch);
      scene.add(...group);
      try {
        renderer.setRenderTarget(targets[1]);
        renderer.compile(scene, camera);
      } finally {
        renderer.setRenderTarget(previous);
        scene.remove(...group);
      }
      // Only wait for links if the driver has a non-blocking ready query.
      if (parallel) await linkPrograms(renderer, signal);
      if (i + batch < meshes.length) await yieldToBrowser();
    }
    if (!parallel) return;
    scene.add(...meshes);
    // The cube probe and the eye use different native pipeline formats.
    // Fence small batches so a fast download can interrupt either pass
    // without leaving several seconds of work queued ahead of the game.
    for (const target of targets) {
      for (let start = 0; start < meshes.length; start += 4) {
        signal.throwIfAborted();
        meshes.forEach((mesh, i) => { mesh.visible = i >= start && i < start + 4; });
        try {
          renderer.setRenderTarget(target);
          renderer.render(scene, camera);
        } finally {
          renderer.setRenderTarget(previous);
        }
        await finishDraw(renderer, signal);
      }
    }
  } catch (error) {
    if (!signal.aborted) console.warn('Early graphics preparation skipped', error);
  } finally {
    scene.remove(rig);
    geometry.dispose();
    for (const target of targets) target.dispose();
    scene.environment?.dispose();
  }
}
