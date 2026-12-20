import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { createJoints, stageKey } from '../src/physics/joints.js';
import { createStructure } from '../src/physics/structure.js';
import { debris } from '../src/physics/debris.js';

function room() {
  const scene = new T.Scene(),
    parts = [null],
    byId = new Map(),
    box = [-2, 2, -2, 2, 3];
  function add(id, role, kind, x, y, z, w, h, d, profile = 'prop', parent) {
    const index = parts.length,
      center = new T.Vector3(x, y, z),
      size = new T.Vector3(w, h, d);
    const g = new T.BoxGeometry(w, h, d).translate(x, y, z),
      mesh = new T.Mesh(g, new T.MeshStandardMaterial());
    g.computeBoundingBox();
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
    const p = {
      id,
      index,
      profile,
      role,
      kind,
      parent,
      center,
      size,
      mesh,
      bay: 0,
      apartment: true,
      box: g.boundingBox.clone(),
      fit: new T.Matrix4(),
      local: new T.Matrix4().makeTranslation(-x, -y, -z),
    };
    parts.push(p);
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(p);
    return p;
  }
  async function start(t) {
    const chips = await debris(scene, box);
    t.after(() => chips.world.free());
    const structure = createStructure(
      scene,
      { box, parts, byId, fallen: [], refresh: () => scene.updateMatrixWorld(true) },
      chips,
    );
    function hit(p, stage = 1) {
      const h = {
        id: p.id,
        piece: p.index,
        kind: p.kind,
        profile: p.profile,
        role: p.role,
        stage,
        point: p.center.clone(),
        nx: 0,
        nz: 1,
        seed: 459,
      };
      structure.strike(h);
      chips.emit(h, 0);
      structure.draw();
      return h;
    }
    function advance(n) {
      for (let i = 0; i < n; i++) structure.step();
      structure.draw();
    }
    return { chips, structure, hit, advance };
  }
  return { add, scene, start, byId };
}

function instances(scene, source) {
  return scene.children.find((m) => m.isInstancedMesh && m.geometry === source.mesh.geometry);
}

test('static contact shadows survive debris updates and undo without repeated uploads', async (t) => {
  const { add, scene, start } = room();
  const board = add(1, 'board', 'wood', 1, 0.05, 0, 0.3, 0.1, 0.2);
  board.foot = { size: board.size, angle: 0, level: 0 };
  const { structure, chips } = await start(t);
  const shadows = scene.children.find((m) => m.isInstancedMesh && m.geometry.attributes.fade);
  structure.draw();
  const saved = structure.snapshot(),
    matrices = shadows.instanceMatrix,
    fixed = matrices.array.slice(0, 16),
    version = matrices.version;
  assert.equal(shadows.count, 1);
  structure.draw();
  assert.equal(matrices.version, version);
  matrices.clearUpdateRanges(); // Three has uploaded the fixed contact.
  structure.strike({ piece: board.index, seed: 7, tool: 'saw', pressure: 1 });
  structure.draw();
  assert.equal(matrices.version, version);
  chips.emit({ point: new T.Vector3(0, 0.03, 0), kind: 'wood', scatter: 3, nx: 0, nz: 1, seed: 7 }, 0);
  structure.draw();
  assert.ok(shadows.count > 1);
  assert.equal(matrices.updateRanges[0].start, 16);
  assert.deepEqual(matrices.array.slice(0, 16), fixed);
  structure.restore(saved);
  assert.equal(shadows.count, 1);
  assert.equal(matrices.updateRanges[0].start, 0);
  assert.deepEqual(matrices.array.slice(0, 16), fixed);
});

test('book pages use the empty pool and shader attributes present during loading', async (t) => {
  const { scene, start } = room();
  const { chips, structure } = await start(t);
  const pages = scene.getObjectByName('page');
  assert.equal(pages.count, 0);
  const colors = pages.instanceColor;
  assert.ok(colors);
  chips.emit({ spill: { kind: 'page', origin: new T.Vector3(0, 1, 0) }, nx: 0, nz: 1, seed: 7 }, 0);
  structure.draw();
  assert.ok(pages.count > 0);
  assert.equal(pages.instanceColor, colors);
});

