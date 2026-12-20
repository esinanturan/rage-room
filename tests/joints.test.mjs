import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import R from '@dimforge/rapier3d-compat';
import { createStructure, stageKey } from '../src/physics/structure.js';
import { debris } from '../src/physics/debris.js';
import { createPicker } from '../src/game/picking.js';
import { createFray } from '../src/textiles/fray.js';
import { timberContact } from '../src/physics/timber.js';
import { chipMortar, resetMortar } from '../src/physics/floor.js';

const box = [-5, 5, -3, 3, 3];
function piece(id, profile, role, bay = 0, x = 0, y = 1, kind = 'wood', parent = null) {
  const wide = role === 'desk' || role === 'board';
  const center = new T.Vector3(x, y, 0),
    size = new T.Vector3(wide ? 0.9 : 0.15, 0.1, 0.15);
  const mesh = new T.Mesh(new T.BoxGeometry(...size.toArray()));
  mesh.geometry.computeBoundingBox();
  mesh.matrixAutoUpdate = false;
  const fit = new T.Matrix4().setPosition(center);
  mesh.matrix.copy(fit);
  return {
    id,
    profile,
    role,
    bay,
    kind,
    parent,
    center,
    size,
    mesh,
    fit,
    local: new T.Matrix4(),
    box: new T.Box3().setFromCenterAndSize(center, size),
  };
}

// Exercise real rigid bodies, with the same division of state as the player: joint keys in
// history, detachments and lamp power in the world snapshot. No renderer or browser needed.
async function game(t, pieces) {
  const scene = new T.Scene(),
    chips = await debris(scene, box);
  t.after(() => chips.world.free());
  const parts = [null, ...pieces],
    byId = Map.groupBy(pieces, (p) => p.id),
    fallen = [];
  for (const [i, p] of pieces.entries()) {
    p.index = i + 1;
    scene.add(p.mesh);
  }
  const room = { parts, byId, fallen, box, refresh: () => scene.updateMatrixWorld(true) };
  const structure = createStructure(scene, room, chips);
  let stages = new Map();
  function strike(p, kind = p.kind, aim) {
    const { id, profile, role, bay, index: piece, center } = p;
    const hit = {
      id,
      profile,
      role,
      bay,
      piece,
      point: center.clone(),
      kind,
      nx: 0,
      nz: 1,
      seed: 213,
      electric: false,
      ...aim,
    };
    const key = stageKey(hit);
    hit.stage = (stages.get(key) ?? 0) + 1;
    if (!p.loose) stages.set(key, hit.stage);
    structure.strike(hit);
    return hit;
  }
  return {
    strike,
    structure,
    chips,
    fallen,
    save: () => [structure.snapshot(), new Map(stages)],
    restore([state, counts]) {
      structure.restore(state);
      stages = new Map(counts);
    },
  };
}

test('a rounded cup breaks twice across undo with the same mass, hull tips and flight', async (t) => {
  const cup = Object.assign(piece(1, 'prop', 'mug', 0, 0, 1, 'ceramic'), {
    apartment: true,
    study: 'coffee',
  });
  const g = cup.mesh.geometry;
  for (const key of ['partId', 'outside'])
    g.setAttribute(key, new T.Uint8BufferAttribute(new Uint8Array(24).fill(1), 1));
  cup.cuts = [-0.025, 0.025].map((y) => {
    const cell = new T.CylinderGeometry(0.065, 0.065, 0.05, 72).translate(0, y, 0);
    cell.userData.hullIndices = Uint32Array.from({ length: 144 }, (_, i) => i + (i >= 72 ? 1 : 0));
    return cell;
  });
  const { strike, save, restore, chips, structure } = await game(t, [cup]),
    intact = save();
  function fracture() {
    strike(cup, 'ceramic', { tool: 'axe' });
    const bodies = cup.shards.map((q) => chips.world.getRigidBody(q.handle));
    assert.equal(bodies.length, 2);
    assert.ok(Math.abs(bodies[0].mass() + bodies[1].mass() - 0.34) < 1e-5);
    for (const b of bodies) assert.ok(Math.abs(Math.max(...b.collider(0).vertices()) - 0.065) < 1e-6);
    advance(structure, 5);
    return bodies.map((b) => b.translation());
  }
  const first = fracture();
  restore(intact);
  assert.equal(structure.count, 0);
  assert.deepEqual(fracture(), first);
});

test('flat and edge-on glass cuts retain mass and can fall again after undo', async (t) => {
  const glass = Object.assign(piece(1, 'prop', 'bottle', 0, 0, 1, 'glass'), {
    apartment: true,
    study: 'bottle',
  });
  const g = glass.mesh.geometry;
  for (const key of ['partId', 'outside'])
    g.setAttribute(key, new T.Uint8BufferAttribute(new Uint8Array(24).fill(1), 1));
  const face = new T.PlaneGeometry(0.09, 0.09, 13, 13).rotateX(0.6);
  face.userData.hullIndices = Uint32Array.from({ length: face.attributes.position.count }, (_, i) => i);
  glass.cuts = [face, new T.PlaneGeometry(0.05, 0.05), new T.BoxGeometry(0.04, 0.04, 0.04)];
  const { strike, save, restore, chips, structure } = await game(t, [glass]),
    intact = save();
  function fracture() {
    strike(glass, 'glass', { tool: 'axe' });
    const bodies = glass.shards.map((q) => chips.world.getRigidBody(q.handle));
    assert.equal(bodies.length, 3);
    assert.ok(bodies.every((b) => b.mass() > 0));
    assert.ok(Math.abs(bodies.reduce((sum, b) => sum + b.mass(), 0) - glass.weight) < 1e-5);
    advance(structure, 6);
    return bodies.map((b) => b.translation());
  }
  const poses = fracture();
  assert.ok(poses.every((p) => Number.isFinite(p.y) && p.y !== 1));
  restore(intact);
  assert.deepEqual(fracture(), poses);
});

test('porcelain tears away at the struck side before the casting and cistern fall; rewind holds each intermediate state', async (t) => {
  const bowl = piece(29, 'prop', 'toilet', 0, 0, 0.25, 'ceramic'),
    tank = piece(29, 'prop', 'cistern', 0, 0, 0.75, 'ceramic');
  function china(g) {
    const n = g.attributes.position.count;
    g.setAttribute('partId', new T.Uint16BufferAttribute(new Uint16Array(n).fill(1), 1));
    g.setAttribute('outside', new T.Uint8BufferAttribute(new Uint8Array(n).fill(1), 1));
    g.computeBoundingBox();
    return g;
  }
  bowl.mesh.geometry = china(new T.BoxGeometry(0.42, 0.36, 0.24));
  bowl.size.set(0.42, 0.36, 0.24);
  bowl.box.setFromCenterAndSize(bowl.center, bowl.size);
  bowl.cuts = Array.from({ length: 14 }, (_, i) =>
    china(new T.BoxGeometry(0.03, 0.36, 0.24).translate((i - 6.5) * 0.03, 0, 0)),
  );
  for (const p of [bowl, tank]) Object.assign(p, { apartment: true, study: 'toilet' });
  const { strike, save, restore, chips, structure } = await game(t, [bowl, tank]),
    full = save();
  const left = new T.Vector3(-0.204, 0.1, 0.12),
    right = new T.Vector3(0.204, 0.1, 0.12);
  const swing = (tool, localPoint, shard) =>
    strike(bowl, 'ceramic', { tool, localPoint, point: localPoint.clone().add(bowl.center), shard });
  const fixed = () => bowl.shards.filter((q) => !q.loose).length;
  const first = swing('axe', left);
  assert.ok(first.broken > 0 && fixed() > 0 && !bowl.loose && !tank.loose);
  assert.ok(!bowl.mesh.visible && bowl.shards[0].loose && !bowl.shards[13].loose);
  assert.ok(!chips.world.getRigidBody(bowl.handle).isEnabled());
  const one = save(),
    afterOne = fixed();
  const debris = strike(bowl, 'ceramic', {
    tool: 'axe',
    localPoint: left,
    point: new T.Vector3(-0.6, 0.03, 0.2),
    shard: 0,
  });
  assert.equal(debris.broken, 0);
  assert.equal(fixed(), afterOne);
  // The face of a wedged chip is still within a blade width of the lip.
  const wedged = strike(bowl, 'ceramic', {
    tool: 'axe',
    localPoint: left,
    point: new T.Vector3(-0.16, 0.35, 0.12),
    shard: 0,
  });
  assert.ok(wedged.broken > 0 && fixed() < afterOne && !tank.loose);
  restore(one);
  swing('axe', right, 13);
  assert.ok(bowl.shards[13].loose && fixed() < afterOne && fixed() > 0 && !tank.loose);
  const two = save(),
    afterTwo = fixed();
  swing('axe', left, 5);
  assert.ok(bowl.loose && tank.loose && !fixed());
  restore(two);
  assert.equal(fixed(), afterTwo);
  assert.ok(!bowl.loose && !tank.loose);
  restore(one);
  assert.equal(fixed(), afterOne);
  assert.ok(!bowl.shards[13].loose);
  restore(full);
  assert.ok(!bowl.shards && bowl.mesh.visible && !tank.loose && !structure.count);
  swing('mallet', right);
  assert.ok(bowl.shards[13].loose && fixed() && !tank.loose);
  swing('mallet', left, 0);
  assert.ok(bowl.loose && tank.loose && !fixed());
});

test('pillow, TV and monitor keep their own contact budgets across pieces and arbitrary IDs', async (t) => {
  const pillow = [0, 1].map((i) => piece(19, 'pillow', 'pillow', i, i, 1, 'fabric'));
  const tv = [0, 1].map((i) => piece(10, 'tv', 'display', i, i, 1, 'screen'));
  const monitor = [0, 1].map((i) => piece(4, 'monitor', 'display', i, i, 1, 'screen'));
  const prop = piece(8, 'prop', 'prop', 0, 2, 1, 'unknown');
  const { strike, structure } = await game(t, [...pillow, ...tv, ...monitor, prop]);
  assert.equal(strike(prop).broken, 1);
  assert.equal(structure.lightLevel, 1);
  assert.ok(structure.lit);
  assert.equal(strike(pillow[0]).broken, 0);
  assert.equal(strike(pillow[1]).broken, 2);
  for (const [pieces, n] of [
    [tv, 4],
    [monitor, 3],
  ]) {
    for (let i = 1; i <= n; i++) {
      const hit = strike(pieces[i % 2]);
      assert.equal(hit.broken, i === n ? 2 : 0);
      assert.equal(hit.electric, i === 2);
    }
  }
});

test('tearing off a bedside shade leaves the light on; the flex and bulb independently interrupt power', async (t) => {
  const parts = [
    ['body', 'ceramic'],
    ['shade', 'fabric'],
    ['shade', 'metal'],
    ['bulb', 'glass'],
    ['cord', 'plastic'],
  ].map(([role, kind], i) =>
    Object.assign(piece(17, 'lamp', role, 0, i * 0.17, 1, kind), { apartment: true, study: 'lamp' }),
  );
  const [base, shade, wire, bulb, cord] = parts;
  const { strike, structure, save, restore } = await game(t, parts);
  const axe = (p) => strike(p, p.kind, { tool: 'axe', study: p.study });
  assert.equal(axe(shade).broken, 0);
  assert.equal(axe(shade).broken, 2);
  assert.ok(shade.loose && wire.loose && structure.lit && !bulb.loose && !base.loose);
  const bare = save();
  assert.ok(axe(cord).electric && !structure.lit && !bulb.loose);
  assert.ok(!axe(bulb).electric);
  restore(bare);
  assert.ok(structure.lit && !cord.loose);
  assert.ok(axe(bulb).electric && !structure.lit && !base.loose && !cord.loose);
});

