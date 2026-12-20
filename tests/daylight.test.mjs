import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { apartmentLight, windowField } from '../src/render/daylight.js';
import { apartmentSight } from '../src/render/sight.js';
import { trianglePages } from '../src/render/triangle-pages.js';

const box = [-2.2, 2.2, -4.65, 8.85, 2.74];

test('a steady window view reuses the same sky triangles and restores the full city on camera motion', () => {
  const model = new T.Group();
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute([4, 1, 0, 4, 1.1, 0, 4, 1, 0.1, -4, 1, 0], 3));
  const indices = Uint16Array.from({ length: 32 * 768 }, (_, i) => Math.floor(i / 768) % 2 ? 3 : i % 3);
  g.setIndex(new T.BufferAttribute(indices, 1));
  const city = new T.Mesh(g, new T.MeshBasicMaterial());
  city.name = 'city';
  model.add(city);
  const mesh = panel(0.02, 1, 1, 1.8, 1, 0);
  const parts = [{ mesh, role: 'window', box: mesh.geometry.boundingBox, center: new T.Vector3(1.8, 1, 0) }];
  const sight = apartmentSight(parts, model, []);
  const camera = new T.PerspectiveCamera(70, 1, 0.01, 50);
  camera.position.set(0, 1, 0);
  camera.lookAt(1, 1, 0);
  camera.updateMatrixWorld();
  const frame = { width: 100, height: 100, scissor: new T.Vector4(25, 25, 50, 50) };
  const render = (crop) => {
    sight.prepare(camera, crop);
    sight.cull(false);
  };
  render();
  assert.equal(g.groups.length, 16);
  const original = g.groups.flatMap(({ start, count }) => [...indices.subarray(start, start + count)]);
  sight.restore();
  render(frame);
  const packed = city.geometry;
  assert.notEqual(packed, g);
  assert.deepEqual([...packed.index.array.subarray(0, packed.drawRange.count)], original);
  const version = packed.index.version;
  sight.restore();
  render(frame);
  assert.equal(city.geometry.index.version, version);
  sight.restore();
  assert.equal(city.geometry, g);
  assert.equal(g.groups.length, 0);
  camera.rotateY(Math.PI);
  camera.updateMatrixWorld();
  render();
  assert.equal(city.visible, false);
  sight.restore();
  assert.ok(city.visible);
});

function field() {
  const { uniform, update } = windowField(box),
    map = uniform.dayField.value;
  const { width, height, data } = map.image;
  function at(x, y, z) {
    const i =
      4 *
      ((Math.floor((x - box[0]) * 10) * height + Math.floor(y * 10)) * width + Math.floor((z - box[2]) * 10));
    return data.slice(i, i + 4);
  }
  return { at, update, map };
}
function panel(w, h, d, x, y, z) {
  const mesh = new T.Mesh(new T.BoxGeometry(w, h, d).translate(x, y, z));
  mesh.geometry.computeBoundingBox();
  mesh.castShadow = true;
  mesh.userData.part = {};
  return mesh;
}

