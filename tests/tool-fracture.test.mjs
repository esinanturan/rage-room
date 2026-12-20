import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { fracturePiece } from '../src/physics/breakup.js';
import { createStructure } from '../src/physics/structure.js';
import { advanceContact } from '../src/physics/tool-contact.js';
import { debris } from '../src/physics/debris.js';
import { dressBedside } from '../src/game/bedside.js';
import { createDevices } from '../src/devices/devices.js';

function part(profile, role, size, center = [0, 0.9, 0], kind = 'wood') {
  const g = new T.BoxGeometry(...size).translate(...center),
    mesh = new T.Mesh(g);
  g.computeBoundingBox();
  mesh.matrixAutoUpdate = false;
  const dims = new T.Vector3(...size),
    axis = size.indexOf(Math.max(...size));
  return {
    id: 1,
    profile,
    role,
    kind,
    mesh,
    axis,
    size: dims,
    center: new T.Vector3(...center),
    box: g.boundingBox.clone(),
    fit: new T.Matrix4(),
    local: new T.Matrix4().makeTranslation(...center.map((c) => -c)),
    apartment: true,
  };
}

async function game(t, ...pieces) {
  const scene = new T.Scene(),
    box = [-3, 3, -3, 3, 3],
    chips = await debris(scene, box);
  t.after(() => chips.world.free());
  for (const [i, p] of pieces.entries()) {
    const g = p.mesh.geometry,
      n = g.attributes.position.count;
    p.index = i + 1;
    scene.add(p.mesh);
    g.setAttribute('partId', new T.Uint16BufferAttribute(new Uint16Array(n).fill(p.index), 1));
    g.setAttribute('outside', new T.Uint8BufferAttribute(new Uint8Array(n).fill(1), 1));
  }
  const room = {
    shared: true,
    box,
    parts: [null, ...pieces],
    byId: Map.groupBy(pieces, (p) => p.id),
    fallen: [],
    refresh: () => scene.updateMatrixWorld(true),
  };
  const impacts = [];
  if (pieces.some((p) => p.study === 'tv')) {
    room.devices = createDevices(room.parts);
    room.onImpact = (h, time) => {
      room.devices.mark(h, time);
      impacts.push(h);
    };
  }
  const world = createStructure(scene, room, chips);
  function hit(p, tool, pressure, extra) {
    const point = p.center.clone();
    point.y = p.box.max.y;
    const h = {
      id: p.id,
      piece: p.index,
      role: p.role,
      profile: p.profile,
      kind: p.kind,
      tool,
      stage: pressure,
      pressure,
      seed: 2536,
      nx: 0,
      nz: 1,
      point,
      localPoint: point,
      localNormal: new T.Vector3(0, 1, 0),
      inward: new T.Vector3(0, -1, 0),
      kerf: new T.Vector3(0, 0, 1),
      ...extra,
    };
    world.strike(h);
    return h;
  }
  function advance(n) {
    for (let i = 0; i < n; i++) world.step();
    world.draw();
  }
  const body = (p) => chips.world.getRigidBody(p.handle);
  return { world, body, hit, advance, scene, impacts, chips };
}

const tools = ['axe', 'mallet', 'pry', 'saw', 'drill'];

test('each demolition tool can break every rigid stock and rewind it without releasing its neighbour', async (t) => {
  const kinds = ['wood', 'metal', 'plastic', 'glass', 'ceramic', 'screen', 'paper', 'fabric'];
  const parts = kinds.map((kind, i) => {
    const p = part('prop', 'body', [0.38, 0.03, 0.22], [-2 + i * 0.56, 1, 0], kind);
    p.id = i + 1;
    return p;
  });
  const { world, hit, body } = await game(t, ...parts),
    rest = world.snapshot();
  for (const tool of tools)
    for (const p of parts) {
      const label = `${tool} on ${p.kind}`,
        held = {};
      const point = p.center.clone();
      point.y = p.box.max.y;
      const normal = new T.Vector3(0, 1, 0);
      let stage = 0;
      for (let tick = 0; tick < 45 && !p.loose; tick++) {
        const contact = { piece: p.index, kind: p.kind, localPoint: point, localNormal: normal };
        if (tool === 'saw' || tool === 'drill') advanceContact(held, contact, tool);
        if (!contact.scoring) stage++;
        const result = hit(p, tool, contact.pressure ?? 1, { ...contact, stage });
        if (contact.scoring) assert.equal(result.broken, 0, label);
      }
      assert.ok(p.loose && world.count > 0, label);
      if (tool === 'saw') {
        assert.equal(p.shards.length, 2, label);
        for (const s of p.shards) assert.ok(body(s).isDynamic(), label);
        assert.ok(
          Math.abs(p.shards.reduce((sum, s) => sum + solid(s.mesh.geometry), 0) - solid(p.mesh.geometry)) <
            1e-6,
          label,
        );
      }
      assert.ok(
        parts.every((q) => p === q || (!q.free && !q.loose)),
        label,
      );
      world.restore(rest);
      assert.ok(
        !p.shards && !p.loose && body(p).isFixed() && body(p).isEnabled() && world.count === 0,
        label,
      );
    }
});

