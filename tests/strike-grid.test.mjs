import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGrid } from '../src/materials/strike-grid.js';

// Allocate records in reverse order: sorting by texture address would corrupt compositing.
function fixture(...parts) {
  const slots = parts.length + 2;
  const start = 4 * slots + 3 * parts.reduce((n, part) => n + part.length, 0);
  const field = new Float32Array(start * 4), boxes = new Map();
  let cursor = start;
  const lists = parts.map((part, i) => {
    const addresses = part.map(() => (cursor -= 3));
    field.set([addresses[0], addresses.at(-1), addresses.length, 123], (i + 1) * 4);
    part.forEach(([x, y, z, r, box], j) => {
      const record = addresses[j];
      field.set([x, y, z, r, 0, 0, 1, j, addresses[j + 1] ?? 0, 0, 1, box ? 7 : 3], 4 * record);
      if (box) boxes.set(record, box);
    });
    return addresses;
  });
  field.set([1, 2, 3, 4], 0);
  field[4 * (slots - 1) + 3] = 123;
  field.fill(17, 4 * slots, 16 * slots);
  return { slots, start, field, boxes, lists };
}

// Read the appended texture, not the builder's intermediate arrays. Unpack every directory
// entry, including empty cells and both lanes of a pair, checking all fetch addresses.
function decode({ field, start }, data, slot) {
  const base = field[4 * slot + 3];
  const texel = (address) => {
    const i = (address - start) * 4;
    assert.ok(Number.isInteger(address) && i >= 0 && i + 4 <= data.length);
    return data.subarray(i, i + 4);
  };
  const origin = texel(base), scale = texel(base + 1);
  const dims = [origin[3] & 31, origin[3] >> 5, scale[3]];
  const [nx, ny, nz] = dims;
  const cells = Array.from({ length: nx * ny * nz }, (_, i) => {
    const pair = texel(base + 2 + (i >> 1));
    const first = pair[(i & 1) * 2], count = pair[(i & 1) * 2 + 1];
    return Array.from({ length: count }, (_, j) => texel(first + (j >> 2))[j & 3]);
  });
  function at(point) {
    const cell = point.map((p, a) => Math.floor(Math.fround(Math.fround(Math.fround(p) - origin[a]) * scale[a])));
    if (cell.some((v, a) => v < 0 || v >= dims[a])) return [];
    return cells[cell[0] + nx * (cell[1] + ny * cell[2])];
  }
  return { at, cells, origin, scale, dims };
}

function checkCoverage(world, grid, slot) {
  const { lists, field, boxes } = world;
  const { cells, at, dims, origin, scale } = grid;
  const records = lists[slot - 1];
  const visible = records.filter((r) => boxes.get(r)?.length !== 0);
  for (const cell of cells) {
    // This also catches stray pointers into other parts, duplicates and reordered marks.
    assert.deepEqual(cell, visible.filter((r) => cell.includes(r)));
  }
  for (const record of visible) {
    const [x, y, z, r] = field.subarray(4 * record, 4 * record + 4);
    const b = boxes.get(record) ?? [x - r, y - r, z - r, x + r, y + r, z + r];
    for (let corner = 0; corner < 8; corner++) {
      const point = [0, 1, 2].map((a) => b[a + (corner & (1 << a) ? 3 : 0)]);
      assert.ok(at(point).includes(record), `missed ${record} at ${point}`);
    }
    // Independently intersect each decoded cell with the original unpadded box in metres.
    cells.forEach((cell, i) => {
      const indices = [i % dims[0], Math.floor(i / dims[0]) % dims[1], Math.floor(i / (dims[0] * dims[1]))];
      if (indices.every((v, a) => origin[a] + v / scale[a] <= b[a + 3] && origin[a] + (v + 1) / scale[a] >= b[a])) {
        assert.ok(cell.includes(record), `missed ${record} in cell ${i}`);
      }
    });
  }
}

