import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import * as T from 'three';
import { masonryContact, masonryRelease } from '../src/physics/masonry.js';
import { collisionIndices, createPlaster } from '../src/physics/plaster.js';
import { createBeds, chipMortar, resetMortar } from '../src/physics/floor.js';

function part(index, role, geometry, study = role) {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox,
    mesh = new T.Mesh(geometry);
  return {
    index,
    id: index,
    role,
    study,
    kind: 'ceramic',
    apartment: true,
    mesh,
    box,
    size: box.getSize(new T.Vector3()),
    center: box.getCenter(new T.Vector3()),
  };
}
function aim(p, point, normal) {
  const ray = new T.Raycaster(point.clone().add(normal), normal.clone().negate());
  return ray.intersectObject(p.mesh)[0];
}
function game(parts) {
  const history = [],
    plaster = createPlaster(parts, { add() {} });
  function strike(p, point, normal, tool = 'mallet') {
    const contact = aim(p, point, normal);
    assert.ok(contact, `expected mounted ${p.role}`);
    const h = {
      piece: p.index,
      point: contact.point,
      localPoint: contact.point,
      localNormal: contact.face.normal,
      tool,
      wallFace: p.mesh.geometry.attributes.wallFace?.getX(contact.face.a),
    };
    if (tool === 'drill') h.cut = { radius: 0.019, angle: 0 };
    if (tool === 'saw') {
      h.cut = { radius: 0.147, angle: 0 };
      h.localKerf = up;
    }
    masonryContact(p, h, history);
    h.stage = 1 + history.filter((x) => x.masonry.index === h.masonry.index).length;
    const release = masonryRelease(p, h, parts);
    if (h.plaster) {
      plaster.mark(h);
      plaster.flush();
    }
    history.push(h);
    return { h, release };
  }
  function rewind(count) {
    history.length = count;
    plaster.clear();
    for (const h of history) if (h.plaster) plaster.mark(h);
    plaster.flush();
  }
  return { strike, rewind };
}

const front = new T.Vector3(0, 0, 1),
  up = new T.Vector3(0, 1, 0);

test('paint adds no load to plaster, even between blows at the same spot', () => {
  const p = part(1, 'wall', new T.BoxGeometry(0.7, 0.7, 0.024), 'wall');
  const { strike } = game([p]);
  const { h: first } = strike(p, p.center, front, 'axe');
  const at = { piece: p.index, localPoint: first.localPoint, localNormal: front };
  const paint = { ...at, tool: 'spray' };
  masonryContact(p, paint, [first]);
  assert.equal(paint.plaster, undefined);
  assert.equal(paint.masonry, undefined);
  assert.equal(masonryRelease(p, paint), undefined);
  const next = { ...at, tool: 'axe' };
  masonryContact(p, next, [first, paint]);
  assert.equal(next.masonry.load, first.masonry.load + next.masonry.power);
});

test('five tools open real holes in plaster, screed and grout; a kerf follows the chain and rewinds', () => {
  const tools = ['axe', 'mallet', 'pry', 'saw', 'drill'];
  for (const [role, study] of [
    ['wall', 'wall'],
    ['roof', 'ceiling'],
    ['screed', 'screed'],
    ['grout', 'wall-tile'],
  ]) {
    const p = part(1, role, new T.BoxGeometry(0.7, 0.7, 0.024), study);
    const { strike, rewind } = game([p]),
      center = p.center;
    for (const tool of tools) {
      for (let i = 0; i < 6 && aim(p, center, front); i++) strike(p, center, front, tool);
      assert.equal(aim(p, center, front), undefined, `${tool} on ${study}`);
      if (tool === 'saw') {
        assert.equal(aim(p, new T.Vector3(0, 0.084, 0), front), undefined);
        assert.ok(aim(p, new T.Vector3(0.045, 0, 0), front));
      }
      if (tool === 'drill') assert.ok(aim(p, new T.Vector3(0, 0.042, 0), front));
      rewind(0);
      assert.ok(aim(p, center, front));
    }
  }
});