test('a cut releases the mug handle with its cup, but removing just the handle leaves the vessel standing', async (t) => {
  const cup = part('prop', 'mug', [0.1, 0.095, 0.1], [0, 0.9, 0], 'ceramic');
  const handle = part('prop', 'mugHandle', [0.03, 0.068, 0.013], [0.065, 0.9, 0], 'ceramic');
  cup.study = handle.study = 'coffee';
  const { hit, world, body } = await game(t, cup, handle),
    rest = world.snapshot();
  hit(handle, 'pry', 1);
  assert.ok(body(handle).isDynamic() && body(cup).isFixed() && !cup.loose);
  world.restore(rest);
  for (const tool of ['saw', 'drill', 'pry']) {
    if (tool === 'saw' || tool === 'drill') {
      hit(cup, tool, 2, { scoring: true });
      assert.ok(body(handle).isFixed() && !cup.loose, tool);
    }
    hit(cup, tool, 5);
    assert.ok(cup.loose && handle.loose && body(handle).isDynamic(), tool);
    world.restore(rest);
    assert.ok(!handle.loose && !cup.loose && body(handle).isFixed() && body(cup).isEnabled(), tool);
  }
});

test('the drill bores a narrow through-hole; paint never cuts the stock', () => {
  const p = part('prop', 'case', [0.5, 0.032, 0.34], [0, 0, 0], 'metal');
  p.index = 3;
  const point = new T.Vector3(0.026, 0.016, 0.022),
    cast = new T.Raycaster(point.clone().setY(0.4), new T.Vector3(0, -1, 0));
  assert.deepEqual(fracturePiece(p, { point, seed: 431, tool: 'spray' }, 4), []);
  const [stock, core] = fracturePiece(p, { point, seed: 431, tool: 'drill' }, 4);
  const mesh = new T.Mesh(stock);
  assert.equal(cast.intersectObject(mesh).length, 0);
  cast.ray.origin.x += 0.025;
  assert.ok(cast.intersectObject(mesh).length);
  assert.ok(Math.abs(solid(stock) + solid(core) - solid(p.mesh.geometry)) < 1e-6);
});

test('held motors restart on a different surface and keep cutting through successive joints', () => {
  for (const tool of ['saw', 'drill']) {
    const state = {},
      completed = [];
    const sample = (piece, shard, x = 0) => {
      const h = { piece, shard, kind: 'metal', localPoint: new T.Vector3(x, 0, 0) };
      advanceContact(state, h, tool);
      if (!h.scoring) completed.push(h.piece);
      return h;
    };
    sample(1, 0);
    sample(1, 0);
    sample(1, 0);
    assert.equal(sample(1, 1).pressure, 1);
    assert.equal(sample(1, 1, 0.26).pressure, 1);
    assert.equal(sample(2, 0).pressure, 1);
    for (let i = 0; i < 11; i++) sample(2, 0);
    assert.deepEqual(completed, [2, 2]);
  }
});

// The plug and the board must each close at every UV seam, including the
// inside wall of the hole and any older cap split by a subsequent stroke.
function solid(g) {
  const edges = new Set(),
    v = (i) => new T.Vector3().fromBufferAttribute(g.attributes.position, i);
  let volume = 0;
  for (let i = 0; i < g.index.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => v(g.index.getX(i + j)));
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const x = p.toArray().join(),
        y = q.toArray().join();
      assert.notEqual(x, y);
      if (!edges.delete(y + '>' + x)) {
        assert.ok(!edges.has(x + '>' + y));
        edges.add(x + '>' + y);
      }
    }
    volume += a.dot(b.cross(c)) / 6;
  }
  assert.equal(edges.size, 0);
  assert.ok(volume > 0);
  return volume;
}

