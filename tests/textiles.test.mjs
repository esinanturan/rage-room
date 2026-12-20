import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as T from 'three';
import { createTextiles, seamAt, weaveOf } from '../src/textiles/textiles.js';
import { createJoints, stageKey } from '../src/physics/joints.js';
import { createPicker } from '../src/game/picking.js';
import { chairBearing } from '../src/textiles/cloth-bearing.js';
import { article } from '../src/textiles/cloth-net.js';
import { clothSolver } from '../src/textiles/cloth.js';

function panel(profile, role, id, y = 1) {
  const g = new T.PlaneGeometry(1.4, 1.4, 70, 70).rotateX(-Math.PI / 2).translate(0, y, 0);
  g.setAttribute('fibreRest', g.attributes.position);
  g.setAttribute(
    'outside',
    new T.Uint8BufferAttribute(new Uint8Array(g.attributes.position.count).fill(1), 1),
  );
  g.computeBoundingBox();
  const mesh = new T.Mesh(g),
    p = {
      profile,
      role,
      kind: 'fabric',
      id,
      index: id,
      mesh,
      apartment: true,
      authored: true,
      field: -1,
      box: g.boundingBox.clone(),
      size: g.boundingBox.getSize(new T.Vector3()),
      parent: 12,
      fromModel: new T.Matrix4().makeTranslation(0, 0, -2),
    };
  p.weave = weaveOf(p);
  mesh.userData.part = p;
  return p;
}
function contact(p, x = 0, prior = []) {
  const h = {
    piece: p.index,
    id: p.id,
    profile: p.profile,
    kind: p.kind,
    weave: p.weave,
    localNormal: new T.Vector3(0, 1, 0),
    localPoint: new T.Vector3(x, 1, 0),
    role: p.role,
  };
  h.seam = seamAt(h, prior);
  h.stage = prior.filter((a) => stageKey(a) === stageKey(h)).length + 1;
  return h;
}
const center = 35 * 71 + 35;
const height = (p, delta = 0) => p.mesh.geometry.attributes.position.getY(center + delta);

// Two registered skins in the same row-major layout as flat_bed._sheet.
function blanket(role = 'throw', top = 0.53, bottom = 0.52) {
  const p = panel('cloth', role, role === 'duvet' ? 2 : 1),
    g = p.mesh.geometry,
    xyz = [],
    uv = [],
    indices = [];
  for (const y of [top, bottom])
    for (let j = 0; j <= 60; j++)
      for (let i = 0; i <= 60; i++) {
        const a = xyz.length / 3;
        xyz.push(i * 0.01 - 0.3, y, j * 0.01 - 0.3);
        uv.push(i / 60, j / 60);
        if (i && j) indices.push(a - 62, a - 1, a, a - 62, a, a - 61);
      }
  g.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
  g.setAttribute('fibreRest', g.attributes.position);
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeBoundingBox();
  p.box = g.boundingBox.clone();
  p.size = p.box.getSize(new T.Vector3());
  return p;
}
const ledge = () => ({
  id: 12,
  role: 'seat',
  box: new T.Box3(new T.Vector3(-0.4, 0.2, -0.4), new T.Vector3(0.4, 0.52, 0.4)),
  size: new T.Vector3(0.8, 0.32, 0.8),
});
function advanceCloth(cloth, steps, target) {
  for (let i = 0; i < steps; i++) cloth.drapes.step(target);
  cloth.tick(steps / 60);
}

test('one corner lifts first, the hem follows, then the blanket slides off and folds on the floor', () => {
  const p = blanket(),
    g = p.mesh.geometry,
    fringe = panel('cloth', 'fringe', 2);
  fringe.parent = 1;
  fringe.center = new T.Vector3(0.3, 0.51, 0.3);
  fringe.box.setFromCenterAndSize(fringe.center, new T.Vector3(0.01, 0.04, 0.01));
  const cloth = createTextiles([p, fringe, ledge()]),
    target = new T.Vector3(1.5, 1.05, 0.3);
  assert.ok(cloth.drapes.grab(p, { localPoint: fringe.center }));
  advanceCloth(cloth, 5, target);
  const pos = g.attributes.position;
  assert.ok(pos.getY(3720) > pos.getY(0) + 0.05);
  advanceCloth(cloth, 50, target);
  assert.ok(pos.getX(3720) > 1.45 && fringe.mesh.matrix.elements[12] > 1);
  assert.ok(g.boundingBox.min.x > 0.4 && g.boundingBox.max.y > 0.95);
  cloth.drapes.release();
  advanceCloth(cloth, 32);
  assert.ok(g.boundingBox.min.y < 0.025 && g.boundingBox.min.y > 0);
  assert.ok(g.boundingBox.max.y < 0.4 && g.boundingBox.max.y - g.boundingBox.min.y > 0.025);
  const state = cloth.drapes.snapshot(),
    pose = pos.array.slice();
  advanceCloth(cloth, 310);
  assert.equal(cloth.drapes.awake, false);
  cloth.clear();
  assert.equal(pos.getX(3720), Math.fround(0.3));
  assert.equal(fringe.mesh.matrix.elements[12], 0);
  cloth.drapes.restore(state);
  cloth.tick(10);
  for (let i = 0; i < pose.length; i++) assert.ok(Math.abs(pos.array[i] - pose[i]) < 1e-5);
});

test('a settled knit wakes on contact and clears a quilt ridge between knots through a lift', () => {
  const duvet = blanket('duvet', 0.6, 0.52),
    knit = blanket('bedding', 0.615, 0.605);
  const g = duvet.mesh.geometry,
    pos = g.attributes.position;
  for (let j = 0; j <= 60; j++)
    for (let i = 0; i <= 60; i++) {
      pos.setY(j * 61 + i, 0.6 + 0.036 * Math.exp(-((i - 33) ** 2 + (j - 33) ** 2) / 3));
    }
  g.computeBoundingBox();
  duvet.box.copy(g.boundingBox);
  const cloth = createTextiles([duvet, knit, ledge()]),
    hand = new T.Vector3(0, 0.56, 0);
  const ray = new T.Raycaster(new T.Vector3(0.03, 2, 0.03), new T.Vector3(0, -1, 0));
  const surface = (p) => ray.intersectObject(p.mesh)[0].point.y;
  const awake = () => cloth.drapes.metrics().find((p) => p.role === 'bedding').awake;
  // A transmitted strike reaches the knit before anyone grabs it. There
  // is still a full ridge between the knots of the untouched upper net.
  const hit = contact(duvet);
  hit.localPoint.set(0.03, 0.636, 0.03);
  cloth.hit(duvet, hit, 0);
  advanceCloth(cloth, 5);
  assert.ok(surface(knit) > surface(duvet) + 0.005);
  cloth.clear();
  cloth.drapes.grab(duvet, { localPoint: hand });
  advanceCloth(cloth, 70, hand);
  assert.equal(awake(), false);
  assert.ok(surface(knit) > surface(duvet) + 0.005);
  hand.y = 0.89;
  advanceCloth(cloth, 6, hand);
  assert.equal(awake(), true);
  assert.ok(surface(duvet) > 0.8 && surface(knit) > surface(duvet) + 0.005);
  // Check the drawn yarn along the grip, not just the net's rest lengths.
  const a = new T.Vector3(),
    b = new T.Vector3(),
    skin = g.attributes.position;
  for (let i = 30 * 61; i < 30 * 61 + 60; i += 6) {
    assert.ok(a.fromBufferAttribute(skin, i).distanceTo(b.fromBufferAttribute(skin, i + 6)) < 0.095);
  }
  cloth.drapes.release();
  advanceCloth(cloth, 120);
  assert.equal(cloth.drapes.awake, false);
  assert.ok(surface(knit) > surface(duvet) && surface(knit) < 0.69);
});