test('collision strips preserve cut depths and holes in both skins across separated saw cuts', () => {
  const p = part(1, 'wall', new T.BoxGeometry(0.8, 0.8, 0.024));
  const { strike } = game([p]);
  for (const x of [-0.21, 0.17]) {
    const point = new T.Vector3(x, 0, 0);
    for (let i = 0; i < 6 && aim(p, point, front); i++) strike(p, point, front, 'saw');
    assert.equal(aim(p, point, front), undefined);
  }
  const g = p.mesh.geometry, original = g.index.array.slice();
  const indices = collisionIndices(g, 'z');
  assert.deepEqual(g.index.array, original);
  assert.ok(indices.length < original.length / 2, `${indices.length} of ${original.length} indices`);
  const reduced = new T.BufferGeometry();
  reduced.setAttribute('position', g.attributes.position);
  reduced.setIndex(new T.BufferAttribute(indices, 1));
  const proxy = { mesh: new T.Mesh(reduced) };
  for (const side of [front, front.clone().negate()]) {
    for (const x of [-0.28, -0.21, -0.197, -0.19, 0, 0.151, 0.17, 0.183, 0.23]) {
      const point = new T.Vector3(x, 0.011, 0);
      const surface = aim(p, point, side), contact = aim(proxy, point, side);
      if (surface) assert.ok(contact && contact.point.distanceTo(surface.point) < 1e-7);
      else assert.equal(contact, undefined);
    }
  }
});

test('axe, fork and hammer leave distinct relief on both sides of a room corner', () => {
  for (const side of [false, true]) {
    const panel = part(
      1,
      'wall',
      side ? new T.BoxGeometry(0.024, 0.6, 0.6) : new T.BoxGeometry(0.6, 0.6, 0.024),
    );
    const normal = side ? new T.Vector3(-1, 0, 0) : front;
    const { strike, rewind } = game([panel]);
    const depth = (x, y) => {
      const at = side ? new T.Vector3(0, y, x) : new T.Vector3(x, y, 0);
      return 0.012 - aim(panel, at, normal).point.dot(normal);
    };
    strike(panel, panel.center, normal, 'axe');
    assert.ok(depth(-0.009, 0.045) > 0.001 && depth(0.035, 0) < 0.0001, 'tall narrow bite');
    rewind(0);
    strike(panel, panel.center, normal, 'pry');
    assert.ok(depth(0.03, 0.035) > 0.001 && depth(0.03, -0.035) < 0.0001, 'flake widens above the fulcrum');
    assert.ok(
      depth(-0.01, -0.065) > 0.001 && depth(0.01, -0.065) > 0.001 && depth(0, -0.065) < 0.0001,
      'two tine grooves',
    );
    rewind(0);
    strike(panel, panel.center, normal, 'mallet');
    assert.ok(depth(-0.035, 0) > 0.001 && depth(0.035, 0) > 0.001, 'broad crushed shoulders');
    rewind(0);
    assert.ok(depth(0, 0) < 0.0001);
  }
});