test('a bore ejects only its solid core, leaves daylight and allows a later crosscut through the sleeve', () => {
  const p = part('table', 'desk', [1.4, 0.034, 0.52]);
  p.index = 307;
  const source = p.mesh.geometry,
    point = new T.Vector3(0.132, p.box.max.y, 0.057);
  const [board, plug] = fracturePiece(p, { tool: 'drill', point, seed: 13 }, 6);
  const volume = solid(board);
  assert.ok(Math.abs(solid(plug) + volume - solid(source)) < 1e-6);
  assert.ok(plug.boundingBox.getSize(new T.Vector3()).x < 0.03);
  const cast = new T.Raycaster(point.clone().add(new T.Vector3(0, 0.1, 0)), new T.Vector3(0, -1, 0));
  const mesh = new T.Mesh(board);
  assert.equal(cast.intersectObject(mesh).length, 0);
  cast.ray.origin.x += 0.03;
  assert.ok(cast.intersectObject(mesh).length > 0);
  mesh.matrix.makeRotationZ(0.7).setPosition(-1, 1, 0.5);
  const h = {
    point: point.clone().applyMatrix4(mesh.matrix),
    tool: 'saw',
    localNormal: new T.Vector3(0, 1, 0),
    kerf: new T.Vector3(0, 0, 1),
    seed: 124,
  };
  const [a, b] = fracturePiece({ ...p, mesh }, h, 6).sort(
    (a, b) => a.boundingBox.min.x - b.boundingBox.min.x,
  );
  assert.ok(Math.abs(solid(a) + solid(b) - volume) < 1e-6);
  assert.ok(
    Math.abs(a.boundingBox.max.x - point.x) < 0.002 && Math.abs(b.boundingBox.min.x - point.x) < 0.002,
  );
});

test('boring twice leaves a loaded desk standing, a later saw cut releases the load and undo restores each hole', async (t) => {
  const top = part('table', 'desk', [1.4, 0.036, 0.6]),
    cup = part('prop', 'mug', [0.08, 0.1, 0.08], [0.43, 0.968, 0], 'ceramic');
  cup.id = 2;
  cup.parent = 1;
  const { world, hit, body, advance, scene } = await game(t, top, cup);
  const start = world.snapshot(),
    initial = top.weight,
    original = top.mesh.geometry;
  const at = (x) => {
    const point = new T.Vector3(x, top.box.max.y, 0.057);
    return { point, localPoint: point };
  };
  const solidAt = (x) =>
    new T.Raycaster(new T.Vector3(x, 1, 0.057), new T.Vector3(0, -1, 0)).intersectObject(top.mesh).length > 0;
  assert.equal(hit(top, 'drill', 5, at(-0.22)).broken, 1);
  advance(6);
  const once = world.snapshot();
  assert.ok(!solidAt(-0.22) && solidAt(0.15) && body(top).isFixed() && body(top).isEnabled());
  assert.ok(!top.loose && !cup.free && !cup.loose && world.count === 1);
  assert.ok(Math.abs(once.active[0].weight + top.weight - initial) < 1e-6);
  assert.equal(hit(top, 'drill', 5, at(0.15)).broken, 1);
  assert.ok(!solidAt(-0.22) && !solidAt(0.15) && !cup.free && world.count === 2);
  const twice = world.snapshot();
  assert.equal(hit(top, 'saw', 3, at(0)).broken, 2);
  assert.ok(cup.free && top.loose);
  world.restore(twice);
  assert.ok(!top.loose && !cup.free && !solidAt(0.15) && !solidAt(-0.22));
  world.restore(once);
  assert.ok(!solidAt(-0.22) && solidAt(0.15) && !twice.active[1].mesh.parent);
  world.restore(start);
  assert.equal(top.mesh.geometry, original);
  assert.equal(top.weight, initial);
  assert.ok(solidAt(-0.22) && world.count === 0 && !once.active[0].mesh.parent && top.mesh.parent === scene);
});

test('on three feet a table carries a centred load but yields under an overhanging one', async (t) => {
  for (const x of [0, -0.42]) {
    const top = part('table', 'desk', [1.04, 0.034, 0.62], [0, 0.697, 0]);
    const legs = [-0.41, 0.41].flatMap((x) =>
      [-0.23, 0.23].map((z) => part('table', 'leg', [0.052, 0.68, 0.052], [x, 0.34, z])),
    );
    const load = part('prop', 'block', [0.18, 0.2, 0.16], [x, 0.814, x ? -0.21 : 0], 'metal');
    load.id = 2;
    load.parent = 1;
    const { world, hit, advance } = await game(t, top, ...legs, load),
      before = world.snapshot();
    hit(legs[0], 'pry', 1);
    assert.equal(!!top.free, x !== 0);
    assert.equal(!!load.free, x !== 0);
    advance(18);
    if (!x) assert.equal(top.center.y, 0.697);
    else assert.ok(top.fit.elements[1] > 0.005 || top.fit.elements[9] > 0.005);
    world.restore(before);
    assert.ok(!top.free && !legs[0].loose && !load.free && top.center.y === 0.697);
  }
});

test('a loaded chain cuts a crossing rail below the top but misses an offset rail', async (t) => {
  const top = part('table', 'desk', [0.68, 0.03, 0.4]);
  const rail = (x) => part('table', 'rail', [0.048, 0.083, 0.37], [x, 0.84, 0]);
  const under = rail(0),
    beside = rail(0.105);
  const { world, hit } = await game(t, top, under, beside),
    before = world.snapshot();
  hit(top, 'saw', 2);
  assert.ok(!top.loose && !under.loose);
  hit(top, 'saw', 3);
  assert.ok(top.loose && under.loose && !beside.loose);
  assert.equal(under.shards.length, 2);
  world.restore(before);
  assert.ok(!under.loose && !top.loose && !world.count);
});