test('a partition hides the mirror, never a doorway, a shadow caster or a view through a new hole', () => {
  const camera = new T.PerspectiveCamera(80, 1, 0.01, 20);
  camera.position.set(0, 1.35, 3);
  camera.updateMatrixWorld();
  const parts = [null];
  function panel(x, y, z, w, h, role = 'wall') {
    const g = new T.BoxGeometry(w, h, 0.024).translate(x, y, z);
    g.computeBoundingBox();
    const mesh = new T.Mesh(g),
      box = g.boundingBox;
    parts.push({
      role,
      box,
      mesh,
      size: box.getSize(new T.Vector3()),
      center: box.getCenter(new T.Vector3()),
    });
    return mesh;
  }
  const low = panel(-1, 0.675, 1, 1.5, 1.35);
  panel(-1, 2.025, 1, 1.5, 1.35);
  const mirror = panel(-1, 1.5, -1, 0.65, 0.5, 'mirror'),
    through = panel(-0.5, 1.5, -1, 0.45, 0.5, 'photo');
  const sight = apartmentSight(parts, new T.Group(), []);
  sight.prepare(camera);
  sight.cull(true);
  assert.ok(mirror.visible && through.visible);
  sight.restore();
  sight.cull(false);
  assert.ok(!mirror.visible && through.visible);
  sight.restore();
  assert.ok(mirror.visible);
  const stock = low.geometry;
  low.geometry = new T.BoxGeometry(0.1, 0.1, 0.1);
  sight.prepare(camera);
  sight.cull(false);
  assert.ok(mirror.visible);
  sight.restore();
  low.geometry = stock;
  sight.prepare(camera);
  sight.cull(false);
  assert.ok(!mirror.visible);
});
test('the side wall hides objects across its seam but not past the jamb or through a broken course', () => {
  const parts = [];
  for (const z of [-0.5, 0.5])
    for (const y of [0.675, 2.025]) {
      const mesh = panel(0.024, 1.35, 1, 1, y, z),
        box = mesh.geometry.boundingBox;
      parts.push({
        role: 'wall',
        mesh,
        box,
        size: box.getSize(new T.Vector3()),
        center: box.getCenter(new T.Vector3()),
      });
    }
  const sight = apartmentSight(parts, new T.Group(), []),
    camera = new T.PerspectiveCamera(85, 1, 0.01, 20);
  const behind = panel(0.1, 0.2, 0.4, 2, 1.4, 0).geometry.boundingBox;
  const jamb = panel(0.1, 0.2, 0.4, 2, 1.4, 1.96).geometry.boundingBox;
  camera.position.set(0, 1.4, 0);
  camera.lookAt(2, 1.4, 0);
  camera.updateMatrixWorld();
  sight.prepare(camera);
  assert.ok(sight.occluded(behind));
  assert.ok(!sight.occluded(jamb));
  const leaf = parts[1].mesh,
    original = leaf.geometry;
  leaf.geometry = new T.PlaneGeometry(0.25, 0.25);
  sight.prepare(camera);
  assert.ok(!sight.occluded(behind));
  leaf.geometry = original;
  camera.position.x = 3;
  camera.lookAt(0, 1.4, 0);
  camera.updateMatrixWorld();
  sight.prepare(camera);
  assert.ok(!sight.occluded(behind));
  assert.ok(sight.occluded(behind.clone().translate(new T.Vector3(-2, 0, 0))));
});

test('a cropped draw keeps boundary triangles, restores picking and follows moving cloth and cuts', () => {
  const g = new T.PlaneGeometry(2, 10, 64, 128),
    mesh = new T.Mesh(g);
  const pages = trianglePages(mesh),
    clip = new T.Matrix4(),
    full = g.index;
  function render() {
    pages.select(g, clip);
    const list = g.index.array.slice(g.drawRange.start, g.drawRange.start + g.drawRange.count);
    pages.restore();
    assert.equal(g.index, full);
    return list;
  }
  const visible = render();
  assert.ok(visible.length > 0 && visible.length < full.count);
  const vertices = new Set(visible);
  for (let i = 0; i < full.count; i += 3) {
    const face = full.array.subarray(i, i + 3);
    if (face.some((v) => Math.abs(g.attributes.position.getY(v)) <= 1))
      assert.ok(face.every((v) => vertices.has(v)));
  }
  assert.deepEqual(render(), visible);
  mesh.matrixWorld.makeTranslation(0, 9, 0);
  assert.equal(render().length, 0);
  mesh.matrixWorld.identity();
  g.translate(0, -4, 0);
  render();
  assert.notDeepEqual(render(), visible);
  g.setDrawRange(0, 128 * 3);
  render();
  assert.deepEqual(render(), full.array.slice(0, 128 * 3));
  assert.equal(g.drawRange.count, 128 * 3);
});

test('window light reaches the desk and sofa through the panes, not the centre mullions', () => {
  const model = new T.Group();
  apartmentLight(model, box);
  const sun = model.children.find((light) => light.isDirectionalLight);
  const ray = sun.position.clone().sub(sun.target.position);
  assert.ok(sun.color.r > sun.color.b);
  const windows = model.children.filter((light) => light.isRectAreaLight && light.position.x < box[0] + 0.2);
  const [bedroom, lounge, kitchen] = windows.sort((a, b) => a.position.z - b.position.z);
  assert.ok(bedroom.power > kitchen.power && kitchen.power > lounge.power);
  for (const [bay, x, y, z] of [
    [bedroom, 1.2, 0.755, -1.97],
    [lounge, 1.6, 0.78, 3.65],
  ]) {
    const pane = new T.Vector3(x, y, z).addScaledVector(ray, (-2.365 - x) / ray.x);
    const lateral = Math.abs(pane.z - bay.position.z);
    assert.ok(lateral > 0.07 && lateral < 0.89 && pane.y > 0.99 && pane.y < 2.385);
    const axis = new T.Vector3(0, 0, -1).applyQuaternion(bay.quaternion);
    assert.ok(axis.x > 0 && axis.y < 0 && bay.color.b > bay.color.r);
  }
});