test('mixed paint, invisible pages and damage retain strike order across splits and pointer quads', () => {
  const marks = Array.from({ length: 40 }, (_, i) => [i % 8 - 3.5, Math.floor(i / 8) - 2, -2, 0.1]);
  marks.splice(9, 0, [0, 0, -2, 0.5], [0, 0, -2, 4, []], [0, 0, -2, 2, [-0.1, -0.2, -2.01, 0, 0.2, -1.99]],
    [0, 0, -2, 0.4], [0, 0, -2, 0.3], [0, 0, -2, 0.25], [0, 0, -2, 0.2]);
  const world = fixture(marks, marks.map(([x]) => [x, -4, -3, 0.07]));
  const { field, slots, start, boxes, lists } = world;
  const before = field.slice();
  const { data, count } = buildGrid(field, slots, start, boxes);
  assert.equal(count, 2);
  assert.equal(data.length % 4, 0);
  for (let slot = 1; slot < slots; slot++) before[slot * 4 + 3] = slot <= 2 ? field[slot * 4 + 3] : 0;
  assert.deepEqual(field, before);
  const grid = decode(world, data, 1);
  checkCoverage(world, grid, 1);
  checkCoverage(world, decode(world, data, 2), 2);
  assert.deepEqual(grid.at([0, 0, -2]).filter((r) => lists[0].slice(9, 16).includes(r)),
    [9, 11, 12, 13, 14, 15].map((i) => lists[0][i]));
  assert.deepEqual(grid.at([4, -10, 1]), []);
  assert.deepEqual(buildGrid(field, slots, start, boxes).data, data);
});

test('spread-out 3D strikes visit less than a tenth of the part list without missing sphere edges', () => {
  const marks = Array.from({ length: 512 }, (_, i) => [i % 8 - 6, (i >> 3) % 8 - 5, (i >> 6) - 4, 0.11]);
  const world = fixture(marks);
  const { field, slots, start } = world;
  const grid = decode(world, buildGrid(field, slots, start).data, 1);
  checkCoverage(world, grid, 1);
  let visits = 0;
  for (const [x, y, z] of marks) visits += grid.at([x, y, z]).length;
  assert.ok(visits < marks.length ** 2 / 10);
});

test('tight paint bounds cull broad spheres, including completely empty parts', () => {
  const pages = Array.from({ length: 32 }, (_, i) => [0, 0, 0, 10, [i / 8, 0, 0, i / 8 + 0.05, 0, 0]]);
  const world = fixture(pages, pages.map(() => [0, 0, 0, 10, []]));
  const { field, slots, start, boxes } = world;
  const { data } = buildGrid(field, slots, start, boxes);
  const grid = decode(world, data, 1);
  checkCoverage(world, grid, 1);
  assert.ok(grid.at([0, 0, 0]).length < 8);
  assert.deepEqual(decode(world, data, 2).at([0, 0, 0]), []);
});

test('sparse, ineffective and address-limited lists fall back and clear previously live grids', () => {
  const line = Array.from({ length: 32 }, (_, i) => [-i, 2, 1, 0.2]);
  const { field, slots, start } = fixture(line, line.slice(0, 2), line.map(() => line[0]));
  const result = buildGrid(field, slots, start);
  assert.equal(result.count, 1);
  assert.equal(field[7], start);
  assert.equal(field[11], 0);
  assert.equal(field[15], 0);
  const limited = buildGrid(field, slots, 2 ** 24 - 4);
  assert.equal(limited.count, 0);
  assert.equal(limited.data.length, 0);
  assert.equal(field[7], 0);
});

test('apartment strike headers fit a 4096-wide GPU and still share one hit between part and object', async (t) => {
  const { createMarks } = await import('../src/materials/spuren.js');
  const { Vector3, BoxGeometry } = await import('three');
  globalThis.document = { createElement: () => ({ getContext: () => ({ clearRect() {} }) }) };
  t.after(() => { delete globalThis.document; });
  const marks = createMarks(1, 1, null, new Array(3231), { getContext: () => ({}) });
  assert.equal(marks.texture, null);
  const { data, width, height } = marks.localHits.value.image;
  assert.equal(width, 3232);
  assert.equal(height, 6);
  const geometry = new BoxGeometry(2, 4, 1);
  geometry.computeBoundingBox();
  marks.bindPart({ kind: 'plastic', index: 3231 }, geometry);
  const end = 4 * width;
  marks.add({ unmapped: true, piece: 3231, id: 99, localPoint: new Vector3(1, 2, 3),
    localNormal: new Vector3(0, 1, 0), index: 1, kind: 'wood' });
  assert.equal(data[3231 * 4], end);
  assert.equal(data[(width + 99) * 4], end);
  assert.deepEqual([...data.slice(end * 4, end * 4 + 3)], [1, 2, 3]);
  marks.clear();
  assert.equal(data[(width + 99) * 4], 0);
  assert.deepEqual([...data.slice(end * 4 - 2, end * 4)], [-2, 2]);
});