test('a struck throw cannot bury its lower face in the seat between knots, but clears the lip when pulled', () => {
  const throwPart = blanket(),
    base = ledge(),
    g = throwPart.mesh.geometry;
  throwPart.study = 'throw';
  const cloth = createTextiles([throwPart, base]);
  const h = contact(throwPart);
  h.localPoint.set(0.027, 0.53, 0.027);
  cloth.hit(throwPart, h, 0);
  advanceCloth(cloth, 5);
  const bottom = 61 * 61 + 33 * 61 + 33,
    skin = g.attributes.position;
  assert.ok(skin.getY(bottom) >= base.box.max.y);
  const hand = new T.Vector3(1, 0.15, 0);
  cloth.drapes.grab(throwPart, h);
  advanceCloth(cloth, 45, hand);
  assert.ok(skin.getX(bottom) > base.box.max.x && skin.getY(bottom) < base.box.min.y);
  cloth.drapes.release();
});

test('a blanket falls only when its actual support breaks, and replay restores the moving shape', () => {
  const p = blanket(),
    support = ledge(),
    cloth = createTextiles([p, support]);
  cloth.drapes.lostSupport(new Set([ledge()]));
  assert.equal(cloth.drapes.awake, false);
  support.loose = true;
  cloth.drapes.lostSupport(new Set([support]));
  advanceCloth(cloth, 7);
  const state = cloth.drapes.snapshot();
  assert.ok(p.mesh.geometry.boundingBox.max.y < 0.5);
  advanceCloth(cloth, 6);
  const y = p.mesh.geometry.boundingBox.min.y;
  cloth.clear();
  cloth.drapes.restore(state);
  advanceCloth(cloth, 6);
  assert.ok(Math.abs(p.mesh.geometry.boundingBox.min.y - y) < 1e-5);
  advanceCloth(cloth, 50);
  assert.ok(p.mesh.geometry.boundingBox.max.y < 0.05);
});

test('duvet deflects locally, sends a delayed wave through the cover, rebounds and rewinds to rest', () => {
  const quilt = panel('cloth', 'duvet', 1),
    cover = panel('cloth', 'bedding', 2, 1.02),
    far = panel('cloth', 'throw', 3);
  far.parent = 14;
  const cloth = createTextiles([quilt, cover, far]),
    h = contact(quilt);
  cloth.hit(quilt, h, 1);
  cloth.tick(1.08);
  const first = height(quilt),
    outer = height(quilt, 12);
  assert.ok(first < 0.94 && height(cover) < 0.97);
  assert.equal(height(quilt, 32), 1);
  assert.equal(height(far), 1);
  cloth.tick(1.21);
  assert.ok(height(quilt) > first + 0.04 && height(quilt, 12) < outer - 0.01);
  cloth.tick(3);
  const settled = height(quilt);
  assert.ok(settled > first && settled < 1);
  cloth.clear();
  assert.equal(height(quilt), 1);
  cloth.hit(quilt, h);
  cloth.tick(9);
  assert.equal(height(quilt), settled);
});

test('floor cloth cannot sink out of sight after the wave or on replay', () => {
  const rug = panel('cloth', 'rug', 1, 0.012),
    cloth = createTextiles([rug]),
    h = contact(rug);
  h.seam.origin.y = 0.012;
  cloth.hit(rug, h, 0);
  assert.equal(cloth.tick(0.07), true);
  assert.ok(height(rug) > 0.002);
  assert.equal(cloth.tick(2), true);
  assert.ok(height(rug) > 0.002);
  assert.equal(cloth.tick(3), false);
  const settled = height(rug);
  cloth.clear();
  cloth.hit(rug, h);
  cloth.tick(4);
  assert.equal(height(rug), settled);
});

test('replay keeps the cloth layers linked at contact even when the supporting chair has moved', () => {
  const upper = panel('cloth', 'garment', 1),
    lower = panel('cloth', 'garment', 2, 0.98);
  const cloth = createTextiles([upper, lower]),
    h = contact(upper);
  cloth.hit(upper, h, 0);
  cloth.tick(2);
  const dent = height(lower);
  assert.ok(dent < 0.97);
  cloth.clear();
  lower.moved = upper.moved = true;
  cloth.hit(upper, h);
  cloth.tick(3);
  assert.equal(height(lower), dent);
});

test('a hard blow slips both hanging layers onto their own seat, including after rewind', () => {
  const seat = panel('chair', 'seat', 12, 0.45),
    shirt = panel('cloth', 'garment', 1);
  const second = panel('cloth', 'garment', 2, 0.98),
    other = panel('cloth', 'garment', 3);
  other.parent = 20;
  const cloth = createTextiles([seat, shirt, second, other]),
    h = { ...contact(shirt), tool: 'mallet' };
  cloth.hit(shirt, h, 0);
  cloth.tick(0.14);
  assert.ok(height(shirt) > 0.65 && height(shirt) < 0.99);
  cloth.tick(2);
  const settled = height(shirt);
  assert.ok(settled > 0.45 && settled < 0.62 && height(second) < 0.62 && height(other) === 1);
  cloth.clear();
  assert.equal(height(shirt), 1);
  cloth.hit(shirt, h);
  cloth.tick(3);
  assert.equal(height(shirt), settled);
});

test('a chair seat stays upholstered and a bed loses its mattress only with the last slat', () => {
  const seat = panel('chair', 'seat', 1),
    mattress = panel('bed', 'mattress', 2);
  const bed = (role, kind) => ({ id: 2, profile: 'bed', apartment: true, role, kind, bay: 0 });
  const stud = bed('rail', 'metal'),
    rail = bed('rail', 'wood'),
    slat = bed('base', 'wood'),
    last = bed('base', 'wood');
  const joints = createJoints(
    new Map([
      [1, [seat]],
      [2, [mattress, stud, rail, slat, last]],
    ]),
  );
  for (const p of [seat, stud, rail, slat, last]) {
    const released = joints.release(p, { ...p, stage: 6 });
    assert.equal(released.has(seat), false);
    assert.equal(released.has(mattress), p === last);
    for (const q of released) q.loose = true;
  }
});