test('the deck unfolds into authored playing cards, not a second deck, and rewinds mid-fan', async (t) => {
  const { add, start, scene } = room();
  const deck = add(5, 'cardStock', 'paper', 0, 0.72, 0.12, 0.093, 0.012, 0.071);
  const card = add(9, 'playingCard', 'paper', -0.29, 0.72, 0.12, 0.093, 0.0007, 0.071);
  const { hit, structure, chips, advance } = await start(t),
    intact = structure.snapshot();
  hit(deck);
  const cards = instances(scene, card);
  assert.ok(deck.loose && !deck.mesh.visible && !chips.world.getRigidBody(deck.handle).isEnabled());
  assert.ok(!card.loose && cards.count > 0 && cards.count < chips.size);
  const version = cards.instanceColor.version;
  structure.draw();
  assert.equal(cards.instanceColor.version, version);
  advance(4);
  assert.ok(cards.instanceColor.version > version);
  assert.equal(cards.instanceMatrix.updateRanges[0].count, cards.count * 16);
  const partial = structure.snapshot(),
    count = cards.count;
  assert.ok(count > 1 && count < chips.size);
  advance(12);
  assert.ok(cards.count >= 6);
  assert.equal(cards.count, chips.size);
  const a = new T.Matrix4(),
    b = new T.Matrix4();
  cards.getMatrixAt(0, a);
  cards.getMatrixAt(1, b);
  const at = card.center.clone().applyMatrix4(a);
  assert.ok(at.distanceTo(deck.center) < 0.75 && at.distanceTo(card.center.clone().applyMatrix4(b)) > 0.01);
  structure.restore(partial);
  assert.equal(cards.count, count);
  advance(12);
  cards.getMatrixAt(0, b);
  assert.ok(card.center.clone().applyMatrix4(b).distanceTo(at) < 1e-5);
  structure.restore(intact);
  assert.equal(cards.count, 0);
  assert.ok(!deck.loose && deck.mesh.visible && chips.world.getRigidBody(deck.handle).isEnabled());
  hit(card);
  assert.equal(chips.size, 0);
});

test('a burst packet throws crisps once; a carton pours down and an opened bowl throws rings up', async (t) => {
  const { add, start, scene } = room();
  const packet = add(1, 'crispPacket', 'plastic', -0.62, 0.67, 0, 0.09, 0.21, 0.15);
  const crisp = add(2, 'crisp', 'plastic', -0.88, 0.56, 0, 0.03, 0.012, 0.035);
  const box = add(3, 'cerealBox', 'paper', 0, 0.72, 0, 0.16, 0.322, 0.24);
  const shell = box.mesh.geometry,
    n = shell.attributes.position.count;
  shell.setAttribute('outside', new T.Uint8BufferAttribute(new Uint8Array(n).fill(1), 1));
  shell.setAttribute('partId', new T.Uint16BufferAttribute(new Uint16Array(n).fill(box.index), 1));
  const bowl = add(4, 'oatBowl', 'ceramic', 0.62, 0.596, 0, 0.18, 0.072, 0.18);
  const ring = add(5, 'toastedLoop', 'plastic', 0.82, 0.56, 0, 0.014, 0.005, 0.014);
  const { hit, advance, chips, structure } = await start(t),
    intact = structure.snapshot();
  hit(packet);
  advance(7);
  const crisps = instances(scene, crisp),
    portion = crisps.count;
  assert.ok(portion >= 6 && !crisp.loose);
  assert.equal(chips.size, portion);
  hit(packet, 2);
  advance(6);
  assert.equal(crisps.count, portion);
  structure.restore(intact);
  hit(box);
  assert.ok(!box.mesh.visible && box.shards.length >= 4);
  assert.equal(
    box.shards.reduce((n, s) => n + s.mesh.geometry.index.count, 0),
    shell.index.count,
  );
  const kilograms = box.shards.map((s) => chips.world.getRigidBody(s.handle).mass());
  assert.ok(kilograms.every((m) => m > 0));
  assert.ok(Math.abs(kilograms.reduce((sum, m) => sum + m, 0) - 0.39) < 1e-5);
  const rings = instances(scene, ring),
    first = chips.snapshot().bodies[0];
  assert.ok(chips.world.getRigidBody(first.handle).linvel().y < 0);
  const firstCount = rings.count;
  advance(8);
  assert.ok(firstCount > 0 && rings.count > firstCount && rings.count < chips.size);
  advance(32);
  assert.equal(rings.count, chips.size);
  structure.restore(intact);
  hit(bowl);
  assert.equal(rings.count, 0);
  hit(bowl, 2);
  const upward = chips.snapshot().bodies.find((o) => o.key);
  assert.ok(chips.world.getRigidBody(upward.handle).linvel().y > 0);
  advance(21);
  assert.ok(rings.count > 8 && !ring.loose);
});

