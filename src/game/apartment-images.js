import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, RGFormat, ShaderChunk, Texture } from 'three';
import { idleTimer, loadingStep } from './apartment-load.js';

// Share one cursor rather than retaining one pending decoded image per surface.
async function visit(entries, limit, work) {
  const pending = entries.values();
  async function run() {
    const scratch = {};
    for (const entry of pending) await work(entry, scratch);
  }
  await Promise.all(Array.from({ length: Math.min(limit, entries.length) }, run));
}

// RGB8 is backed by four bytes on Metal. Store the exact three bytes in two
// native planes. In particular, Z is authored, not sqrt(1 - X² - Y²).
const normalChunk = ShaderChunk.normal_fragment_maps.replaceAll(
  'texture2D( normalMap, vNormalMapUv ).xyz',
  'vec3(texture2D(normalMap,vNormalMapUv).rg,texture2D(normalZ,vNormalMapUv).r)',
);
function plane(format) {
  const map = new DataTexture(null, 1, 1, format);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 4;
  map.generateMipmaps = true;
  map.minFilter = LinearMipmapLinearFilter;
  map.magFilter = LinearFilter;
  return map;
}

function put(renderer, map, image) {
  try {
    map.image = image;
    map.needsUpdate = true;
    renderer.initTexture(map);
  } finally {
    map.image = null;
  }
}

export function apartmentImages(textures, texturePack, normals = new Set()) {
  const entries = [], depth = new WeakMap();
  for (const [name, space] of textures) {
    // Without a native pixel-copy API, retain the original RGB upload.
    const split = normals.has(name) && typeof VideoFrame === 'function';
    const map = split ? plane(RGFormat) : new Texture();
    map.flipY = false;
    map.wrapS = map.wrapT = RepeatWrapping;
    map.colorSpace = space;
    map.anisotropy = 4;
    if (split) depth.set(map, plane(RedFormat));
    textures.set(name, map);
    entries.push({ map, name });
  }
  function bindNormal(material) {
    const z = depth.get(material.normalMap);
    if (!z) return;
    material.defines.SPLIT_NORMAL = 1;
    const shade = material.onBeforeCompile;
    material.onBeforeCompile = (shader) => {
      shade(shader);
      shader.uniforms.normalZ = { value: z };
      shader.fragmentShader = `uniform sampler2D normalZ;
        ${shader.fragmentShader.replace('#include <normal_fragment_maps>', normalChunk)}`;
    };
  }
  // Keep the original compressed bytes. Context recovery must also work offline,
  // after the browser has evicted the response or the site has been updated.
  function load(download) {
    const packs = new Map();
    for (const entry of entries) {
      const [file, start, end] = texturePack(entry.name);
      if (!packs.has(file)) packs.set(file, []);
      packs.get(file).push({ entry, start, end });
    }
    return visit([...packs], 4, async ([file, maps]) => {
      const blob = await download(file, (response) => response.blob());
      for (const { entry, start, end } of maps) entry.blob = blob.slice(start, end, 'image/webp');
    });
  }
  function upload(renderer, signal, progress) {
    // copyTo reuses one packed buffer per decoder instead of allocating an
    // ImageData and a canvas per image. Only the read can overlap; the two
    // GPU uploads below are synchronous and share their staging buffers.
    let count = 0, xy, z, useCanvas = false;
    async function pixels(bitmap, scratch) {
      const { width, height } = bitmap;
      if (!useCanvas) {
        const size = 4 * width * height;
        if (!scratch.bytes || scratch.bytes.length < size) scratch.bytes = new Uint8Array(size);
        let frame;
        try {
          frame = new VideoFrame(bitmap, { timestamp: 0 });
          const bgr = frame.format?.startsWith('BGR');
          const packed = bgr || frame.format?.startsWith('RGB');
          await frame.copyTo(scratch.bytes, packed ? {} : { format: 'RGBA' });
          return { bytes: scratch.bytes, bgr };
        } catch {
          // Some drivers expose VideoFrame but reject copies from ImageBitmap.
          // Keep the already compiled two-plane shaders and change only the read.
          useCanvas = true;
        } finally {
          frame?.close();
        }
      }
      signal.throwIfAborted();
      scratch.bytes = null;
      const canvas = scratch.canvas ??= document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      return { bytes: context.getImageData(0, 0, width, height).data, bgr: false };
    }
    async function split(bitmap, map, blue, scratch) {
      const { width, height } = bitmap, n = width * height;
      const { bytes, bgr } = await pixels(bitmap, scratch);
      signal.throwIfAborted();
      if (!z || z.length < n) {
        xy = new Uint8Array(2 * n);
        z = new Uint8Array(n);
      }
      const red = bgr ? 2 : 0, depth = 2 - red;
      for (let i = 0; i < n; i++) {
        xy[2 * i] = bytes[4 * i + red];
        xy[2 * i + 1] = bytes[4 * i + 1];
        z[i] = bytes[4 * i + depth];
      }
      put(renderer, map, { width, height, data: xy });
      put(renderer, blue, { width, height, data: z });
    }
    loadingStep('Applying textures', '0 / ' + entries.length, 0);
    return visit(entries, 3, async ({ map, blob }, scratch) => {
      signal.throwIfAborted();
      // Same unpack flags as the original WebGL upload, including the data
      // channels in the relief maps. ImageBitmap ignores WebGL's pixelStorei.
      const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      try {
        signal.throwIfAborted();
        const blue = depth.get(map);
        if (blue) await split(bitmap, map, blue, scratch);
        else put(renderer, map, bitmap);
        progress();
        if (++count % 4 === 0 || count === entries.length)
          loadingStep('Applying textures', count + ' / ' + entries.length, count / entries.length);
      } finally {
        bitmap.close();
      }
    });
  }
  function release() {
    for (const { map } of entries) {
      map.dispose();
      depth.get(map)?.dispose();
    }
  }
  return { fetch: load, upload, release, bindNormal };
}