test('the end of a sweeping bar cuts adjacent rack slats and only the cross rail it reaches', async (t) => {
  const board = (x) => part('shelf', 'board', [0.049, 0.02, 0.69], [x, 0.32, 0]);
  const slats = [-0.12, -0.06, 0, 0.06, 0.12].map(board);
  const rail = (z) => part('shelf', 'rail', [0.22, 0.036, 0.028], [0, 0.29, z]);
  const near = rail(-0.345),
    far = rail(0.345);
  const pin = (z) => part('shelf', 'fixture', [0.016, 0.012, 0.012], [0.131, 0.29, z], 'metal');
  const screw = pin(-0.345),
    other = pin(0.345);
  const lower = part('shelf', 'board', [0.049, 0.02, 0.69], [0, 0.096, 0]);
  for (const p of [...slats, near, far, screw, other, lower]) p.study = 'shoe-rack';
  const box = part('prop', 'body', [0.175, 0.11, 0.23], [0.025, 0.385, 0.07], 'paper');
  Object.assign(box, { id: 2, study: 'shoe-box', parent: 1 });
  const { world, hit, body } = await game(t, ...slats, near, far, screw, other, lower, box),
    before = world.snapshot();
  const mid = slats[2],
    kerf = new T.Vector3(1, 0, 0);
  assert.equal(hit(mid, 'saw', 1, { kerf }).broken, 0);
  const result = hit(mid, 'saw', 2, { kerf });
  assert.ok(result.broken >= 8 && slats.every((p) => p.loose && p.shards?.length === 2));
  assert.ok(box.free && !near.loose && !far.loose && !lower.loose);
  world.restore(before);
  assert.ok(!box.free && slats.every((p) => !p.loose && !p.shards && body(p).isFixed()));
  hit(mid, 'saw', 2, { point: new T.Vector3(0, 0.33, -0.14) });
  assert.ok(near.loose && screw.loose && !far.loose && !other.loose && !lower.loose);
  world.restore(before);
  assert.ok(body(screw).isFixed() && body(near).isFixed() && !world.count && !world.free);
});

test('a bar through the bed opens neighbouring slats, leaving distant slats and the floor alone', async (t) => {
  const slats = [-0.39, -0.13, 0, 0.13, 0.39].map((z) =>
    part('bed', 'base', [1.39, 0.024, 0.082], [0, 0.315, z]),
  );
  for (const p of slats) p.study = 'bed';
  const { world, hit } = await game(t, ...slats),
    before = world.snapshot();
  hit(slats[2], 'saw', 2);
  assert.ok(slats.slice(1, 4).every((p) => p.shards?.length === 2));
  assert.ok(!slats[0].loose && !slats[4].loose);
  world.restore(before);
  assert.ok(!world.count && slats.every((p) => !p.loose && !p.shards));
});

test('a painted half orange cuts through the fruit, not a detached disc; the pulp and juice rewind', async (t) => {
  const rind = part('prop', 'orange', [0.086, 0.037, 0.086], [0, 0.9055, 0], 'plastic');
  const pulp = part('prop', 'pulp', [0.084, 0.0013, 0.084], [0, 0.92465, 0], 'plastic');
  for (const p of [rind, pulp]) p.study = p.stockKind = 'citrus';
  const { world, body, hit, chips, scene, advance } = await game(t, rind, pulp),
    rest = world.snapshot();
  const ml = () => world.metrics().liquids.packets.reduce((total, p) => total + p[1], 0),
    initial = ml();
  assert.ok(initial > 0);
  assert.equal(hit(pulp, 'spray', 4).broken, 0);
  assert.equal(ml(), initial);
  chips.emit(hit(pulp, 'saw', 1), 0);
  assert.ok(!pulp.loose && !rind.loose);
  assert.equal(chips.size, 0, 'the scoring tooth cannot eject hard plastic');
  const result = hit(pulp, 'saw', 2);
  chips.emit(result, 0.09);
  assert.equal(result.spill.kind, 'pulp');
  assert.equal(ml(), 0);
  assert.ok(pulp.loose && !body(pulp).isEnabled() && rind.shards.length === 2);
  assert.equal(world.count, 2);
  assert.ok(
    rind.shards.every((q) => body(q).isDynamic() && q.mesh.geometry.attributes.outside.array.includes(0)),
  );
  advance(15);
  const pulpBits = scene.children.find((m) => m.isInstancedMesh && m.name === 'pulp');
  assert.ok(pulpBits.count > 0);
  assert.equal(chips.size, pulpBits.count, 'a cut releases only soft pulp, not extra plastic chips');
  world.restore(rest);
  assert.equal(ml(), initial);
  assert.equal(chips.size, 0);
  assert.ok(!rind.shards && !pulp.shards && body(pulp).isEnabled() && !world.count);
});

