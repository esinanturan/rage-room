import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { createCrew } from '../src/game/crew.js';

function setup(view) {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(65, 1.6, 0.02, 100);
  camera.updateMatrixWorld();
  const crew = createCrew(scene, camera, view);
  crew.views();
  return { crew, scene, camera };
}
const pose = (x, z) => [x, 0, z, 0, 0, 0, 1];
const equipment = (scene) => scene.children.find((m) => m.isBatchedMesh);
function visibleGear(scene) {
  const mesh = equipment(scene);
  const result = [];
  for (let i = 0; i < mesh.instanceCount; i++) {
    if (!mesh.getVisibleAt(i)) continue;
    const id = mesh.getGeometryIdAt(i);
    const matrix = new T.Matrix4(), color = new T.Color();
    mesh.getMatrixAt(i, matrix);
    mesh.getColorAt(i, color);
    result.push({ id, matrix, color });
  }
  return result;
}

test('the redraw covers both silhouettes, ignores stationary suits and falls back for other views', () => {
  const { crew, camera } = setup();
  const frame = { width: 1600, height: 1000, scissor: new T.Vector4() };
  crew.pose('still', pose(2.5, -3));
  crew.pose('moving', pose(-1, -3));
  crew.step(1);
  crew.prepare();
  crew.pose('moving', pose(0.5, -3));
  crew.step(1);
  assert.ok(crew.prepare(frame));
  const { x, y, z: width, w: height } = frame.scissor;
  const screenX = (at) => (new T.Vector3(at, 0, -3).project(camera).x + 1) * 800;
  assert.ok(x < screenX(-1.25) && x + width > screenX(0.75));
  assert.ok(x + width < screenX(2.2) && y < 500 && y + height > 500);
  crew.views(camera.clone());
  crew.step(0.016);
  assert.equal(crew.prepare(frame), false);
  crew.views();
  camera.rotateY(0.2);
  camera.updateMatrixWorld();
  crew.step(0.016);
  assert.equal(crew.prepare(frame), false);
  crew.members([]);
  assert.equal(crew.prepare(frame), false);
});

test('unseen movement stays cheap, including transitions into and out of view', () => {
  const { crew, camera } = setup();
  crew.pose('one', pose(0, 3));
  assert.equal(crew.step(1), false);
  crew.pose('one', pose(1, 3));
  assert.equal(crew.step(1), false);
  const mirror = camera.clone();
  mirror.rotateY(Math.PI);
  mirror.updateMatrixWorld();
  crew.views(mirror);
  crew.pose('one', pose(0, 3));
  assert.equal(crew.step(1), true, 'movement in a visible mirror must redraw');
  crew.views();
  crew.pose('one', pose(0, -3));
  assert.equal(crew.step(1), true);
  crew.pose('one', pose(0, 3));
  assert.equal(crew.step(1), true, 'erase the old image');
  assert.equal(crew.step(1), false);
});

test('all six tools share suit draws, follow the wrist and clear old silhouettes on a swap', () => {
  const geometrySource = new T.CylinderGeometry(0.015, 0.018, 0.39, 24, 8);
  const original = geometrySource.attributes.position.array.slice();
  const { crew, scene } = setup([
    { role: 'gear', name: 'S_Gear2_Ash', geometry: geometrySource, color: [1, 1, 1] },
  ]);
  assert.deepEqual(geometrySource.attributes.position.array, original);
  const frame = { width: 1600, height: 1000, scissor: new T.Vector4() };
  const geometry = () => visibleGear(scene);
  let prior;
  for (const tool of ['axe', 'mallet', 'pry', 'saw', 'drill', 'spray']) {
    crew.pose('a', pose(0, -3), tool, false, 1);
    assert.ok(crew.step(0.016));
    assert.equal(crew.prepare(frame), false);
    const carry = geometry();
    assert.equal(scene.children.length, 4);
    assert.equal(carry.length, tool === 'drill' || tool === 'saw' ? 3 : 2);
    const range = equipment(scene).getGeometryRangeAt(carry[1].id);
    if (tool === 'axe') {
      assert.equal(range.count, geometrySource.index.count);
      assert.equal(range.vertexCount, geometrySource.attributes.position.count);
      const indices = equipment(scene).geometry.index.array.subarray(range.indexStart, range.indexStart + range.count);
      assert.deepEqual(Array.from(indices, i => i - range.vertexStart), [...geometrySource.index.array]);
    }
    assert.ok(range.count > 1000, 'the detailed model is present for ' + tool);
    assert.notDeepEqual(carry, prior);
    prior = carry;
    crew.pose('a', pose(0, -3), tool, true, 1);
    assert.ok(crew.step(0.12));
    assert.ok(crew.prepare(frame));
    assert.notDeepEqual(geometry(), carry);
    crew.pose('a', pose(0, -3), tool, false, 1);
    crew.step(1);
    crew.prepare();
    assert.deepEqual(geometry(), carry);
    assert.equal(crew.step(0.1), false);
  }
  const colors = () => visibleGear(scene).map((m) => m.color);
  const before = colors();
  crew.pose('a', pose(0, -3), 'spray', false, 4);
  crew.step(0.016);
  crew.prepare();
  assert.notDeepEqual(colors(), before);
  crew.pose('a', pose(0, -3), '__proto__', false);
  assert.equal(crew.step(0.016), false);
});

