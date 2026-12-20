import * as T from 'three';
import { unzlibSync } from 'three/addons/libs/fflate.module.js';

// Detach both streams from the pack. A single surviving vertex view would
// otherwise retain the old 32-bit indices and every other mesh in the file.
function geometry(data, offset, vertices, indices, unlit = false) {
  const g = new T.BufferGeometry();
  const input = new Float32Array(data, offset, vertices * 8);
  const stream = new T.InterleavedBuffer(unlit ? new Float32Array(vertices * 5) : input.slice(), unlit ? 5 : 8);
  // The distant street and sky use unlit materials, never picking or shadows.
  // Keep the exact positions, UVs, triangle order and page boundaries.
  if (unlit) {
    const out = stream.array;
    for (let i = 0, j = 0; i < input.length; i += 8, j += 5) {
      out[j] = input[i];
      out[j + 1] = input[i + 1];
      out[j + 2] = input[i + 2];
      out[j + 3] = input[i + 6];
      out[j + 4] = input[i + 7];
    }
  } else g.setAttribute('normal', new T.InterleavedBufferAttribute(stream, 3, 3));
  g.setAttribute('position', new T.InterleavedBufferAttribute(stream, 3, 0));
  g.setAttribute('uv', new T.InterleavedBufferAttribute(stream, 2, unlit ? 3 : 6));
  const src = new Uint32Array(data, offset + vertices * 32, indices);
  // WebGL2 reserves 65535 for primitive restart, even for triangles.
  const narrow = vertices <= 65535 || !src.some((i) => i >= 65535);
  g.setIndex(new T.BufferAttribute(narrow ? new Uint16Array(src) : src.slice(), 1));
  return g;
}

