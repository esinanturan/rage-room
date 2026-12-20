import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { createCrew } from '../src/game/crew.js';

function setup() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(65, 1.6, 0.02, 100);
  camera.updateMatrixWorld();
  const crew = createCrew(scene, camera);
  crew.views();
  return { crew, scene, camera };
}
const pose = (x, z) => [x, 0, z, 0, 0, 0, 1];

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
  const { crew, scene } = setup();
  const frame = { width: 1600, height: 1000, scissor: new T.Vector4() };
  const geometry = () => scene.children.flatMap((m) => [...m.instanceMatrix.array.slice(0, m.count * 16)]);
  let prior;
  for (const tool of ['axe', 'mallet', 'pry', 'saw', 'drill', 'spray']) {
    crew.pose('a', pose(0, -3), tool, false, 1);
    assert.ok(crew.step(0.016));
    assert.equal(crew.prepare(frame), false);
    const carry = geometry();
    assert.equal(scene.children.length, 4);
    assert.ok(carry.length > 17 * 16);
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
  const colors = () => scene.children.map((m) => m.instanceColor?.array.slice());
  const before = colors();
  crew.pose('a', pose(0, -3), 'spray', false, 4);
  crew.step(0.016);
  crew.prepare();
  assert.notDeepEqual(colors(), before);
  crew.pose('a', pose(0, -3), '__proto__', false);
  assert.equal(crew.step(0.016), false);
});

test('suit batches follow joins, motion, near-camera hiding and departures', () => {
  const { crew, scene } = setup();
  const batches = () => scene.children.filter((m) => m.visible && m.isInstancedMesh);
  const pieces = () => batches().reduce((n, mesh) => n + mesh.count, 0);
  crew.pose('a', pose(0, -3));
  assert.equal(crew.step(0.016), true, 'a stationary join must appear');
  crew.prepare();
  assert.equal(pieces(), 17);
  assert.equal(crew.step(0.016), false);
  for (const id of ['b', 'c', 'd', 'e']) crew.pose(id, pose(0.6, -3));
  crew.step(0.016);
  crew.prepare();
  assert.equal(pieces(), 85);
  assert.equal(batches().length, 4);
  const body = batches().find((m) => m.count === 45);
  const color = new T.Color();
  body.getColorAt(0, color);
  assert.ok(!color.equals(new T.Color().fromArray(body.instanceColor.array, 9 * 3)));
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
  assert.equal(pieces(), 68);
  assert.ok(body.instanceColor.version > version);
  assert.ok(!color.equals(new T.Color().fromArray(body.instanceColor.array)));
  crew.members(['b']);
  crew.prepare();
  assert.equal(pieces(), 17);
  crew.members([]);
  crew.prepare();
  assert.equal(pieces(), 0);
});
