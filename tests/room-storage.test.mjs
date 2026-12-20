import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeSurface, encodeBlock } from '../scripts/mesh-codec.mjs';
import { decodeBlock } from '../src/game/mesh-codec.js';
import { prepareApartment } from '../scripts/prepare.mjs';
import { gunzipSync } from 'node:zlib';
import * as T from 'three';
import { openBlock, packRigidSurfaces, readPackedGeometry, resealBrick, surfaceChannel } from '../src/game/packed-geometry.js';
import { fracturePiece } from '../src/physics/breakup.js';

async function loadPair() {
  const box = new T.BoxGeometry(1.68, 0.039, 0.78, 3, 1, 2),
    { position, normal, uv } = box.attributes,
    vertices = position.count,
    indices = box.index.count;
  const buffer = new ArrayBuffer(vertices * 32 + indices * 4);
  const data = new Float32Array(buffer, 0, 8 * vertices);
  for (let i = 0; i < vertices; i++) {
    data.set([position.getX(i), position.getY(i), position.getZ(i), normal.getX(i), normal.getY(i),
      normal.getZ(i), uv.getX(i), uv.getY(i)], 8 * i);
  }
  new Uint32Array(buffer, vertices * 32).set(box.index.array);
  const part = { file: 'stock', offset: 0, vertices, indices },
    sky = { ...part };
  await readPackedGeometry([part, sky], () => buffer, (p) => p === sky);
  return [part.geometry, sky.geometry];
}

test('the unlit street retains full precision UVs, silhouette and triangle order', async () => {
  const [lit, street] = await loadPair();
  assert.deepEqual(street.index.array, lit.index.array);
  for (const name of ['position', 'uv']) {
    const a = lit.attributes[name], b = street.attributes[name];
    for (let i = 0; i < a.count; i++)
      for (let k = 0; k < a.itemSize; k++) assert.equal(b.getComponent(i, k), a.getComponent(i, k));
  }
});

test('byte planes retain large indices, signed zero and UV bits when skipping skyline normals', async () => {
  const entry = { vertices: 65537, indices: 3, offset: 0, file: 'sky', planes: true };
  const data = Buffer.alloc(32 * entry.vertices + 12);
  const words = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  words.set([0x80000000, 1, 0xc0000000, 9, 8, 7, 0x3fffffff, 0x40000000]);
  words.set([65536, 0, 65535], words.length - 3);
  const bytes = encodeSurface(data, entry);
  await readPackedGeometry([entry], () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), () => true);
  const { attributes, index } = entry.geometry;
  assert.equal(attributes.normal, undefined);
  assert.deepEqual([...new Uint32Array(attributes.position.array.buffer, 0, 5)], [0x80000000, 1, 0xc0000000, 0x3fffffff, 0x40000000]);
  assert.deepEqual([...index.array], [65536, 0, 65535]);
});

test('streamed meshes span chunks, reuse scratch space and reject truncated or oversized packs', async () => {
  const row = { file: 'flat', planes: true, vertices: 3, indices: 3 };
  const first = Buffer.alloc(108);
  first.writeFloatLE(2.5);
  first.writeUInt32LE(1, 100);
  first.writeUInt32LE(2, 104);
  const second = Buffer.from(first);
  second.writeFloatLE(-0.25);
  const bytes = Buffer.concat([encodeSurface(first, row), encodeSurface(second, row)]);
  async function load(input) {
    const entries = [{ ...row, offset: 0 }, { ...row, offset: 108 }];
    await readPackedGeometry(entries, (name, sealed, stream) => stream(new ReadableStream({
      start(controller) {
        controller.enqueue(input.subarray(0, 3));
        controller.enqueue(input.subarray(3, 137));
        controller.enqueue(input.subarray(137));
        controller.close();
      },
    })), p => p.offset > 0);
    return entries.map(p => p.geometry);
  }
  const [lit, unlit] = await load(bytes);
  assert.equal(lit.attributes.position.getX(0), 2.5);
  assert.equal(unlit.attributes.position.getX(0), -0.25);
  assert.equal(unlit.attributes.normal, undefined);
  assert.deepEqual([...lit.index.array], [0, 1, 2]);
  await assert.rejects(load(bytes.subarray(0, -1)), /Incomplete/);
  await assert.rejects(load(Buffer.concat([bytes, Buffer.alloc(1)])), /Oversized/);
});