test('a row loses its own bulb and shade per hit; undo and the shared mount control the remaining lights', async (t) => {
  const rail = piece(8, 'lamp', 'socket', 0, 0, 2.2, 'metal'),
    wire = piece(8, 'lamp', 'hanger', 0, 0, 2.4, 'metal');
  const heads = [0, 1, 2].map((i) => [
    piece(8, 'lamp', 'pendant', i, i * 0.35, 2, 'metal'),
    piece(8, 'lamp', 'bulb', i, i * 0.35, 1.95, 'glass'),
  ]);
  const { strike, structure, save, restore } = await game(t, [rail, wire, ...heads.flat()]);
  const start = save();
  assert.equal(strike(heads[1][0]).broken, 2);
  assert.deepEqual(
    heads.map((group) => group.every((p) => p.loose)),
    [false, true, false],
  );
  assert.equal(structure.lightLevel, 2 / 3);
  const partial = save();
  assert.equal(strike(heads[0][1]).electric, true);
  assert.equal(structure.lightLevel, 1 / 3);
  assert.ok(!rail.loose && !wire.loose && !heads[2][0].loose);
  restore(partial);
  assert.equal(structure.lightLevel, 2 / 3);
  assert.equal(strike(wire).broken, 6);
  assert.equal(structure.lightLevel, 0);
  restore(start);
  assert.equal(structure.lightLevel, 1);
  assert.ok(heads.flat().every((p) => !p.loose));
  assert.equal(strike(rail).broken, 8);
  assert.equal(structure.lightLevel, 0);
});

function weaken(strike, p, count) {
  for (let i = 0; i < count; i++) {
    const hit = strike(p);
    assert.equal(hit.broken, 0, `${p.role} broke at stage ${hit.stage}`);
    assert.ok(!p.loose);
  }
}

test('a ball leaves the table intact, can be struck again and rewinds independently of the cloth', async (t) => {
  const top = piece(1, 'table', 'desk', 0, 0, 0.75),
    ball = piece(2, 'prop', 'ball', 0, 0, 0.85, 'plastic', 1);
  const { strike, structure, chips, save, restore } = await game(t, [top, ball]);
  const cloth = strike(top, 'fabric');
  assert.match(cloth.effect, /Felt/);
  assert.equal(cloth.broken, 0);
  assert.equal(strike(top, 'wood').stage, 1);
  const start = save(),
    hit = strike(ball);
  chips.emit(hit, 0);
  assert.equal(chips.size, 0);
  advance(structure, 6);
  assert.ok(chips.world.getRigidBody(ball.handle).translation().z < -0.1);
  assert.equal(structure.count, 1);
  assert.equal(strike(ball).broken, 0);
  assert.equal(structure.count, 1);
  restore(start);
  assert.equal(structure.count, 0);
  assert.ok(!ball.loose);
  assert.equal(strike(top, 'fabric').stage, 2);
  assert.equal(strike(ball).broken, 1);
});

test('loose bodies keep momentum; opposite edge hits produce opposite torque, a centre hit none', async (t) => {
  const prop = piece(42, 'prop', 'prop', 0, 0, 1, 'metal');
  const { strike, chips, save, restore } = await game(t, [prop]);
  const start = save(),
    body = () => chips.world.getRigidBody(prop.handle);
  const swing = (x) => strike(prop, 'metal', { point: prop.center.clone().add(new T.Vector3(x, 0, 0)) });
  swing(0);
  assert.ok(body().linvel().z < 0 && Math.abs(body().angvel().y) < 1e-5);
  body().setLinvel({ x: 1, y: -2, z: 0 }, true);
  swing(0);
  assert.ok(body().linvel().x > 0.99 && body().linvel().y < -1);
  restore(start);
  swing(0.05);
  const turn = body().angvel().y;
  restore(start);
  swing(-0.05);
  assert.ok(turn > 1 && Math.abs(turn + body().angvel().y) < 1e-5);
});

test('a flying ball can break another object at the actual contact, with all secondary damage reversible', async (t) => {
  const ball = piece(2, 'prop', 'ball', 0, 0, 1, 'plastic'),
    glass = piece(3, 'prop', 'prop', 0, 0, 1, 'glass');
  glass.center.z = -0.38;
  glass.box.setFromCenterAndSize(glass.center, glass.size);
  glass.fit.setPosition(glass.center);
  glass.mesh.matrix.copy(glass.fit);
  const { strike, structure, chips, save, restore } = await game(t, [ball, glass]);
  const start = save();
  strike(ball);
  advance(structure, 12);
  assert.ok(glass.loose && chips.size > 0);
  const end = structure.metrics().moves;
  restore(start);
  assert.ok(!glass.loose && !ball.loose && chips.size === 0);
  strike(ball);
  advance(structure, 12);
  assert.deepEqual(structure.metrics().moves, end);
  restore(start);
  strike(ball);
  const slow = chips.world.getRigidBody(ball.handle);
  slow.setGravityScale(0, true);
  slow.setLinvel({ x: 0, y: 0, z: -0.9 }, true);
  advance(structure, 21);
  assert.ok(slow.linvel().z > 0 && !glass.loose);
});

test('a ball on a recessed surface does not get ejected below the rim by the tabletop proxy', async (t) => {
  const desk = piece(5, 'table', 'desk', 0, 0, 0.73);
  desk.size.set(1.2, 0.14, 2);
  desk.box.setFromCenterAndSize(desk.center, desk.size);
  const ball = piece(9, 'prop', 'ball', 0, 0, 0.76, 'plastic', 5);
  ball.size.setScalar(0.06);
  ball.box.setFromCenterAndSize(ball.center, ball.size);
  const { strike, structure, chips } = await game(t, [desk, ball]);
  strike(ball);
  advance(structure, 11);
  const position = chips.world.getRigidBody(ball.handle).translation();
  assert.ok(position.z < -0.25 && position.z > -0.98);
  assert.ok(position.y > 0.748 && position.y < 0.8);
});

test('removing a reconstructed bearing releases its load; undo restores both bearing and power', async (t) => {
  const post = piece(42, 'composite', 'pedestal', 0, 0, 0.22, 'metal');
  const housing = piece(42, 'composite', 'housing', 0, 0, 0.58);
  const hanger = piece(25, 'lamp', 'hanger', 0, 1, 2.25, 'metal');
  const shade = piece(25, 'lamp', 'shade', 0, 1, 2, 'glass');
  const { strike, structure, save, restore } = await game(t, [housing, post, shade, hanger]);
  const initial = save();
  weaken(strike, post, 2);
  assert.equal(strike(post).broken, 2);
  assert.ok(housing.loose && post.loose && structure.lit);
  assert.equal(strike(hanger).broken, 2);
  assert.ok(hanger.loose && shade.loose && !structure.lit);
  restore(initial);
  assert.ok(structure.lit && ![post, housing, hanger, shade].some((p) => p.loose));
  assert.equal(strike(shade).broken, 1);
  assert.ok(!hanger.loose && !structure.lit);
});

test('speaker mesh tears without stuffing, moves with its case, then separates before either timber joint', async (t) => {
  const grille = piece(74, 'composite', 'grille', 0, 0, 0.85, 'fabric');
  const left = piece(74, 'composite', 'housing', 0, -0.08, 0.75),
    right = piece(74, 'composite', 'housing', 0, 0.08, 0.75);
  const insert = piece(74, 'composite', 'inset', 0, 0.21, 0.85, 'plastic');
  const { strike, structure, chips, save, restore } = await game(t, [grille, insert, left, right]);
  const fresh = save(),
    tear = strike(grille);
  assert.match(tear.effect, /torn/);
  assert.ok(!tear.broken && !tear.filling);
  chips.emit(tear, 0);
  assert.equal(chips.size, 0);
  assert.ok(chips.active(0.2) > 0);
  advance(structure, 20);
  assert.ok(grille.center.z < -0.01 && grille.center.z === right.center.z);
  const torn = save(),
    off = strike(grille);
  assert.equal(off.broken, 1);
  assert.ok(grille.loose && !off.filling);
  assert.ok(!left.loose && !right.loose && !insert.loose);
  chips.emit(off, 0.3);
  chips.emit(strike(grille), 0.6);
  assert.equal(chips.size, 0);
  const chip = strike(left);
  assert.equal(chip.stage, 1);
  assert.ok(chip.scatter > 0);
  assert.equal(strike(right).stage, 1);
  assert.equal(strike(left).broken, 0);
  assert.equal(strike(left).broken, 1);
  assert.ok(!right.loose && !insert.loose);
  assert.equal(strike(right).broken, 0);
  assert.equal(strike(right).broken, 2);
  assert.ok(right.loose && insert.loose);
  restore(torn);
  assert.ok(!grille.loose && grille.moved);
  assert.equal(strike(grille).broken, 1);
  assert.equal(strike(left).stage, 1);
  restore(fresh);
  assert.equal(structure.count, 0);
  assert.equal(grille.center.z, 0);
  assert.equal(strike(grille).broken, 0);
});

test('turntable covers crack first, hardware dents separately, and the last plinth carries the remaining fittings', async (t) => {
  for (const kind of ['glass', 'plastic']) {
    const lid = piece(70, 'composite', 'hood', 0, 0, 1.2, kind);
    const motor = piece(70, 'composite', 'hardware', 0, 0.09, 1.1, 'metal');
    const platter = piece(70, 'composite', 'hardware', 0, -0.09, 1.1, 'metal');
    const base = piece(70, 'composite', 'housing');
    const { strike, chips, save, restore } = await game(t, [base, motor, platter, lid]);
    const crack = strike(lid);
    assert.match(crack.effect, /cracked/);
    assert.equal(crack.broken, 0);
    assert.equal(strike(motor).stage, 1);
    const before = save();
    const off = strike(lid);
    assert.equal(off.broken, 1);
    assert.ok(lid.loose);
    chips.emit(off, 0);
    const debris = chips.snapshot().bodies;
    assert.ok(debris.length && debris.every((o) => o.kind === kind));
    assert.ok(!motor.loose && !platter.loose && !base.loose);
    assert.equal(strike(platter).stage, 1);
    assert.equal(strike(motor).broken, 0);
    assert.equal(strike(motor).broken, 1);
    assert.ok(motor.loose && !platter.loose);
    weaken(strike, base, 2);
    assert.equal(strike(base).broken, 2);
    assert.ok(platter.loose);
    restore(before);
    assert.ok(!lid.loose && !motor.loose);
    assert.equal(chips.size, 0);
    assert.equal(strike(lid).broken, 1);
    assert.equal(strike(motor).stage, 2);
  }
});

