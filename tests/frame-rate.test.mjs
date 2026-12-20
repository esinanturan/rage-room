import assert from 'node:assert/strict';
import test from 'node:test';
import { frameRate } from '../src/game/frame-rate.js';
import { qualityMode, presets } from '../src/game/quality.js';

test('new and storage-blocked players start on Auto while saved choices survive', () => {
  for (const saved of [null, undefined, '', 'unknown', 'Auto']) {
    assert.equal(qualityMode(saved), 'Auto');
    assert.equal(session(qualityMode(saved)).meter.current.label, 'Medium');
  }
  for (const { label } of presets) assert.equal(qualityMode(label), label);
});

function session(mode = 'Auto') {
  const changes = [], readings = [];
  const meter = frameRate(mode, (preset) => changes.push(preset.label), (fps, idle) => readings.push([fps, idle]));
  function run(seconds, fps, draw = 'room', focused = true) {
    for (let i = 0; i < seconds * fps; i++) meter.tick(1000 / fps, draw, focused);
  }
  return { meter, changes, readings, run };
}

test('Auto targets 60 during play and backs off quickly under load', () => {
  const { meter, changes, run } = session();
  assert.equal(meter.current.label, 'Medium');
  run(1, 50);
  assert.deepEqual(changes, []);
  run(1.5, 50);
  assert.deepEqual(changes, ['Low']);
  run(4, 30);
  assert.deepEqual(changes, ['Low', 'XLow']);
  run(6, 60);
  assert.equal(meter.current.label, 'XLow');
  run(4, 60);
  assert.equal(meter.current.label, 'Low');
});

test('Auto probes higher quality cautiously and delays a failed upgrade', () => {
  const { changes, run, meter } = session();
  run(9, 60);
  assert.deepEqual(changes, ['High']);
  run(2, 35);
  assert.equal(meter.current.label, 'Medium');
  run(12, 60);
  assert.equal(meter.current.label, 'Medium');
  run(31, 60);
  assert.deepEqual(changes, ['High', 'Medium', 'High', 'Ultra High']);
});

test('the counter measures actual draws, including the intentional idle rate', () => {
  const { meter, changes, readings, run } = session();
  for (let i = 0; i < 600; i++) meter.tick(1000 / 60, i % 2 ? 'idle' : null, true);
  assert.deepEqual(readings.at(-1), [30, true]);
  run(3, 20, 'room', false);
  assert.deepEqual(readings.at(-1), [20, false]);
  meter.tick(4000, 'room', true);
  run(2, 60);
  assert.deepEqual(readings.at(-1), [60, false]);
  assert.deepEqual(changes, []);
});

test('visible multiplayer observers shed load during bursts without upgrading or reacting to throttling', () => {
  const { meter, changes } = session();
  for (let i = 0; i < 12; i++) meter.tick(200, 'room', false, true);
  assert.deepEqual(changes, []);
  for (let i = 0; i < 20; i++) meter.tick(25, 'room', false, true);
  assert.deepEqual(changes, ['Low']);
  for (let i = 0; i < 720; i++) meter.tick(1000 / 60, 'room', false, true);
  assert.deepEqual(changes, ['Low']);
});

test('unchanged physics poses count as elapsed time but never as new frames', () => {
  const { meter, readings, changes } = session();
  for (let i = 0; i < 360; i++) meter.tick(1000 / 120, i % 2 ? 'repeat' : 'room', true);
  assert.deepEqual(readings.at(-1), [60, false]);
  assert.deepEqual(changes, []);
  for (let i = 0; i < 240; i++) meter.tick(1000 / 80, i % 2 ? 'repeat' : 'room', true);
  assert.equal(changes[0], 'Low');
});

test('a single long frame does not lower the quality of smooth gameplay', () => {
  const { changes, run, meter } = session();
  run(0.5, 60);
  meter.tick(430, 'room', true);
  run(2, 60);
  assert.deepEqual(changes, []);
});

test('manual selection locks the preset, and returning to Auto starts a fresh sample', () => {
  const { meter, changes, readings, run } = session('High');
  run(12, 20);
  assert.deepEqual(readings.at(-1), [20, false]);
  assert.deepEqual(changes, []);
  meter.select('Auto');
  run(0.5, 25);
  meter.select('Ultra High');
  run(6, 30);
  assert.deepEqual(changes, ['Medium', 'Ultra High']);
  meter.select('Auto');
  run(1, 50);
  meter.reset();
  run(1, 50);
  assert.equal(meter.current.label, 'Medium');
});
