import test from 'node:test';
import assert from 'node:assert/strict';
import { connectFree4Talk } from '../src/game/free4talk.js';
import { sharedRoom } from '../src/game/shared-room.js';

const origin = 'https://www.free4talk.com';
const owner = { id: 'alice', role: 'OWNER' },
  guest = { id: 'bob', role: 'GUEST' };
const list = [owner, guest];

function frame() {
  const sent = [];
  const parent = { postMessage: (msg, to) => sent.push([msg, to]) };
  let listener;
  const app = connectFree4Talk({ parent, addEventListener: (_, fn) => (listener = fn) });
  function receive(cmd, data, from, extra) {
    listener({ data: { cmd, data, from }, origin, source: parent, ...extra });
  }
  function ready(me) {
    receive('ME', me);
    receive('PARTICIPANT_LIST', list);
    receive('DISPLAY_MODE', 'NORMAL');
    receive('READY');
  }
  return { sent, app, receive, ready };
}

test('only a verified parent can initialize a session and route current app members', () => {
  const solo = {};
  solo.parent = solo;
  assert.equal(connectFree4Talk(solo), null);
  const { app, receive, sent, ready } = frame();
  assert.deepEqual(sent, [[{ cmd: 'READY' }, origin]]);
  const states = [],
    messages = [];
  app.watch(() => states.push(app.minimized));
  app.receive((...args) => messages.push(args));
  receive('READY');
  receive('ME', owner, null, { origin: 'https://invalid.example' });
  receive('ME', owner, null, { source: {} });
  assert.equal(app.me, undefined);
  assert.deepEqual(states, []);
  ready(guest);
  assert.deepEqual(app.members, [guest, owner]);
  receive('READY');
  receive('DISPLAY_MODE', 'MINIMIZED');
  receive('DISPLAY_MODE', 'NORMAL');
  assert.deepEqual(states, [false, true, false]);
  app.send(['alice', 'bob', 'unknown'], { type: 'pose' }, 'UDP');
  assert.deepEqual(sent.at(-1), [
    { cmd: 'MESSAGE', to: 'alice', data: { type: 'pose' }, protocol: 'UDP' },
    origin,
  ]);
  receive('MESSAGE', {}, 'unknown');
  receive('MESSAGE', { from: 'bob' }, 'alice');
  receive('PARTICIPANT_LIST', []);
  assert.deepEqual(app.members, [guest]);
  receive('MESSAGE', {}, 'alice');
  assert.deepEqual(messages, [['alice', { from: 'bob' }]]);
});

function game() {
  const hits = [];
  return {
    hits,
    members() {},
    pose() {},
    status() {},
    reset: () => {
      hits.length = 0;
    },
    resolve: (input) => ({ n: input.n }),
    apply: ({ id, action }, at, replay) => hits.push([id, action.n, at, replay]),
  };
}

test('owner resolves inputs, pages late joins, and rejects old-round actions', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const a = frame(),
    b = frame(),
    first = game(),
    second = game();
  a.ready(owner);
  b.ready(guest);
  const resolve = t.mock.method(first, 'resolve');
  const host = sharedRoom(a.app, first);
  const localHit = { piece: 3 };
  for (let n = 0; n < 15; n++) host.submit({ n }, localHit);
  assert.equal(resolve.mock.calls[0].arguments[1], localHit);
  const client = sharedRoom(b.app, second);
  const deliver = (src, dest, from) => dest.receive('MESSAGE', src.sent.at(-1)[0].data, from);
  t.mock.timers.tick(1);
  deliver(b, a, guest.id);
  deliver(a, b, owner.id);
  assert.equal(client.synced, false);
  assert.equal(client.count, 12);
  now += 60;
  t.mock.timers.tick(60);
  deliver(b, a, guest.id);
  deliver(a, b, owner.id);
  assert.equal(client.synced, true);
  assert.deepEqual(second.hits.at(-1), ['alice', 14, 14, true]);
  client.submit({ n: 15, id: owner.id }, localHit);
  const stale = b.sent.at(-1)[0].data;
  assert.deepEqual(stale.input, { n: 15, id: owner.id });
  stale.localHit = localHit;
  assert.equal(client.count, 15);
  deliver(b, a, guest.id);
  assert.equal(resolve.mock.calls.at(-1).arguments[1], undefined);
  deliver(a, b, owner.id);
  deliver(a, b, owner.id);
  assert.deepEqual(first.hits.at(-1), ['bob', 15, 15, false]);
  assert.equal(client.count, 16);
  assert.equal(client.restart(), false);
  assert.equal(host.restart(), true);
  deliver(a, b, owner.id);
  assert.equal(second.hits.length, 0);
  a.receive('MESSAGE', stale, guest.id);
  assert.equal(host.count, 0);
  b.receive('PARTICIPANT_LIST', [guest]);
  t.mock.timers.tick(4000);
  assert.equal(client.synced, false);
  assert.equal(b.sent.at(-1)[0].data, stale);
});