test('a tower shorts on the first breach only; neighbouring panels keep independent fasteners through undo', async (t) => {
  const panel = (x, kind) => piece(31, 'pc', 'case', 0, x, 1, kind);
  const a = panel(-0.16, 'metal'),
    b = panel(0, 'metal'),
    c = panel(0.16, 'plastic');
  const front = piece(31, 'pc', 'fascia', 0, 0, 1.1, 'plastic');
  const { strike, chips, save, restore } = await game(t, [a, b, c, front]);
  assert.match(strike(a).effect, /dented/);
  const other = strike(b);
  assert.equal(other.stage, 1);
  assert.ok(!other.electric && !other.broken);
  assert.equal(strike(a).broken, 0);
  const dented = save(),
    short = strike(a);
  assert.equal(short.broken, 1);
  assert.ok(short.electric);
  assert.ok(!c.loose && !b.loose && !front.loose);
  chips.emit(short, 0);
  assert.ok(chips.active(0.15) > 100);
  const open = save();
  assert.equal(strike(b).broken, 0);
  const panelOff = strike(b);
  assert.ok(!panelOff.electric && b.loose && !front.loose && !c.loose);
  weaken(strike, c, 2);
  assert.equal(strike(c).broken, 2);
  assert.ok(front.loose);
  restore(open);
  assert.ok(!strike(front).broken);
  assert.ok(!strike(front).electric && front.loose && !b.loose);
  restore(dented);
  assert.equal(chips.active(0.15), 0);
  assert.ok(strike(a).electric);
});

test('a fallen assembly sheds one joint without freezing or duplicating the surviving body', async (t) => {
  const table = piece(50, 'table', 'desk'),
    base = piece(21, 'composite', 'housing', 0, 0, 1.1, 'wood', 50);
  const lid = piece(21, 'composite', 'hood', 0, 0, 1.2, 'plastic', 50);
  const { strike, structure, save, restore, chips } = await game(t, [table, lid, base]);
  weaken(strike, table, 3);
  strike(table);
  advance(structure, 8);
  assert.ok(lid.free && base.free);
  assert.equal(strike(lid).broken, 0);
  const falling = save(),
    y = base.center.y;
  assert.equal(strike(lid).broken, 1);
  assert.ok(!lid.free && lid.loose && base.free);
  assert.equal(structure.free, 1);
  assert.ok(!chips.world.getRigidBody(base.handle).isEnabled());
  assert.ok(chips.world.getRigidBody(lid.handle).isDynamic());
  advance(structure, 7);
  assert.ok(base.center.y < y - 0.035);
  const partial = save();
  weaken(strike, base, 2);
  assert.equal(strike(base).broken, 1);
  assert.equal(structure.free, 0);
  assert.ok(base.loose);
  restore(partial);
  assert.ok(lid.loose && !lid.free && base.free);
  assert.equal(structure.free, 1);
  restore(falling);
  assert.ok(lid.free && base.free && !lid.loose);
  assert.equal(strike(lid).broken, 1);
});

test('a tumbling case passes point velocity and spin to an exiting cover and its shards across rewind', async (t) => {
  for (const split of [false, true]) {
    const table = piece(50, 'table', 'desk'),
      base = piece(21, 'composite', 'housing', 0, 0, 1.1, 'wood', 50);
    const lid = piece(21, 'composite', 'hood', 0, 0, 1.2, 'glass', 50);
    if (split) {
      const g = lid.mesh.geometry;
      for (const a of ['outside', 'partId'])
        g.setAttribute(a, new T.Uint8BufferAttribute(new Uint8Array(g.attributes.position.count).fill(1), 1));
      lid.cuts = [-0.035, 0.035].map((x) => new T.BoxGeometry(0.07, 0.08, 0.12).translate(x, 0, 0));
    }
    const { strike, structure, save, restore, chips } = await game(t, [table, lid, base]);
    weaken(strike, table, 3);
    strike(table);
    advance(structure, 5);
    strike(lid);
    const start = save(),
      handle = start[0].motion.moved.find(([g]) => g.id === lid.id)[2];
    const parent = () => chips.world.getRigidBody(handle);
    function release() {
      strike(lid);
      return (lid.shards ?? [lid]).map((p) => {
        const b = chips.world.getRigidBody(p.handle);
        return [b.worldCom(), b.linvel(), b.angvel()].map((v) => new T.Vector3().copy(v));
      });
    }
    parent().setLinvel({ x: 0, y: 0, z: 0 }, true);
    parent().setAngvel({ x: 0, y: 0, z: 0 }, true);
    const still = release();
    restore(start);
    const spin = new T.Vector3(1, 2, 3);
    parent().setLinvel({ x: 0.8, y: -1.7, z: 0.5 }, true);
    parent().setAngvel(spin, true);
    const expected = still.map(([center]) => parent().velocityAtPoint(center));
    const flying = save(),
      moving = release();
    assert.equal(moving.length, split ? 2 : 1);
    for (const [i, [, v, w]] of moving.entries()) {
      assert.ok(v.clone().sub(still[i][1]).distanceTo(expected[i]) < 1e-5);
      assert.ok(w.clone().sub(still[i][2]).distanceTo(spin) < 1e-5);
    }
    advance(structure, 5);
    const end = structure.metrics().moves;
    restore(flying);
    assert.deepEqual(release(), moving);
    advance(structure, 5);
    assert.deepEqual(structure.metrics().moves, end);
  }
});

test('shoving and then removing the desk carries only attached components of the opened case', async (t) => {
  const desk = piece(61, 'table', 'desk', 0, 0, 0.52);
  const cover = piece(10, 'composite', 'hood', 0, 0, 0.82, 'glass', 61);
  const deck = piece(10, 'composite', 'housing', 0, 0, 0.62, 'wood', 61);
  const dial = piece(10, 'composite', 'hardware', 0, 0, 0.72, 'metal', 61);
  const { strike, structure, chips, save, restore } = await game(t, [desk, cover, deck, dial]);
  strike(cover);
  strike(cover);
  strike(desk);
  advance(structure, 21);
  const loose = () => chips.world.getRigidBody(cover.handle);
  assert.ok(desk.center.z < -0.02 && deck.center.z === desk.center.z && deck.center.z === dial.center.z);
  assert.ok(loose().isDynamic() && loose().translation().z < deck.center.z - 0.15);
  const opened = save();
  strike(desk);
  strike(desk);
  strike(desk);
  assert.ok(deck.free && dial.free && !cover.free && loose().isEnabled());
  assert.equal(structure.free, 1);
  assert.equal(strike(dial).stage, 1);
  restore(opened);
  assert.ok(!deck.free && !dial.free && cover.loose && loose().isDynamic());
});

test('removing the nearer lamp in photo mode exposes the shade behind it, not a hole through the row', () => {
  const near = piece(1, 'lamp', 'pendant', 0, 0, 1, 'metal'),
    far = piece(1, 'lamp', 'pendant', 1, 0, 1, 'metal');
  const camera = new T.PerspectiveCamera(T.MathUtils.radToDeg(2 * Math.atan(500 / 800)), 1.6, 0.022, 30);
  camera.position.set(0, 1, 1.6);
  camera.updateMatrixWorld();
  const atlas = new Uint8Array(1600 * 1000 * 4);
  atlas.set([1, 1, 1, 122], (500 * 1600 + 800) * 4);
  const room = {
    atlas,
    parts: [null, near, far],
    selected: [far.mesh],
    fallen: [],
    originalView: camera.matrixWorldInverse,
    colors: ['unknown', 'metal'],
    lens: 800,
    depthStep: 1 / 80,
  };
  near.index = 1;
  far.index = 2;
  far.mesh.matrix.setPosition(0, 1, -0.4);
  far.mesh.updateMatrixWorld(true);
  far.mesh.userData.part = far;
  const n = far.mesh.geometry.attributes.position.count;
  far.mesh.geometry.setAttribute('outside', new T.Uint8BufferAttribute(new Uint8Array(n).fill(1), 1));
  near.field = far.field = -1;
  near.toRoom = camera.matrixWorld;
  far.fromModel = camera.matrixWorldInverse.clone().multiply(far.mesh.matrix);
  const picker = createPicker(room, camera, [{ rect: [740, 440, 860, 560] }]);
  assert.equal(picker.at(0.5, 0.5, 'photo').bay, 0);
  near.loose = true;
  const revealed = picker.at(0.5, 0.5, 'photo');
  assert.equal(revealed.bay, 1);
  assert.equal(revealed.kind, 'metal');
  assert.equal(revealed.unmapped, true);
});

test('both cameras hit the actual shell, then pick its moving cut fragments instead of the original photo', async (t) => {
  const lid = piece(1, 'composite', 'hood', 0, 0, 1, 'plastic');
  const base = piece(1, 'composite', 'housing', 0, 0, 0.9);
  const { strike, structure, fallen, save, restore } = await game(t, [lid, base]);
  const camera = new T.PerspectiveCamera(T.MathUtils.radToDeg(2 * Math.atan(500 / 800)), 1.6, 0.022, 30);
  camera.position.set(0, 1, 1.6);
  camera.updateMatrixWorld();
  const g = lid.mesh.geometry,
    n = g.attributes.position.count;
  for (const a of ['outside', 'partId'])
    g.setAttribute(a, new T.Uint8BufferAttribute(new Uint8Array(n).fill(1), 1));
  lid.axis = 0;
  lid.mesh.userData.part = lid;
  lid.mesh.updateMatrixWorld(true);
  lid.field = -1;
  lid.fromModel = camera.matrixWorldInverse.clone().multiply(lid.fit);
  lid.toRoom = camera.matrixWorld;
  const atlas = new Uint8Array(1600 * 1000 * 4);
  atlas.set([1, 1, 1, 122], (500 * 1600 + 800) * 4);
  const room = {
    atlas,
    parts: [null, lid, base],
    selected: [lid.mesh],
    fallen,
    originalView: camera.matrixWorldInverse,
    colors: ['unknown', 'wood', 'plastic'],
    lens: 800,
    depthStep: 1 / 80,
  };
  const picker = createPicker(room, camera, [{ rect: [740, 440, 860, 560] }]);
  const front = (mode) => picker.at(0.5, 0.5, mode);
  assert.equal(front('photo').kind, 'plastic');
  assert.equal(front('room').kind, 'plastic');
  const first = strike(lid, 'plastic', front('photo'));
  assert.equal(first.broken, 0);
  const cracked = save(),
    split = strike(lid, 'plastic', front('room'));
  assert.ok(split.broken >= 2 && !base.loose);
  advance(structure, 7);
  room.selected = fallen;
  for (const mesh of fallen) mesh.updateMatrixWorld();
  const mesh = fallen[0],
    uv = mesh.geometry.boundingBox.getCenter(new T.Vector3()).applyMatrix4(mesh.matrixWorld).project(camera);
  for (const mode of ['photo', 'room', 'walk']) {
    const contact = picker.at(0.5 + 0.5 * uv.x, 0.5 - 0.5 * uv.y, mode);
    assert.equal(contact.kind, 'plastic');
    assert.equal(contact.piece, lid.index);
    assert.ok(lid.shards[contact.shard]);
    assert.equal(stageKey(contact), stageKey(first));
  }
  restore(cracked);
  assert.ok(!lid.loose && !lid.shards);
  assert.equal(front('photo').kind, 'plastic');
});

