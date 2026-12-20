import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { controls } from '../src/game/controls.js';

function send(target, type, props) {
  target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), props));
}
function key(code, down = true, props) {
  send(window, down ? 'keydown' : 'keyup', { code, ...props });
}
function pointer(target, type, id = 1, props) {
  send(target, type, {
    pointerId: id,
    pointerType: id === 1 ? 'mouse' : 'touch',
    isPrimary: id !== 3,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: 50,
    clientY: 50,
    movementX: 0,
    movementY: 0,
    ...props,
  });
}
function surface() {
  const captured = new Set();
  return Object.assign(new EventTarget(), {
    style: {},
    firstElementChild: { style: {} },
    focus() {},
    getRootNode: () => document,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    setPointerCapture: (id) => captured.add(id),
    releasePointerCapture: (id) => captured.delete(id),
    hasPointerCapture: (id) => captured.has(id),
  });
}
function scene(t, yaw = 0, reduced = true, embedded = false) {
  globalThis.document = new EventTarget();
  globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: reduced }) });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  const canvas = surface(),
    pad = surface();
  canvas.closest = () => ({ querySelector: () => pad });
  const camera = new PerspectiveCamera(),
    size = new Vector3(1, 1.2, 0.5);
  const desk = { size, box: new Box3().setFromCenterAndSize(new Vector3(0, 0.6, -1.6), size) };
  const room = {
    bindPose: new Matrix4().makeRotationY(yaw).setPosition(0, 1.5, 0),
    parts: [desk],
    box: [-3, 3, -4, 2],
  };
  const state = { live: true, continuous: false, moves: 0, events: [], steps: [] };
  const input = controls({
    canvas,
    embedded,
    room,
    camera,
    live: () => state.live,
    continuous: () => state.continuous,
    shoot: (x, y) => state.events.push([x, y]),
    release: () => state.events.push('up'),
    unlock() {},
    change() {},
    move() {
      state.moves++;
    },
    footstep(index, speed, surface) {
      state.steps.push(surface);
    },
  });
  input.reset();
  function tick(n = 1, hz = 60) {
    for (let i = 0; i < n; i++) input.step(1 / hz);
  }
  return { canvas, pad, camera, desk, state, input, feet: input.feet, tick };
}

for (const [yaw, hz] of [
  [0.016, 30],
  [-0.12, 60],
  [0.44, 120],
]) {
  test(`holding forward at yaw ${yaw} stops on the original ray, then backs out at ${hz} Hz`, (t) => {
    const { desk, feet, tick, state, input } = scene(t, yaw);
    key('KeyW');
    tick(hz, hz);
    const contact = feet.clone(),
      moves = state.moves;
    assert.ok(Math.abs(contact.x - contact.z * Math.tan(yaw)) < 1e-9);
    const clearance = desk.box.distanceToPoint(contact.clone().setY(0.6));
    assert.ok(clearance >= input.radius && clearance < input.radius + 1e-6);
    tick(hz * 4, hz);
    assert.deepEqual(feet, contact);
    assert.equal(state.moves, moves);
    key('KeyW', false);
    key('KeyS');
    tick(1, hz);
    assert.ok(feet.z > contact.z);
    key('KeyS', false);
    const released = feet.clone();
    tick(hz, hz);
    assert.deepEqual(feet, released);
  });
}

test('release in open space stops that frame; changing keys replaces the heading', (t) => {
  const { feet, tick } = scene(t);
  key('KeyW');
  tick(20);
  key('KeyW', false);
  const pos = feet.clone();
  tick(30);
  assert.deepEqual(feet, pos);
  key('KeyD');
  tick(12);
  key('KeyD', false);
  key('KeyS');
  const right = feet.clone();
  tick();
  assert.ok(right.x > pos.x && feet.x === right.x && feet.z > right.z);
  key('KeyW');
  const opposed = feet.clone();
  tick(10);
  assert.deepEqual(feet, opposed);
});

test('a newly exposed obstacle corrects the position without losing a held retreat', (t) => {
  const { feet, input, desk, tick } = scene(t);
  key('KeyS');
  tick(3);
  desk.box.translate(new Vector3(0, 0, 1.35));
  input.unstick();
  const clear = feet.z;
  assert.ok(clear >= input.radius);
  tick(3);
  assert.ok(feet.z > clear);
  key('KeyS', false);
  const stopped = feet.clone();
  tick(10);
  assert.deepEqual(feet, stopped);
});