test('sealed masonry defers surface storage while preserving writable part IDs', () => {
  const attr = surfaceChannel(Uint16Array, 4, 1025, true);
  assert.equal(attr.count, 4);
  assert.ok(Object.getOwnPropertyDescriptor(attr, 'array').get);
  attr.setX(1, 5);
  assert.deepEqual(attr.array, Uint16Array.of(1025, 5, 1025, 1025));
  assert.equal(attr.clone().getX(1), 5);
});

test('short references and full literals round-trip together across a multi-shard block', () => {
  const row = { vertices: 258, indices: 3 };
  const bytes = Buffer.alloc(2 * (row.vertices * 32 + 12));
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  words[0] = words[255 * 8] = 0x80000000;
  words[1] = words[256 * 8 + 1] = 0x12345678;
  words.set([257, 256, 0], 258 * 8);
  const rows = [null, row, row];
  const coded = encodeBlock(bytes, rows, 1);
  assert.deepEqual(Buffer.from(decodeBlock(coded, bytes.length, rows, 1)), bytes);
  coded[0] = 1;
  assert.throws(() => decodeBlock(coded, bytes.length, rows, 1), /Invalid vertex reference/);
});

const archive = new URL('../content/apartment/flat.json', import.meta.url);
const packed = { skip: !existsSync(archive) && 'apartment not installed' };
let dir, prepared;
test.before(() => {
  if (packed.skip) return;
  dir = mkdtempSync(join(tmpdir(), 'rage-room-'));
  prepareApartment(fileURLToPath(new URL('.', archive)), dir);
  prepared = pathToFileURL(join(dir, 'flat.json'));
});
test.after(() => {
  if (dir) rmSync(dir, { recursive: true });
});
function buffer(file, sealed) {
  const data = readFileSync(new URL(file, prepared));
  const bytes = sealed ? data : gunzipSync(data);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

test('the prepared texture packs preserve every original WebP and omit replaced arm maps', packed, () => {
  const { texturePacks, assetBytes } = JSON.parse(readFileSync(prepared));
  const files = new Map();
  for (const [key, [file, start, end]] of Object.entries(texturePacks)) {
    if (!files.has(file)) files.set(file, readFileSync(new URL(file, prepared)));
    const bytes = files.get(file);
    assert.equal(bytes.length, assetBytes[file]);
    assert.ok(bytes.subarray(start, end).equals(readFileSync(new URL(key, archive))), key);
  }
  assert.ok(texturePacks['workwear.webp']);
  assert.ok(!texturePacks['TGearLeather.webp']);
});

test('a first ray through plaster hits the original textured brick and the opened mesh is writable', packed, async () => {
  const { pieces } = JSON.parse(readFileSync(prepared));
  const raw = JSON.parse(readFileSync(archive)).pieces;
  const i = pieces.findIndex((p) => !p.shard && p.role === 'brick');
  const brick = pieces[i], original = raw[i];
  await readPackedGeometry([brick], buffer);
  await readPackedGeometry([original], (file) => gunzipSync(readFileSync(new URL(file, archive))).buffer);
  const g = brick.geometry, source = original.geometry;
  source.computeBoundingBox();
  assert.deepEqual(g.boundingBox, source.boundingBox);
  const centre = g.boundingBox.getCenter(new T.Vector3());
  const ray = new T.Raycaster(centre.clone().addScalar(1), new T.Vector3(-1, -1, -1).normalize());
  const expected = ray.intersectObject(new T.Mesh(source), false)[0];
  const hit = ray.intersectObject(new T.Mesh(g), false)[0];
  assert.deepEqual(hit.point, expected.point);
  assert.deepEqual(hit.normal, expected.normal);
  assert.deepEqual(hit.uv, expected.uv);
  assert.deepEqual(g.index.array, source.index.array);
  const { position } = g.attributes;
  assert.deepEqual(position.array, source.attributes.position.array);
  position.setZ(hit.face.a, 0.16);
  assert.equal(position.getZ(hit.face.a), Math.fround(0.16));

  g.setAttribute('outside', surfaceChannel(Uint8Array, position.count, 1, true));
  g.setAttribute('partId', surfaceChannel(Uint16Array, position.count, 1025, true));
  const { outside, partId } = g.attributes;
  outside.setX(0, 0);
  partId.setX(0, 3);
  let disposed = 0;
  g.addEventListener('dispose', () => { disposed++; });
  resealBrick(g);
  resealBrick(g);
  assert.equal(disposed, 1, 'untouched masonry needs no additional disposal');
  for (const attribute of [position.data, g.index, outside, partId])
    assert.ok(Object.getOwnPropertyDescriptor(attribute, 'array').get);
  assert.deepEqual(g.boundingBox, source.boundingBox);
  const reopened = ray.intersectObject(new T.Mesh(g), false)[0];
  assert.deepEqual(reopened.point, expected.point);
  assert.deepEqual(reopened.normal, expected.normal);
  assert.deepEqual(reopened.uv, expected.uv);
  assert.deepEqual(position.array, source.attributes.position.array);
  assert.deepEqual(g.index.array, source.index.array);
  assert.equal(outside.getX(0), 1);
  assert.equal(partId.getX(0), 1025);
  resealBrick(g);
  assert.equal(disposed, 2);
});

test('the prepared room keeps every triangle, shard parent and UV byte across archive boundaries', packed, async () => {
  const { pieces } = JSON.parse(readFileSync(prepared));
  const raw = JSON.parse(readFileSync(archive)).pieces;
  const groups = await readPackedGeometry(pieces, buffer);
  const next = new Map();
  for (const p of raw) {
    if (!p.shard) continue;
    p.ordinal = next.get(p.part) ?? 0;
    next.set(p.part, p.ordinal + 1);
  }
  for (const [file, entries] of Map.groupBy(raw.entries(), ([, p]) => p.file)) {
    const data = gunzipSync(readFileSync(new URL(file, archive)));
    let lastRun, cuts;
    for (const [i, p] of entries) {
      const end = p.offset + 32 * p.vertices + 4 * p.indices;
      if (p.shard) {
        const row = groups.get(p.part).rows[p.ordinal];
        assert.equal(row.parent, raw[p.parentShard]?.ordinal);
        if (lastRun !== row.run) {
          lastRun = row.run;
          cuts = Buffer.from(openBlock(lastRun, lastRun.compressed, groups.get(p.part).rows));
        }
        assert.ok(cuts.subarray(row.offset, row.offset + 32 * row.vertices + 4 * row.indices)
          .equals(data.subarray(p.offset, end)), p.name);
      } else {
        const g = pieces[i].geometry;
        const xyz = g.attributes.position.array;
        const faces = g.index.array;
        assert.ok(data.subarray(p.offset, p.offset + 32 * p.vertices)
          .equals(Buffer.from(xyz.buffer, xyz.byteOffset, xyz.byteLength)), p.name);
        assert.equal(faces.length, p.indices);
        for (let j = 0; j < p.indices; j++)
          if (faces[j] !== data.readUInt32LE(end - 4 * (p.indices - j))) assert.fail(`Mismatched index on ${p.name}`);
      }
    }
  }
});

test('subdividing compact stock preserves the high paint ID, UVs and bare cut faces', async () => {
  const [stock] = await loadPair();
  const n = stock.attributes.position.count;
  stock.setAttribute('outside', new T.BufferAttribute(new Uint8Array(n).fill(1), 1));
  stock.setAttribute('partId', new T.BufferAttribute(new Uint16Array(n).fill(771), 1));
  const part = { index: 771, kind: 'wood', role: 'desk', apartment: true, axis: 0,
    mesh: new T.Mesh(stock), size: new T.Vector3(1.68, 0.039, 0.78) };
  const cut = () => fracturePiece(part, { point: new T.Vector3(0.23, 0, 0), seed: 84, kind: 'wood' }, 3);
  const before = cut();
  packRigidSurfaces([null, part]);
  const after = cut();
  assert.equal(after.length, 3);
  for (const [i, g] of after.entries()) {
    assert.deepEqual(g.index.array, before[i].index.array);
    for (const name of ['position', 'uv', 'normal', 'partId', 'outside'])
      assert.deepEqual(g.attributes[name].array, before[i].attributes[name].array);
    assert.ok(g.attributes.outside.array.includes(0) && g.attributes.outside.array.includes(1));
    assert.ok(g.attributes.partId.array.every((id) => id === part.index));
  }
});
