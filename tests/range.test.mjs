import test from 'node:test';
import assert from 'node:assert/strict';
import { lanes, eye, radius, score, validAim, rangeMatch } from '../src/range/match.js';
import { clayAt, clayDistance, countdown, duelWindow, duration, interval, laneAt, requiredRing, slide, turn } from '../src/range/drills.js';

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

function room(clock, ids = ['a', 'b', 'c']) {
  const members = ids.map((id, i) => ({ id, role: i ? 'GUEST' : 'OWNER' }));
  const handlers = new Map(), watchers = new Map();
  function join(id) {
    const events = [], sights = [];
    const game = rangeMatch({
      me: members.find(p => p.id === id),
      members,
      watch(fn) { watchers.set(id, fn); fn(); },
      receive(fn) { handlers.set(id, fn); },
      send(ids, data) {
        for (const peer of ids) handlers.get(peer)?.(id, structuredClone(data));
      },
    }, {
      clock, clear() { events.length = 0; },
      status() {},
      impact(...args) { events.push(args); },
      point(...args) { sights.push(args); },
    });
    game.start();
    return { game, events, sights, receive: handlers.get(id) };
  }
  join.remove = (...ids) => {
    for (const id of ids) {
      members.splice(members.findIndex(p => p.id === id), 1);
      handlers.delete(id);
      watchers.delete(id);
    }
    for (const update of watchers.values()) update();
  };
  return join;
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
  const state = { type: 'poligon', op: 'state', round: 'reset', mode: 'practice', time: 10, seq: 1,
    holes: [], records: [['c', [50, 5]]], broken: -1, duel: null, stats: [] };
  guest.receive('c', state);
  guest.receive('a', { ...state, mode: 'invalid' });
  guest.receive('a', { ...state, time: NaN });
  guest.receive('a', { ...state, holes: [{ 0: 'c', 1: [0, 0] }] });
  guest.receive('a', { ...state, records: [['c', [NaN, 0]]] });
  assert.equal(guest.game.records.size, 0);
  assert.equal(guest.events.length, 0);
});

test('all moving bullseyes remain visible and a turning paper scores in its own coordinates', () => {
  for (const time of [125, 850, 2600, 4600]) {
    lanes.forEach(([x, y, d], i) => {
      const aim = [(x + slide(i, time)) / d, (y - eye) / d];
      const hit = score(aim, 'moving', time);
      assert.equal(hit.lane, i);
      assert.equal(hit.points, 10);
    });
  }
  const time = interval('popup') + 85, angle = turn('popup', time);
  const [x, y, d] = lanes[laneAt(1)], u = 0.13, v = 0.07;
  const depth = d + u * Math.sin(angle);
  const hit = score([(x + u * Math.cos(angle)) / depth, (y + v - eye) / depth], 'popup', time);
  assert.ok(Math.abs(hit.u - u) < 1e-8 && Math.abs(hit.v - v) < 1e-8);
  assert.equal(score([0, 0], 'popup', time).lane, -1);
});

test('the owner chooses the drill and a late guest restores moving holes at shot time', () => {
  let ms = 100;
  const join = room(() => ms), owner = join('a'), guest = join('b');
  guest.game.restart('moving');
  assert.equal(owner.game.mode, 'practice');
  owner.game.restart('moving');
  ms += 850;
  assert.equal(guest.game.mode, 'moving');
  guest.game.fire([slide(2, 850) / 5, 0]);
  assert.deepEqual(owner.game.records.get('b'), [10, 1]);
  ms += 1600;
  const late = join('c');
  assert.equal(late.game.elapsed(), 2450);
  assert.deepEqual(late.events[0].slice(1, 3), [owner.events[0][1], true]);
  owner.game.restart('popup');
  assert.equal(guest.game.records.size, 0);
  assert.equal(late.game.mode, 'popup');
});

