import test from 'node:test';
import assert from 'node:assert/strict';
import { createVolume, connectVolume } from '../src/game/volume.js';

function storage(t, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });
}

test('Free4Talk and standalone remember separate mixes, including zero', t => {
  const store = new Map();
  storage(t, { getItem: key => store.get(key) ?? null, setItem: (k, v) => store.set(k, v) });
  const room = createVolume(true), solo = createVolume(false);
  assert.deepEqual(room.levels, { music: 20, effects: 35 });
  assert.deepEqual(solo.levels, { music: 100, effects: 100 });
  room.set('music', 0);
  room.set('effects', 27);
  assert.equal(store.size, 0);
  room.save();
  solo.set('effects', 90);
  solo.save();
  assert.deepEqual(createVolume(true).levels, { music: 0, effects: 27 });
  assert.deepEqual(createVolume(false).levels, { music: 100, effects: 90 });
});

test('blocked storage and malformed levels cannot break the volume controls', t => {
  const denied = () => { throw new Error('Storage blocked'); };
  const db = { getItem: denied, setItem: denied };
  storage(t, db);
  const room = createVolume(true);
  room.set('music', 0);
  room.save();
  globalThis.history = { state: room.historyState() };
  t.after(() => { delete globalThis.history; });
  assert.equal(createVolume(true).levels.music, 0);
  db.getItem = () => '{"music":500,"effects":null}';
  assert.deepEqual(createVolume(true).levels, { music: 20, effects: 35 });
  db.getItem = () => 'malformed';
  assert.deepEqual(createVolume(false).levels, { music: 100, effects: 100 });
});

test('ducking and master mute leave the independent music and effects levels intact', () => {
  const node = () => ({ gain: { value: 1 }, connect(to) { this.to = to; return to; } });
  const master = node(), music = node(), dry = node(), volume = createVolume(true);
  const effects = connectVolume({ createGain: node }, master, music, dry, volume);
  assert.equal(music.to.to, master);
  assert.equal(dry.to, effects);
  assert.equal(effects.to, master);
  assert.equal(effects.gain.value, 0.35);
  volume.set('music', 0);
  music.gain.value = 0.108;
  master.gain.value = 0;
  volume.set('effects', 80);
  master.gain.value = 0.68;
  music.gain.value = 0.3;
  assert.equal(music.to.gain.value, 0);
  assert.equal(effects.gain.value, 0.8);
  volume.set('effects', 0);
  volume.set('music', 75);
  assert.equal(music.to.gain.value, 0.75);
  assert.equal(effects.gain.value, 0);
});
