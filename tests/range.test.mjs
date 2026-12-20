import test from 'node:test';
import assert from 'node:assert/strict';
import { lanes, eye, radius, score, validAim, rangeMatch } from '../src/range/match.js';

test('each Poligon paper scores the same at all three distances', () => {
  lanes.forEach(([x, y, d], i) => {
    for (let ring = 0; ring < 10; ring++) {
      const hit = score([(x + (ring + 0.5) * radius / 10) / d, (y - eye) / d]);
      assert.equal(hit.lane, i);
      assert.equal(hit.points, 10 - ring);
    }
  });
  assert.equal(score([0, 0]).points, 10);
  assert.equal(score([0, 0.1]).points, 0);
  assert.equal(score([0, 0.2]).lane, -1);
  for (const aim of [null, [Infinity, 0], [0, NaN], [0], [4, 9], ['0', 0]]) assert.ok(!validAim(aim));
});

function room() {
  const members = [{ id: 'a', role: 'OWNER' }, { id: 'b', role: 'GUEST' }, { id: 'c', role: 'GUEST' }];
  const handlers = new Map();
  return id => {
    const events = [], sights = [];
    const game = rangeMatch({
      me: members.find(p => p.id === id),
      members,
      watch(fn) { fn(); },
      receive(fn) { handlers.set(id, fn); },
      send(ids, data) {
        for (const peer of ids) handlers.get(peer)?.(id, structuredClone(data));
      },
    }, {
      clear() { events.length = 0; },
      status() {},
      impact(...args) { events.push(args); },
      point(...args) { sights.push(args); },
    });
    game.start();
    return { game, events, sights, receive: handlers.get(id) };
  };
}

test('shared paper restores holes without replaying effects, only owner can reset scores', () => {
  const join = room(), owner = join('a');
  owner.game.fire([0, 0]);
  const guest = join('b');
  assert.equal(guest.game.ready, true);
  assert.equal(guest.events[0][2], true);
  guest.game.fire([0, 0.2]);
  assert.deepEqual(guest.game.records, owner.game.records);
  assert.deepEqual(owner.game.records.get('b'), [0, 1]);
  assert.equal(owner.events[1][2], false);
  const late = join('c');
  assert.deepEqual(late.game.records, owner.game.records);
  assert.equal(late.events.length, 1);
  guest.game.aim(120, [0.1, 0.2]);
  assert.deepEqual(late.sights, [['b', [0.1, 0.2]]]);
  guest.game.restart();
  assert.equal(owner.game.records.size, 2);
  owner.game.restart();
  assert.equal(late.game.records.size, 0);
  assert.equal(guest.events.length, 0);
});

test('guests reject forged and malformed range states', () => {
  const join = room();
  join('a');
  const guest = join('b');
  const state = { type: 'poligon', op: 'state', round: 'reset', seq: 1, holes: [], records: [['c', [50, 5]]] };
  guest.receive('c', state);
  guest.receive('a', { ...state, holes: [{ 0: 'c', 1: [0, 0] }] });
  guest.receive('a', { ...state, records: [['c', [NaN, 0]]] });
  assert.equal(guest.game.records.size, 0);
  assert.equal(guest.events.length, 0);
});