test('an obscured fabric top stays fabric from above, but not on the wooden edge or an open cut', () => {
  const desk = piece(1, 'table', 'desk'),
    { mesh } = desk;
  mesh.geometry.applyMatrix4(desk.fit);
  mesh.matrix.identity();
  mesh.updateMatrixWorld();
  const outside = new T.Uint8BufferAttribute(
    new Uint8Array(mesh.geometry.attributes.position.count).fill(1),
    1,
  );
  mesh.geometry.setAttribute('outside', outside);
  Object.assign(desk, {
    clothHeight: 1.05,
    field: -1,
    index: 1,
    axis: 0,
    fromModel: new T.Matrix4().makeTranslation(0, -1, -2),
  });
  mesh.userData.part = desk;
  const camera = new T.PerspectiveCamera(68, 1.6, 0.022, 30);
  const picker = createPicker(
    {
      atlas: new Uint8Array(1600 * 1000 * 4),
      selected: [mesh],
      colors: ['unknown', 'wood', 'fabric'],
      lens: 800,
      depthStep: 1 / 32,
    },
    camera,
    [{ rect: [100, 300, 1100, 730] }],
  );
  function aim(y, z) {
    camera.position.set(0, y, z);
    camera.lookAt(0, 1, 0);
    camera.updateMatrixWorld();
    return picker.at(0.5, 0.5, 'walk');
  }
  assert.equal(aim(2, 0.05).kind, 'fabric');
  assert.equal(aim(1, 1).kind, 'wood');
  outside.array.fill(0);
  assert.equal(aim(2, 0.05).kind, 'wood');
});

test('a desk holds its monitor until the top fails, independently of the ledge and next bay', async (t) => {
  const desk = piece(72, 'shelf', 'desk', 5),
    board = piece(72, 'shelf', 'board', 5, 0, 1.45);
  const side = piece(72, 'shelf', 'desk', 6, 1),
    base = piece(72, 'shelf', 'base', 6, 1, 0.2);
  const display = piece(22, 'monitor', 'display', 0, 0, 1.4, 'screen', 72);
  const stand = piece(22, 'monitor', 'stand', 0, 0, 1.1, 'plastic', 72);
  const tray = piece(48, 'prop', 'prop', 0, 0, 1.55, 'metal', 22);
  const cup = piece(61, 'prop', 'prop', 0, 0, 1.65, 'glass', 48);
  const book = piece(14, 'prop', 'prop', 0, 0, 1.55, 'paper', 72);
  const orphan = piece(21, 'prop', 'prop', 0, 0, 1.1, 'plastic', 99);
  const { strike, structure } = await game(t, [
    cup,
    tray,
    book,
    orphan,
    display,
    stand,
    side,
    base,
    board,
    desk,
  ]);
  weaken(strike, desk, 3);
  assert.ok(!display.loose && !tray.loose && !cup.loose);
  assert.equal(strike(desk).broken, 1);
  assert.ok(desk.loose && [display, stand, tray, cup].every((p) => p.free && !p.loose));
  assert.equal(structure.free, 3);
  advance(structure, 5);
  assert.ok(Math.abs(display.center.distanceTo(stand.center) - 0.3) < 1e-5);
  assert.ok([board, book, orphan, side, base].every((p) => !p.loose && !p.free));
  weaken(strike, side, 3);
  assert.equal(strike(side).broken, 1);
  weaken(strike, base, 4);
  assert.equal(strike(base).broken, 1);
  assert.ok(!board.loose && !book.loose && !book.free);
});

test('a door owns the entire nearest aperture, not the panel with its bay number', async (t) => {
  const part = (role, bay, x, y) => piece(92, 'cabinet', role, bay, x, y, role === 'pane' ? 'glass' : 'wood');
  const lower = part('lower', 7, 1, 0.5),
    door = part('door', 7, 1, 1.5),
    other = part('door', 3, 0, 1.5);
  const a = part('pane', 3, 0.43, 1.5),
    b = part('pane', 3, 0.95, 1.5),
    c = part('pane', 7, 0, 1.5);
  const { strike } = await game(t, [lower, door, other, a, b, c]);
  assert.equal(strike(c).broken, 0);
  weaken(strike, door, 2);
  assert.equal(strike(door).broken, 3);
  assert.ok(a.loose && b.loose && !c.loose && !lower.loose && !other.loose);
  assert.equal(strike(c).broken, 1);
  assert.ok(!other.loose);
});

test('three stocked bays lose local joints in stages, including the board nearest a broken brace', async (t) => {
  const banks = [-1, 0, 1].map((x, i) =>
    ['upright', 'board', 'board', 'back', 'base', 'desk'].map((role, j) =>
      piece(18, 'shelf', role, i * 3, x, [1.5, 1.54, 2.2, 1.35, 0.1, 0.7][j]),
    ),
  );
  const { strike, structure } = await game(t, banks.flat());
  for (const [i, [brace, near, far, back]] of banks.entries()) {
    weaken(strike, brace, 4);
    weaken(strike, back, 2);
    assert.equal(strike(brace).broken, 2);
    assert.ok(near.loose && !far.loose && !back.loose);
    assert.equal(strike(back).broken, 0);
    assert.equal(strike(back).broken, 4);
    assert.equal(structure.count, (i + 1) * 6);
  }
  assert.ok(banks.flat().every((p) => p.loose));
});

test('quilt damage stays local; breaking one rail drops its layers but not the adjacent bed or headboard', async (t) => {
  const bays = [0, 1].map((i) =>
    ['rail', 'mattress', 'quilt', 'drape'].map((role, j) =>
      piece(52, 'bed', role, i, i, 0.22 + 0.13 * j, j ? 'fabric' : 'wood'),
    ),
  );
  const back = piece(52, 'bed', 'headboard', 0, 0, 0.9);
  const { strike, save, restore, structure } = await game(t, [back, ...bays.flat()]);
  const [rail, padding, quilt, drape] = bays[0];
  const first = strike(quilt),
    second = strike(quilt);
  assert.ok(first.filling && second.filling && second.scatter > first.scatter && !second.broken);
  assert.equal(strike(drape).stage, 1);
  const before = save();
  assert.equal(strike(quilt).broken, 1);
  assert.ok(!padding.loose && !rail.loose && !drape.loose);
  weaken(strike, rail, 3);
  assert.equal(strike(rail).broken, 3);
  assert.ok(!back.loose && bays[1].every((q) => !q.loose));
  restore(before);
  assert.equal(structure.count, 0);
  assert.equal(strike(quilt).broken, 1);
  weaken(strike, padding, 3);
  assert.equal(strike(padding).broken, 2);
  assert.ok(!rail.loose && !back.loose && bays[1].every((q) => !q.loose));
});

test('torn cushions expose a rail; breaking the next section only pulls the bare rail with it', async (t) => {
  const bays = [12, 16, 20, 24, 28].map((bay, i) =>
    ['frame', 'seat', 'padding'].map((role, j) =>
      piece(7, 'sofa', role, bay, i - 2, 0.25 + 0.2 * j, j ? 'fabric' : 'wood'),
    ),
  );
  const { strike, structure, save, restore, chips } = await game(t, bays.flat());
  const [rail, seat, pad] = bays[0];
  assert.equal(strike(rail).broken, 0);
  const stages = [strike(seat), strike(seat), strike(seat)];
  assert.ok(stages.every((h) => h.filling && !h.broken));
  assert.ok(stages[0].scatter < stages[1].scatter && stages[1].scatter < stages[2].scatter);
  const before = save(),
    torn = strike(seat);
  assert.equal(torn.broken, 1);
  assert.ok(torn.filling && seat.loose);
  chips.emit(torn, 0);
  structure.step();
  structure.draw();
  assert.ok(chips.size > 0 && chips.active(0.2) > 0);
  restore(before);
  assert.equal(chips.size, 0);
  assert.equal(structure.count, 0);
  assert.ok(!seat.loose && seat.mesh.matrix.equals(seat.fit));
  assert.deepEqual(strike(seat), torn);
  assert.equal(strike(seat).broken, 0); // already detached: move it, don't advance the seam
  weaken(strike, pad, 2);
  assert.equal(strike(pad).broken, 1);
  assert.ok(!rail.loose);
  const [next, nextSeat] = bays[1];
  weaken(strike, nextSeat, 3);
  assert.equal(strike(nextSeat).broken, 1);
  weaken(strike, next, 2);
  assert.equal(strike(next).broken, 3);
  assert.ok(
    rail.loose &&
      bays
        .slice(2)
        .flat()
        .every((p) => !p.loose),
  );
  for (const [frame] of bays.slice(2)) {
    weaken(strike, frame, 3);
    assert.equal(strike(frame).broken, 3);
  }
  assert.equal(structure.count, 15);
});

test('the camera reads only its own exterior; metal lamps and distant screens keep their material', () => {
  const model = new T.PlaneGeometry(1, 1),
    outside = new T.Uint8BufferAttribute([1, 1, 1, 1], 1);
  model.setAttribute('outside', outside);
  const mesh = new T.Mesh(model);
  mesh.position.z = -12;
  mesh.updateMatrixWorld();
  const camera = new T.PerspectiveCamera(60, 1.6, 0.022, 30);
  const lamp = {
    id: 1,
    index: 2,
    field: -1,
    kind: 'metal',
    role: 'shade',
    profile: 'lamp',
    fromModel: mesh.matrixWorld,
  };
  mesh.userData.part = lamp;
  const atlas = new Uint8Array(1600 * 1000 * 4),
    center = (500 * 1600 + 800) * 4;
  const room = {
    parts: [null, null, lamp],
    atlas,
    selected: [mesh],
    colors: ['unknown', 'metal', 'screen'],
    depthStep: 0.05,
    lens: 800,
  };
  const picker = createPicker(room, camera, [{ rect: [745, 445, 855, 555] }]);
  const at = () => picker.at(0.5, 0.5, 'room');
  atlas.set([1, 1, 2, 240], center);
  assert.equal(at().kind, 'metal');
  Object.assign(lamp, { role: 'display', profile: 'monitor', kind: 'screen' });
  atlas[center + 1] = 2;
  assert.equal(at().kind, 'screen');
  atlas[center + 2] = 1;
  assert.equal(at().kind, 'plastic');
  assert.ok(at().unmapped);
  atlas[center + 2] = 2;
  outside.array.fill(0);
  assert.equal(at().kind, 'plastic');
  assert.ok(at().unmapped);
});

test('lighting counts sources, not shards, and restores after a parent falls', async (t) => {
  const lamp = [piece(53, 'lamp', 'socket'), piece(53, 'lamp', 'shade'), piece(53, 'lamp', 'shade')];
  const top = piece(12, 'table', 'desk'),
    second = piece(20, 'lamp', 'socket', 0, 0, 1.1, 'metal', 12);
  const { strike, structure, save, restore, fallen } = await game(t, [top, second, ...lamp]);
  const all = save();
  assert.equal(structure.lightLevel, 1);
  const first = strike(lamp[1]);
  assert.equal(first.broken, 2);
  assert.ok(first.electric);
  assert.equal(structure.lightLevel, 0.5);
  assert.ok(structure.lit);
  const half = save();
  assert.equal(strike(lamp[0]).broken, 1);
  assert.equal(structure.lightLevel, 0.5);
  weaken(strike, top, 3);
  assert.equal(structure.lightLevel, 0.5);
  assert.equal(strike(top).broken, 1);
  assert.ok(second.free);
  assert.equal(structure.lightLevel, 0);
  assert.ok(!structure.lit);
  restore(half);
  assert.equal(structure.lightLevel, 0.5);
  assert.equal(fallen.length, 2);
  assert.ok(strike(second).electric);
  assert.ok(!structure.lit);
  restore(all);
  assert.equal(structure.lightLevel, 1);
  assert.equal(fallen.length, 0);
});