test('a late guest fetches during loading and paces history without dropping live events', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const b = frame(), world = game();
  b.ready(guest);
  const client = sharedRoom(b.app);
  const apply = world.apply;
  world.apply = (...args) => { now += 2; apply(...args); };
  const entry = (n) => ({ id: owner.id, action: { n } });
  const deliver = (msg) => b.receive('MESSAGE', { round: 'initial', ...msg }, owner.id);
  deliver({ type: 'page', at: 0, total: 5, entries: [entry(0), entry(1), entry(2)], done: false });
  t.mock.timers.tick(25);
  assert.equal(b.sent.at(-1)[0].data.at, 3);
  deliver({ type: 'page', at: 3, total: 5, entries: [entry(3), entry(4)], done: true });
  assert.equal(client.count, 0);
  client.attach(world);
  assert.ok(client.count < 5);
  assert.equal(client.synced, false);
  deliver({ type: 'event', at: 5, entry: entry(5) });
  deliver({ type: 'event', at: 5, entry: entry(5) });
  t.mock.timers.tick(17);
  t.mock.timers.tick(17);
  t.mock.timers.tick(17);
  assert.equal(client.synced, true);
  assert.deepEqual(world.hits, Array.from({ length: 6 }, (_, i) => [owner.id, i, i, i !== 5]));
});

test('the loading screen drains prefetched history and actions arriving while it yields', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const b = frame(), world = game();
  b.ready(guest);
  const client = sharedRoom(b.app);
  const entry = (n) => ({ id: owner.id, action: { n } });
  const deliver = (msg) => b.receive('MESSAGE', { round: 'first', ...msg }, owner.id);
  deliver({ type: 'page', at: 0, entries: [entry(0), entry(1)], total: 2, done: true });
  const apply = world.apply, progress = [];
  world.apply = (...args) => { now += 4; apply(...args); };
  await client.attach(world, async (done, total) => {
    progress.push([done, total]);
    assert.equal(client.synced, false);
    if (done === 1) deliver({ type: 'event', at: 2, entry: entry(2) });
  });
  assert.deepEqual(progress, [[1, 2], [2, 3], [3, 3]]);
  assert.equal(client.synced, true);
  deliver({ type: 'event', at: 3, entry: entry(3) });
  assert.deepEqual(world.hits, [0, 1, 2, 3].map(i => [owner.id, i, i, i !== 3]));
});

test('owner restart discards a partly applied history and cancels pending replay', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const b = frame(), world = game();
  b.ready(guest);
  const apply = world.apply;
  world.apply = (...args) => { now += 6; apply(...args); };
  const client = sharedRoom(b.app, world);
  const entries = [0, 1, 2].map(n => ({ id: owner.id, action: { n } }));
  const page = { type: 'page', at: 0, entries, done: true, round: 'old' };
  b.receive('MESSAGE', page, owner.id);
  assert.equal(client.count, 1);
  b.receive('MESSAGE', { type: 'round', round: 'new' }, owner.id);
  b.receive('MESSAGE', page, owner.id);
  t.mock.timers.tick(20);
  assert.deepEqual(world.hits, []);
  assert.equal(client.count, 0);
  b.receive('MESSAGE', { ...page, entries: [], round: 'new' }, owner.id);
  assert.equal(client.synced, true);
});