test('only the open pane lifts its own curtain, from the middle down, and undo preserves the wave phase', () => {
  const curtain = panel('cloth', 'curtain', 1),
    g = curtain.mesh.geometry;
  g.rotateZ(Math.PI / 2);
  g.computeBoundingBox();
  curtain.box = g.boundingBox.clone();
  curtain.center = curtain.box.getCenter(new T.Vector3());
  const pane = { role: 'window', size: new T.Vector3(0.01, 1, 0.8), center: new T.Vector3(-1.2, 0, 0) };
  const distant = { ...pane, center: new T.Vector3(-1.2, 0, 3), loose: true };
  const cloth = createTextiles([curtain, pane, distant]);
  const advance = (n) => {
    for (let i = 0; i < n; i++) cloth.drapes.step();
    cloth.tick(0);
  };
  const x = (i) => g.attributes.position.getX(i);
  const rail = center + 35,
    hem = center - 35;
  advance(12);
  assert.equal(x(center), -1);
  pane.loose = true;
  advance(16);
  assert.ok(x(center) > -0.9);
  assert.equal(x(rail), -1);
  const snapshot = cloth.drapes.snapshot(),
    moving = x(hem);
  advance(13);
  const next = x(hem);
  assert.notEqual(next, moving);
  cloth.clear();
  cloth.drapes.restore(snapshot);
  cloth.tick(0);
  assert.equal(x(hem), moving);
  advance(13);
  assert.equal(x(hem), next);
  advance(245);
  assert.equal(x(hem), -1);
  assert.equal(cloth.tick(5), false);
  pane.loose = false;
  cloth.clear();
  advance(10);
  assert.equal(x(center), -1);
});

test('ripped cloth retains its texture at surviving stitches; only stuffed panels expose solid fill', () => {
  for (const [profile, role] of [
    ['cloth', 'garment'],
    ['cloth', 'duvet'],
    ['sofa', 'seat'],
  ]) {
    const p = panel(profile, role, 1),
      cloth = createTextiles([p]),
      history = [];
    const skin = p.mesh.material,
      texture = (skin.map = new T.Texture()),
      g = p.mesh.geometry;
    let disposed = false;
    texture.addEventListener('dispose', () => {
      disposed = true;
    });
    for (let i = 0; i < 4; i++) {
      const h = contact(p, 0, history);
      history.push(h);
      cloth.hit(p, h, i);
      cloth.tick(i + 0.2);
    }
    const trim = p.mesh.children[0],
      { uv, position } = trim.geometry.attributes;
    assert.equal(trim.material[0].map, texture);
    const sewn = new Set(g.index.array.subarray(0, g.drawRange.count));
    assert.ok(trim.geometry.groups[0].count > 0);
    for (let i = 0; i < trim.geometry.groups[0].count / 18; i++) {
      const root = 8 * i,
        j = Math.round(uv.getX(root) * 70) + 71 * Math.round((1 - uv.getY(root)) * 70);
      assert.ok(sewn.has(j));
      assert.ok(Math.abs(position.getY(root) - g.attributes.position.getY(j)) < 0.01);
    }
    if (role === 'garment') assert.equal(trim.geometry.groups.length, 1);
    else {
      const { start, count } = trim.geometry.groups[1];
      let high = -Infinity,
        low = Infinity;
      for (let i = start; i < start + count; i++) {
        const y = position.getY(trim.geometry.index.getX(i));
        high = Math.max(high, y);
        low = Math.min(low, y);
      }
      assert.ok(high - low > 0.03);
    }
    cloth.clear();
    assert.equal(p.mesh.children.length, 0);
    assert.equal(disposed, false);
  }
});

test('a nearby sofa hit widens one seam, a remote one starts afresh and neither ejects a cushion', () => {
  const seat = panel('sofa', 'seat', 1),
    cloth = createTextiles([seat]),
    history = [];
  const joints = createJoints(new Map([[1, [seat]]]));
  for (let i = 0; i < 8; i++) {
    const h = contact(seat, (i % 2) * 0.06, history);
    assert.equal(h.stage, i + 1);
    assert.equal(joints.release(seat, h).size, 0);
    assert.ok(h.filling);
    cloth.hit(seat, h, i);
    cloth.tick(i + 0.24);
    history.push(h);
  }
  assert.equal(seat.mesh.children.length, 1);
  assert.ok(height(seat) > 0.9);
  assert.equal(contact(seat, 0.39, history).stage, 1);
  cloth.clear();
  assert.equal(height(seat), 1);
  assert.equal(seat.mesh.children.length, 0);
});

test('a real hole lets the next ray reach the duvet, undo restores the cover and its original pick coordinates', () => {
  const top = panel('cloth', 'bedding', 1),
    bottom = panel('cloth', 'duvet', 2, 0.85);
  const cloth = createTextiles([top, bottom]);
  const camera = new T.PerspectiveCamera(60, 1, 0.02, 10);
  camera.position.set(0, 2, 0);
  camera.rotation.x = -Math.PI / 2;
  camera.updateMatrixWorld();
  const picker = createPicker(
    {
      parts: [null, top, bottom],
      selected: [top.mesh, bottom.mesh],
      colors: ['unknown', 'fabric'],
      lens: 850,
      depthStep: 0.03,
    },
    camera,
    [{ rect: [0, 0, 100, 100] }, { rect: [0, 0, 100, 100] }],
  );
  const pick = () => picker.at(0.5, 0.5, 'walk');
  const original = top.mesh.geometry.index.array.slice();
  assert.equal(pick().piece, 1);
  const history = [];
  for (let i = 0; i < 4; i++) {
    const h = contact(top, 0, history);
    history.push(h);
    cloth.hit(top, h, i);
    cloth.tick(i + 0.07);
    if (!i) {
      assert.ok(pick().point.y < 0.95);
      assert.ok(Math.abs(pick().localPoint.y - 1) < 1e-5);
    }
  }
  assert.equal(pick().piece, 2);
  cloth.clear();
  assert.equal(pick().piece, 1);
  assert.deepEqual(top.mesh.geometry.index.array, original);
});

function textilePick(p) {
  const camera = new T.PerspectiveCamera(60, 1, 0.02, 10);
  camera.rotation.x = -Math.PI / 2;
  const picker = createPicker(
    {
      parts: [null, p],
      selected: [p.mesh],
      scenery: true,
      colors: ['unknown', 'fabric'],
      lens: 850,
      depthStep: 0.03,
    },
    camera,
    [{ rect: [0, 0, 100, 100] }],
  );
  return (x = 0, z = 0) => {
    camera.position.set(x, 2, z);
    camera.updateMatrixWorld();
    return picker.at(0.5, 0.5, 'walk');
  };
}
function strike(cloth, p, point, tool, history, time) {
  const h = { ...point, tool };
  h.seam = seamAt(h, history);
  h.stage = 1 + history.filter((q) => stageKey(q) === stageKey(h)).length;
  history.push(h);
  cloth.hit(p, h, time);
  cloth.tick(time + 0.5);
  return h;
}