test('chairs without a central seat, missing printer trays, and independent glass props stay usable', async (t) => {
  const arm = piece(39, 'chair', 'arm'),
    leg = piece(39, 'chair', 'leg');
  const printer = piece(6, 'printer', 'case'),
    glass = piece(25, 'prop', 'prop', 0, 0, 1, 'glass');
  const { strike } = await game(t, [arm, leg, printer, glass]);
  weaken(strike, arm, 2);
  assert.equal(strike(arm).broken, 1);
  assert.ok(!leg.loose);
  assert.equal(strike(printer).paper, false);
  assert.equal(strike(printer).broken, 1);
  assert.equal(strike(glass).broken, 0);
  assert.equal(strike(glass).broken, 1);
});

test('upholstery opens locally before a chair section tears off; feet still break as timber', async (t) => {
  const back = piece(31, 'chair', 'back', 1, 0, 1, 'fabric');
  const arm = piece(31, 'chair', 'arm', 1, 0.4, 0.7, 'fabric');
  const foot = piece(31, 'chair', 'leg', 1, 0.4, 0.2);
  const { strike, save, restore } = await game(t, [back, arm, foot]);
  const first = strike(back);
  assert.ok(first.filling);
  assert.equal(first.broken, 0);
  const torn = save();
  assert.equal(strike(arm).broken, 0);
  assert.equal(strike(back).broken, 0);
  assert.equal(strike(back).broken, 1);
  assert.ok(back.loose && !arm.loose && !foot.loose);
  restore(torn);
  weaken(strike, foot, 3);
  assert.equal(strike(foot).broken, 1);
  assert.ok(foot.loose && !arm.loose && !back.loose);
});

test('a timber chair sheds the struck rail and nearest spindle before losing support', async (t) => {
  const chair = (role, x) => piece(5, 'chair', role, 0, x);
  const rail = chair('crest', -0.3),
    near = chair('spindle', -0.2),
    far = chair('spindle', 0.3);
  const legs = [-0.4, -0.2, 0.2, 0.4].map((x) => chair('leg', x)),
    seat = chair('seat', 0);
  const { strike, save, restore, structure } = await game(t, [rail, near, far, ...legs, seat]);
  weaken(strike, rail, 3);
  const dented = save();
  assert.equal(strike(rail).broken, 2);
  assert.ok(near.loose && !far.loose && !seat.loose && legs.every((p) => !p.loose));
  restore(dented);
  assert.equal(strike(rail).broken, 2);
  for (const leg of legs.slice(0, 3)) {
    weaken(strike, leg, 3);
    strike(leg);
    assert.ok(seat.free && !seat.loose);
  }
  assert.equal(structure.count, 5);
  weaken(strike, seat, 3);
  assert.equal(strike(seat).broken, 3);
  assert.equal(structure.free, 0);
  assert.equal(structure.count, 8);
});

test('a plaster partition and window can break without opening the outer wall or floor', async (t) => {
  const section = (id, role, kind, partition = false) =>
    Object.assign(piece(id, 'architecture', role, 0, id * 0.4, 1, kind), { partition, apartment: true });
  const inner = section(1, 'wall', 'ceramic', true),
    wall = section(2, 'wall', 'ceramic');
  const glass = section(3, 'window', 'glass'),
    floor = section(4, 'tile', 'wood');
  const { strike, save, restore } = await game(t, [inner, wall, glass, floor]);
  weaken(strike, wall, 6);
  weaken(strike, floor, 6);
  weaken(strike, inner, 3);
  weaken(strike, glass, 1);
  const cracked = save();
  assert.equal(strike(inner).broken, 1);
  assert.equal(strike(glass).broken, 1);
  assert.ok(!wall.loose && !floor.loose);
  restore(cracked);
  assert.ok(!inner.loose && !glass.loose);
  assert.equal(strike(inner).broken, 1);
});

test('a recessed window releases free glass into the room, then rewinds to the cracked sheet', async (t) => {
  const scene = new T.Scene(),
    box = [-2.2, 2.2, -4, 4, 2.8],
    fallen = [];
  const pane = Object.assign(piece(1, 'architecture', 'window', 0, -2.365, 1.688, 'glass'), {
    apartment: true,
    index: 1,
  });
  pane.size.set(0.006, 1.395, 0.82);
  pane.box.setFromCenterAndSize(pane.center, pane.size);
  pane.mesh.matrix.identity();
  pane.fit.identity();
  const g = (pane.mesh.geometry = new T.BoxGeometry(...pane.size.toArray()).translate(
    ...pane.center.toArray(),
  ));
  g.computeBoundingBox();
  for (const name of ['outside', 'partId'])
    g.setAttribute(name, new T.Uint8BufferAttribute(new Uint8Array(24).fill(1), 1));
  const windows = [pane],
    chips = await debris(scene, box, null, null, windows);
  t.after(() => chips.world.free());
  const room = {
    parts: [null, pane],
    byId: new Map([[1, windows]]),
    fallen,
    box,
    windows,
    refresh: () => scene.updateMatrixWorld(true),
  };
  scene.add(pane.mesh);
  const structure = createStructure(scene, room, chips);
  const strike = (stage, shard) => {
    const point = pane.center.clone().add(new T.Vector3(0.003, 0.04, 0.09));
    const h = {
      id: 1,
      piece: 1,
      role: 'window',
      profile: 'architecture',
      kind: 'glass',
      seed: 123 + stage,
      shard,
      nx: 1,
      nz: 0,
      point,
      localPoint: point,
      localNormal: new T.Vector3(1, 0, 0),
      stage,
    };
    structure.strike(h);
    return h.broken;
  };
  assert.equal(strike(1), 0);
  const state = structure.snapshot();
  const released = strike(2);
  assert.equal(fallen.length, released);
  const fixed = pane.shards.filter((s) => !s.loose);
  assert.ok(fixed.length >= 3 && released > fixed.length);
  const edge = fixed[0],
    slot = pane.shards.indexOf(edge);
  const mounted = edge.mesh.matrix.clone();
  advance(structure, 24);
  assert.ok(edge.mesh.matrix.equals(mounted));
  const moved = pane.shards
    .filter((s) => s.loose)
    .map((s) => chips.world.getRigidBody(s.handle).translation());
  assert.ok(moved.filter((v) => v.x > box[0]).length > 8, 'shards tumble out of the recess');
  assert.ok(moved.every((v) => v.x > -2.45 && v.x < -0.2 && v.y > 0 && v.y < 2.8));
  const broken = structure.snapshot();
  assert.equal(strike(3, slot), 1);
  advance(structure, 6);
  structure.draw();
  assert.ok(!edge.mesh.matrix.equals(mounted) && chips.world.getRigidBody(edge.handle).isDynamic());
  structure.restore(broken);
  assert.ok(
    edge.mesh.matrix.equals(mounted) && !edge.loose && chips.world.getRigidBody(edge.handle).isFixed(),
  );
  assert.equal(structure.count, released);
  structure.restore(state);
  assert.equal(fallen.length, 0);
  assert.equal(structure.count, 0);
  assert.ok(!pane.loose);
  assert.equal(strike(2), released);
});

test('a plank breaks locally, keeps two fixed ends and allows lifting and undoing either end', async (t) => {
  const plank = Object.assign(piece(1, 'architecture', 'tile', 0, 0, -0.011, 'wood'), {
    axis: 0,
    apartment: true,
  });
  plank.size.set(1.45, 0.022, 0.188);
  plank.box.setFromCenterAndSize(plank.center, plank.size);
  plank.fit.identity();
  plank.mesh.matrix.identity();
  const g = (plank.mesh.geometry = new T.BoxGeometry(1.45, 0.022, 0.188).translate(0, -0.011, 0));
  for (const key of ['partId', 'outside'])
    g.setAttribute(key, new T.Uint8BufferAttribute(new Uint8Array(24).fill(1), 1));
  g.computeBoundingBox();
  const { strike, save, restore, structure, chips } = await game(t, [plank]);
  const history = [];
  function tap(x, shard) {
    const point = new T.Vector3(x, 0, 0);
    const h = { piece: 1, point, localPoint: point, seed: 41 + history.length, shard };
    h.timber = timberContact(plank, h, history);
    const result = strike(plank, 'wood', h);
    history.push(result);
    return result;
  }
  assert.equal(tap(-0.22).stage, 1);
  assert.equal(tap(0.4).stage, 1);
  const intact = save(),
    raised = tap(-0.18);
  assert.equal(raised.stage, 2);
  assert.equal(raised.broken, 0);
  const wedged = plank.shards;
  assert.ok(!plank.loose && !plank.mesh.visible && !chips.world.getRigidBody(plank.handle).isEnabled());
  assert.ok(wedged.every((s) => chips.world.getRigidBody(s.handle).isFixed()));
  const [left, strip, , right] = wedged.map((s) => s.mesh.geometry.boundingBox);
  assert.ok(strip.max.y > 0.06 && left.max.y > 0.02 && right.max.y > 0.02);
  assert.ok(left.min.y < -0.021 && right.min.y < -0.021, 'far ends still bedded');
  const scored = save();
  assert.equal(tap(-0.22).broken, 2);
  assert.equal(plank.shards, wedged, 'same pried pieces become dynamic');
  advance(structure, 8);
  const bodies = plank.shards.map((s) => chips.world.getRigidBody(s.handle));
  assert.ok(bodies[0].isFixed() && bodies[3].isFixed());
  assert.ok(bodies[1].translation().y > 0.035 && bodies[2].translation().y > 0.035);
  const split = save();
  for (const i of [0, 3]) {
    assert.equal(tap(i ? 0.48 : -0.53, i).broken, 1);
    assert.equal(structure.count, 3);
    advance(structure, 12);
    restore(split);
    assert.equal(structure.count, 2);
    assert.ok(chips.world.getRigidBody(plank.shards[i].handle).isFixed());
  }
  restore(scored);
  assert.equal(structure.count, 0);
  assert.ok(!plank.loose);
  assert.ok(wedged.every((s) => !s.loose && chips.world.getRigidBody(s.handle).isFixed()));
  assert.equal(tap(strip.max.x, 1).broken, 2, 'a raised tip remembers its own weak point');
  restore(intact);
  assert.ok(!plank.shards && !plank.loose && plank.mesh.visible);
  assert.ok(chips.world.getRigidBody(plank.handle).isEnabled());
});

