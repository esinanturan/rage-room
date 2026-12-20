import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import R from '@dimforge/rapier3d-compat';
import { createRestTracker } from '../src/physics/rest.js';

test('rest requires sustained stability, including the ends of long rotating boards', async t => {
  await R.init();
  const world = new R.World({ x: 0, y: -9.81, z: 0 });
  t.after(() => world.free());
  const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0.01, 0));
  world.createCollider(R.ColliderDesc.cuboid(1, 0.01, 0.1), body);
  world.createCollider(R.ColliderDesc.cuboid(3, 0.1, 3).setTranslation(0, -0.1, 0));
  const rest = createRestTracker(), size = new T.Vector3(2, 0.02, 0.2);
  const q = new T.Quaternion(), up = new T.Vector3(0, 1, 0);
  for (let i = 0; i < 90; i++) {
    body.setRotation(q.setFromAxisAngle(up, i * 0.0003), true);
    rest(body, size, i);
    assert.ok(!body.isSleeping());
  }
  for (let i = 90; i < 180; i++) {
    body.setTranslation({ x: i * 0.0002, y: 0.01, z: 0 }, true);
    rest(body, size, i);
    assert.ok(!body.isSleeping());
  }
  for (let i = 180; i < 240 && !body.isSleeping(); i++) {
    world.step();
    rest(body, size, i);
  }
  assert.ok(body.isSleeping());
  body.applyImpulse({ x: 0.01, y: 0.04, z: 0 }, true);
  world.step();
  rest(body, size, 240);
  assert.ok(!body.isSleeping() && body.linvel().y > 0);
});
