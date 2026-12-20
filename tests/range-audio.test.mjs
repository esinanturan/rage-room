import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { rangeAudio } from '../src/range/audio.js';
import { duration } from '../src/range/drills.js';

function setup() {
  const calls = [];
  const sound = rangeAudio({
    rangeCue: ([start, length], options) => calls.push({ start, length, ...options }),
    stop: () => { calls.length = 0; },
  });
  const match = { me: 'me', ready: true, mode: 'trial', seat: () => 0 };
  return { sound, match, calls };
}

test('Poligon plays distinct local, lane, clay, casing and reload cues from the shipped bank', () => {
  const { sound, match, calls } = setup();
  sound.fire();
  sound.impact(match, 'me', { points: 10, lane: 4 }, 1);
  sound.reload();
  sound.impact(match, 'me', { points: 10, lane: -1, disc: { x: -3 } }, 1);
  sound.tick(match, -3000);
  const [shot, casing, paper, bull, reload, clay] = calls;
  assert.ok(shot.duckMusic && casing.delay > 0.31);
  assert.equal(reload.length, 1.25);
  assert.ok(paper.pan > 0 && clay.pan < 0 && bull.delay > paper.delay);
  const bank = readFileSync(new URL('../src/range/poligon.wav', import.meta.url));
  const bytesPerSecond = bank.readUInt32LE(28);
  assert.equal(new Set(calls.map(c => c.start)).size, 7);
  for (const { start, length } of calls) {
    const from = 44 + start * bytesPerSecond, to = from + length * bytesPerSecond;
    assert.ok(to <= bank.length && bank.subarray(from, to).some(byte => byte));
  }
});

test('other players sound distant and never earn local bullseye or combo tones', () => {
  const { sound, match, calls } = setup();
  const hit = { points: 10, lane: 2 };
  match.streak = 3;
  sound.impact(match, 'guest', hit, 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.distant && !c.duckMusic));
  sound.impact(match, 'me', hit, 2);
  assert.equal(calls.length, 5);
  assert.ok(calls.at(-1).rate > 1);
  match.streak++;
  sound.impact(match, 'me', hit, 2);
  assert.equal(calls.length, 7);
});

test('count-in and finish play once, without stale results after a pause or late join', () => {
  const { sound, match, calls } = setup();
  for (let time = -3000; time <= 100; time += 100) sound.tick(match, time);
  assert.deepEqual(calls.map(c => c.rate ?? 1), [1, 1, 1, 2]);
  for (const time of [duration - 10, duration, duration + 10]) sound.tick(match, time);
  assert.equal(calls.length, 6);
  sound.clear();
  sound.tick(match, duration + 50);
  sound.tick(match, duration + 70);
  assert.equal(calls.length, 0);
  Object.assign(match, { mode: 'duel', duel: { lives: [3, 3] }, finished: true, winner: 'me' });
  sound.clear();
  sound.tick(match, 6500);
  sound.tick(match, 6600);
  assert.equal(calls.length, 0);
  sound.clear();
  match.finished = false;
  sound.tick(match, 5900);
  match.finished = true;
  sound.tick(match, 6700);
  sound.tick(match, 6800);
  assert.equal(calls.length, 0);
});

test('Knockout life loss, next wave and victory are distinct and reset for a rematch', () => {
  const { sound, match, calls } = setup();
  Object.assign(match, { mode: 'duel', duel: { lives: [3, 3] } });
  sound.tick(match, 5990);
  match.duel.lives[0]--;
  sound.tick(match, 6001);
  sound.tick(match, 7990);
  sound.tick(match, 8000);
  assert.deepEqual(calls.map(c => c.rate), [0.5, 2]);
  sound.tick(match, 13990);
  match.finished = true;
  match.winner = match.me;
  sound.tick(match, 14000);
  sound.tick(match, 14020);
  assert.equal(calls.length, 6);
  sound.clear();
  match.finished = false;
  sound.tick(match, -3000);
  assert.equal(calls.length, 1);
});