test('fresh pop-ups have clean paper and expired waves still count toward the score', () => {
  let ms = 0;
  const join = room(() => ms), owner = join('a');
  owner.game.restart('popup');
  ms += 300;
  owner.game.fire([0, 0]);
  ms += interval('popup');
  const guest = join('b');
  assert.deepEqual(guest.game.records.get('a'), [10, 1]);
  assert.equal(guest.events.length, 0);
  guest.game.fire([0, 0]);
  assert.deepEqual(owner.game.records.get('b'), [0, 1]);
  const [x, y, d] = lanes[laneAt(1)];
  ms += 200;
  guest.game.fire([x / d, (y - eye) / d]);
  const late = join('c');
  assert.equal(late.events.length, 1);
  assert.equal(late.events[0][1].points, 10);
});

test('a shared time trial has a countdown, fixed deadline, late join and fresh replay', () => {
  let ms = 1000;
  const join = room(() => ms), owner = join('a'), guest = join('b');
  owner.game.restart('trial');
  guest.game.fire([0, 0]);
  assert.equal(owner.game.records.size, 0);
  owner.game.pause(true);
  ms += countdown + 500;
  guest.game.fire([0, 0]);
  assert.deepEqual(owner.game.records.get('b'), [10, 1]);
  ms += duration - 501;
  const late = join('c');
  assert.equal(late.game.elapsed(), duration - 1);
  assert.ok(late.game.live);
  ms++;
  late.game.fire([0, 0]);
  owner.game.fire([0, 0]);
  assert.ok(!guest.game.live);
  assert.equal(owner.game.records.size, 1);
  owner.game.restart();
  assert.equal(late.game.elapsed(), -countdown);
  assert.equal(guest.game.records.size, 0);
});

test('a solo time trial only advances while playing', () => {
  let ms = 0;
  const solo = rangeMatch(null, { clock: () => ms, status() {}, clear() {}, impact() {} });
  solo.start();
  solo.restart('trial');
  ms += countdown + 250;
  solo.pause(true);
  ms += 40000;
  solo.pause(false);
  assert.equal(solo.elapsed(), 250);
  solo.fire([0, 0]);
  assert.deepEqual(solo.records.get('local'), [10, 1]);
});

function bull(wave) {
  const [x, y, d] = lanes[laneAt(wave)];
  return [x / d, (y - eye) / d];
}

test('combos are per shooter, cap at 4× and survive a late join before a miss', () => {
  let ms = 0;
  const join = room(() => ms), owner = join('a'), guest = join('b');
  for (let i = 1; i <= 10; i++) {
    ms += 200;
    guest.game.fire([0, 0]);
  }
  assert.deepEqual(owner.game.records.get('b'), [250, 10]);
  owner.game.fire([0, 0]);
  assert.deepEqual(guest.game.records.get('a'), [10, 1]);
  const late = join('c');
  assert.deepEqual(late.game.stats, owner.game.stats);
  ms += 200;
  guest.game.fire([0, 0.25]);
  assert.equal(guest.game.streak, 0);
  assert.equal(late.game.stats.get('b').best, 10);
  ms += 200;
  guest.game.fire([0, 0]);
  assert.deepEqual(late.game.records.get('b'), [260, 12]);
});

test('only the first hit shatters a clay, including for a late joiner', () => {
  let ms = 0;
  const join = room(() => ms), owner = join('a'), guest = join('b');
  owner.game.restart('clay');
  ms = countdown + interval('clay') / 2;
  guest.game.fire([0, 0]);
  owner.game.fire([0, 0]);
  assert.equal(owner.game.broken, 0);
  assert.deepEqual(owner.game.records.get('b'), [10, 1]);
  assert.ok(!owner.game.records.has('a'));
  const late = join('c');
  assert.equal(late.game.live, false);
  assert.equal(late.events.length, 0);
  ms += interval('clay');
  assert.ok(late.game.live);
  const disc = clayAt(ms - countdown);
  late.game.fire([disc.x / clayDistance, (disc.y - eye) / clayDistance]);
  assert.equal(guest.game.broken, 1);
  assert.deepEqual(owner.game.records, guest.game.records);
  ms = countdown + 10 * interval('clay');
  assert.ok(!guest.game.live);
});