test('a deliberate second movement key lets the player step around a desk', (t) => {
  const { feet, tick } = scene(t);
  key('KeyW');
  tick(60);
  assert.equal(feet.x, 0);
  key('KeyA');
  tick(40);
  key('KeyA', false);
  assert.ok(feet.x < -0.7 && feet.z < -1.165);
  const x = feet.x;
  tick(30);
  assert.equal(feet.x, x);
  assert.ok(feet.z < -1.9);
});

test('a glancing pass cannot skip the rounded corner between two clear endpoints', (t) => {
  const { feet, desk, input } = scene(t, -Math.PI / 4);
  const gap = (input.radius - 0.0001) / Math.SQRT2;
  feet.set(0.5 + gap - 0.02, 1.5, -1.35 + gap + 0.02);
  const before = feet.clone();
  key('KeyW');
  input.step(0.1);
  assert.ok(feet.x > before.x && feet.x < 0.5 + gap);
  assert.ok(Math.abs(desk.box.distanceToPoint(feet.clone().setY(0.6)) - input.radius) < 1e-6);
});

test('one diagonal stick vector stops at contact and can immediately reverse', (t) => {
  const { feet, pad, tick, input } = scene(t);
  pointer(pad, 'pointerdown', 2, { clientX: 56, clientY: 20 });
  tick(60);
  const contact = feet.clone();
  assert.ok(Math.abs(contact.z + 1.35 - input.radius) < 1e-6);
  assert.ok(Math.abs(contact.x + contact.z * 0.2) < 1e-9);
  tick(120);
  assert.deepEqual(feet, contact);
  pointer(pad, 'pointermove', 2, { clientX: 44, clientY: 80 });
  tick();
  assert.ok(feet.x < contact.x && feet.z > contact.z);
  pointer(pad, 'pointermove', 2);
  const stopped = feet.clone();
  tick(30);
  assert.deepEqual(feet, stopped);
});

test('turning away from an oblique wall contact allows an immediate sidestep', (t) => {
  const { feet, input, tick } = scene(t, 0.08);
  key('KeyS');
  tick(120);
  const contact = feet.clone();
  assert.ok(Math.abs(contact.z - 2 + input.radius) < 1e-6);
  assert.ok(Math.abs(contact.x - contact.z * Math.tan(0.08)) < 1e-9);
  tick(120);
  assert.deepEqual(feet, contact);
  key('KeyS', false);
  key('KeyD');
  tick();
  assert.ok(feet.x > contact.x && feet.z < contact.z);
});

test('keyboard and analog movement cannot revive after halt or loss of focus/capture', (t) => {
  const { feet, tick, state, pad, input } = scene(t);
  for (const cancel of [
    () => send(window, 'blur'),
    () => key('MetaLeft', true, { metaKey: true }),
    () => {
      state.live = false;
      input.halt();
      state.live = true;
    },
    () => send(window, 'pagehide'),
  ]) {
    input.reset();
    key('KeyD');
    tick(5);
    cancel();
    const pos = feet.clone();
    key('KeyD', true, { repeat: true });
    tick(15);
    assert.deepEqual(feet, pos);
    key('KeyD', false);
  }
  for (const [target, type] of [
    [pad, 'lostpointercapture'],
    [pad, 'pointercancel'],
    [window, 'pointerup'],
    [pad, 'pointermove'],
  ]) {
    input.reset();
    pointer(pad, 'pointerdown', 2, { clientY: 20 });
    tick(15);
    assert.ok(feet.z < -0.2);
    const pos = feet.clone();
    pointer(target, type, 2, { buttons: 0, clientY: 20 });
    tick(30);
    assert.deepEqual(feet, pos);
    assert.equal(pad.firstElementChild.style.transform, '');
    assert.equal(pad.hasPointerCapture(2), false);
  }
});

test('lock acquisition is not a hit; a locked hold can aim and releases exactly once', (t) => {
  const { canvas, state, camera } = scene(t);
  state.continuous = true;
  canvas.requestPointerLock = () => {
    document.pointerLockElement = canvas;
    send(document, 'pointerlockchange');
  };
  pointer(canvas, 'pointerdown');
  pointer(canvas, 'pointerup');
  assert.deepEqual(state.events, []);
  pointer(canvas, 'pointerdown');
  assert.deepEqual(state.events, [[0.5, 0.5]]);
  pointer(canvas, 'pointermove', 1, { movementX: 30 });
  assert.ok(camera.rotation.y < -0.05);
  key('Enter', false);
  assert.deepEqual(state.events, [[0.5, 0.5]]);
  pointer(canvas, 'pointerup');
  assert.deepEqual(state.events, [[0.5, 0.5], 'up']);
  pointer(canvas, 'pointerdown');
  document.pointerLockElement = null;
  send(document, 'pointerlockchange');
  pointer(canvas, 'pointerup');
  assert.deepEqual(state.events, [[0.5, 0.5], 'up', [0.5, 0.5], 'up']);
});