for (const kind of ['throw', 'seat', 'rug'])
  test(`${kind}: tool openings cut the picked skin and rewind`, () => {
    const p =
      kind === 'throw' ? blanket('throw', 1, 0.99) : panel(kind === 'seat' ? 'chair' : 'cloth', kind, 1);
    if (kind === 'seat') {
      const g = (p.mesh.geometry = new T.BoxGeometry(0.447, 0.029, 0.431).translate(0, 0.9855, 0));
      g.setAttribute('fibreRest', g.attributes.position);
      g.computeBoundingBox();
      p.box.copy(g.boundingBox);
      p.box.getSize(p.size);
    }
    p.study = kind === 'seat' ? 'chair' : kind;
    p.mesh.material.side = T.DoubleSide;
    const cloth = createTextiles([p]),
      pick = textilePick(p);
    if (kind === 'throw') assert.ok(p.drape);
    const start = pick().localPoint;
    for (const tool of ['saw', 'drill', 'pry']) {
      strike(cloth, p, pick(), tool, [], 0);
      assert.ok(!pick(), `${tool} should pass through both faces`);
      assert.equal(!pick(0.105, 0), tool === 'saw', 'only the saw makes a long slit');
      if (tool === 'drill') assert.ok(pick(0, 0.038), 'the bore leaves the surrounding fabric intact');
      if (tool === 'pry')
        assert.ok(p.mesh.geometry.boundingBox.max.y > start.y + 0.02, 'hook raises one bank');
      assert.ok(pick(0.2, 0.19), 'remote fibres survive');
      cloth.clear();
      assert.ok(pick().localPoint.distanceTo(start) < 1e-5);
      assert.ok(pick(0.105, 0) && pick(0, 0.038));
      assert.equal(p.mesh.children.length, 0);
    }
  });

test('a held oblique pass opens the cover, down and full mattress depth; undo keeps the first moving rip', () => {
  const cover = blanket('bedding', 0.84, 0.83),
    duvet = blanket('duvet', 0.81, 0.68);
  const mattress = panel('bed', 'mattress', 3),
    base = panel('bed', 'base', 4, 0.45);
  const box = (mattress.mesh.geometry = new T.BoxGeometry(0.82, 0.22, 1.34).translate(0, 0.57, 0));
  box.setAttribute('fibreRest', box.attributes.position);
  box.computeBoundingBox();
  mattress.box.copy(box.boundingBox);
  mattress.box.getSize(mattress.size);
  mattress.study = 'mattress';
  mattress.parent = null;
  cover.parent = duvet.parent = mattress.id;
  cover.study = 'quilt';
  duvet.study = 'duvet';
  const layers = [cover, duvet, mattress];
  for (const p of layers) p.mesh.material.side = T.DoubleSide;
  const cloth = createTextiles(layers),
    history = [];
  const camera = new T.PerspectiveCamera(60, 1, 0.02, 10);
  camera.position.set(0.007, 1.74, -0.917);
  camera.lookAt(0.007, 0.84, -0.017);
  camera.updateMatrixWorld();
  const all = [...layers, base],
    regions = all.map(() => ({ rect: [0, 0, 100, 100] }));
  const picker = createPicker(
    {
      parts: [null, ...all],
      selected: all.map((p) => p.mesh),
      scenery: true,
      colors: ['unknown', 'fabric'],
      lens: 850,
      depthStep: 0.03,
    },
    camera,
    regions,
  );
  const pick = () => picker.at(0.5, 0.5, 'walk');
  function saw(p, time) {
    const h = pick();
    assert.equal(h.role, p.role);
    h.tool = 'saw';
    h.inward = h.point.clone().sub(camera.position).normalize();
    h.seam = seamAt(h, history);
    h.stage = 1;
    history.push(h);
    cloth.hit(p, h, time);
    for (let i = 0; i < 9; i++) cloth.drapes.step();
    cloth.tick(time + 0.155);
    const trim = p.mesh.children[0];
    assert.ok(trim.geometry.groups[0].count > 0);
    if (p !== cover) assert.ok(trim.geometry.groups[1].count > 0, 'both banks expose stuffing');
    return trim.geometry.attributes.position.array;
  }
  const fringe = saw(cover, 0).slice(),
    saved = cloth.drapes.snapshot();
  saw(duvet, 0.155);
  saw(mattress, 0.31);
  assert.equal(pick().role, 'base');
  cloth.clear();
  cloth.hit(cover, history[0]);
  cloth.drapes.restore(saved);
  cloth.tick(2);
  assert.equal(pick().role, 'duvet');
  const replay = cover.mesh.children[0].geometry.attributes.position.array;
  assert.equal(replay.length, fringe.length);
  for (let i = 0; i < fringe.length; i++) assert.ok(Math.abs(replay[i] - fringe[i]) < 1e-5);
  assert.ok(cloth.drapes.grab(cover, { localPoint: new T.Vector3(0.2, 0.84, 0) }));
  cloth.drapes.release();
  cloth.clear();
  assert.equal(pick().role, 'bedding');
});

test('a chainsaw rolls the printed cover back in a wide channel and can open a second one beside it', () => {
  const cover = panel('cloth', 'bedding', 1),
    history = [];
  const skin = cover.mesh.material,
    print = (skin.map = new T.Texture());
  const cloth = createTextiles([cover]),
    pick = textilePick(cover);
  const first = strike(cloth, cover, pick(), 'saw', history, 0);
  assert.ok(!pick(0.31) && !pick(-0.31) && !pick(0, 0.103) && !pick(0, -0.103));
  assert.ok(pick(0.53) && pick(0, 0.235));
  const trim = cover.mesh.children[0];
  assert.equal(trim.material[0].map, print);
  const { position } = trim.geometry.attributes;
  let high = 0;
  for (let i = 0; i < position.count; i++) high = Math.max(high, position.getY(i));
  assert.ok(high > 1.08, 'the curled lip stands proud of the cover after the impulse');
  strike(cloth, cover, pick(0, 0.32), 'saw', history, 1);
  assert.ok(!pick() && !pick(0, 0.32) && pick(0, 0.58));
  cloth.clear();
  cloth.hit(cover, first);
  cloth.tick(3);
  assert.ok(!pick() && pick(0, 0.32));
});

test('a bit narrower than a coarse fold still pierces the face under the reticle', () => {
  const p = panel('cloth', 'foldedTowel', 1);
  const g = (p.mesh.geometry = new T.PlaneGeometry(0.36, 0.36, 4, 4)
    .rotateX(-Math.PI / 2)
    .translate(0, 1, 0));
  g.setAttribute('fibreRest', g.attributes.position);
  g.computeBoundingBox();
  p.box.copy(g.boundingBox);
  p.box.getSize(p.size);
  p.study = 'folded-towels';
  const cloth = createTextiles([p]),
    pick = textilePick(p);
  strike(cloth, p, pick(0.008, 0.011), 'drill', [], 0);
  assert.ok(!pick(0.008, 0.011) && pick(-0.04, -0.04));
  cloth.clear();
  assert.ok(pick(0.008, 0.011));
});