test('precision grants a single shot, raises the ring threshold and resets skipped streaks', () => {
  let ms = 0;
  const join = room(() => ms), owner = join('a'), guest = join('b');
  owner.game.restart('precision');
  const period = interval('precision');
  ms = countdown + 500;
  guest.game.fire([0, 0]);
  ms += 300;
  guest.game.fire([0, 0]);
  assert.deepEqual(owner.game.records.get('b'), [10, 1]);
  ms += 2 * period;
  guest.game.fire(bull(2));
  assert.equal(guest.game.streak, 1);
  assert.equal(requiredRing(0), 6);
  assert.equal(requiredRing(9), 10);
  ms = countdown + 9 * period + 600;
  const [x, y] = bull(9);
  guest.game.fire([x + 0.06 / lanes[laneAt(9)][2], y]);
  assert.equal(guest.events.at(-1)[1].ring, 9);
  assert.equal(guest.game.streak, 0);
  assert.deepEqual(owner.game.records.get('b'), [20, 3]);
  ms = countdown + 10 * period;
  assert.ok(!owner.game.live);
});

test('duel settles raw rings, blocks extra shots and spectators, and stops at elimination', () => {
  let ms = 0;
  const join = room(() => ms), owner = join('a');
  owner.game.restart('duel');
  assert.equal(owner.game.mode, 'practice');
  const guest = join('b');
  owner.game.restart('duel');
  const period = interval('duel');
  ms = countdown + 500;
  owner.game.fire(bull(0));
  guest.game.fire(bull(0));
  ms += 200;
  guest.game.fire(bull(0));
  assert.deepEqual(owner.game.records.get('b'), [10, 1]);
  ms = countdown + duelWindow;
  owner.game.advance();
  assert.deepEqual(guest.game.duel.lives, [3, 3]);
  assert.equal(owner.game.live, false);
  const viewer = join('c');
  for (let wave = 1; wave <= 3; wave++) {
    ms = countdown + wave * period + 500;
    viewer.game.fire(bull(wave));
    owner.game.fire(bull(wave));
    if (wave < 3) guest.game.fire([0, 0.25]);
    ms = countdown + wave * period + duelWindow;
    owner.game.advance();
    assert.deepEqual(guest.game.duel.lives, [3, 3 - wave]);
    assert.deepEqual(viewer.game.duel, owner.game.duel);
  }
  assert.equal(owner.game.winner, 'a');
  assert.equal(guest.game.winner, 'a');
  assert.equal(owner.game.records.has('c'), false);
  ms += period;
  assert.equal(guest.game.live, false);
  owner.game.restart();
  assert.equal(guest.game.winner, undefined);
  assert.deepEqual(guest.game.duel.lives, [3, 3, 3]);
  ms += countdown + 500;
  assert.ok(viewer.game.live);
  assert.equal(guest.game.records.size, 0);
});

test('four players share a knockout, including simultaneous losses and a final between guests', () => {
  let ms = 0;
  const join = room(() => ms, ['a', 'b', 'c', 'd', 'e']);
  const players = ['a', 'b', 'c', 'd'].map(id => join(id).game);
  const [owner, b, c, d] = players;
  owner.restart('duel');
  assert.deepEqual(d.duel.players, ['a', 'b', 'c', 'd']);
  let wave = 0;
  function settle(shots, lives) {
    ms = countdown + wave * interval('duel') + 500;
    for (const player of shots) player.fire(bull(wave));
    ms += duelWindow - 500;
    owner.advance();
    assert.deepEqual(owner.duel.lives, lives);
    for (const player of players) assert.deepEqual(player.duel, owner.duel);
    wave++;
  }
  settle(players, [3, 3, 3, 3]);
  settle([b, c], [2, 3, 3, 2]);
  settle([b, c], [1, 3, 3, 1]);
  settle([b, c], [0, 3, 3, 0]);
  assert.equal(owner.winner, undefined);
  assert.equal(owner.remaining, 2);
  const late = join('e').game;
  players.push(late);
  assert.deepEqual(late.duel, owner.duel);
  ms += 2500;
  assert.ok(!owner.live && !d.live && !late.live && b.live && c.live);
  settle(players, [0, 3, 3, 0]);
  assert.deepEqual(owner.records.get('d'), [10, 1]);
  assert.equal(owner.records.has('e'), false);
  settle([c], [0, 2, 3, 0]);
  settle([c], [0, 1, 3, 0]);
  settle([c], [0, 0, 3, 0]);
  for (const player of players) assert.equal(player.winner, 'c');
  owner.restart();
  assert.deepEqual(late.duel.lives, [3, 3, 3, 3, 3]);
});