test('touch holds aim independently of the movement pad and end on capture loss', (t) => {
  const { pad, canvas, state, camera } = scene(t);
  state.continuous = true;
  pointer(pad, 'pointerdown', 2, { clientY: 20 });
  pointer(canvas, 'pointerdown', 3);
  pointer(canvas, 'pointermove', 3, { clientX: 80 });
  assert.ok(camera.rotation.y < -0.05);
  pointer(pad, 'pointerup', 2);
  assert.deepEqual(state.events, [[0.5, 0.5]]);
  pointer(canvas, 'lostpointercapture', 3);
  pointer(canvas, 'pointerup', 3);
  assert.deepEqual(state.events, [[0.5, 0.5], 'up']);
  pointer(canvas, 'pointerdown', 2);
  pointer(canvas, 'pointercancel', 2);
  assert.deepEqual(state.events, [[0.5, 0.5], 'up', [0.5, 0.5], 'up']);
});

test('Enter ignores auto-repeat, stops on interruption and cannot fire through the menu', (t) => {
  const { input, state, canvas } = scene(t);
  state.continuous = true;
  for (const cancel of [() => key('Enter', false), () => send(window, 'blur'), input.halt]) {
    state.events.length = 0;
    key('Enter');
    key('Enter', true, { repeat: true });
    assert.deepEqual(state.events, [[0.5, 0.5]]);
    cancel();
    key('Enter', false);
    assert.deepEqual(state.events, [[0.5, 0.5], 'up']);
  }
  state.live = false;
  key('Enter');
  pointer(canvas, 'pointerdown', 2);
  pointer(canvas, 'pointerup', 2);
  assert.deepEqual(state.events, [[0.5, 0.5], 'up']);
});

test('single actions stay on tap or Enter; dragging never counts as a tap', (t) => {
  const { canvas, state } = scene(t);
  pointer(canvas, 'pointerdown', 2);
  pointer(canvas, 'pointermove', 2, { clientX: 30 });
  pointer(canvas, 'pointerup', 2);
  pointer(canvas, 'pointerdown', 2);
  assert.deepEqual(state.events, []);
  pointer(canvas, 'pointerup', 2);
  key('Enter');
  key('Enter', true, { repeat: true });
  key('Enter', false);
  assert.deepEqual(state.events, [
    [0.5, 0.5],
    [0.5, 0.5],
  ]);
});

test('an embedded player can aim without holding after denied lock, then operate and release tools', (t) => {
  const { canvas, state, camera, tick } = scene(t, 0, true, true);
  Object.assign(window, { innerWidth: 640, innerHeight: 480 });
  let attempts = 0;
  canvas.requestPointerLock = () => {
    attempts++;
    throw new Error('sandboxed');
  };
  const click = () => {
    pointer(canvas, 'pointerdown');
    pointer(canvas, 'pointerup');
  };
  click();
  assert.deepEqual(state.events, []);
  pointer(canvas, 'pointermove', 1, { buttons: 0, movementX: 45, clientX: 635 });
  const yaw = camera.rotation.y;
  assert.ok(yaw < -0.1);
  tick(4);
  assert.ok(camera.rotation.y < yaw);
  pointer(canvas, 'pointerleave');
  const stopped = camera.rotation.y;
  tick(4);
  assert.equal(camera.rotation.y, stopped);
  click();
  state.continuous = true;
  pointer(canvas, 'pointerdown');
  assert.deepEqual(state.events, [[0.5, 0.5], [0.5, 0.5]]);
  send(window, 'blur');
  assert.equal(state.events.at(-1), 'up');
  pointer(canvas, 'pointermove', 1, { buttons: 0, movementX: 55 });
  assert.equal(camera.rotation.y, stopped);
  assert.equal(attempts, 1);
});