test('another saw cycle caught on the lip extends the same cut through both skins', () => {
  const p = blanket('throw', 1, 0.99),
    history = [];
  p.study = 'throw';
  p.mesh.material.side = T.DoubleSide;
  const cloth = createTextiles([p]),
    pick = textilePick(p);
  strike(cloth, p, pick(), 'saw', history, 0);
  assert.ok(pick(0.155, 0));
  const second = strike(cloth, p, pick(0, 0.032), 'saw', history, 1);
  assert.equal(second.stage, 2);
  assert.ok(!pick(0.155, 0));
});

test('parallel tracks across the rug follow the incoming bar and leave the uncut strip between them', () => {
  const p = panel('cloth', 'rug', 1),
    cloth = createTextiles([p]),
    pick = textilePick(p),
    history = [];
  const pass = (x, time) =>
    strike(cloth, p, { ...pick(x), inward: new T.Vector3(0, -1, 1).normalize() }, 'saw', history, time);
  pass(0, 0);
  assert.ok(!pick(0, 0.11) && pick(0.11, 0));
  pass(0.09, 1);
  assert.ok(!pick(0, 0.11) && !pick(0.09, 0.11) && pick(0.045, 0));
});

test('a new bore beside a saw cut preserves the slit; replay removes only the later damage', () => {
  const p = panel('cloth', 'rug', 1),
    cloth = createTextiles([p]),
    pick = textilePick(p),
    history = [];
  const saw = strike(cloth, p, pick(), 'saw', history, 0);
  const state = cloth.drapes.snapshot(),
    pose = p.mesh.geometry.attributes.position.array.slice();
  const drill = strike(cloth, p, pick(0, 0.058), 'drill', history, 1);
  assert.equal(drill.stage, 1);
  assert.ok(!pick(0.1, 0) && !pick(0, 0.058));
  cloth.clear();
  cloth.hit(p, saw);
  cloth.drapes.restore(state);
  cloth.tick(4);
  assert.deepEqual(p.mesh.geometry.attributes.position.array, pose);
  assert.ok(!pick(0.1, 0) && pick(0, 0.058));
});

function articlePanel(study, role, id, y, width = 0.32, depth = 0.24) {
  const p = panel('cloth', role, id, y),
    g = p.mesh.geometry;
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i),
      v = 1 - uv.getY(i);
    if (study === 'shirt' || study === 'jeans') uv.setXY(i, 0.02 + 0.802 * u, 0.6 * v);
    else uv.setXY(i, u, v);
  }
  g.scale(width / 1.4, 1, depth / 1.4);
  g.computeBoundingBox();
  p.box.copy(g.boundingBox);
  p.box.getSize(p.size);
  p.center = p.box.getCenter(new T.Vector3());
  p.study = study;
  return p;
}

test('successive saw cuts follow the same shirt pattern after restart', () => {
  const p = articlePanel('shirt', 'garment', 1, 0.5),
    cloth = createTextiles([p]),
    g = p.mesh.geometry;
  function cut(stage) {
    const h = { ...contact(p), tool: 'saw', stage };
    h.localPoint.copy(p.center);
    cloth.hit(p, h, stage);
    return g.index.array.slice(0, g.drawRange.count);
  }
  const first = cut(1),
    widened = cut(2);
  assert.ok(first.length < g.index.count && widened.length < first.length && widened.length > 0);
  cloth.clear();
  assert.deepEqual(cut(1), first);
  assert.deepEqual(cut(2), widened);
});

test('batched chair folds and friction match the scalar solver through motion and release', () => {
  const seat = {
    role: 'seat', kind: 'wood', fit: new T.Matrix4(),
    box: new T.Box3(new T.Vector3(-0.11, 0.42, -0.1), new T.Vector3(0.11, 0.5, 0.1)),
  };
  const bearing = chairBearing([seat]);
  function simulation(support) {
    const sheet = article(articlePanel('shirt', 'garment', 1, 0.506));
    Object.assign(sheet, { bearing: support, awake: 1, range: 0.005, drag: 0.985 });
    for (const n of sheet.nodes) {
      n.free = true;
      n.old.y += 0.012;
    }
    const solver = clothSolver([sheet], 0);
    return () => {
      const bounds = new T.Box3();
      solver.predict(bounds, 9.81 / 14400);
      solver.constrain(bounds, [], null, null, null);
      return sheet.nodes.flatMap(n => [...n.p, ...n.old]);
    };
  }
  const fast = simulation({ ...bearing, fold: assert.fail, collide: assert.fail });
  const reference = simulation({ fold: bearing.fold, collide: bearing.collide });
  function compare() {
    assert.deepEqual(fast(), reference());
  }
  compare();
  seat.fit.makeRotationZ(0.02).setPosition(0.005, 0.004, 0.002);
  bearing.update();
  bearing.advance(true);
  compare();
  bearing.advance(false);
  compare();
  seat.loose = true;
  bearing.update();
  compare();
});

test('tailored skin and bounds match the scalar fit through motion, fracture and release', () => {
  const p = articlePanel('shirt', 'garment', 1, 0.5);
  const sheet = article(p), g = p.mesh.geometry;
  const back = {
    role: 'back',
    kind: 'wood',
    box: new T.Box3(new T.Vector3(-0.11, 0.42, -0.012), new T.Vector3(0.11, 0.51, 0.012)),
    fit: new T.Matrix4(),
  };
  const bearing = chairBearing([back]);
  const fast = new T.BufferAttribute(sheet.xyz, 3);
  const scalar = g.attributes.fibreRest.clone();
  for (const { p, x, y } of sheet.nodes) {
    p.z += Math.sin(x + y) * 0.031;
    p.y += Math.cos(y) * 0.012;
  }
  function compare() {
    fast.array.set(g.attributes.fibreRest.array);
    for (let i = 0; i < fast.count; i++) fast.array[3 * i + 2] += Math.sin(i) * 0.025;
    scalar.array.set(fast.array);
    sheet.skin(scalar, bearing);
    assert.equal(sheet.skin(fast, bearing), true);
    assert.deepEqual(fast.array, scalar.array);
    assert.deepEqual(g.boundingBox, new T.Box3().setFromBufferAttribute(scalar));
    return scalar.array.slice();
  }
  const initial = compare();
  back.fit.makeRotationY(0.23).setPosition(0.023, -0.007, 0.012);
  bearing.update();
  assert.notDeepEqual(compare(), initial);
  const left = { fit: back.fit, box: back.box.clone() };
  left.box.max.x = 0;
  back.shards = [left];
  bearing.update();
  const split = compare();
  left.loose = true;
  bearing.update();
  assert.notDeepEqual(compare(), split);
});