test('an axed orange splits into solid wedges at fruit scale, a nearby fruit stays intact', async (t) => {
  const fruit = (x) =>
    Object.assign(part('prop', 'citrus', [0.075, 0.073, 0.075], [x, 0.9, 0], 'plastic'), {
      stockKind: 'citrus',
      study: 'citrus',
    });
  const a = fruit(0),
    b = fruit(0.53);
  b.id = 2;
  const { hit, world, body } = await game(t, a, b),
    rest = world.snapshot();
  for (const tool of ['axe', 'mallet', 'saw']) {
    let last;
    for (let i = 1; i <= 4 && !a.loose; i++) last = hit(a, tool, i);
    assert.equal(last.spill.kind, 'peel');
    assert.ok(a.shards?.length >= 2 && a.shards.every((p) => body(p).isDynamic()), tool);
    assert.ok(!b.loose && !b.free && body(b).isFixed());
    assert.ok(Math.abs(a.shards.reduce((kg, p) => kg + body(p).mass(), 0) - a.weight) < 1e-5);
    world.restore(rest);
    assert.ok(!a.shards && !a.loose && body(a).isFixed());
  }
});

test('a saw throws folded glasses as one body; only a real display collision cracks pixels and splits the lenses', async (t) => {
  for (const miss of [true, false]) {
    const book = part('prop', 'volume', [0.2, 0.024, 0.14], [0, 0.55, -2.42], 'paper');
    const frames = [-0.0365, 0.0365].map((x) =>
      part('prop', 'body', [0.058, 0.005, 0.048], [x, 0.565, -2.42], 'metal'),
    );
    for (const p of frames) Object.assign(p, { id: 2, parent: 1, study: 'glasses' });
    const pieces = new Map(frames.map((p, i) => [i + 1, { geometry: p.mesh.geometry }]));
    const specs = frames.slice(),
      cuts = new Map();
    dressBedside(specs, pieces, cuts);
    const lenses = specs.slice(2).map((spec, i) => {
      const { geometry, material } = pieces.get(i + 3);
      geometry.computeBoundingBox();
      const box = geometry.boundingBox,
        center = box.getCenter(new T.Vector3());
      const p = part('prop', 'lens', box.getSize(new T.Vector3()).toArray(), center.toArray(), 'glass');
      p.mesh.geometry = geometry;
      p.mesh.material = material;
      return Object.assign(p, spec, { parent: 1, cuts: cuts.get(i + 3) });
    });
    const screen = part('tv', 'display', [1.1, 0.62, 0.005], [-0.94, 1.34, 2.52], 'screen');
    const back = part('tv', 'housing', [1.11, 0.64, 0.015], [-0.94, 1.34, 2.54], 'plastic');
    for (const p of [screen, back])
      Object.assign(p, { study: 'tv', id: 3, base: (p.mesh.material = new T.MeshStandardMaterial()) });
    const { hit, world, advance, impacts } = await game(t, book, ...frames, ...lenses, screen, back);
    const initial = world.snapshot(),
      direction = { nx: miss ? 0.52 : 0.04, nz: 1 };
    hit(book, 'saw', 1, direction);
    assert.ok(!frames[0].free);
    hit(book, 'saw', 3, direction);
    advance(14);
    assert.ok(frames[0].free && frames[0].center.z > -1 && !frames[0].loose);
    assert.ok(lenses.every((p) => p.free && !p.shards) && !impacts.length);
    advance(35);
    if (miss) assert.equal(impacts.length, 0);
    else {
      assert.equal(impacts.length, 1);
      assert.ok(impacts[0].film && impacts[0].displayPressure && !impacts[0].broken);
      assert.ok(frames.every((p) => p.loose) && lenses.every((p) => p.shards.length === 5));
    }
    world.restore(initial);
    assert.ok(frames.every((p) => !p.free && !p.loose) && lenses.every((p) => !p.loose && !p.shards));
    assert.ok(!world.count && !world.free);
  }
});