function panel(id, role, kind, size, center) {
  const p = piece(id, role === 'tile' ? 'architecture' : 'prop', role, 0, center[0], center[1], kind);
  p.apartment = true;
  p.size.fromArray(size);
  p.center.fromArray(center);
  p.box.setFromCenterAndSize(p.center, p.size);
  p.mesh.matrix.identity();
  p.fit.identity();
  const g = (p.mesh.geometry = new T.BoxGeometry(...size).translate(...center));
  for (const key of ['outside', 'partId'])
    g.setAttribute(key, new T.Uint8BufferAttribute(new Uint8Array(24).fill(1), 1));
  g.computeBoundingBox();
  return p;
}

test('a metal bed rail bends before coming off and never releases the mattress', async (t) => {
  const rail = panel(1, 'rail', 'metal', [0.03, 0.04, 1.8], [0, 0.45, 0]);
  const pad = panel(1, 'mattress', 'fabric', [1.4, 0.21, 1.8], [0, 0.58, 0]);
  rail.profile = pad.profile = 'bed';
  const { strike, structure } = await game(t, [rail, pad]);
  assert.equal(strike(rail).effect, 'Metal dented');
  assert.equal(strike(rail).broken, 0);
  assert.equal(strike(rail).effect, 'Fitting torn off');
  assert.ok(rail.loose && !pad.loose);
  assert.equal(structure.count, 1);
});

test('terrazzo and wall tiles shed only the struck patch; the mortar and bonded perimeter rewind separately', async (t) => {
  for (const axis of [0, 1, 2]) {
    const size = new T.Vector3(0.69, 0.64, 0.73).setComponent(axis, 0.014);
    const tile = panel(1, 'tile', 'ceramic', size.toArray(), [0.6, axis === 1 ? 0.007 : 1, 0]);
    const { strike, save, restore, structure, chips } = await game(t, [tile]);
    const localNormal = new T.Vector3().setComponent(axis, axis === 1 ? 1 : -1);
    const point = tile.center.clone().addScaledVector(localNormal, 0.007);
    const tap = (shard) => strike(tile, 'ceramic', { point, localPoint: point, localNormal, shard });
    assert.equal(tap().broken, 0);
    assert.ok(!tile.backing && !tile.loose);
    const glazed = save();
    const free = tap().broken;
    assert.ok(free >= 4 && free < tile.shards.length);
    const bed = tile.backing;
    assert.ok(bed.parent && bed.userData.part === tile);
    assert.ok(new T.Vector3(0, 0, 1).applyQuaternion(bed.quaternion).dot(localNormal) > 0.99);
    for (const q of tile.shards)
      if (q.loose) {
        assert.ok(localNormal.dot(chips.world.getRigidBody(q.handle).linvel()) > 0.5);
        assert.ok(q.mesh.geometry.boundingBox.distanceToPoint(point) < 0.001);
      }
    const open = save(),
      edge = tile.shards.findIndex((q) => !q.loose);
    assert.equal(tap(bed.userData.shard).broken, 0);
    const { position } = bed.geometry.attributes;
    chipMortar(bed, new T.Vector3(0.06, 0.02, 0));
    assert.ok(position.array.some((v, i) => i % 3 === 2 && v < -0.001));
    assert.equal(position.getZ(0), 0);
    resetMortar(bed);
    assert.ok(position.array.every((v, i) => i % 3 !== 2 || v === 0));
    assert.equal(tap(edge).broken, 1);
    assert.equal(structure.count, free + 1);
    restore(open);
    assert.ok(!tile.shards[edge].loose && bed.parent);
    restore(glazed);
    assert.ok(!bed.parent && !tile.backing && !tile.loose && !tile.shards);
    assert.equal(structure.count, 0);
  }
});

test('a shower panel retains only channel glass, and knocking out one channel releases just its teeth', async (t) => {
  const screen = panel(1, 'showerScreen', 'glass', [0.009, 1.96, 0.89], [1, 1.08, 0]);
  const low = panel(1, 'channel', 'metal', [0.023, 0.02, 0.89], [1, 0.09, 0]);
  const high = panel(1, 'channel', 'metal', [0.023, 0.02, 0.89], [1, 2.07, 0]);
  const { strike, save, restore, structure } = await game(t, [low, screen, high]);
  const point = screen.center.clone();
  point.x -= 0.0045;
  const tap = (shard) =>
    strike(screen, 'glass', { point, localPoint: point, localNormal: new T.Vector3(-1, 0, 0), shard });
  strike(high);
  assert.equal(tap().broken, 0);
  const cracked = save(),
    free = tap().broken;
  assert.ok(free > 0 && !high.loose && !low.loose);
  const lower = screen.shards.filter((q) => q.rail === low),
    upper = screen.shards.filter((q) => q.rail === high);
  assert.ok(lower.length && upper.length);
  assert.equal(screen.shards.length, free + lower.length + upper.length);
  const split = save();
  assert.equal(tap(screen.shards.indexOf(lower[0])).broken, 1);
  restore(split);
  strike(high);
  strike(high);
  assert.ok(high.loose && upper.every((q) => q.loose) && lower.every((q) => !q.loose));
  assert.equal(structure.count, free + 1 + upper.length);
  restore(cracked);
  assert.ok(!screen.loose && !low.loose && !high.loose);
  assert.equal(tap().broken, free);
});

test('a broken worktop releases its load but leaves the underframe assembled', async (t) => {
  const desk = piece(8, 'table', 'desk', 0, 0, 0.75),
    leg = piece(8, 'table', 'leg', 0, 0.35, 0.37, 'metal');
  const rail = piece(8, 'table', 'rail', 0, -0.2, 0.53, 'metal'),
    mug = piece(9, 'prop', 'mug', 0, 0, 0.85, 'ceramic', 8);
  const { strike, save, restore } = await game(t, [desk, leg, rail, mug]);
  weaken(strike, desk, 3);
  const before = save();
  assert.equal(strike(desk).broken, 1);
  assert.ok(desk.loose && leg.free && rail.free && !rail.loose && mug.free && !mug.loose);
  restore(before);
  assert.ok(!desk.loose && !rail.free && !mug.free);
});

test('a bench tips on two adjacent feet, balances on a diagonal and rewinds with its load', async (t) => {
  function member(role, x, y, z, w, h, d) {
    const p = piece(9, 'chair', role, 0, x, y);
    p.center.z = z;
    p.size.set(w, h, d);
    p.box.setFromCenterAndSize(p.center, p.size);
    p.fit.setPosition(p.center);
    p.mesh.matrix.copy(p.fit);
    p.mesh.geometry = new T.BoxGeometry(w, h, d);
    return p;
  }
  const seat = member('seat', 0, 0.52, 0, 1.3, 0.08, 0.58);
  const legs = [-0.49, 0.49].flatMap((x) =>
    [-0.21, 0.21].map((z) => member('leg', x, 0.24, z, 0.08, 0.48, 0.08)),
  );
  const load = piece(12, 'prop', 'prop', 0, 0, 0.61, 'plastic', 9);
  const { strike, structure, save, restore } = await game(t, [seat, ...legs, load]);
  // Pre-weaken all joints while the frame is fixed. Knock each foot outwards:
  // an extra shove on a balancing seat or a prop wedged beneath it changes the result.
  for (const leg of legs) weaken(strike, leg, 3);
  const start = save();
  function snap(leg) {
    assert.equal(strike(leg, leg.kind, { nx: -Math.sign(leg.center.x), nz: 0 }).broken, 1);
  }
  snap(legs[0]);
  assert.ok(seat.free && load.free && !load.loose);
  const three = save();
  snap(legs[1]);
  advance(structure, 60);
  assert.ok(seat.center.y < 0.39 && seat.fit.elements[1] > 0.26, 'unsupported left side descends');
  assert.ok(!seat.loose && legs[2].free && legs[3].free);
  assert.ok(load.center.y < 0.54, 'load no longer hangs at the old seat height');
  const tipped = seat.fit.clone();
  restore(three);
  snap(legs[1]);
  advance(structure, 60);
  assert.ok(seat.fit.equals(tipped));
  restore(three);
  snap(legs[3]);
  advance(structure, 60);
  assert.ok(seat.center.y > 0.49 && seat.fit.elements[5] > 0.99, 'opposite feet span the centre');
  assert.ok(load.center.y > 0.55);
  restore(start);
  assert.ok(!seat.free && !load.free && legs.every((p) => !p.free && !p.loose));
  assert.equal(structure.free, 0);
  snap(legs[0]);
  snap(legs[1]);
  advance(structure, 60);
  assert.ok(seat.center.y < 0.39);
});

test('only a separated common rim sprouts fibres; its two sides follow different poses and undo together', () => {
  const scene = new T.Scene();
  const half = (index, x, sign) => {
    const g = new T.BoxGeometry(0.4, 0.24, 0.26).translate(x, 0, 0);
    const { normal } = g.attributes,
      outside = new Uint8Array(normal.count);
    for (let i = 0; i < outside.length; i++) outside[i] = Number(normal.getX(i) !== sign);
    g.setAttribute('outside', new T.BufferAttribute(outside, 1));
    return {
      index,
      kind: 'wood',
      buffer: [0, normal.count, g.index.count],
      mesh: new T.Mesh(g),
      fit: new T.Matrix4(),
    };
  };
  const left = half(1, -0.2, 1),
    right = half(2, 0.2, -1),
    remote = half(3, 2, 1);
  const fray = createFray(scene, new Map([[1, [left, right, remote]]]));
  const points = (changed = true) => {
    if (changed) fray.invalidate();
    fray.draw(true);
    const xs = [],
      m = new T.Matrix4();
    scene.traverseVisible((o) => {
      if (o.isInstancedMesh)
        for (let i = 0; i < o.count; i++) {
          o.getMatrixAt(i, m);
          xs.push(m.elements[12]);
        }
    });
    return xs;
  };
  remote.loose = true;
  assert.deepEqual(points(), []);
  right.loose = true;
  const origin = points();
  assert.ok(origin.length && origin.every((x) => Math.abs(x) < 0.025));
  right.mesh.matrix.makeTranslation(1, 0, 0);
  const xs = points(false);
  assert.ok(xs.some((x) => Math.abs(x - 1) < 0.025) && xs.some((x) => Math.abs(x) < 0.025));
  assert.ok(xs.every((x, i) => Math.abs(x - origin[i]) < 0.0001 || Math.abs(x - origin[i] - 1) < 0.0001));
  right.loose = false;
  assert.deepEqual(points(), []);
  right.loose = true;
  assert.deepEqual(points(), xs);
});

test('dense chip bursts retain CCD and sleeping chips restore the full rebound budget', async (t) => {
  const { chips } = await game(t, []);
  chips.emit({ point: new T.Vector3(0, 1, 0), kind: 'wood', scatter: 80, nx: 0, nz: 1, seed: 7 }, 0);
  const { bodies } = chips.snapshot();
  chips.step();
  assert.equal(chips.world.maxCcdSubsteps, 1);
  assert.ok(Math.abs(chips.world.timestep - 1 / 120) < 1e-8);
  for (const { handle } of bodies) {
    const body = chips.world.getRigidBody(handle);
    assert.ok(body.isCcdEnabled());
    body.sleep();
  }
  chips.step();
  assert.equal(chips.world.maxCcdSubsteps, 3);
});