test('a sparse upholstered chair compresses at the centre; torn foam and the supporting plank fail separately', () => {
  const pad = panel('chair', 'seat', 12, 0.465),
    wood = { ...pad, kind: 'wood', weave: undefined, index: 13, study: 'chair' };
  const g = (pad.mesh.geometry = new T.BoxGeometry(0.447, 0.029, 0.431).translate(0, 0.45, 0));
  g.computeBoundingBox();
  g.setAttribute('fibreRest', g.attributes.position);
  pad.study = 'chair';
  pad.box.copy(g.boundingBox);
  pad.box.getSize(pad.size);
  pad.center = pad.box.getCenter(new T.Vector3());
  pad.parent = wood.parent = undefined;
  const joints = createJoints(new Map([[12, [wood, pad]]])),
    cloth = createTextiles([pad, wood]);
  cloth.prime(new T.Group(), new T.BufferGeometry());
  assert.equal(pad.mesh.geometry, g);
  const ray = new T.Raycaster(new T.Vector3(0, 0.6, 0), new T.Vector3(0, -1, 0));
  const top = () => ray.intersectObject(pad.mesh, false)[0].point.y;
  const initial = top(),
    h = { ...contact(pad), study: 'chair', tool: 'axe' };
  h.localPoint.y = initial;
  for (let stage = 1; stage <= 2; stage++) {
    h.stage = stage;
    assert.equal(joints.release(pad, h).size, 0);
    cloth.hit(pad, h, stage);
    assert.ok(pad.mesh.geometry.attributes.position.count > g.attributes.position.count);
    cloth.tick(stage + 0.05);
    const low = top();
    assert.ok(low > 0.437 && low < initial - 0.005);
    cloth.tick(stage + 0.7);
    if (stage === 1) assert.ok(top() > low + 0.003 && top() < initial);
  }
  const trim = pad.mesh.children[0];
  assert.equal(trim.geometry.groups.length, 2);
  assert.deepEqual([...joints.release(pad, { ...h, stage: 4 })], [pad]);
  const broken = joints.release(wood, { ...wood, stage: 5, point: pad.center });
  assert.ok(broken.has(wood) && broken.has(pad));
  cloth.clear();
  assert.ok(Math.abs(top() - initial) < 1e-6);
});

test('a sliding back sweeps a free fold; after fracture only the attached strip still carries it', () => {
  const back = {
    role: 'back',
    kind: 'wood',
    box: new T.Box3(new T.Vector3(-0.2, 0.6, -0.012), new T.Vector3(0.2, 0.95, 0.012)),
    fit: new T.Matrix4(),
  };
  const bearing = chairBearing([back]),
    n = { p: new T.Vector3(0, 0.8, 0.02), radius: 0.005 };
  n.old = n.p.clone();
  back.fit.makeTranslation(0, 0, 0.053);
  bearing.update();
  bearing.collide(n, true);
  assert.ok(n.p.z >= 0.069);
  back.loose = true;
  const left = { fit: back.fit, box: back.box.clone() },
    right = { fit: back.fit, box: back.box.clone(), loose: true };
  left.box.max.x = right.box.min.x = 0;
  back.shards = [left, right];
  bearing.update();
  for (const side of [-1, 1]) {
    const fold = new T.Vector3(0.12 * side, 0.8, 0.053),
      anchor = fold.clone();
    anchor.z = 0.09;
    bearing.fit(fold, anchor);
    if (side < 0) assert.ok(fold.z > 0.065);
    else assert.equal(fold.z, 0.053);
  }
});

test('a pull through either face of a stationary thin back stops at that face, but passes outside the edge', () => {
  const back = {
    role: 'back',
    kind: 'wood',
    box: new T.Box3(new T.Vector3(-0.2, 0.6, -0.005), new T.Vector3(0.2, 0.95, 0.005)),
  };
  const bearing = chairBearing([back]);
  for (const sign of [-1, 1]) {
    const n = {
      p: new T.Vector3(0, 0.8, sign * -0.021),
      old: new T.Vector3(0, 0.8, sign * 0.015),
      radius: 0.005,
    };
    bearing.collide(n, false);
    assert.ok(sign * n.p.z >= 0.01);
    n.old.set(0.22, 0.8, sign * 0.015);
    n.p.set(0.22, 0.8, sign * -0.021);
    bearing.collide(n, false);
    assert.equal(n.p.z, sign * -0.021);
  }
  // Neither endpoint is inside. The diagonal segment cuts the upper corner.
  const a = { p: new T.Vector3(0, 0.96, 0), old: new T.Vector3(0, 0.973, 0) };
  const b = { p: new T.Vector3(0, 0.929, 0.012), old: new T.Vector3(0, 0.93, 0.025) };
  a.warp = b;
  bearing.fold([a, b]);
  const p = new T.Vector3();
  for (let i = 0; i <= 20; i++) assert.ok(!back.box.containsPoint(p.lerpVectors(a.p, b.p, i / 20)));
});

test('a moving chair carries both patterns only at contact; no invisible seat remains after loss of both layers', () => {
  const pad = ledge(),
    wood = ledge();
  Object.assign(pad, { kind: 'fabric', fit: new T.Matrix4() });
  Object.assign(wood, { kind: 'wood', fit: new T.Matrix4() });
  wood.box.max.y = 0.49;
  const denim = articlePanel('jeans', 'garment', 1, 0.533),
    poplin = articlePanel('shirt', 'garment', 2, 0.545);
  const cloth = createTextiles([pad, wood, denim, poplin]);
  cloth.shake(12, 0, { nx: 0, nz: 0 });
  for (let i = 1; i <= 24; i++) {
    pad.fit.makeTranslation(0.003 * i, 0, 0);
    wood.fit.copy(pad.fit);
    cloth.drapes.step();
  }
  cloth.tick(0.4);
  assert.ok(height(denim) >= 0.52 && height(poplin) >= 0.52);
  assert.ok(denim.mesh.geometry.attributes.position.getX(center) > 0.005);
  const state = cloth.drapes.snapshot(),
    pose = height(denim);
  pad.loose = true;
  cloth.drapes.lostSupport(new Set([pad]));
  advanceCloth(cloth, 28);
  assert.ok(height(denim) >= 0.49 && height(denim) < 0.52);
  wood.loose = true;
  cloth.drapes.lostSupport(new Set([wood]));
  advanceCloth(cloth, 55);
  assert.ok(height(denim) < 0.09 && height(poplin) < 0.09);
  pad.loose = wood.loose = false;
  cloth.clear();
  cloth.drapes.restore(state);
  cloth.tick(3);
  assert.ok(Math.abs(height(denim) - pose) < 1e-5);
});