async function compress(bytes) {
  const stream = new Response(bytes).body.pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Split the original gzip files into independently readable runs. A part can
// straddle two files, and the parent index addresses the *manifest*, not a run.
export function meshInventory(source) {
  const files = new Map(),
    groups = new Map();
  for (const [ordinal, p] of source.entries()) {
    if (!files.has(p.file)) files.set(p.file, []);
    const file = files.get(p.file);
    if (!p.shard) {
      file.push(p);
      continue;
    }
    let group = groups.get(p.part);
    if (!group) {
      group = { rows: [], count: 0, bytes: 0 };
      groups.set(p.part, group);
    }
    let run = file.at(-1);
    if (!run?.length || run.part !== p.part || run.offset + run.length !== p.offset) {
      run = { part: p.part, offset: p.offset, length: 0, first: ordinal, block: p.block };
      file.push(run);
    }
    const { vertices, indices } = p;
    let parent;
    if (p.parentShard != null) {
      const row = source[p.parentShard];
      if (row?.ordinal == null || row.part !== p.part) throw Error('Invalid fragment parent: ' + p.name);
      parent = row.ordinal;
    } else group.count++;
    p.ordinal = group.rows.length;
    group.rows.push({ run, offset: run.length, vertices, indices, parent });
    run.length += vertices * 32 + indices * 4;
    group.bytes += vertices * 35 + indices * 4;
  }
  return { files, groups };
}

// The first exact ray, shadow or draw restores normal writable attributes.
// Retain the same attributes, counts and bounds throughout the transition.
function sealedBrick({ vertices, indices, bounds }, compressed) {
  const g = new T.BufferGeometry();
  const stream = new T.InterleavedBuffer(undefined, 8);
  const index = new T.BufferAttribute(undefined, 1);
  stream.count = vertices;
  index.count = indices;
  function open() {
    const raw = new Uint8Array(32 * vertices + 4 * indices);
    unzlibSync(compressed, { out: raw });
    const faces = new Uint32Array(raw.buffer, 32 * vertices, indices);
    const narrow = vertices <= 65535 || !faces.some((i) => i >= 65535);
    Object.defineProperty(stream, 'array', { value: new Float32Array(raw.buffer, 0, 8 * vertices), writable: true });
    Object.defineProperty(index, 'array', { value: narrow ? new Uint16Array(faces) : faces, writable: true });
    return this.array;
  }
  for (const target of [stream, index]) Object.defineProperty(target, 'array', { configurable: true, get: open });
  g.setAttribute('position', new T.InterleavedBufferAttribute(stream, 3, 0));
  g.setAttribute('normal', new T.InterleavedBufferAttribute(stream, 3, 3));
  g.setAttribute('uv', new T.InterleavedBufferAttribute(stream, 2, 6));
  g.setIndex(index);
  g.boundingBox = new T.Box3().setFromArray(bounds);
  return g;
}

export async function readPackedGeometry(source, read, unlit) {
  const { files, groups } = meshInventory(source);
  // Overlap one other transfer with decompression. Only two unpacked
  // buffers can be in flight, and all parent ordinals are already fixed.
  const queue = files.entries();
  async function next() {
    for (const [name, entries] of queue) {
      const data = await read(name, !!entries[0].block);
      for (const entry of entries) {
        if (entry.block) {
          const block = new Uint8Array(data, ...entry.block);
          if (entry.length) entry.compressed = block;
          else entry.geometry = sealedBrick(entry, block);
        } else if (entry.length) {
          // Also accept original, unprepared apartment archives.
          entry.compressed = await compress(new Uint8Array(data, entry.offset, entry.length));
        } else {
          entry.geometry = geometry(data, entry.offset, entry.vertices, entry.indices, unlit?.(entry));
        }
      }
    }
  }
  await Promise.all([next(), next()]);
  return groups;
}

// Each small WebGL buffer can occupy a page on its own. Fold the two scalar
// channels into the existing vertex stream before its first upload. Only do
// this for drawn, rigid stock: merged finishes, resting cloth and cold masonry
// have different lifetimes. A later fracture still owns its individual skins.
export function packRigidSurfaces(parts) {
  for (const p of parts) {
    if (!p || p.weave || !p.mesh.visible) continue;
    const g = p.mesh.geometry;
    const { position, normal, uv, outside, partId } = g.attributes;
    const src = position.data;
    if (!src || src.stride !== 8 || normal?.data !== src || uv?.data !== src || !outside || !partId) continue;
    if (position.count > 2048) continue;
    const values = new Float32Array(10 * position.count);
    for (let i = 0, k = 0; i < position.count; i++, k += 10) {
      for (let j = 0; j < 8; j++) values[k + j] = src.array[8 * i + j];
      values[k + 8] = outside.getX(i);
      values[k + 9] = partId.getX(i);
    }
    const data = new T.InterleavedBuffer(values, 10);
    g.setAttribute('position', new T.InterleavedBufferAttribute(data, 3, 0));
    g.setAttribute('normal', new T.InterleavedBufferAttribute(data, 3, 3));
    g.setAttribute('uv', new T.InterleavedBufferAttribute(data, 2, 6));
    g.setAttribute('outside', new T.InterleavedBufferAttribute(data, 1, 8));
    g.setAttribute('partId', new T.InterleavedBufferAttribute(data, 1, 9));
  }
}

function expand(group, index) {
  const cuts = [],
    all = [];
  let current, data;
  for (const { run, offset, vertices, indices, parent } of group.rows) {
    if (run !== current) {
      data = unzlibSync(run.compressed, { out: new Uint8Array(run.length) }).buffer;
      current = run;
    }
    const g = geometry(data, offset, vertices, indices);
    g.setAttribute('partId', new T.BufferAttribute(new Uint16Array(vertices).fill(index), 1));
    g.setAttribute('outside', new T.BufferAttribute(new Uint8Array(vertices).fill(1), 1));
    all.push(g);
    // Secondary strips replace their parent on a later blow, never at first release.
    if (parent == null) cuts.push(g);
    else (all[parent].userData.children ??= []).push(g);
  }
  group.finish?.(cuts);
  return cuts;
}

// Reticle warming and uncommitted contacts share a small LRU. Once a part
// breaks the scene owns its leaves; only a pane still needs the original array
// identity for propagation through its surviving web. Retire GPU buffers in
// structure, never on cache eviction (a leaf may still be on screen).
export function cutCache() {
  const packed = new Map(),
    generated = new Map(),
    recent = new Map();
  let bytes = 0;
  function drop(index) {
    if (recent.delete(index)) bytes -= packed.get(index).bytes;
  }
  function get(index) {
    const group = packed.get(index);
    if (!group) return generated.get(index);
    if (group.open) return group.open;
    let cuts = recent.get(index);
    if (cuts) drop(index);
    else cuts = expand(group, index);
    while (recent.size && (recent.size >= 8 || bytes + group.bytes > 3 * 1024 * 1024))
      drop(recent.keys().next().value);
    recent.set(index, cuts);
    bytes += group.bytes;
    return cuts;
  }
  return {
    get,
    set: (index, cuts) => generated.set(index, cuts),
    pack: (index, group) => packed.set(index, group),
    bind(part) {
      const { index } = part,
        group = packed.get(index);
      if (!group) {
        part.cuts = generated.get(index);
        return;
      }
      group.part = part;
      part.cutCount = group.count;
      Object.defineProperty(part, 'cuts', { get: () => get(index) });
    },
    warm(index) {
      const group = packed.get(index);
      if (!group || group.part.shards || recent.has(index)) return;
      const cuts = get(index);
      this.prepare?.(group.part, cuts);
    },
    split(index, pane) {
      if (pane && recent.get(index) === pane) packed.get(index).open = pane;
      drop(index);
    },
    release(index) {
      const group = packed.get(index);
      if (group) group.open = null;
    },
    clear() {
      recent.clear();
      bytes = 0;
    },
  };
}