test('lime peels across the join, opening both skins but neither a distant patch nor the parallel wall', () => {
  const panel = (i, x, z) => part(i, 'wall', new T.BoxGeometry(1, 1, 0.024).translate(x, 0, z));
  const a = panel(301, -0.5, 0),
    b = panel(302, 0.5, 0),
    far = panel(303, -0.5, -0.136);
  const original = a.mesh.geometry,
    parallel = far.mesh.geometry;
  const { strike, rewind } = game([a, b, far]),
    at = new T.Vector3(-0.008, 0, 0),
    other = new T.Vector3(0.008, 0, 0);
  const colliders = new Map();
  for (const p of [a, b]) p.onRemesh = (g) => colliders.set(p, g);
  strike(a, at, front);
  const first = aim(a, at, front).point.z;
  assert.ok(first < a.box.max.z && first > a.box.min.z);
  strike(b, other, front);
  const worn = aim(a, at, front).point.z;
  assert.ok(worn < first && worn > a.box.min.z);
  assert.equal(colliders.size, 0);
  const remote = new T.Vector3(-0.36, 0.14, 0);
  assert.equal(strike(a, remote, front).h.masonry.load, 4);
  const scratch = aim(a, remote, front).point.z;
  const { h, release } = strike(a, at, front, 'axe');
  assert.equal(h.masonry.load, 10);
  assert.equal(release.size, 0);
  assert.equal(h.plaster.brick, false);
  assert.equal(aim(a, at, front), undefined);
  assert.equal(aim(b, other, front), undefined);
  assert.equal(aim(a, at, front.clone().negate()), undefined);
  assert.equal(far.mesh.geometry, parallel);
  assert.equal(aim(a, remote, front).point.z, scratch);
  for (const p of [a, b]) {
    const g = colliders.get(p);
    assert.equal(g, p.mesh.geometry);
    assert.ok(g.index.array instanceof Uint32Array);
    assert.ok(g.attributes.uv.array.every(Number.isFinite));
    assert.equal(g.attributes.partId.getX(0), p.index);
    const face = new T.Triangle(),
      indices = g.index.array;
    for (let i = 0; i < indices.length; i += 3) {
      face.setFromAttributeAndIndices(g.attributes.position, indices[i], indices[i + 1], indices[i + 2]);
      assert.ok(face.getArea() > 0, 'no zero-area faces in the collision mesh');
    }
  }
  const lip = new T.Vector3(0.147, 0, 0),
    before = b.mesh.geometry;
  assert.ok(aim(b, lip, front));
  assert.equal(strike(b, lip, front).h.plaster.lip, true);
  assert.equal(aim(b, lip, front), undefined);
  rewind(4);
  assert.deepEqual(b.mesh.geometry.index.array, before.index.array);
  assert.deepEqual(b.mesh.geometry.attributes.position.array, before.attributes.position.array);
  rewind(3);
  assert.equal(aim(a, at, front).point.z, worn);
  rewind(0);
  assert.equal(a.mesh.geometry, original);
});

test('a course stores wear per physical stretcher, never per object or whole row', () => {
  const p = part(410, 'brick', new T.BoxGeometry(0.75, 0.074, 0.112));
  p.cuts = [-0.25, 0, 0.25].map((x) => new T.BoxGeometry(0.25, 0.074, 0.112).translate(x, 0, 0));
  const { strike, rewind } = game([p]),
    left = new T.Vector3(-0.15, 0, 0),
    right = new T.Vector3(0.19, 0.035, 0);
  assert.equal(strike(p, left, front).release.size, 0);
  const bed = strike(p, right, front);
  assert.equal(bed.release.size, 0);
  assert.equal(bed.h.masonry.bed, true);
  const { h, release } = strike(p, new T.Vector3(-0.35, 0, 0), front);
  assert.deepEqual([...release], [p]);
  assert.equal(h.masonryRadius, 0);
  assert.equal(h.masonry.bed, false);
  rewind(1);
  assert.equal(strike(p, right, front).release.size, 0);
  assert.equal(masonryRelease({ ...p, study: undefined }, { stage: 10 }, []), undefined);
});

test('oak exposes actual screed; only the impacted grit falls away and mortar chips through to the next layer', () => {
  const p = part(52, 'screed', new T.BoxGeometry(0.88, 0.065, 0.9).translate(0, -0.0545, 0));
  const { strike, rewind } = game([p]),
    at = new T.Vector3(),
    next = new T.Vector3(0.17, 0, 0);
  const scene = new T.Scene(),
    beds = createBeds(scene, [-2, 2, -5, 8]);
  beds.expose({ kind: 'wood', role: 'tile', study: 'floor', box: p.box }, {});
  assert.equal(scene.children.length, 0, 'no second room-wide plane above the real bed');
  strike(p, at, up);
  assert.ok(aim(p, at, up).point.y < -0.04);
  assert.equal(strike(p, at, up, 'axe').release.size, 0);
  assert.equal(aim(p, at, up), undefined);
  assert.equal(aim(p, next, up).point.y, p.box.max.y);
  rewind(1);
  assert.ok(aim(p, at, up));
  const tile = part(53, 'tile', new T.BoxGeometry(0.68, 0.014, 0.73).translate(0, 0.007, 0), 'wall-tile');
  beds.expose(tile, { point: new T.Vector3(0, 0.014, 0) });
  const bed = tile.backing;
  bed.updateMatrixWorld();
  const aimBed = (point) => aim({ mesh: bed }, point, up);
  const ridges = bed.geometry.attributes.position.array.slice();
  assert.ok(aimBed(at));
  assert.ok(ridges.some((v, i) => i % 3 === 2 && v > 0.0008));
  chipMortar(bed, at);
  assert.ok(aimBed(at));
  chipMortar(bed, at);
  assert.equal(aimBed(at), undefined);
  assert.ok(aimBed(next));
  resetMortar(bed);
  assert.ok(aimBed(at));
  assert.deepEqual(bed.geometry.attributes.position.array, ridges);
});