test('three uninterrupted saw contacts split a heavy upright, not the neighbouring bay; re-cut and undo preserve mass and pick slots', async (t) => {
  const panel = part('cabinet', 'upright', [1.2, 0.036, 0.54]),
    shelf = part('cabinet', 'board', [0.9, 0.03, 0.35], [0, 0.6, 0]);
  const { hit, world, body, advance, scene } = await game(t, panel, shelf),
    start = world.snapshot();
  for (const pressure of [1, 2, 1, 2]) assert.equal(hit(panel, 'saw', pressure, { stage: 9 }).broken, 0);
  assert.equal(hit(panel, 'saw', 3, { stage: 1 }).broken, 2);
  assert.ok(!shelf.loose);
  const leaves = panel.shards;
  assert.equal(leaves.length, 2);
  assert.ok(!body(panel).isEnabled());
  advance(7);
  const mid = world.snapshot(),
    [left, right] = leaves;
  const point = right.mesh.geometry.boundingBox.getCenter(new T.Vector3()).applyMatrix4(right.mesh.matrix);
  const kerf = new T.Vector3(1, 0, 0).transformDirection(right.mesh.matrix);
  assert.equal(hit(panel, 'saw', 3, { shard: 1, point, kerf }).broken, 1);
  assert.equal(panel.shards.length, 3);
  assert.equal(panel.shards[0], left);
  assert.ok(!right.mesh.parent && panel.shards.every((p, i) => p.mesh.userData.shard === i));
  assert.ok(Math.abs(panel.shards.reduce((n, p) => n + body(p).mass(), 0) - panel.weight) < 1e-4);
  world.restore(mid);
  assert.equal(panel.shards, leaves);
  assert.equal(right.mesh.parent, scene);
  assert.equal(world.count, 2);
  world.restore(start);
  assert.ok(!panel.shards && body(panel).isEnabled() && panel.mesh.visible);
  assert.equal(world.count, 0);
});

test('a pried pull leaves the runner usable, never rejoins a moving tray, and a saw can then cut the front', async (t) => {
  const front = part('cabinet', 'drawer', [0.48, 0.135, 0.024], [0, 0.9, 0.2]);
  const tray = part('cabinet', 'drawerBox', [0.425, 0.114, 0.35], [0, 0.9, 0.012]);
  const pull = part('cabinet', 'pull', [0.1, 0.02, 0.02], [0, 0.9, 0.226], 'metal');
  const { hit, world, advance, body } = await game(t, front, tray, pull),
    start = world.snapshot();
  assert.equal(hit(pull, 'pry', 1).broken, 1);
  assert.ok(!front.loose && !tray.loose);
  assert.equal(body(pull).isDynamic(), true);
  assert.ok(body(pull).linvel().y > 0);
  assert.equal(hit(front, 'pry', 1).broken, 0);
  advance(24);
  assert.ok(front.center.z > 0.38 && tray.center.z > 0.18 && body(pull).isDynamic());
  const open = world.snapshot();
  const point = front.center.clone();
  point.z = front.box.max.z;
  hit(front, 'saw', 3, { point, kerf: new T.Vector3(0, 1, 0), localNormal: new T.Vector3(0, 0, 1) });
  assert.equal(front.shards.length, 2);
  assert.ok(tray.loose && !tray.shards);
  assert.equal(world.count, 4);
  world.restore(open);
  assert.ok(!front.loose && pull.loose && front.center.z > 0.38);
  world.restore(start);
  assert.ok(!pull.loose && !front.moved && !tray.moved);
});

test('only fully enclosed panels skip physics, including around window recesses', async t => {
  const wall = (id, z) => Object.assign(
    part('architecture', 'wall', [1, 1, 0.024], [0, 1, z], 'ceramic'), { id, study: 'wall' });
  const outside = wall(1, -3.012), inside = wall(2, 0), crossing = wall(3, 3.005);
  const { body } = await game(t, outside, inside, crossing);
  assert.ok(!body(outside).collider(0).isEnabled());
  assert.equal(outside.onRemesh, undefined);
  for (const item of [inside, crossing]) {
    assert.ok(body(item).collider(0).isEnabled());
    assert.equal(typeof item.onRemesh, 'function');
  }
  const opening = part('architecture', 'window', [0.01, 1, 1], [-3.06, 1, 0], 'glass');
  const chips = await debris(new T.Scene(), [-3, 3, -3, 3, 3], null, null, [opening]);
  t.after(() => chips.world.free());
  assert.ok(!chips.coveredBySlab(opening.box));
  assert.ok(chips.coveredBySlab(opening.box.clone().translate(new T.Vector3(0, 0, 1.2))));
});

test('the walking slab covers buried floor finishes only until they are lifted or released', async (t) => {
  const p = part('architecture', 'tile', [1.2, 0.022, 0.18], [0, -0.011, 0]);
  const bed = part('architecture', 'screed', [1.2, 0.065, 0.9], [0, -0.0545, 0], 'ceramic');
  bed.study = 'screed';
  bed.id = 2;
  const step = part('architecture', 'tile', [1, 0.022, 0.2], [0, 0.1, 1]);
  step.id = 3;
  const { hit, world, body, advance } = await game(t, p, bed, step);
  const enabled = q => body(q).collider(0).isEnabled();
  assert.ok(!enabled(p) && !enabled(bed) && enabled(step));
  assert.equal(bed.onRemesh, undefined);
  const rest = world.snapshot();
  hit(p, 'pry', 1);
  assert.ok(p.shards.some(q => enabled(q) && body(q).isFixed()), 'raised lip can still collide');
  world.restore(rest);
  hit(p, 'saw', 5);
  assert.ok(p.shards.some(q => !q.loose && !enabled(q)));
  const loose = p.shards.filter(q => q.loose);
  assert.ok(loose.length && loose.every(enabled));
  advance(100);
  assert.ok(loose.every(q => body(q).translation().y > 0));
  world.restore(rest);
  assert.ok(!enabled(p) && !enabled(bed));
});