test('walking moves sleeping chips and panels, not a fixed neighbour or a fragment beyond the body', async (t) => {
  const panel = piece(7, 'prop', 'board', 0, 0.04, 0.053),
    fixed = piece(8, 'table', 'support', 0, 0.1, 0.3);
  const { strike, chips, restore, save } = await game(t, [panel, fixed]);
  weaken(strike, panel, 1);
  strike(panel);
  const body = (h) => chips.world.getRigidBody(h);
  chips.emit({ point: new T.Vector3(0, 0.03, 0), kind: 'wood', scatter: 3, nx: 0, nz: 1, seed: 7 }, 0);
  const handles = chips.snapshot().bodies.map((o) => o.handle);
  for (const [h, x, y, z] of [
    [panel.handle, 0, 0.055, -0.17],
    [handles[0], 0.078, 0.017, -0.04],
    [handles[1], -0.55, 0.017, 0],
    [handles[2], 0, 1.9, -0.04],
  ]) {
    const b = body(h);
    b.setTranslation({ x, y, z }, true);
    b.sleep();
  }
  // Rapier wakes new bodies on their first ground contact. Settle the test pile after that step.
  chips.step();
  for (const h of [panel.handle, ...handles]) body(h).sleep();
  const state = save(),
    pos = new T.Vector3(0, 1.4, 0);
  const push = () => {
    chips.sweep(pos, 0, 0, 0.185);
    assert.ok(body(panel.handle).isSleeping() && body(handles[0]).isSleeping());
    chips.sweep(pos, 0, -0.03, 0.185);
    assert.ok(body(panel.handle).linvel().z < -0.4 && body(handles[0]).linvel().x > 0.2);
    assert.ok(body(handles[1]).isSleeping() && body(handles[2]).isSleeping());
    assert.ok(body(fixed.handle).isFixed());
    for (let i = 0; i < 8; i++) chips.step();
    assert.ok(body(panel.handle).translation().z < -0.23);
    assert.ok(body(handles[0]).translation().x > 0.12);
  };
  push();
  restore(state);
  push();
});

test('a ceramic fracture crosses the glaze before the solid pieces separate; undo restores the seam', async (t) => {
  const cup = [0, 1, 2].map((i) => piece(42, 'prop', 'shard', 0, i * 0.04, 1, 'ceramic'));
  const { strike, structure, save, restore, chips } = await game(t, cup);
  const first = strike(cup[2]);
  assert.equal(first.broken, 0);
  chips.emit(first, 0);
  const before = save();
  const second = strike(cup[0]);
  assert.equal(second.broken, 3);
  chips.emit(second, 0.5);
  structure.draw(0.6);
  assert.ok(chips.active(0.6) > 0);
  restore(before);
  assert.ok(cup.every((p) => !p.loose));
  assert.equal(chips.active(0.6), 0);
  assert.equal(strike(cup[1]).broken, 3);
});

function advance(structure, n, player) {
  for (let i = 0; i < n; i++) structure.step(player);
  structure.draw();
}

test('first impulse respects the whole object: keyboard, rolling chair, wood chair, monitor, low table, armchair, sofa', async (t) => {
  const items = [
    ['prop', 'prop', 'plastic', 'Tastatur'],
    ['chair', 'seat', 'plastic', 'Bürostuhl'],
    ['chair', 'seat', 'wood', 'Stuhl'],
    ['monitor', 'display', 'screen', 'Monitor'],
    ['table', 'desk', 'wood', 'Couchtisch'],
    ['chair', 'seat', 'fabric', 'Sessel'],
    ['sofa', 'padding', 'fabric', 'Sofa'],
  ].map(([profile, role, kind, label], i) =>
    Object.assign(piece(76 - i, profile, role, 0, -3.6 + i * 1.2, 1, kind), {
      label,
      keycaps: label === 'Tastatur',
    }),
  );
  const { strike, structure, chips, save, restore } = await game(t, items);
  const first = save(),
    initial = items.map((p) => p.center.clone());
  for (const p of items) {
    const hit = strike(p);
    assert.equal(hit.broken, 0);
    if (p.keycaps) chips.emit(hit, 0);
  }
  advance(structure, 4);
  const midway = save(),
    halfway = items[0].center.clone();
  assert.ok(midway[0].chips.bodies.filter((v) => v.keycap).length >= 2);
  advance(structure, 30);
  const distances = items.map((p, i) => p.center.distanceTo(initial[i]));
  const [keys, wheels, timber, monitor, coffee, seat, sofa] = distances;
  assert.ok(keys > 0.3 && keys > wheels && wheels > timber && timber > monitor && monitor > coffee);
  assert.ok(coffee > 0.025 && coffee < 0.08 && seat < 0.025 && seat > 0.005 && sofa === 0);
  for (const p of items) {
    assert.ok(p.center.distanceTo(chips.world.getRigidBody(p.handle).translation()) < 1e-5);
    assert.ok(p.center.distanceTo(p.box.getCenter(new T.Vector3())) < 1e-6);
    assert.ok(p.center.equals(new T.Vector3().setFromMatrixPosition(p.mesh.matrix)));
  }
  const finish = items[0].center.clone();
  assert.ok(strike(items[0]).broken);
  advance(structure, 3);
  restore(midway);
  assert.ok(items[0].center.equals(halfway));
  advance(structure, 30);
  assert.ok(items[0].center.equals(finish));
  restore(first);
  assert.deepEqual(structure.metrics().shifted, []);
  assert.ok(items.every((p, i) => p.center.equals(initial[i]) && !p.loose));
});

test('a moving table carries its contents; a keyboard that leaves the ledge falls without a phantom support', async (t) => {
  const desk = piece(23, 'table', 'desk', 0, 0, 0.7),
    tray = piece(81, 'prop', 'prop', 0, 0, 0.8, 'metal', 23);
  const keys = Object.assign(piece(80, 'prop', 'prop', 0, 0, 0.9, 'plastic', 81), { keycaps: true });
  const { strike, structure, save, restore } = await game(t, [desk, tray, keys]);
  const start = save();
  strike(desk);
  advance(structure, 30);
  assert.ok(desk.center.z < -0.04);
  assert.equal(keys.center.z, desk.center.z);
  assert.equal(tray.center.z, desk.center.z);
  strike(keys);
  advance(structure, 8);
  assert.ok(keys.free && !keys.loose);
  assert.equal(structure.free, 1);
  const mid = save();
  advance(structure, 80);
  const end = keys.center.clone();
  assert.ok(end.y < 0.15 && end.z < -0.3);
  weaken(strike, desk, 2);
  strike(desk);
  assert.ok(tray.free && !tray.loose && !keys.loose);
  restore(mid);
  advance(structure, 80);
  assert.ok(keys.center.distanceTo(end) < 1e-5);
  restore(start);
  assert.equal(structure.free, 0);
  assert.equal(keys.center.y, 0.9);
  assert.ok(!keys.free && !keys.moved && !keys.loose);
});

test('glass and ceramic leave a ledge intact, shatter on a hard landing and rewind through the fall', async (t) => {
  for (const kind of ['glass', 'ceramic']) {
    const desk = piece(41, 'table', 'desk', 0, 0, 0.73);
    const cup = piece(19, 'prop', 'prop', 0, 0, 0.83, kind, 41);
    const { structure, chips, strike, save, restore } = await game(t, [desk, cup]);
    const start = save();
    assert.equal(strike(cup).broken, 0);
    advance(structure, 13);
    assert.ok(cup.free && !cup.loose && cup.center.y > 0.48);
    const falling = save();
    advance(structure, 67);
    assert.ok(cup.loose && !cup.free && structure.free === 0 && structure.count === 1);
    assert.ok(chips.size > 0);
    const end = structure.metrics().moves[0];
    restore(falling);
    assert.ok(cup.free && !cup.loose && chips.size === 0);
    advance(structure, 67);
    assert.deepEqual(structure.metrics().moves[0], end);
    restore(start);
    assert.equal(structure.count, 0);
    assert.equal(chips.size, 0);
    assert.equal(cup.center.y, 0.83);
    assert.ok(!cup.moved && !cup.free && !cup.loose);
  }
});

test('a falling cup shatters on a raised hard surface, but not on upholstery', async (t) => {
  for (const kind of ['wood', 'fabric']) {
    const top = piece(1, 'table', 'desk', 0, 0, 1.5),
      cup = piece(2, 'prop', 'prop', 0, 0, 1.6, 'ceramic', 1);
    const landing = piece(3, 'table', 'desk', 0, 0, 0.65, kind);
    landing.size.set(3, 0.12, 2.8);
    landing.box.setFromCenterAndSize(landing.center, landing.size);
    const { strike, structure, chips } = await game(t, [top, cup, landing]);
    strike(cup);
    for (let i = 0; i < 60 && !cup.loose; i++) structure.step();
    assert.equal(cup.loose, kind === 'wood');
    assert.ok(cup.center.y > 0.65);
    if (kind === 'wood') {
      assert.ok(chips.size > 0);
      for (const chip of chips.snapshot().bodies)
        assert.ok(chips.world.getRigidBody(chip.handle).translation().y > 0.65);
    }
  }
});

test('short drops, contained glass and a soft prop do not get the glass impact reaction', async (t) => {
  for (const [kind, h] of [
    ['glass', 0.08],
    ['ceramic', 0.08],
    ['plastic', 0.8],
  ]) {
    const support = piece(21, 'table', 'desk', 0, 0, h),
      item = piece(22, 'prop', 'prop', 0, 0, h + 0.1, kind, 21);
    const { structure, chips, strike } = await game(t, [support, item]);
    if (kind === 'plastic') item.keycaps = true;
    strike(item);
    advance(structure, 90);
    assert.ok(item.free && !item.loose && item.center.y < 0.13);
    assert.equal(chips.size, 0);
  }
});

test('a broken neck releases only the higher sections, and a strike extracts only the selected records', async (t) => {
  const body = piece(2, 'composite', 'housing', 0, 0, 0.27);
  const neck = [0, 1, 2].map((i) => piece(2, 'composite', 'neck', i, 0, 0.56 + i * 0.18));
  const stack = [0, 1, 2].map((i) => piece(5, 'prop', 'volume', i, 1 + i * 0.16, 0.25, 'paper'));
  const { strike, save, restore } = await game(t, [body, ...neck, ...stack]);
  const start = save();
  assert.equal(strike(neck[1]).broken, 0);
  assert.equal(strike(neck[1]).broken, 2);
  assert.ok(!body.loose && !neck[0].loose && neck[1].loose && neck[2].loose);
  assert.equal(strike(stack[1]).broken, 1);
  assert.ok(!stack[0].loose && stack[1].loose && !stack[2].loose);
  restore(start);
  assert.ok([...neck, ...stack].every((p) => !p.loose));
});

test('a shifted object follows its new support, not the board it started on', async (t) => {
  const a = piece(9, 'shelf', 'desk', 0, 0, 0.7),
    b = piece(9, 'shelf', 'desk', 1, 0, 0.7);
  b.center.z = -0.15;
  b.box.setFromCenterAndSize(b.center, b.size);
  b.fit.setPosition(b.center);
  const display = piece(10, 'monitor', 'display', 0, 0, 0.8, 'screen', 9);
  const { strike, structure } = await game(t, [a, b, display]);
  strike(display);
  advance(structure, 24);
  assert.ok(display.center.z < -0.095 && !display.free);
  weaken(strike, a, 3);
  strike(a);
  assert.ok(a.loose && !display.free);
  weaken(strike, b, 3);
  strike(b);
  assert.ok(b.loose && display.free && !display.loose);
});