test('the reflected axe insert shares vertices and reverses the original triangle winding', () => {
  const geometry = new T.BoxGeometry();
  const { scene, crew } = setup([{ role: 'gear', name: 'S_Gear2_Edge', geometry, color: [1, 1, 1] }]);
  crew.pose('a', pose(0, -3), 'axe', false, 1);
  crew.step(0.016);
  crew.prepare();
  const mesh = equipment(scene);
  const range = mesh.getGeometryRangeAt(visibleGear(scene)[1].id);
  const n = geometry.attributes.position.count;
  assert.equal(range.vertexCount, 2 * n);
  const { position } = mesh.geometry.attributes;
  const faces = mesh.geometry.index.array;
  for (let i = 0; i < geometry.index.count; i++) {
    const src = range.vertexStart + geometry.index.getX(i);
    const dst = range.indexStart + geometry.index.count + i + [0, 1, -1][i % 3];
    assert.equal(faces[dst], src + n);
    assert.equal(position.getX(src + n), -position.getX(src));
  }
});

test('suit batches follow joins, motion, near-camera hiding and departures', () => {
  const { crew, scene } = setup();
  const batches = () => scene.children.filter((m) => m.visible && m.isInstancedMesh);
  const pieces = () => batches().reduce((n, mesh) => n + mesh.count, 0);
  crew.pose('a', pose(0, -3));
  assert.equal(crew.step(0.016), true, 'a stationary join must appear');
  crew.prepare();
  const perSuit = pieces();
  const jacket = (m) => m.geometry.type === 'LatheGeometry' && m.instanceColor;
  const roundedParts = batches().find(jacket).count;
  assert.equal(crew.step(0.016), false);
  for (const id of ['b', 'c', 'd', 'e']) crew.pose(id, pose(0.6, -3));
  crew.step(0.016);
  crew.prepare();
  assert.equal(pieces(), 5 * perSuit);
  assert.equal(scene.children.filter((m) => m.visible).length, 3, 'skip the fourth draw when nobody is aiming');
  assert.equal(visibleGear(scene).length, 5);
  const body = batches().find(jacket);
  const color = new T.Color();
  body.getColorAt(0, color);
  assert.ok(!color.equals(new T.Color().fromArray(body.instanceColor.array, roundedParts * 3)));
  assert.equal(body.instanceMatrix.array[14], -3);
  const version = body.instanceColor.version;
  crew.pose('a', pose(0, -2));
  crew.step(0.1);
  crew.prepare();
  assert.equal(body.instanceColor.version, version);
  assert.ok(body.instanceMatrix.array[14] > -3);
  crew.pose('a', pose(0, 0));
  crew.step(0.1);
  crew.prepare();
  assert.equal(pieces(), 4 * perSuit);
  assert.ok(body.instanceColor.version > version);
  assert.ok(!color.equals(new T.Color().fromArray(body.instanceColor.array)));
  crew.members(['b']);
  crew.prepare();
  assert.equal(pieces(), perSuit);
  crew.members([]);
  crew.prepare();
  assert.equal(pieces(), 0);
  assert.equal(visibleGear(scene).length, 0);
});

