// Compile the read-only apartment into independently decodable blocks. Keep
// the original manifest order: parentShard is an index, not a part number.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, gunzipSync, gzipSync } from 'node:zlib';
import { encodeBlock, encodeSurface } from './mesh-codec.mjs';
import { meshInventory } from '../src/game/packed-geometry.js';

function bounds(bytes, vertices) {
  const xyz = new Float32Array(bytes.buffer, bytes.byteOffset, vertices * 8);
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < xyz.length; i += 8) {
    for (let k = 0; k < 3; k++) {
      box[k] = Math.min(box[k], xyz[i + k]);
      box[k + 3] = Math.max(box[k + 3], xyz[i + k]);
    }
  }
  return box;
}

export function prepareApartment(source, dest) {
  mkdirSync(dest, { recursive: true });
  const flat = JSON.parse(readFileSync(join(source, 'flat.json'), 'utf8'));
  if (flat.compression !== 'gzip') throw Error('Expected the gzip apartment pack');
  const { pieces } = flat;
  const { files } = meshInventory(pieces);
  for (const [file, entries] of files) {
    const data = gunzipSync(readFileSync(join(source, file)));
    const warm = [], cold = [];
    let offset = 0, cursor = 0;
    for (const entry of entries) {
      const size = entry.length ?? entry.vertices * 32 + entry.indices * 4;
      const bytes = data.subarray(entry.offset, entry.offset + size);
      if (bytes.length !== size) throw Error(`Truncated geometry in ${file}`);
      if (entry.length || entry.role === 'brick') {
        // One block per shard run or intact brick. Ray tests and the solver
        // have exact brick bounds before a single brick needs vertex storage.
        const first = entry.length ? pieces[entry.first] : entry;
        if (!entry.length) first.bounds = bounds(bytes, entry.vertices);
        const encoded = encodeBlock(bytes, entry.length ? pieces : [entry], entry.first ?? 0);
        const block = deflateSync(encoded, { level: 9 });
        first.block = [cursor, block.length, encoded.length];
        cold.push(block);
        cursor += block.length;
      } else {
        entry.offset = offset;
        entry.planes = true;
        warm.push(encodeSurface(bytes, entry));
        offset += bytes.length;
      }
    }
    if (warm.length) writeFileSync(join(dest, file), gzipSync(Buffer.concat(warm, offset), { level: 9 }));
    if (cold.length) writeFileSync(join(dest, 'cold-' + file), Buffer.concat(cold, cursor));
  }
  flat.pieces = pieces.map((p) => {
    if (!p.shard) {
      if (p.block) p.file = 'cold-' + p.file;
      return p;
    }
    // Shards inherit the finish and game metadata of their intact carrier.
    const { file, part, offset, vertices, indices, parentShard, block } = p;
    return { file: 'cold-' + file, part, offset, vertices, indices, parentShard, block, shard: true };
  });
  // Fetch exposes the body after HTTP decoding. Content-Length can instead
  // describe an extra compressed layer, or be absent on a cached response.
  const sizes = {};
  flat.assetBytes = sizes;
  for (const file of new Set(flat.pieces.map((p) => p.file))) sizes[file] = statSync(join(dest, file)).size;
  flat.texturePacks = packTextures(flat.pieces, source, dest, sizes);
  writeFileSync(join(dest, 'flat.json'), JSON.stringify(flat));
}

// Group only maps used by the same set of tiers. When changing quality the
// browser can keep shared packs without downloading higher-resolution maps.
function packTextures(pieces, source, dest, sizes) {
  const names = new Set(['grain.webp', 'patina.webp', 'contact-relief.webp']);
  for (const p of pieces) {
    if (p.shard) continue;
    if (p.role === 'arm' && /_(Leather|Suede|Sweatshirt|Rib)$/.test(p.name)) {
      p.texture = 'workwear.webp';
      p.relief = null;
    }
    if (p.texture) names.add(p.texture);
    if (p.relief && typeof p.relief === 'string') names.add(p.relief);
  }
  const groups = new Map(), packs = {};
  function add(group, key, path) {
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push([key, path]);
  }
  for (const name of [...names].sort()) {
    if (!/^[\w-]+\.webp$/.test(name)) throw Error('Invalid texture name');
    const variants = [512, 768].filter((n) => existsSync(join(dest, String(n), name)));
    for (const n of variants) {
      const key = n + '/' + name;
      add(n, key, join(dest, key));
    }
    add('full' + variants.join('-'), name, join(source, name));
  }
  for (const [group, maps] of groups) {
    let chunks = [], offset = 0, index = 0;
    const filename = () => 'tex-' + group + '-' + index + '.bin';
    function flush() {
      writeFileSync(join(dest, filename()), Buffer.concat(chunks, offset));
      sizes[filename()] = offset;
      index++;
      chunks = [];
      offset = 0;
    }
    for (const [key, path] of maps) {
      const bytes = readFileSync(path);
      if (offset && offset + bytes.length > 2_000_000) flush();
      packs[key] = [filename(), offset, offset + bytes.length];
      chunks.push(bytes);
      offset += bytes.length;
    }
    if (offset) flush();
  }
  return packs;
}