const flat = new URL('../content/apartment/flat.json', import.meta.url);
function apartmentParts(study, include = () => true) {
  const { pieces, compression, studies } = JSON.parse(readFileSync(flat, 'utf8'));
  const id = pieces.find((p) => p.study === study).support,
    files = new Map();
  const parts = pieces
    .filter((p) => !p.shard && (p.object === id || p.support === id) && include(p))
    .map((p) => {
      if (!files.has(p.file)) {
        const bytes = readFileSync(new URL(p.file, flat));
        files.set(p.file, compression === 'gzip' ? gunzipSync(bytes) : bytes);
      }
      const bytes = files.get(p.file),
        at = bytes.byteOffset + p.offset,
        g = new T.BufferGeometry();
      const stream = new T.InterleavedBuffer(new Float32Array(bytes.buffer, at, p.vertices * 8), 8);
      for (const [name, n, k] of [
        ['position', 3, 0],
        ['normal', 3, 3],
        ['uv', 2, 6],
      ])
        g.setAttribute(name, new T.InterleavedBufferAttribute(stream, n, k));
      g.setIndex(new T.BufferAttribute(new Uint32Array(bytes.buffer, at + p.vertices * 32, p.indices), 1));
      const weave = weaveOf(p);
      if (weave) g.setAttribute('fibreRest', g.attributes.position);
      g.computeBoundingBox();
      const box = g.boundingBox.clone(),
        size = box.getSize(new T.Vector3()),
        center = box.getCenter(new T.Vector3());
      return {
        ...p,
        mesh: new T.Mesh(g),
        box,
        size,
        center,
        weave,
        motion: studies[p.study],
        id: p.object,
        index: p.part,
        parent: p.support,
        fit: new T.Matrix4(),
        apartment: true,
      };
    });
  return { parts, id };
}

test(
  'packed bed: one oblique channel through the cover, quilt and ticking leaves real slats visible',
  { skip: !existsSync(flat) && 'apartment not built' },
  () => {
    const { parts } = apartmentParts('duvet', (p) =>
      ['bedding', 'duvet', 'mattress', 'base'].includes(p.role),
    );
    const slat = parts.filter((p) => p.role === 'base').sort((a, b) => b.center.z - a.center.z)[4];
    const camera = new T.PerspectiveCamera(60, 1, 0.02, 10);
    camera.position.copy(slat.center).add(new T.Vector3(0.45, 1.32, 1.08));
    camera.lookAt(slat.center);
    camera.updateMatrixWorld();
    const regions = [],
      meshes = [];
    for (const p of parts) {
      p.mesh.userData.part = p;
      p.authored = true;
      p.field = -1;
      p.fromModel = new T.Matrix4();
      regions[p.id - 1] = { rect: [0, 0, 100, 100] };
      meshes.push(p.mesh);
    }
    const cloth = createTextiles(parts),
      history = [];
    const picker = createPicker(
      {
        parts,
        selected: meshes,
        scenery: true,
        colors: ['unknown', 'fabric', 'wood'],
        lens: 850,
        depthStep: 0.03,
      },
      camera,
      regions,
    );
    const pick = () => picker.at(0.5, 0.5, 'walk');
    for (const [i, role] of ['bedding', 'duvet', 'mattress'].entries()) {
      const h = pick();
      assert.equal(h.role, role);
      const p = parts.find((p) => p.index === h.piece);
      h.tool = 'saw';
      h.inward = h.point.clone().sub(camera.position).normalize();
      h.seam = seamAt(h, history);
      h.stage = 1;
      history.push(h);
      cloth.hit(p, h, i / 10);
      for (let j = 0; j < 6; j++) cloth.drapes.step();
      cloth.tick((i + 1) / 10);
    }
    assert.equal(pick().piece, slat.index);
    cloth.tick(2);
    const ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(), camera);
    assert.equal(
      ray.intersectObjects(meshes, true)[0].object.userData.part?.index,
      slat.index,
      'the visible lining also clears the ray',
    );
    const foam = parts.find((p) => p.role === 'mattress').mesh.children[0].geometry;
    const { start, count } = foam.groups[1],
      pos = foam.attributes.position;
    let deep = false;
    for (let i = start; i < start + count; i += 3) {
      const y = pos.getY(foam.index.getX(i));
      if (y > slat.box.max.y + 0.075 && y < slat.box.max.y + 0.145) deep = true;
    }
    assert.ok(deep, 'the exposed core extends to the middle of the mattress');
    cloth.clear();
    assert.equal(pick().role, 'bedding');
  },
);