test('holding C in an embedded room turns beyond the frame without using the tool', (t) => {
  const { canvas, state, camera, tick } = scene(t, 0, true, true);
  Object.assign(window, { innerWidth: 640, innerHeight: 480 });
  state.continuous = true;
  key('KeyC');
  pointer(canvas, 'pointermove', 1, { buttons: 0, clientX: 425, clientY: 240 });
  pointer(canvas, 'pointerleave');
  tick(8);
  const yaw = camera.rotation.y;
  assert.ok(yaw < -0.2);
  pointer(canvas, 'pointermove', 1, { buttons: 0, clientX: 215, clientY: 240 });
  tick(4);
  assert.ok(camera.rotation.y > yaw);
  pointer(canvas, 'pointerleave');
  key('KeyC', false);
  assert.ok(!canvas.hasPointerCapture(1));
  const stopped = camera.rotation.y;
  tick(4);
  assert.equal(camera.rotation.y, stopped);
  assert.deepEqual(state.events, []);
});

test('a denied lock gives one fallback tap, unless input was halted in the meantime', (t) => {
  const { canvas, state, input } = scene(t);
  state.continuous = true;
  canvas.requestPointerLock = () => {};
  pointer(canvas, 'pointerdown');
  pointer(canvas, 'pointerup');
  input.halt();
  send(document, 'pointerlockerror');
  assert.deepEqual(state.events, []);
  pointer(canvas, 'pointerdown');
  pointer(canvas, 'pointerup');
  send(document, 'pointerlockerror');
  assert.deepEqual(state.events, [[0.5, 0.5], 'up']);
});

for (const hz of [30, 60, 120]) {
  test(`jump onto a mattress, spring off and walk away at ${hz} Hz`, (t) => {
    const { feet, desk, tick, input, state } = scene(t);
    desk.kind = 'fabric';
    desk.box.max.y = 0.55;
    desk.box.min.y = 0.33;
    desk.box.min.z = -2.9;
    key('KeyW');
    tick(hz, hz);
    key('Space');
    key('Space', false);
    tick(Math.round(0.3 * hz), hz);
    assert.ok(feet.y > 2.2 && feet.z < -1.3);
    assert.equal(input.gait.airborne, true);
    key('Space');
    key('Space', false); // no second jump while airborne
    tick(Math.round(0.31 * hz), hz);
    key('KeyW', false);
    assert.ok(Math.abs(feet.y - 2.05) < 1e-6);
    assert.equal(input.gait.airborne, false);
    assert.equal(state.steps.at(-1), 'rug');
    assert.deepEqual(state.events, []);
    key('Space');
    tick(Math.round(0.28 * hz), hz);
    assert.ok(feet.y > 2.73);
    tick(hz, hz);
    key('Space', true, { repeat: true });
    tick(4, hz);
    key('Space', false);
    assert.ok(Math.abs(feet.y - 2.05) < 1e-6);
    key('KeyS');
    tick(hz, hz);
    key('KeyS', false);
    tick(hz, hz);
    assert.ok(feet.z > -1.15);
    assert.equal(feet.y, 1.5);
    assert.equal(state.steps.at(-1), 'wood');
  });
}

test('jump hits a low ceiling, pauses in the air and never triggers a tool', (t) => {
  const { feet, desk, tick, state, input } = scene(t);
  desk.box.min.set(-2, 1.88, -2);
  desk.box.max.set(2, 2, 1);
  state.live = false;
  key('Space');
  state.live = true;
  tick(2);
  assert.equal(feet.y, 1.5);
  key('Space');
  tick(3);
  assert.ok(feet.y > 1.5);
  const rising = feet.y;
  input.halt();
  state.live = false;
  tick(30);
  assert.equal(feet.y, rising);
  state.live = true;
  for (let i = 0; i < 60; i++) {
    tick();
    assert.ok(feet.y <= 1.78501);
  }
  assert.equal(feet.y, 1.5);
  assert.deepEqual(state.events, []);
  assert.equal(state.steps.length, 1);
  key('Space', false);
  key('Space');
  tick(3);
  input.reset();
  tick(2);
  assert.equal(feet.y, 1.5);
});

test('an intact support survives unstick; breaking it drops the player in place', (t) => {
  const { feet, desk, tick, input } = scene(t);
  desk.box.max.y = 0.55;
  key('KeyW');
  tick(56);
  key('Space');
  tick(18);
  key('KeyW', false);
  tick(30);
  assert.ok(Math.abs(feet.y - 2.05) < 1e-6);
  const above = feet.clone();
  input.unstick();
  assert.deepEqual(feet, above);
  desk.loose = true;
  tick(45);
  assert.deepEqual(feet, above.setY(1.5));
});