test('either swab contact empties the bundle, without duplicating the pot or refilling on a knock', async (t) => {
  const { add, start } = room();
  const pot = add(2, 'budPot', 'plastic', 0, 0.77, 0, 0.08, 0.06, 0.08);
  const heads = add(2, 'budHeads', 'fabric', 0, 0.79, 0, 0.069, 0.08, 0.071);
  const { structure, chips, hit, advance } = await start(t),
    full = structure.snapshot();
  for (const p of [pot, heads]) {
    hit(p);
    advance(6);
    assert.ok(pot.loose && pot.mesh.visible && !heads.mesh.visible);
    assert.equal(structure.count, 1);
    const count = chips.size;
    assert.ok(count >= 8);
    hit(pot, 2);
    assert.equal(chips.snapshot().bodies.filter((o) => o.key).length, count);
    structure.restore(full);
    assert.equal(chips.size, 0);
    assert.ok(heads.mesh.visible && !pot.loose);
  }
});

test('layered fittings detach outwards; a cap or a spoon cannot shatter its vessel', () => {
  const { add, byId } = room();
  const jar = add(2, 'toiletry', 'plastic', 0, 0.8, 0, 0.07, 0.15, 0.07);
  const cap = add(2, 'cap', 'plastic', 0, 0.89, 0, 0.04, 0.03, 0.04);
  const pump = add(2, 'pump', 'metal', 0, 0.91, 0, 0.04, 0.01, 0.02);
  const pan = add(3, 'casserole', 'metal', 0.3, 0.93, 0, 0.22, 0.11, 0.22);
  const lid = add(3, 'lid', 'metal', 0.3, 1, 0, 0.23, 0.027, 0.23);
  const knob = add(3, 'finial', 'metal', 0.3, 1.03, 0, 0.048, 0.031, 0.048);
  const crock = add(4, 'crock', 'ceramic', 0.8, 0.86, 0, 0.13, 0.16, 0.13);
  const spoons = [0.76, 0.8, 0.84].map((x) => add(4, 'spoon', 'wood', x, 0.98, 0, 0.03, 0.29, 0.03));
  const { release } = createJoints(byId),
    key = (p) => stageKey({ ...p, piece: p.index });
  assert.notEqual(key(cap), key(jar));
  assert.notEqual(key(spoons[0]), key(spoons[1]));
  assert.deepEqual(release(cap, { stage: 1 }), new Set([cap, pump]));
  assert.deepEqual(release(lid, { stage: 1 }), new Set([lid, knob]));
  assert.deepEqual(release(pan, { stage: 2 }), new Set([pan, lid, knob]));
  assert.deepEqual(release(spoons[0], { stage: 1 }), new Set([spoons[0]]));
  spoons[0].loose = true;
  assert.equal(release(crock, { kind: 'ceramic', stage: 1 }).size, 0);
  assert.deepEqual(release(crock, { kind: 'ceramic', stage: 2 }), new Set([crock, ...spoons.slice(1)]));
});