test('a drilled ceiling and the return along a window retain their own thin axis and original surround', () => {
  const roof = part(34, 'roof', new T.BoxGeometry(1, 0.024, 1).translate(0, 2.752, 0), 'ceiling');
  const jamb = part(35, 'wall', new T.BoxGeometry(0.02, 1.69, 0.112).translate(-2.2, 1, 0));
  const { strike, rewind } = game([roof, jamb]);
  for (const [p, n] of [
    [roof, up.clone().negate()],
    [jamb, new T.Vector3(-1, 0, 0)],
  ]) {
    const at = p.center,
      near = at.clone();
    near.z += 0.046;
    const { h } = strike(p, at, n, 'drill');
    assert.ok(h.plaster.normal.equals(n));
    assert.equal(aim(p, at, n), undefined);
    assert.ok(aim(p, near, n), 'hole stays within the return');
  }
  rewind(0);
  assert.ok(aim(roof, roof.center, up.clone().negate()));
});

const room = new URL('../content/apartment/flat.json', import.meta.url);
test('the packed 24 mm finish opens onto the fireclay course and rewinds', async () => {
  const { pieces } = JSON.parse(await readFile(room, 'utf8'));
  // The return facing the desk and the course immediately behind it.
  const finish = pieces.find((p) => !p.shard && p.part === 103);
  const row = pieces.find((p) => !p.shard && p.part === 26207);
  const buffers = new Map();
  async function geometry(p) {
    if (!buffers.has(p.file)) buffers.set(p.file, gunzipSync(await readFile(new URL(p.file, room))));
    const bytes = buffers.get(p.file),
      offset = bytes.byteOffset + p.offset;
    const g = new T.BufferGeometry();
    const stream = new T.InterleavedBuffer(new Float32Array(bytes.buffer, offset, p.vertices * 8), 8);
    for (const [key, size, start] of [
      ['position', 3, 0],
      ['normal', 3, 3],
      ['uv', 2, 6],
    ])
      g.setAttribute(key, new T.InterleavedBufferAttribute(stream, size, start));
    return g.setIndex(
      new T.BufferAttribute(new Uint32Array(bytes.buffer, offset + p.vertices * 32, p.indices), 1),
    );
  }
  const wall = part(1, 'wall', await geometry(finish)),
    course = part(2, 'brick', await geometry(row));
  course.cuts = await Promise.all(pieces.filter((p) => p.shard && p.part === row.part).map(geometry));
  assert.ok(Math.abs(wall.size.z - 0.024) < 1e-6);
  assert.ok(course.cuts.length > 1);
  const at = wall.center.clone(),
    { strike, rewind } = game([wall, course]);
  const original = aim(wall, at, front),
    behind = aim(course, at, front);
  assert.ok(behind.point.z <= wall.box.min.z + 1e-6 && behind.point.z > wall.box.min.z - 0.005);
  for (let i = 0; i < 3; i++) strike(wall, at, front);
  assert.equal(aim(wall, at, front), undefined);
  assert.equal(strike(course, at, front).release.size, 0);
  assert.equal(strike(course, at, front).h.masonryRadius, 0);
  rewind(0);
  assert.ok(aim(wall, at, front).point.equals(original.point));
});