test(
  'packed jeans and shirt straddle the raked back, follow a moving seat, then fall free and rewind',
  { skip: !existsSync(flat) && 'apartment not built' },
  () => {
    const { parts, id } = apartmentParts('shirt');
    const clothes = parts.filter((p) => p.role === 'garment'),
      chair = parts.filter((p) => p.id === id);
    const pad = chair.find((p) => p.role === 'seat' && p.weave),
      back = chair.find((p) => p.role === 'back' && p.kind === 'wood');
    const cloth = createTextiles(parts),
      point = new T.Vector3(),
      toSeat = new T.Matrix4(),
      toBack = new T.Matrix4();
    // Independent of the solver: the generator bakes 24 degrees of yaw
    // and -6.5 degrees of rake into these two boards.
    const seat = new T.Matrix4().makeRotationY(T.MathUtils.degToRad(24)).setPosition(pad.center);
    const board = seat
      .clone()
      .multiply(new T.Matrix4().makeRotationX(T.MathUtils.degToRad(-6.5)))
      .setPosition(back.center);
    const touches = [0, 0],
      start = clothes.map((p) => p.mesh.geometry.attributes.position.array.slice());
    function inspect(frame) {
      toSeat.multiplyMatrices(pad.fit, seat).invert();
      toBack.multiplyMatrices(back.fit, board).invert();
      for (const [k, p] of clothes.entries()) {
        const skin = p.mesh.geometry.attributes.position;
        let worst = 0,
          front = 0,
          rear = 0,
          contact = false;
        for (let i = 0; i < skin.count; i++) {
          point.fromBufferAttribute(skin, i).applyMatrix4(toSeat);
          if (Math.abs(point.x) < 0.19 && Math.abs(point.z) < 0.18) {
            const gap = point.y - 0.0145;
            if (gap > -0.049) worst = Math.max(worst, -gap);
            if (gap >= 0 && gap < 0.015) contact = true;
          }
          point.fromBufferAttribute(skin, i).applyMatrix4(toBack);
          if (Math.abs(point.x) > 0.207 || Math.abs(point.y) > 0.152) continue;
          worst = Math.max(worst, 0.012 - Math.abs(point.z));
          if (point.z < 0) rear++;
          else front++;
        }
        assert.ok(worst < 0.0003, `${p.study} penetration ${worst} at frame ${frame}`);
        assert.ok(front > 150 && rear > 150, `${p.study}: ${front} front, ${rear} rear at ${frame}`);
        const { index } = p.mesh.geometry;
        // Endpoints alone miss a triangle spanning both faces of the back.
        for (let i = 0; i < index.count; i += 3) {
          const a = index.getX(i),
            b = index.getX(i + 1),
            c = index.getX(i + 2);
          point
            .set(
              (skin.getX(a) + skin.getX(b) + skin.getX(c)) / 3,
              (skin.getY(a) + skin.getY(b) + skin.getY(c)) / 3,
              (skin.getZ(a) + skin.getZ(b) + skin.getZ(c)) / 3,
            )
            .applyMatrix4(toBack);
          if (Math.abs(point.x) < 0.207 && Math.abs(point.y) < 0.152)
            worst = Math.max(worst, 0.012 - Math.abs(point.z));
        }
        assert.ok(worst < 0.001, `${p.study} triangle crossed ${worst} m at ${frame}`);
        if (contact) touches[k]++;
      }
    }
    inspect(0);
    const shirt = clothes.find((p) => p.study === 'shirt'),
      denim = clothes.find((p) => p.study === 'jeans');
    const h = contact(shirt);
    h.localPoint.fromBufferAttribute(shirt.mesh.geometry.attributes.fibreRest, 55 * 65 + 29);
    h.localNormal.set(0, 0, 1).transformDirection(board);
    cloth.hit(shirt, h, 0);
    cloth.shake(id, 0, { nx: 0, nz: -1 });
    const pivot = new T.Matrix4().makeTranslation(-pad.center.x, 0, -pad.center.z);
    for (let frame = 1; frame <= 36; frame++) {
      for (const p of chair)
        p.fit
          .makeRotationY(0.002 * frame)
          .setPosition(pad.center.x + 0.001 * frame, 0, pad.center.z + 0.002 * frame)
          .multiply(pivot);
      cloth.drapes.step();
      if (frame % 6 === 0) {
        cloth.tick(frame / 60);
        inspect(frame);
      }
    }
    assert.ok(
      touches.every((n) => n >= 3),
      `moving seat contacts: ${touches}`,
    );
    const state = cloth.drapes.snapshot(),
      pose = clothes.map((p) => p.mesh.geometry.attributes.position.array.slice());
    for (const p of chair) p.loose = true;
    cloth.drapes.lostSupport(new Set(chair));
    advanceCloth(cloth, 76);
    for (const p of clothes) assert.ok(p.mesh.geometry.boundingBox.max.y < 0.24, p.study);
    for (const p of chair) p.loose = false;
    cloth.clear();
    cloth.hit(shirt, h);
    cloth.drapes.restore(state);
    cloth.tick(2);
    for (const [k, p] of clothes.entries()) {
      const skin = p.mesh.geometry.attributes.position;
      for (let i = 0; i < skin.array.length; i++) assert.ok(Math.abs(skin.array[i] - pose[k][i]) < 1e-5);
    }
    for (const p of chair) p.fit.identity();
    cloth.clear();
    for (const [k, p] of clothes.entries())
      assert.deepEqual(p.mesh.geometry.attributes.position.array, start[k]);
    const grip = new T.Vector3().fromBufferAttribute(denim.mesh.geometry.attributes.fibreRest, 11 * 55 + 27);
    assert.ok(cloth.drapes.grab(denim, { localPoint: grip }));
    const hand = grip.clone().add(new T.Vector3(0.7, 0.5, 0.58));
    advanceCloth(cloth, 42, hand);
    assert.ok(
      point.fromBufferAttribute(denim.mesh.geometry.attributes.position, 11 * 55 + 27).distanceTo(hand) < 0.1,
    );
    cloth.drapes.release();
    advanceCloth(cloth, 70);
    assert.ok(denim.mesh.geometry.boundingBox.max.y < 0.3);
  },
);

test('terry threads part in sequence, replay keeps their moving ends and later hits do not restart the first tear', () => {
  const p = articlePanel('facecloth', 'faceCloth', 1, 1, 0.8, 0.6);
  const cloth = createTextiles([p]),
    hits = [];
  for (let i = 0; i < 2; i++) {
    const h = contact(p, 0, hits);
    hits.push(h);
    cloth.hit(p, h, i);
    cloth.tick(i);
  }
  const tips = () => {
    const a = p.mesh.children[0].geometry.attributes.position,
      pt = new T.Vector3(),
      other = new T.Vector3();
    let count = 0;
    for (let i = 0; i + 15 < a.count; i += 16) {
      pt.fromBufferAttribute(a, i + 6);
      other.fromBufferAttribute(a, i + 14);
      if (pt.distanceTo(other) < 0.002) count++;
    }
    return count;
  };
  const taut = tips();
  cloth.tick(1.23);
  const partial = tips(),
    state = cloth.drapes.snapshot();
  assert.ok(taut > partial && partial > 0);
  cloth.tick(1.55);
  assert.equal(tips(), 0);
  cloth.clear();
  for (const h of hits) cloth.hit(p, h);
  cloth.drapes.restore(state);
  cloth.tick(8);
  assert.equal(tips(), partial);
  cloth.tick(9);
  cloth.hit(p, contact(p, 0.25, hits), 9);
  cloth.tick(9.01);
  assert.equal(tips(), 0);
});

test('sustained curtain tension peels hooks in succession; a release and undo restore only torn stitches', () => {
  const p = articlePanel('curtain', 'curtain', 1, 1, 0.5, 1.5),
    g = p.mesh.geometry;
  g.translate(0, -1, 0)
    .rotateX(Math.PI / 2)
    .translate(0, 1, 0);
  g.computeBoundingBox();
  p.box.copy(g.boundingBox);
  p.box.getSize(p.size);
  p.box.getCenter(p.center);
  const cloth = createTextiles([p]),
    target = new T.Vector3(0, 1, 2.2);
  assert.ok(cloth.drapes.grab(p, { localPoint: p.center }));
  advanceCloth(cloth, 6, target);
  assert.equal(p.mesh.children.length, 0);
  advanceCloth(cloth, 15, target);
  const state = cloth.drapes.snapshot(),
    parted = p.mesh.children.length;
  assert.ok(parted > 0 && parted < 5);
  advanceCloth(cloth, 65, target);
  cloth.drapes.release();
  advanceCloth(cloth, 120);
  assert.ok(g.boundingBox.max.y < 0.5);
  cloth.clear();
  cloth.drapes.restore(state);
  cloth.tick(8);
  assert.equal(p.mesh.children.length, parted);
  assert.ok(g.boundingBox.max.y > 1.7);
});

test('the wet rag sheds water only once, and a folded towel does not join a seam on its next ply', () => {
  const p = articlePanel('dishrag', 'dishRag', 1, 1),
    cloth = createTextiles([p]);
  const a = contact(p),
    b = contact(p, 0.12, [a]);
  cloth.hit(p, a, 0);
  cloth.hit(p, b, 1);
  assert.equal(a.wetRag, true);
  assert.ok(!b.wetRag);
  cloth.clear();
  const fresh = contact(p);
  cloth.hit(p, fresh, 2);
  assert.ok(fresh.wetRag);
  const h = { ...contact(p), role: 'foldedTowel', study: 'folded-towels' };
  const other = { ...h, localPoint: h.localPoint.clone() };
  other.localPoint.y -= 0.015;
  assert.notEqual(seamAt(other, [h]), h.seam);
});