test('a wall shelf pivots around either surviving socket; a leaning stack slips in order and restores mid-turn', async (t) => {
  const { add, start } = room();
  const plank = add(11, 'board', 'wood', 0, 1.7, 0, 1, 0.024, 0.24, 'shelf');
  const [left, right] = [-0.35, 0.35].map((x) =>
    add(11, 'rail', 'metal', x, 1.6, 0, 0.025, 0.175, 0.17, 'shelf'),
  );
  const books = [-0.26, -0.11, 0.08, 0.25].map((x, i) =>
    add(22 + i, 'volume', 'paper', x, 1.83, 0, 0.04, 0.23, 0.16, 'prop', 11),
  );
  const { structure, hit, advance, chips } = await start(t);
  const rest = structure.snapshot(),
    pivot = new T.Vector3(0.35, 1.688, 0);
  hit(left);
  advance(12);
  assert.ok(left.loose && !right.loose && !plank.loose && plank.center.y < 1.67);
  assert.ok(pivot.clone().applyMatrix4(plank.fit).distanceTo(pivot) < 1e-5);
  assert.ok(books[0].center.y < books[3].center.y);
  const mid = structure.snapshot(),
    times = [];
  for (let i = 0; i < 34; i++) {
    advance(1);
    for (const [j, b] of books.entries()) if (b.free && times[j] === undefined) times[j] = i;
  }
  assert.ok(times[0] < times[1] && times[1] < times[2] && times[2] < times[3]);
  const pose = books[0].center.clone(),
    stop = plank.center.clone();
  assert.ok(
    new T.Vector3().copy(chips.world.getRigidBody(plank.handle).translation()).distanceTo(stop) < 0.001,
  );
  hit(right);
  assert.ok(right.loose && plank.loose);
  structure.restore(mid);
  advance(34);
  assert.ok(books[0].center.distanceTo(pose) < 0.001 && plank.center.distanceTo(stop) < 0.0001);
  assert.ok(!plank.loose && !right.loose);
  advance(76);
  assert.ok(books[0].center.y < 0.5);
  structure.restore(rest);
  assert.ok(!books.some((p) => p.moved || p.free) && !plank.moved && !left.loose);
  hit(right);
  advance(12);
  assert.ok(books[3].center.y < books[0].center.y && right.loose && !left.loose);
});

test('a transverse breakfast shelf comes to rest on a stool and continues falling after its seat breaks', async (t) => {
  const { add, start } = room();
  const ledge = add(1, 'breakfast', 'wood', 0, 0.92, 0, 0.43, 0.04, 1, 'shelf');
  const bracket = add(1, 'bracket', 'metal', 0, 0.75, -0.38, 0.36, 0.3, 0.02, 'shelf');
  add(1, 'bracket', 'metal', 0, 0.75, 0.38, 0.36, 0.3, 0.02, 'shelf');
  const seat = add(2, 'seat', 'wood', 0.29, 0.62, 0, 0.34, 0.04, 0.34, 'chair');
  const { hit, structure, advance } = await start(t);
  hit(bracket);
  advance(45);
  const angle = structure.metrics().mechanisms[0][2];
  assert.ok(angle > 0.4 && angle < 0.5);
  const top = new T.Vector3(0.15, 0.64, -0.17).applyMatrix4(ledge.fit.clone().invert());
  assert.ok(Math.abs(top.y - 0.9) < 1e-5);
  const supported = structure.snapshot();
  hit(seat, 6);
  assert.ok(seat.loose);
  advance(42);
  assert.ok(structure.metrics().mechanisms[0][2] > angle + 0.1);
  structure.restore(supported);
  advance(35);
  assert.ok(!seat.loose);
  assert.equal(structure.metrics().mechanisms[0][2], angle);
});