test('a confirmed hit stays fixed as the player turns, then gives way to their latest aim', () => {
  const { crew, scene } = setup();
  const first = [0.3, -0.72, -3.85], hit = [0.1, -0.55, -3.92], next = [0.8, -0.33, -3.65];
  const coords = pose(0, -3);
  crew.pose('a', coords, 'mallet', false, 0, first);
  crew.step(0.016);
  crew.prepare();
  const markers = scene.children.find((m) => m.material.isMeshBasicMaterial);
  const matrix = new T.Matrix4();
  function check(point, pulse) {
    markers.getMatrixAt(0, matrix);
    assert.equal(matrix.getMaxScaleOnAxis() > 0, !!point);
    if (point) assert.ok(new T.Vector3().setFromMatrixPosition(matrix).distanceTo(new T.Vector3(...point)) < 1e-5);
    markers.getMatrixAt(1, matrix);
    assert.equal(matrix.getMaxScaleOnAxis() > 0, pulse);
  }
  check(first, false);
  assert.equal(scene.children.filter((m) => m.visible).length, 4);
  assert.equal(crew.step(0.016), false);
  crew.hit('a', { pose: coords, point: hit, tool: 'mallet' });
  crew.pose('a', [0.5, 0, -3, 0, -0.6, 0, 0.8], 'mallet', false, 0, next);
  crew.step(0.05);
  crew.prepare();
  check(hit, true);
  crew.step(0.21);
  crew.prepare();
  check(next, false);
  crew.hit('a', { pose: coords, point: [0, 0, -6], tool: 'mallet' });
  crew.pose('a', coords, 'mallet', false, 0, [NaN, 1, 2]);
  crew.step(0.016);
  crew.prepare();
  check(null, false);
});

test('a mallet contact before the first pose places the hammer face on a reachable point', () => {
  const { crew, scene } = setup();
  const point = [0.05, -0.45, -3.9];
  crew.hit('a', { pose: pose(0, -3), point, tool: 'mallet' });
  crew.step(0.016);
  crew.prepare();
  const [, hammer] = visibleGear(scene);
  const mesh = equipment(scene);
  const { start, count } = mesh.getGeometryRangeAt(hammer.id);
  const positions = mesh.geometry.attributes.position;
  const face = new T.Box3();
  const z = mesh.getBoundingBoxAt(hammer.id, new T.Box3()).min.z;
  for (let i = start; i < start + count; i++) {
    if (positions.getZ(i) === z) face.expandByPoint(new T.Vector3().fromBufferAttribute(positions, i));
  }
  const edge = face.getCenter(new T.Vector3()).applyMatrix4(hammer.matrix);
  assert.ok(edge.distanceTo(new T.Vector3(...point)) < 0.001);
  crew.step(0.4);
  crew.prepare();
  assert.equal(crew.step(0.016), false);
});

test('a shared drill spins only for the player holding the trigger and chain links advance', () => {
  const { crew, scene } = setup();
  crew.pose('a', pose(0, -3), 'drill', true);
  crew.pose('b', pose(-1, -3), 'drill', false);
  crew.pose('c', pose(1, -3), 'saw', true);
  const read = () => {
    crew.step(0.02);
    crew.prepare();
    const [, drill, bit, , still, idleBit, , , links] = visibleGear(scene);
    assert.equal(drill.id, still.id);
    assert.equal(bit.id, idleBit.id);
    return {
      spin: drill.matrix.invert().multiply(bit.matrix),
      idle: still.matrix.invert().multiply(idleBit.matrix),
      links: links.id,
    };
  };
  crew.step(0.2);
  const a = read(), b = read();
  assert.notEqual(a.links, b.links);
  assert.notDeepEqual(a.spin, b.spin);
  assert.deepEqual(a.idle, b.idle);
  crew.members(['b']);
  crew.prepare();
  assert.equal(visibleGear(scene).length, 3);
});

test('paint colours survive batch growth and a player leaving without duplicating the can', () => {
  const { crew, scene } = setup();
  for (let i = 0; i < 13; i++) crew.pose(String(i), pose(i * 0.1, -3), 'spray', false, i);
  crew.step(0.016);
  crew.prepare();
  const items = visibleGear(scene);
  assert.equal(items.length, 26);
  assert.equal(items[1].id, items[25].id);
  assert.notDeepEqual(items[1].color, items[25].color);
  crew.members(['12']);
  crew.prepare();
  assert.deepEqual(visibleGear(scene), items.slice(-2));
  assert.equal(scene.children.length, 4);
});