// Don't synchronously query every uniform while the driver is still linking.
// Yield between batches even on drivers without parallel shader compilation.
export async function linkPrograms(renderer, signal, progress) {
  let start = performance.now(), linked = 0;
  const count = renderer.info.programs.length;
  for (const program of renderer.info.programs) {
    signal.throwIfAborted();
    while (!program.isReady() || performance.now() - start > 16) {
      await new Promise((resolve) => setTimeout(resolve, 8));
      signal.throwIfAborted();
      start = performance.now();
    }
    program.getUniforms();
    // Three r170 reflects uniforms even when the driver has rejected the
    // program. Never submit that program to the warm-up or the first frame.
    const diagnostics = program.diagnostics;
    // ANGLE can link first and defer compilation of another pixel format
    // until draw. A default-flags warning alone can recover on retry.
    if (diagnostics?.runnable === false ||
      diagnostics?.programLog?.includes('D3D shader compilation failed with skip optimization flags'))
      throw new Error('Graphics shader failed to compile');
    progress?.();
    if (progress && ++linked % 4 === 0) loadingStep('Preparing materials', linked + ' / ' + count + ' shaders', linked / count);
  }
}

// The warm-up pixel is never displayed. A fence is enough; no CPU readback
// or outstanding pixel buffer is needed across a context loss.
export async function finishDraw(renderer, signal) {
  const gl = renderer.getContext();
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw new Error('Could not sync graphics');
  try {
    gl.flush();
    for (;;) {
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status === gl.WAIT_FAILED) throw new Error('Graphics sync failed');
      if (status !== gl.TIMEOUT_EXPIRED) return;
      await new Promise((resolve) => setTimeout(resolve, 8));
      signal.throwIfAborted();
    }
  } finally {
    if (!signal.aborted && !gl.isContextLost()) gl.deleteSync(fence);
  }
}

// A second loss can interrupt the first recovery. Only the current context
// may publish a frame or unlock the pause menu. Exit remains available.
export function watchGraphics(renderer, pause, draw, release) {
  const canvas = renderer.domElement;
  let controller, deadline, ready = false;
  return new Promise((resolve, reject) => {
    function fail(error) {
      deadline?.stop();
      controller?.abort();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', rebuild);
      if (!ready) reject(error);
      else pause?.fail('Could not restore the graphics. Exit to reload the room.');
    }
    function lost(event) {
      event?.preventDefault();
      if (!ready) loadingStep('Waiting for graphics to recover…');
      deadline?.stop();
      controller?.abort();
      pause?.recover(true);
      // Three r170 replaces its caches on restore, but the old dispose
      // listeners stay on live objects. Detach buffers while GL is lost and
      // forget texture handles before a subsequent Undo can delete them.
      release();
      renderer.properties.dispose();
      // Browsers can decline to restore a lost context altogether.
      deadline = idleTimer(30_000, () => fail(new Error('Graphics did not recover')));
    }
    async function rebuild() {
      deadline?.stop();
      deadline = idleTimer(120_000, () => fail(new Error('Graphics setup timed out')));
      controller = new AbortController();
      const { signal } = controller;
      try {
        // Only completed work counts. Polling a stuck shader or fence must
        // still time out. Each draw keeps its own context's timer.
        await draw(signal, ready, deadline.touch);
        if (signal.aborted || renderer.getContext().isContextLost()) return;
        deadline.stop();
        ready = true;
        pause?.recover(false);
        resolve();
      } catch (error) {
        if (!signal.aborted && !renderer.getContext().isContextLost()) fail(error);
      }
    }
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', rebuild);
    // WebGL was created before the asynchronous physics initialisation.
    if (renderer.getContext().isContextLost()) lost();
    else rebuild();
  });
}