test('pull and front share a runner; only its utensils slide, the stop respects feet and rewind restores the tray', async (t) => {
  const { add, start } = room();
  function drawer(y, bay) {
    const front = add(12, 'drawer', 'wood', 0, y, 0, 0.022, 0.16, 0.99, 'cabinet');
    const tray = add(12, 'drawerBox', 'wood', -0.266, y, 0, 0.51, 0.128, 0.91, 'cabinet');
    const pull = add(12, 'pull', 'metal', 0.033, y + 0.055, 0, 0.043, 0.015, 0.16, 'cabinet');
    const spoon = add(50 + bay, 'utensil', 'metal', -0.267, y - 0.041, 0.12, 0.185, 0.016, 0.043, 'prop', 12);
    tray.bay = spoon.bay = bay;
    return { front, tray, pull, spoon };
  }
  const top = drawer(0.72, 3),
    lower = drawer(0.47, 2);
  const { hit, structure, advance, chips } = await start(t),
    rest = structure.snapshot();
  assert.equal(hit(top.pull).broken, 0);
  advance(9);
  const halfway = structure.snapshot(),
    x = top.front.center.x;
  assert.ok(x > 0.05 && x < 0.35);
  assert.ok(top.spoon.free && !lower.spoon.free && !lower.front.moved);
  assert.ok(Math.abs(top.tray.center.x + 0.266 - x) < 1e-6 && Math.abs(top.pull.center.x - 0.033 - x) < 1e-6);
  advance(42);
  const end = top.spoon.center.clone();
  assert.ok(top.front.center.x > 0.44 && Math.abs(end.x - top.tray.center.x) < 0.25);
  assert.ok(end.y > top.tray.box.min.y && end.y < top.tray.box.max.y);
  assert.ok(Math.abs(end.x - top.tray.center.x) > 0.01);
  assert.equal(hit(top.front).broken, 3);
  assert.ok(top.pull.loose && top.tray.loose && !lower.tray.loose);
  structure.restore(halfway);
  advance(42);
  assert.ok(end.distanceTo(top.spoon.center) < 0.001);
  structure.restore(rest);
  assert.equal(top.front.center.x, 0);
  assert.ok(!top.spoon.free && !top.tray.loose);
  assert.ok(chips.world.getRigidBody(top.spoon.handle).isEnabled());
  hit(lower.front);
  const player = { feet: new T.Vector3(0.39, 1.5, 0), radius: 0.19 };
  for (let i = 0; i < 48; i++) structure.step(player);
  assert.ok(lower.front.center.x > 0.1 && lower.pull.box.max.x <= 0.2);
  assert.equal(top.front.center.x, 0);
  assert.ok(!top.spoon.free);
  const stopped = lower.front.center.x;
  advance(5);
  assert.equal(lower.front.center.x, stopped);
});

test('shared bay zero still pairs drawer trays, pulls, burner rings and the correct refrigerator note', () => {
  const { add, byId } = room();
  const drawers = [0.25, 0.51, 0.73].map((y) => [
    add(1, 'drawer', 'wood', 0, y, 0, 0.022, 0.2, 0.99, 'cabinet'),
    add(1, 'drawerBox', 'wood', -0.27, y, 0, 0.51, 0.18, 0.91, 'cabinet'),
    add(1, 'pull', 'metal', 0.033, y + 0.083, 0, 0.043, 0.015, 0.16, 'cabinet'),
  ]);
  add(1, 'worktop', 'wood', -0.31, 0.844, 0, 0.67, 0.042, 1, 'cabinet');
  const rings = [0.1, 0.38].map((x) => [
    add(2, 'hotplate', 'metal', x, 0.877, 0, 0.21, 0.011, 0.21, 'cabinet'),
    add(2, 'hobRing', 'metal', x, 0.868, 0, 0.23, 0.006, 0.23, 'cabinet'),
  ]);
  const door = add(3, 'fridgeDoor', 'metal', 0, 0.659, 1, 0.61, 1.126, 0.079, 'cabinet');
  add(3, 'freezer', 'metal', 0, 1.497, 1, 0.61, 0.496, 0.079, 'cabinet');
  const note = add(4, 'memo', 'paper', 0, 1.067, 0.96, 0.105, 0.166, 0.001, 'prop', 3);
  const hinges = [0.158, 1.16].map((y) =>
    add(3, 'hinge', 'metal', 0.3, y, 1.048, 0.02, 0.075, 0.05, 'cabinet'),
  );
  const { release } = createJoints(byId);
  assert.deepEqual(release(drawers[1][2], { stage: 2 }), new Set(drawers[1]));
  for (const p of drawers[1]) p.loose = true;
  assert.deepEqual(release(drawers[2][0], { stage: 2 }), new Set(drawers[2]));
  assert.deepEqual(release(rings[0][0], { stage: 1 }), new Set(rings[0]));
  assert.ok(door.contents.includes(note));
  assert.deepEqual(release(hinges[0], { stage: 2 }), new Set([hinges[0]]));
  hinges[0].loose = true;
  assert.deepEqual(release(hinges[1], { stage: 2 }), new Set([hinges[1], door]));
});