test('television detaches as one rigid unit, lands and only then breaks; undo recovers both poses', async (t) => {
  const screen = piece(31, 'tv', 'display', 0, 0, 1.56, 'screen'),
    edge = piece(31, 'tv', 'display', 1, 0.41, 1.46, 'screen');
  screen.mount = edge.mount = 'wall';
  const { strike, structure, save, restore } = await game(t, [screen, edge]);
  const start = save(),
    separation = screen.center.distanceTo(edge.center);
  weaken(strike, screen, 2);
  advance(structure, 30);
  assert.equal(screen.center.y, 1.56);
  const last = strike(edge);
  assert.ok(last.dismount && !last.broken);
  advance(structure, 21);
  const mid = save();
  assert.ok(screen.free && edge.free && screen.center.y < 1.38 && structure.count === 0);
  assert.ok(Math.abs(screen.center.distanceTo(edge.center) - separation) < 1e-6);
  advance(structure, 90);
  const landed = edge.center.clone();
  assert.ok(landed.y < 0.3);
  assert.equal(strike(edge).broken, 2);
  assert.equal(structure.free, 0);
  restore(mid);
  advance(structure, 90);
  assert.ok(landed.distanceTo(edge.center) < 1e-5);
  restore(start);
  assert.equal(screen.center.y, 1.56);
  assert.ok(!screen.free && !edge.free);
});

test('an embedded television clears its enclosing shelf, tips and falls; undo resumes the extraction', async (t) => {
  const shelf = piece(28, 'cabinet', 'desk', 0, 0, 0.75),
    lintel = piece(28, 'cabinet', 'board', 0, 0, 1.6);
  const screen = piece(29, 'tv', 'display', 0, 0, 1.25, 'screen', 28);
  for (const [p, w, h, d] of [
    [shelf, 1.6, 0.1, 0.58],
    [lintel, 1.6, 0.1, 0.42],
    [screen, 1.15, 0.9, 0.26],
  ]) {
    p.size.set(w, h, d);
    p.box.setFromCenterAndSize(p.center, p.size);
  }
  const { strike, structure, save, restore } = await game(t, [shelf, lintel, screen]);
  weaken(strike, screen, 2);
  assert.ok(strike(screen).dismount);
  advance(structure, 4);
  const mid = save();
  assert.ok(screen.free && !screen.loose && screen.center.z > 0 && screen.center.y > 0.8);
  advance(structure, 135);
  const end = screen.center.clone();
  assert.ok(end.y < 0.55 && end.z > 0.39, `TV caught at ${end.toArray()}`);
  restore(mid);
  advance(structure, 135);
  assert.ok(screen.center.distanceTo(end) < 1e-5);
});

test('a chair does not slide through a solid obstacle, the player or the outer wall', async (t) => {
  const a = piece(8, 'chair', 'seat', 0, 0, 0.45),
    b = piece(9, 'chair', 'seat', 0, 1, 0.45);
  const wall = piece(10, 'table', 'support', 0, 0, 0.45),
    c = piece(11, 'chair', 'seat', 0, 2, 0.45);
  for (const [p, z] of [
    [wall, -0.21],
    [c, -2.85],
  ]) {
    p.center.z = z;
    p.fit.setPosition(p.center);
    p.box.setFromCenterAndSize(p.center, p.size);
  }
  const { structure, strike } = await game(t, [a, b, wall, c]);
  strike(a);
  strike(b);
  strike(c);
  advance(structure, 30, { feet: new T.Vector3(1, 1.5, -0.34), radius: 0.185 });
  assert.ok(a.box.min.z >= wall.box.max.z - 1e-8 && a.center.z < -0.03);
  assert.ok(b.box.min.z >= -0.155001 && b.center.z < -0.04);
  assert.ok(c.box.min.z >= -3.000001 && c.center.z < -2.88);
});

test('a diagonal slide cannot trap the player or pass through a corner, including carried overhangs', async (t) => {
  const rolling = (x) => Object.assign(piece(x + 1, 'chair', 'seat', 0, x, 0.5), { label: 'Bürostuhl' });
  const a = rolling(0),
    b = rolling(1),
    corner = piece(6, 'table', 'support', 0, -0.162, 0.5);
  corner.center.z = -0.162;
  corner.box.setFromCenterAndSize(corner.center, corner.size);
  corner.fit.setPosition(corner.center);
  const table = piece(7, 'table', 'desk', 0, 2, 0.5),
    tray = piece(8, 'prop', 'prop', 0, 2.5, 0.6, 'metal', 7);
  const { strike, structure } = await game(t, [a, b, corner, table, tray]);
  const aim = { nx: 3 / Math.sqrt(13), nz: 2 / Math.sqrt(13) };
  strike(a, 'wood', aim);
  strike(b, 'wood', aim);
  const player = { feet: new T.Vector3(0.78, 1.5, -0.22), radius: 0.185 },
    point = player.feet.clone();
  for (let i = 0; i < 25; i++) {
    advance(structure, 1, player);
    assert.ok(a.box.min.x >= corner.box.max.x - 1e-8 || a.box.min.z >= corner.box.max.z - 1e-8);
    assert.ok(b.box.distanceToPoint(point.setY(0.5)) >= player.radius);
  }
  player.feet.set(2.5, 1.5, -0.275);
  strike(table);
  advance(structure, 25, player);
  assert.ok(tray.box.min.z >= -0.09 && tray.center.z < 0);
  assert.equal(table.center.z, tray.center.z);
});

test('the same broken board yields independently movable visible shards without duplicating the source body on undo', async (t) => {
  const board = piece(18, 'prop', 'board');
  const g = board.mesh.geometry,
    n = g.attributes.position.count;
  for (const a of ['outside', 'partId'])
    g.setAttribute(a, new T.Uint8BufferAttribute(new Uint8Array(n).fill(1), 1));
  board.axis = 0;
  const { strike, structure, save, restore, chips, fallen } = await game(t, [board]);
  strike(board);
  advance(structure, 24);
  const before = save(),
    split = strike(board);
  assert.ok(split.broken >= 2 && split.broken <= 5);
  assert.equal(structure.count, split.broken);
  assert.equal(fallen.length, split.broken);
  assert.ok(!fallen.includes(board.mesh));
  assert.equal(chips.world.getRigidBody(board.handle).isEnabled(), false);
  advance(structure, 5);
  const after = save(),
    states = structure.metrics().moves;
  assert.ok(new Set(states.map((r) => r.slice(3).join(','))).size === split.broken);
  const second = board.shards.reduce((a, b) => (a.size.length() > b.size.length() ? a : b));
  const index = board.shards.indexOf(second),
    other = board.shards[(index + 1) % board.shards.length];
  const velocity = () => chips.world.getRigidBody(second.handle).linvel();
  const previous = velocity(),
    origin = new T.Vector3().copy(chips.world.getRigidBody(second.handle).translation());
  const cut = strike(board, 'wood', { shard: index, point: origin, nz: -1 });
  assert.ok(cut.broken > 0);
  assert.ok(!fallen.includes(second.mesh) && fallen.includes(other.mesh));
  assert.equal(structure.count, split.broken + cut.broken);
  restore(after);
  assert.ok(fallen.includes(second.mesh) && second.mesh.parent);
  assert.deepEqual(velocity(), previous);
  assert.deepEqual(structure.metrics().moves, states);
  restore(before);
  assert.ok(!board.shards && chips.world.getRigidBody(board.handle).isEnabled());
  assert.equal(fallen.length, 0);
  assert.equal(strike(board).broken, split.broken);
  advance(structure, 5);
  assert.deepEqual(structure.metrics().moves, states);
});

test('a precut sculpture releases every cell together and can break again after rewind', async (t) => {
  const glass = piece(8, 'prop', 'prop', 0, 0, 1, 'glass'),
    g = glass.mesh.geometry;
  for (const a of ['outside', 'partId'])
    g.setAttribute(a, new T.Uint8BufferAttribute(new Uint8Array(g.attributes.position.count).fill(1), 1));
  // Twelve cells exceed both the ordinary direct cut limit and the per-hit cascade budget.
  glass.cuts = Array.from({ length: 12 }, (_, i) =>
    new T.BoxGeometry(0.05, 0.05, 0.075).translate(
      ((i % 3) - 1) * 0.05,
      ((Math.floor(i / 3) % 2) - 0.5) * 0.05,
      (Math.floor(i / 6) - 0.5) * 0.075,
    ),
  );
  const { strike, structure, save, restore, chips, fallen } = await game(t, [glass]);
  const crack = strike(glass);
  assert.equal(crack.broken, 0);
  chips.emit(crack, 0);
  assert.equal(chips.size, 0, 'a hairline crack does not eject loose shards');
  const cracked = save();
  for (let i = 0; i < 2; i++) {
    assert.equal(strike(glass).broken, 12);
    assert.equal(structure.count, 12);
    assert.ok(fallen.every((mesh, j) => mesh.geometry === glass.cuts[j]));
    assert.equal(chips.world.getRigidBody(glass.handle).isEnabled(), false);
    advance(structure, 4);
    assert.equal(new Set(structure.metrics().moves.map((r) => r.slice(3).join(','))).size, 12);
    restore(cracked);
    assert.equal(structure.count, 0);
    assert.equal(fallen.length, 0);
    assert.ok(!glass.shards && chips.world.getRigidBody(glass.handle).isEnabled());
  }
});

test('rotated return wall stops debris at its visible face; extra filling stays bounded', async (t) => {
  const yaw = Math.PI / 4,
    s = Math.sin(yaw),
    c = Math.cos(yaw);
  const chips = await debris(new T.Scene(), box, { x: 1, z: -1, width: 2, yaw });
  t.after(() => chips.world.free());
  const probe = (along) => {
    const b = chips.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setGravityScale(0)
        .setTranslation(1 + along * c - 0.5 * s, 1, -1 - along * s - 0.5 * c)
        .setLinvel(s, 0, c),
    );
    chips.world.createCollider(R.ColliderDesc.ball(0.05).setCollisionGroups(0x00040001), b);
    return () => {
      const { x, z } = b.translation();
      return (x - 1) * s + (z + 1) * c;
    };
  };
  const blocked = probe(0.7),
    outside = probe(1.25);
  for (let i = 0; i < 60; i++) chips.step();
  assert.ok(Math.abs(blocked() + 0.07) < 0.01);
  assert.ok(outside() > 0.48);
  for (let i = 0; i < 8; i++)
    chips.emit(
      {
        point: new T.Vector3(0, 1, 0),
        kind: 'fabric',
        profile: 'sofa',
        filling: true,
        nx: 0,
        nz: 1,
        scatter: 42,
        seed: i,
      },
      0,
    );
  assert.equal(chips.size, chips.maxBodies);
  assert.equal(chips.world.bodies.len(), chips.maxBodies + 2);
  assert.ok(chips.active(0.2) <= 2048);
  assert.ok(chips.active(1) > 0);
  assert.equal(chips.active(2), 0);
});