test('a failed guest launch cancels pending downloads and ignores later room messages', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const b = frame();
  b.ready(guest);
  const client = sharedRoom(b.app);
  t.mock.timers.tick(1);
  const sent = b.sent.length;
  client.close();
  b.receive('MESSAGE', { type: 'round', round: 'new' }, owner.id);
  b.receive('PARTICIPANT_LIST', [guest]);
  b.receive('PARTICIPANT_LIST', list);
  t.mock.timers.tick(4000);
  assert.equal(b.sent.length, sent);
});

test('movement uses UDP, idling backs off, and an empty room receives nothing', () => {
  const a = frame();
  a.ready(owner);
  const host = sharedRoom(a.app, game());
  const pose = () => [0, 1, 0, 0, 0, 0, 1];
  const before = a.sent.length;
  host.step(120, pose);
  host.step(240, pose);
  host.step(1121, pose);
  assert.equal(a.sent.length, before + 2);
  assert.equal(a.sent.at(-1)[0].protocol, 'UDP');
  a.receive('PARTICIPANT_LIST', []);
  host.step(2222, pose);
  assert.equal(a.sent.length, before + 2);
  assert.deepEqual(a.app.members, [owner]);
});

test('tool changes and trigger edges travel with poses even when the camera stays still', () => {
  const a = frame();
  a.ready(owner);
  const host = sharedRoom(a.app, game());
  const read = () => [0, 1, 0, 0, 0, 0, 1];
  const before = a.sent.length;
  host.step(100, read, 'mallet', false);
  host.step(200, read, 'spray', false, 3);
  host.step(300, read, 'spray', true, 3);
  host.step(400, read, 'spray', true, 3);
  host.step(500, read, 'spray', true, 5);
  host.step(600, read, 'spray', false, 5);
  const packets = a.sent.slice(before).map(([{ data }]) => [data.tool, data.active, data.color]);
  assert.deepEqual(packets, [
    ['mallet', false, undefined], ['spray', false, 3], ['spray', true, 3],
    ['spray', true, 5], ['spray', false, 5],
  ]);
});

test('a moving surface updates and clears the aim in existing rate-limited pose packets', () => {
  const a = frame(), world = game();
  a.ready(owner);
  let received;
  world.pose = (...args) => { received = args; };
  const host = sharedRoom(a.app, world);
  const read = () => [0, 1, 0, 0, 0, 0, 1];
  const before = a.sent.length;
  host.step(100, read, 'axe', false, 0, [0, 1, -1]);
  host.step(150, read, 'axe', false, 0, [0, 1, -1.1]);
  host.step(200, read, 'axe', false, 0, [0, 1, -1]);
  host.step(300, read, 'axe', false, 0, [0, 1, -1.2]);
  host.step(400, read, 'axe', false, 0);
  const messages = a.sent.slice(before).map(([msg]) => msg);
  assert.ok(messages.every((m) => m.protocol === 'UDP' && m.data.type === 'pose'));
  assert.deepEqual(messages.map((m) => m.data.aim), [[0, 1, -1], [0, 1, -1.2], undefined]);
  a.receive('MESSAGE', messages[0].data, guest.id);
  assert.deepEqual(received, [guest.id, read(), 'axe', false, 0, [0, 1, -1]]);
});