test('a split deck carries the player only on its attached strips, including after rewind', (t) => {
  const { feet, desk, tick, input, state } = scene(t);
  desk.box.min.set(-1, 0.51, -2.8);
  desk.box.max.set(1, 0.55, -1.35);
  function strip(x, i) {
    const boundingBox = new Box3(new Vector3(-0.32, 0, -1.45), new Vector3(0.32, 0.04, 0));
    return {
      fit: new Matrix4().makeTranslation(x, 0.51, -1.35),
      loose: false,
      mesh: { geometry: { boundingBox }, userData: { part: desk, shard: i } },
    };
  }
  const center = strip(0, 0),
    right = strip(0.68, 1);
  key('KeyW');
  tick(56);
  key('Space');
  key('Space', false);
  tick(18);
  key('KeyW', false);
  tick(30);
  const above = feet.clone(),
    steps = state.steps.length;
  assert.ok(Math.abs(above.y - 2.05) < 1e-6);
  desk.loose = true;
  desk.shards = [center, right];
  tick(15);
  assert.deepEqual(feet, above);
  assert.equal(state.steps.length, steps);
  key('Space');
  key('Space', false);
  tick(50);
  assert.deepEqual(feet, above);
  desk.shards = null;
  desk.loose = false;
  input.unstick();
  tick(6);
  assert.deepEqual(feet, above);
  desk.shards = [center, right];
  desk.loose = true;
  tick(6);
  center.loose = true;
  tick(32);
  assert.deepEqual(feet, above.setY(1.5));
  key('KeyD');
  tick(36);
  key('KeyD', false);
  // The jump can leave the toes over the front corner rather than the flat side.
  const overhang = Math.max(0, feet.z - desk.box.max.z);
  assert.ok(feet.x < 0.36 && Math.abs(Math.hypot(0.36 - feet.x, overhang) - input.radius) < 1e-6);
  right.loose = true;
  key('KeyD');
  tick(10);
  assert.ok(feet.x > 0.35);
});

test('both shift keys accelerate only while held; no drift or blur at rest', (t) => {
  const { feet, tick, input, camera } = scene(t, 0, false);
  key('KeyD');
  tick(22);
  const walk = feet.x,
    walking = input.gait.travel.length();
  assert.ok(walking > 0);
  assert.notDeepEqual(camera.position, feet);
  key('ShiftLeft');
  tick(22);
  const ran = feet.x - walk;
  assert.ok(ran > walk * 1.4 && ran < walk * 1.9);
  assert.ok(input.gait.travel.length() > walking * 2);
  key('ShiftRight');
  key('ShiftLeft', false);
  tick(4);
  assert.ok(input.gait.run > 0.95);
  key('ShiftRight', false);
  const released = feet.x;
  tick(6);
  assert.ok(feet.x - released < 0.2);
  key('KeyD', false);
  const stopped = feet.clone();
  tick();
  assert.equal(input.gait.travel.length(), 0);
  tick(48);
  assert.deepEqual(stopped, feet);
  assert.deepEqual(camera.position, feet);
});

test('reduced motion retains sprint and jump without sway or exposure', (t) => {
  const { feet, tick, input, camera } = scene(t);
  key('ShiftRight');
  key('KeyD');
  key('Space');
  tick(15);
  assert.ok(feet.x > 0.53 && feet.y > 2.1);
  assert.deepEqual(camera.position, feet);
  assert.equal(input.gait.travel.length(), 0);
});

test('moving before the first embedded click still tries pointer lock once and fires normally', (t) => {
  const { canvas, state } = scene(t, 0, true, true);
  Object.assign(document, { activeElement: canvas, hasFocus: () => true });
  Object.assign(window, { innerWidth: 640, innerHeight: 480 });
  let attempts = 0;
  canvas.requestPointerLock = () => {
    attempts++;
    throw new Error('sandboxed');
  };
  pointer(canvas, 'pointermove', 1, { buttons: 0, movementX: 12, clientX: 300, clientY: 200 });
  pointer(canvas, 'pointerdown');
  pointer(canvas, 'pointerup');
  pointer(canvas, 'pointerdown');
  pointer(canvas, 'pointerup');
  assert.equal(attempts, 1);
  assert.equal(state.events.length, 2);
});