test('a forfeit removes only that player, including after a reconnect', () => {
  let ms = 0;
  const join = room(() => ms), owner = join('a').game, b = join('b').game, c = join('c').game;
  owner.restart('duel');
  ms = countdown + 500;
  b.fire(bull(0));
  b.leave();
  assert.deepEqual(c.duel.lives, [3, 0, 3]);
  const back = join('b').game;
  assert.equal(back.live, false);
  ms = countdown + duelWindow;
  owner.advance();
  assert.deepEqual(back.duel.lives, [3, 0, 3]);
  join.remove('c');
  assert.equal(back.winner, 'a');
  owner.restart();
  assert.deepEqual(back.duel.players, ['a', 'b']);
});

test('Knockout penalizes only the lowest ring and ignores inactive players in a tie', () => {
  let ms = 0;
  const join = room(() => ms, ['a', 'b', 'c', 'd']);
  const [owner, b, c, d] = ['a', 'b', 'c', 'd'].map(id => join(id).game);
  owner.restart('duel');
  ms = countdown + 500;
  owner.fire([0, 0]);
  b.fire([0.04, 0]);
  c.fire([0.075, 0]);
  d.fire([0.075, 0]);
  ms = countdown + duelWindow;
  owner.advance();
  assert.deepEqual(b.duel.previous, [10, 6, 2, 2]);
  assert.deepEqual(b.duel.lives, [3, 3, 2, 2]);
  assert.equal(b.cutoff, 2);
  join.remove('c', 'd');
  ms = countdown + interval('duel') + 500;
  owner.fire(bull(1));
  b.fire(bull(1));
  ms += duelWindow;
  owner.advance();
  assert.equal(b.cutoff, null);
  assert.deepEqual(b.duel.lives, [3, 3, 0, 0]);
});

test('Knockout rejects duplicate players, inconsistent score arrays and mid-match roster swaps', () => {
  const join = room(() => 0);
  join('a');
  const guest = join('b');
  const duel = { players: ['a', 'b', 'c'], lives: [3, 3, 3], wave: 0,
    rings: [null, null, null], previous: [null, null, null] };
  const state = { type: 'poligon', op: 'state', round: 'test', mode: 'duel', time: 10,
    seq: 0, holes: [], records: [], broken: -1, duel, stats: [] };
  guest.receive('a', { ...state, duel: { ...duel, players: ['a', 'b', 'b'] } });
  guest.receive('a', { ...state, duel: { ...duel, lives: [3, 3] } });
  assert.equal(guest.game.mode, 'practice');
  guest.receive('a', state);
  assert.equal(guest.game.remaining, 3);
  guest.receive('a', { ...state, op: 'verdict', seq: 1, duel: { ...duel, players: ['a', 'c', 'b'] } });
  assert.equal(guest.game.seat('b'), 1);
});

test('a duel forfeit ends the contest and a rematch needs an active guest', () => {
  const join = room(), owner = join('a'), guest = join('b');
  owner.game.restart('duel');
  guest.game.leave();
  assert.equal(owner.game.winner, 'a');
  assert.equal(owner.game.canDuel, false);
  owner.game.restart('duel');
  assert.equal(owner.game.winner, 'a');
  owner.game.restart('practice');
  assert.equal(owner.game.live, true);
});