test('a guest recovers a missing action only from the current owner', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const b = frame();
  b.ready(guest);
  b.receive('PARTICIPANT_LIST', [owner, { id: 'eve', role: 'GUEST' }]);
  const world = game();
  const client = sharedRoom(b.app, world);
  const page = { type: 'page', at: 0, entries: [], round: 'v1', done: true };
  b.receive('MESSAGE', page, 'eve');
  assert.equal(client.synced, false);
  b.receive('MESSAGE', page, owner.id);
  assert.equal(client.synced, true);
  const entry = { id: 'alice', action: { n: 2 } };
  b.receive('MESSAGE', { type: 'event', at: 1, entry, round: 'v1' }, owner.id);
  assert.equal(client.synced, false);
  t.mock.timers.tick(1);
  assert.deepEqual(b.sent.at(-1)[0].data, { type: 'join', round: 'v1', at: 0 });
  b.receive('MESSAGE', { ...page, entries: [{ id: 'alice', action: { n: 1 } }, entry] }, owner.id);
  assert.deepEqual(world.hits, [
    ['alice', 1, 0, true],
    ['alice', 2, 1, true],
  ]);
  assert.equal(client.synced, true);
});

test('the owner picks a reachable surface and replicates a cut and paint from another camera', async () => {
  const T = await import('three');
  const { sharedContacts } = await import('../src/game/shared-contacts.js');
  const mesh = new T.Mesh(new T.BoxGeometry(1, 1, 0.1));
  mesh.position.z = -1.5;
  mesh.updateMatrixWorld();
  const part = (mesh.userData.part = {
    id: 1,
    index: 1,
    mesh,
    fromModel: mesh.matrixWorld,
    axis: 0,
    kind: 'wood',
    role: 'board',
    authored: true,
    apartment: true,
  });
  const room = {
    box: [-3, 3, -3, 3, 4],
    selected: [mesh],
    parts: [null, part],
    colors: ['wood'],
    lens: 900,
  };
  const view = new T.PerspectiveCamera();
  view.position.x = 1;
  view.updateMatrixWorld();
  const hits = [],
    stamps = [];
  const contacts = sharedContacts(room, view, [{ rect: [0, 0, 10, 10] }], {
    strike: (hit, actor) => hits.push([hit, actor.ordinal]),
    paint: (path) => stamps.push(...path),
  });
  const input = { pose: [0, 0, 0, 0, 0, 0, 1], tool: 'saw', variant: 0, pass: 0, color: 2, cap: 1 };
  const action = contacts.resolve(input);
  assert.equal(action.piece, 1);
  const { createPicker } = await import('../src/game/picking.js');
  const picker = createPicker(room, new T.PerspectiveCamera(), [{ rect: [0, 0, 10, 10] }]);
  const localHit = picker.at(0.5, 0.5, 'walk');
  const raycast = mesh.raycast;
  mesh.raycast = () => assert.fail('the owner already picked this contact');
  assert.deepEqual(contacts.resolve(input, localHit), action);
  // The owner shouldn't unpack a distant mesh just to reject it later.
  room.scenery = [];
  mesh.geometry.computeBoundingBox();
  assert.equal(contacts.resolve({ ...input, pose: [0, 0, 2, 0, 0, 0, 1] }), undefined);
  delete room.scenery;
  mesh.raycast = raycast;
  assert.equal(contacts.resolve({ ...input, pose: [0, 0, 2, 0, 0, 0, 1] }), undefined);
  assert.equal(contacts.resolve({ ...input, cap: 999 }), undefined);
  assert.equal(contacts.resolve({ ...input, pose: Array(7).fill(NaN) }), undefined);
  const apply = (a) => contacts.apply({ id: 'alice', action: JSON.parse(JSON.stringify(a)) }, 4, true);
  apply(action);
  assert.equal(hits[0][0].piece, 1);
  assert.equal(hits[0][0].scoring, true);
  assert.equal(hits[0][1], 4);
  assert.equal(hits[0][0].localPoint.isVector3, true);
  assert.equal(view.position.x, 1);
  apply({ ...action, shard: 999 });
  assert.equal(hits.length, 1);
  apply(contacts.resolve({ ...input, tool: 'spray' }));
  assert.equal(stamps[0].chart.piece, 1);
  assert.equal(stamps[0].color, 2);
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test('a prefetched snapshot replaces old contacts and preserves a live tail exactly once', async (t) => {
  const a = frame(), b = frame(), first = game(), second = game();
  a.ready(owner);
  b.ready(guest);
  const host = sharedRoom(a.app, first), client = sharedRoom(b.app);
  t.after(() => { host.close(); client.close(); });
  for (let n = 0; n < 535; n++) host.submit({ n });
  first.capture = () => ({ wall: 7, floor: 2 });
  let received;
  second.install = function* (value) { received = value; yield; };
  const transfer = (src, dest, id) => {
    for (const [{cmd, data, to}] of src.sent.splice(0))
      if (cmd === 'MESSAGE' && to) dest.receive('MESSAGE', JSON.parse(JSON.stringify(data)), id);
  };
  const deadline = performance.now() + 1500;
  while (!a.sent.some(([m]) => m.data?.type === 'snapshot') && performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
    transfer(b, a, guest.id);
  }
  assert.ok(a.sent.some(([m]) => m.data?.type === 'snapshot'));
  transfer(a, b, owner.id);
  host.submit({ n: 535 });
  transfer(a, b, owner.id);
  await client.attach(second, async () => {});
  assert.deepEqual(received, { wall: 7, floor: 2 });
  assert.deepEqual(second.hits, [[owner.id, 535, 535, true]]);
  assert.equal(client.count, 536);
  assert.equal(client.synced, true);
});

test('material snapshots coalesce motor scars, preserve paint order and remap panel references', async () => {
  const { Vector3 } = await import('three');
  const { captureDamage, installDamage } = await import('../src/game/room-damage.js');
  const localPoint = new Vector3(1, 2, 3), localNormal = new Vector3(1, 0, 0);
  const saw = { piece: 1, localPoint, localNormal, tool: 'saw', cut: { angle: 0, radius: 0.08 } };
  const panel = { index: 1 };
  panel.self = panel;
  const blow = { piece: 1, tool: 'axe', localPoint, localNormal, stage: 3,
    plaster: { normal: localNormal, point: localPoint, panels: [panel], index: 2 } };
  const stamp = { x: 1, y: 2, x0: 1, y0: 2, r: 0.05, plane: 1, dose: 1, cap: 2, color: 0,
    chart: { piece: 1, n: localNormal, up: new Vector3(0, 1, 0), right: new Vector3(0, 0, 1) } };
  const surfaces = JSON.parse(JSON.stringify(captureDamage(
    [saw, { ...saw, cut: { angle: 0, radius: 0.15 } }, saw, blow], [[2, stamp]])));
  const marks = [], hits = [], part = { index: 1, id: 27 };
  const room = { parts: [null, part], mark: h => marks.push(h.tool) };
  const material = { add: h => marks.push(h.cut.radius), spray: { raster: s => marks.push(s.chart.n.x) } };
  Array.from(installDamage(surfaces, room, material, [], hits));
  assert.deepEqual(marks, [0.15, 1, 0.08, 'axe']);
  assert.equal(hits[0].plaster.panels[0], part);
  assert.ok(hits[0].plaster.point.equals(localPoint));
});

test('a restart discards an incomplete multi-packet snapshot and ignores its late continuation', async (t) => {
  const { encodeRoom, decodeRoom } = await import('../src/game/room-transfer.js');
  const data = { values: Array.from({length: 2400}, (_, i) => Math.sin(i)) };
  const parts = await encodeRoom(data);
  assert.ok(parts.length > 1);
  assert.deepEqual(await decodeRoom(parts), data);
  const b = frame();
  b.ready(guest);
  const client = sharedRoom(b.app);
  t.after(() => client.close());
  function packet(i) {
    b.receive('MESSAGE', { type: 'snapshot', round: 'old', at: 100, total: 100,
      i, n: parts.length, data: parts[i], done: i === parts.length - 1 }, owner.id);
  }
  packet(0);
  b.receive('MESSAGE', {type: 'round', round: 'new'}, owner.id);
  for (let i = 1; i < parts.length; i++) packet(i);
  b.receive('MESSAGE', {type: 'page', at: 0, total: 0, done: true, entries: [], round: 'new'}, owner.id);
  await client.attach(game(), async () => assert.fail('nothing to restore'));
  assert.equal(client.count, 0);
  assert.equal(client.synced, true);
});