test('a worktop shades the floor, moves with the split and restores its old shadow on rewind', () => {
  const { at, update, map } = field(),
    desk = panel(1.68, 0.04, 0.78, 1.22, 0.735, -2.19);
  update([desk]);
  const below = at(1.2, 0.1, -2.2),
    version = map.version;
  assert.ok(below[3] < 150 && at(1.2, 0.95, -2.2)[3] === 255);
  assert.ok(at(1.2, 0.1, -0.95)[3] > 250);
  assert.ok(at(1.2, 0.1, -1.81)[3] > below[3] && at(1.2, 0.1, -1.81)[3] < 250);
  desk.userData.part.loose = true;
  desk.matrix.makeTranslation(0, -0.55, 1.25);
  update([desk]);
  assert.ok(at(1.2, 0.1, -2.2)[3] > 250);
  assert.ok(at(1.2, 0.05, -0.95)[3] < 50);
  assert.ok(map.version > version);
  desk.matrix.identity();
  desk.userData.part.loose = false;
  update([desk]);
  assert.deepEqual(at(1.2, 0.1, -2.2), below);
  const restored = map.version;
  update([desk]);
  assert.equal(map.version, restored);
});

test('removing a blocker, folding in place and replacing fabric with wood update the same patch of floor', () => {
  const { at, update } = field(),
    cover = panel(1.5, 0.04, 1.1, 1.22, 0.735, -2.19);
  cover.userData.part = { kind: 'fabric' };
  const shade = () => at(1.2, 0.1, -2.2)[3];
  update([cover]);
  const cloth = shade();
  cover.userData.part.kind = 'wood';
  update([cover]);
  assert.ok(shade() < cloth);
  cover.geometry.boundingBox.translate(new T.Vector3(0, 0, 1.8));
  update([cover]);
  assert.ok(shade() > 250);
  cover.geometry.boundingBox.translate(new T.Vector3(0, 0, -1.8));
  update([cover]);
  assert.ok(shade() < cloth);
  update([]);
  assert.equal(shade(), 255);
});

test('a local shadow update matches a full solve at all three windows and under the furniture', () => {
  const live = field(),
    wall = panel(0.04, 1.35, 1.82, 0.25, 0.85, -2.7),
    plank = panel(0.45, 0.045, 0.28, 0, 0, 0);
  plank.userData.part = { loose: true, kind: 'fabric' };
  live.update([wall]);
  for (const [x, y, z] of [
    [-2.12, 1.25, -4.38],
    [0.41, 0.62, 5.54],
    [0.58, 0.7, 5.46],
    [2.12, 2.63, 8.66],
  ]) {
    plank.matrix.makeRotationZ(y).setPosition(x, y, z);
    const fresh = field();
    fresh.update([wall, plank]);
    live.update([wall, plank]);
    assert.ok(Buffer.compare(live.map.image.data, fresh.map.image.data) === 0);
  }
  const original = field();
  original.update([wall]);
  live.update([wall]);
  assert.ok(Buffer.compare(live.map.image.data, original.map.image.data) === 0);
});

test('window light removes a detached blocker from the fixed field and restores it on undo', () => {
  const live = field(),
    wall = panel(0.1, 1, 1, 0.5, 1, 1),
    board = panel(0.5, 0.5, 0.03, 0, 1, 1);
  const check = (parts) => {
    const fresh = field();
    fresh.update(parts);
    live.update(parts);
    assert.deepEqual(live.map.image.data, fresh.map.image.data);
  };
  check([wall, board]);
  board.userData.part.loose = true;
  board.matrix.makeTranslation(0.5, 0, 0);
  check([wall, board]);
  check([board]);
  board.userData.part.loose = false;
  board.matrix.identity();
  check([wall, board]);
  check([wall]);
});

test('a partition blocks the distant window, not the near one; glass transmits light', () => {
  const { at, update } = field(),
    wall = panel(4.4, 2.74, 0.16, 0, 1.37, 0.93);
  wall.userData.part = { profile: 'architecture', partition: true };
  update([wall]);
  const front = at(1, 1.2, -2.5),
    rear = at(1, 1.2, 3);
  assert.ok(front[0] > 240 && front[1] < 20 && rear[0] < 20 && rear[1] > 240);
  wall.castShadow = false;
  update([wall]);
  assert.deepEqual(at(1, 1.2, -2.5), new Uint8Array([255, 255, 255, 255]));
});