test('a lever raises the floor before release, a bit keeps the surrounding board fixed, a mallet breaks a broad opening', async (t) => {
  const p = part('architecture', 'tile', [1.2, 0.021, 0.18], [0, -0.0105, 0]);
  const { hit, world, body } = await game(t, p),
    rest = world.snapshot();
  hit(p, 'spray', 6);
  assert.ok(!p.shards && !p.loose);
  assert.equal(hit(p, 'pry', 1).broken, 0);
  assert.ok(p.shards.every((s) => body(s).isFixed()));
  assert.ok(p.shards[1].mesh.geometry.boundingBox.max.y > 0.03);
  assert.ok(hit(p, 'pry', 2, { shard: 1 }).broken > 0);
  world.restore(rest);
  assert.equal(hit(p, 'drill', 4).broken, 0);
  assert.ok(!p.shards);
  assert.equal(hit(p, 'drill', 5).broken, 1);
  assert.equal(p.shards.length, 2);
  assert.ok(body(p.shards[0]).isFixed() && body(p.shards[1]).isDynamic());
  assert.ok(body(p.shards[1]).translation().y > 0);
  const first = p.shards[1],
    point = new T.Vector3(0.28, 0, -0.02);
  assert.equal(hit(p, 'drill', 5, { shard: 0, point, localPoint: point }).broken, 1);
  assert.ok(body(p.shards[0]).isFixed() && p.shards[1] === first && body(p.shards[2]).isDynamic());
  world.restore(rest);
  assert.ok(hit(p, 'mallet', 1).broken >= 2);
  assert.ok(p.shards.length >= 4);
});

test('a chain opens a line of real cells in a mounted pane, not a circular blow or a single bore', async (t) => {
  const p = part('architecture', 'window', [0.63, 0.63, 0.006], [0, 1, 0], 'glass');
  p.study = 'window';
  p.cuts = [];
  for (let y = -3; y <= 3; y++)
    for (let x = -3; x <= 3; x++) {
      p.cuts.push(new T.BoxGeometry(0.09, 0.09, 0.006).translate(x * 0.09, 1 + y * 0.09, 0));
    }
  const { hit, world, body } = await game(t, p),
    rest = world.snapshot();
  const point = new T.Vector3(0.01, 1.012, 0.003),
    at = { point, localPoint: point, localNormal: new T.Vector3(0, 0, 1) };
  const moving = () => p.shards.flatMap((q, i) => (body(q).isDynamic() ? [i] : []));
  hit(p, 'drill', 5, at);
  assert.deepEqual(moving(), [24]);
  world.restore(rest);
  for (const direction of [new T.Vector3(0, 1, 0), new T.Vector3(1, 0, 0)]) {
    hit(p, 'saw', 3, { ...at, localKerf: direction, kerf: direction });
    const row = moving();
    assert.ok(row.length >= 5 && row.includes(24));
    assert.ok(row.every((i) => (direction.x ? Math.floor(i / 7) === 3 : i % 7 === 3)));
    world.restore(rest);
    assert.ok(!p.shards && body(p).isFixed() && body(p).isEnabled());
  }
  hit(p, 'mallet', 1, at);
  assert.ok(moving().length > 7);
});

test('drilling a mounted pane frees just the touched cell; a later pry selects a different cell and rewinds', async (t) => {
  const p = part('architecture', 'window', [1.2, 1, 0.006], [0, 1, 0], 'glass');
  const { hit, world, body } = await game(t, p),
    rest = world.snapshot();
  const point = new T.Vector3(0.25, 0.8, 0.003);
  const at = { point, localPoint: point, localNormal: new T.Vector3(0, 0, 1) };
  assert.equal(hit(p, 'drill', 5, at).broken, 1);
  assert.ok(p.shards.length > 8);
  const moving = p.shards.filter((s) => body(s).isDynamic());
  assert.equal(moving.length, 1);
  assert.ok(moving[0].mesh.geometry.boundingBox.distanceToPoint(point) < 0.001);
  const cracked = world.snapshot(),
    shard = p.shards.findIndex((s) => !s.loose);
  hit(p, 'pry', 1, { ...at, shard });
  assert.equal(world.count, 2);
  world.restore(cracked);
  assert.ok(body(p.shards[shard]).isFixed());
  world.restore(rest);
  assert.ok(!p.shards && !p.loose && world.metrics().extra === 0);
});

