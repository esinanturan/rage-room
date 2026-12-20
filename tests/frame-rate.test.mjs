import assert from 'node:assert/strict';
import test from 'node:test';
import { catchUpCarry, frameRate, motionShadows, poseBudget, poseDue, repeatPose, sawCadence } from '../src/game/frame-rate.js';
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

test('duplicate iframe timestamps neither erase a sample nor inflate FPS', () => {
  const { meter, readings } = session('Medium');
  for (let i = 0; i < 30; i++) {
    meter.tick(1000 / 60, 'room', true);
    meter.tick(0, 'room', true);
  }
  assert.deepEqual(readings, [[60, false]]);
});

test('unchanged physics poses count as elapsed time but never as new frames', () => {
  const { meter, readings, changes } = session();
  for (let i = 0; i < 360; i++) meter.tick(1000 / 120, i % 2 ? 'repeat' : 'room', true);
  assert.deepEqual(readings.at(-1), [60, false]);
  assert.deepEqual(changes, []);
  for (let i = 0; i < 240; i++) meter.tick(1000 / 80, i % 2 ? 'repeat' : 'room', true);
  assert.equal(changes[0], 'Low');
});

test('destruction pacing draws the 60 Hz simulation on fast and rounded displays', () => {
  for (const hz of [60, 90, 120, 144, 165, 240]) {
    let carry = 0, drawn = 0, previous = 0;
    for (let i = 1; i <= hz * 3; i++) {
      const at = Math.round(i * 10000 / hz) / 10;
      const ms = at - previous;
      previous = at;
      carry += ms / 1000;
      if (repeatPose(ms, carry)) continue;
      while (poseDue(carry)) carry -= 1 / 60;
      drawn++;
    }
    assert.ok(drawn >= 179 && drawn <= 182, `${hz} Hz drew ${drawn} frames`);
  }
  assert.equal(repeatPose(0, 0), false);
});

test('a missed fast refresh can show both physics poses without losing simulation time', () => {
  let carry = 0;
  const counts = [8.3, 25, 8.4, 8.3].map(ms => {
    carry += ms / 1000;
    const steps = poseBudget(carry, ms, true);
    carry -= steps / 60;
    return steps;
  });
  assert.deepEqual(counts, [0, 1, 1, 1]);
  assert.ok(Math.abs(carry) < 1e-9);
  assert.equal(poseBudget(2 / 60, 25, false), 2);
  assert.equal(poseBudget(2 / 60, 50, true), 2);
  assert.equal(poseBudget(3 / 60, 33, true), 3);
});

test('a running saw can use a spare callback after a missed draw, without advancing physics', () => {
  const due = sawCadence();
  assert.equal(due(0, true, false), false);
  assert.equal(due(33.3, true, false), false);
  assert.equal(due(8.4, true, true), true);
  assert.equal(due(8.3, true, false), false);
  assert.equal(due(8.3, true, true), false);
  assert.equal(due(33.3, true, false), false);
  assert.equal(due(8.3, false, true), false);
  for (let i = 0; i < 120; i++) assert.equal(due(1000 / 120, true, i % 2 === 0), false);
});

test('motion shadows always flush on the next draw and never delay explicit updates', () => {
  const due = motionShadows();
  assert.equal(due(true, false, false), true);
  assert.equal(due(true, false, true), false);
  assert.equal(due(true, false, true), true);
  assert.equal(due(true, true, true), true);
  assert.equal(due(true, false, true), false);
  assert.equal(due(false, false, true), true);
  assert.equal(due(false, false, true), false);
});

test('a transient burst recovers to Medium before idle on either visible client', () => {
  for (const focused of [true, false]) {
    const { meter, changes, run } = session();
    for (let i = 0; i < 72; i++) meter.tick(1000 / 30, 'room', focused, true);
    assert.deepEqual(changes, ['Low', 'XLow']);
    meter.restart();
    run(8, 30, 'idle', focused);
    assert.equal(meter.current.label, 'XLow');
    run(5.9, 60, 'room', focused);
    assert.deepEqual(changes, ['Low', 'XLow', 'Low', 'Medium']);
  }
});

test('Auto tolerates short hitches, but remembers an unsuccessful recovery probe', () => {
  const { meter, changes, run } = session();
  function burst(n, ms) {
    for (let i = 0; i < n; i++) meter.tick(ms, 'room', true, true);
  }
  burst(28, 19);
  run(2, 60);
  assert.deepEqual(changes, []);
  burst(45, 30);
  run(3.5, 60);
  assert.deepEqual(changes, ['Low', 'Medium']);
  burst(45, 30);
  meter.restart();
  run(10, 60);
  assert.deepEqual(changes, ['Low', 'Medium', 'Low']);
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

test('costly multiplayer physics limits catch-up with one tick of debt and no loss of phase', () => {
  assert.equal(catchUpCarry(4 / 60, 2, 4), null);
  assert.equal(catchUpCarry(1 / 60, 1, 6), 1 / 60);
  assert.ok(Math.abs(catchUpCarry(5 / 60 + 0.006, 1, 22) - (1 / 60 + 0.006)) < 1e-9);
  assert.ok(Math.abs(catchUpCarry(3 / 60 - 0.00001, 2, 10) - (1 / 60 - 0.00001)) < 1e-9);
});