test('authored oak loses only local bearings; a moving strip is replaced by its own children once', async (t) => {
  const top = part('table', 'desk', [1.68, 0.039, 0.78]),
    cup = part('prop', 'mug', [0.08, 0.08, 0.08], [-0.64, 0.96, 0], 'ceramic');
  const near = part('prop', 'vase', [0.06, 0.08, 0.06], [0, 0.96, 0], 'glass');
  top.study = 'desk';
  cup.parent = near.parent = 1;
  cup.id = 2;
  near.id = 3;
  const cell = (x, w) => part('table', 'desk', [w, 0.039, 0.78], [x, 0.9, 0]).mesh.geometry;
  top.cuts = [-0.56, 0, 0.56].map((x) => {
    const g = cell(x, 0.56);
    g.userData.children = [cell(x - 0.14, 0.28), cell(x + 0.14, 0.28)];
    g.setAttribute(
      'outside',
      new T.Uint8BufferAttribute(new Uint8Array(g.attributes.position.count).fill(1), 1),
    );
    g.setAttribute(
      'partId',
      new T.Uint16BufferAttribute(new Uint16Array(g.attributes.position.count).fill(1), 1),
    );
    return g;
  });
  const { world, hit, body, advance } = await game(t, top, cup, near);
  for (let stage = 1; stage <= 4; stage++) hit(top, 'axe', stage);
  assert.deepEqual(
    top.shards.map((s) => s.loose),
    [false, true, false],
  );
  assert.ok(!cup.free && near.free && !body(top).isEnabled());
  advance(3);
  const prior = world.snapshot(),
    strip = top.shards[1],
    pose = strip.mesh.matrix.clone();
  hit(top, 'axe', 4, { shard: 1 });
  assert.equal(top.shards.length, 4);
  for (const i of [1, 3]) {
    assert.ok(top.shards[i].mesh.matrix.equals(pose));
    assert.ok(strip.mesh.geometry.userData.children.includes(top.shards[i].mesh.geometry));
  }
  world.restore(prior);
  assert.equal(top.shards[1], strip);
  assert.ok(body(strip).isDynamic());
  hit(top, 'axe', 4, { shard: 0 });
  assert.ok(cup.free);
});

test('desk and chair keep their bearings under a local dent, then shed narrow fragments and rewind', async (t) => {
  for (const [profile, role, dims] of [
    ['table', 'desk', [1.68, 0.039, 0.78]],
    ['chair', 'seat', [0.46, 0.026, 0.4]],
  ]) {
    const p = part(profile, role, dims),
      { hit, world, body } = await game(t, p),
      rest = world.snapshot();
    const original = p.mesh.geometry,
      top = p.box.max.y;
    const height = (x) =>
      new T.Raycaster(new T.Vector3(x, 1, 0), new T.Vector3(0, -1, 0)).intersectObject(p.mesh)[0].point.y;
    assert.equal(hit(p, 'axe', 1).broken, 0);
    assert.ok(height(0) < top - 0.002 && Math.abs(height(0.19) - top) < 1e-6);
    world.restore(rest);
    assert.equal(hit(p, 'pry', 1).broken, 1);
    assert.ok(!p.shards);
    world.restore(rest);
    const first = hit(p, 'mallet', 1),
      dented = world.snapshot(),
      dent = p.mesh.geometry;
    assert.ok(!first.broken && first.scatter > 12 && body(p).isEnabled() && !p.loose);
    assert.ok(height(0) < top - 0.005 && Math.abs(height(0.19) - top) < 1e-6);
    assert.ok(hit(p, 'mallet', 2).broken >= 6);
    assert.ok(p.shards.every((s) => s.size.x * s.size.z < 0.51 * dims[0] * dims[2]));
    world.restore(dented);
    assert.equal(p.mesh.geometry, dent);
    assert.ok(!p.shards);
    world.restore(rest);
    assert.equal(p.mesh.geometry, original);
    assert.ok(Math.abs(height(0) - top) < 1e-6);
  }
});

test('a shared snapshot rebuilds current cut slots and settled transforms without striking again', async (t) => {
  const make = () => part('prop', 'body', [0.38, 0.03, 0.22]);
  const a = make(), b = make();
  const host = await game(t, a), peer = await game(t, b);
  const initial = peer.world.snapshot();
  host.hit(a, 'saw', 3);
  assert.equal(a.shards.length, 2);
  host.advance(160);
  const state = JSON.parse(JSON.stringify(host.world.captureRoom()));
  for (const _ of peer.world.installRoom(state)) { /* drain loader */ }
  assert.equal(peer.world.count, host.world.count);
  for (const [i, shard] of b.shards.entries()) {
    const original = a.shards[i];
    assert.deepEqual(shard.mesh.geometry.attributes.position.array, original.mesh.geometry.attributes.position.array);
    assert.ok(new T.Vector3().copy(peer.body(shard).translation()).distanceTo(host.body(original).translation()) < 0.001);
    assert.equal(peer.body(shard).isSleeping(), host.body(original).isSleeping());
  }
  peer.world.restore(initial);
  assert.equal(peer.world.count, 0);
  assert.equal(b.shards, null);
});
