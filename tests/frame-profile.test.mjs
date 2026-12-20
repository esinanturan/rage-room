import assert from 'node:assert/strict';
import test from 'node:test';
import { frameProfile } from '../src/game/frame-profile.js';

test('pause timings count full draws, combine contacts and skip idle gaps', () => {
  const p = frameProfile();
  p.record(10, 9, 9, 9);
  p.contact(1);
  p.contact(3);
  p.record(30, 1, 2, 3);
  p.idle();
  p.record(180, 0, 0, 0);
  p.record(200, 3, 4, 1);
  assert.match(p.summary(), /2 draws · 50 FPS · p95 20.0 ms .*Rigid 2.0\/3.0 · Cloth 3.0\/4.0 · Hits 2.0\/4.0 · Render 2.0\/3.0/);
  p.reset();
  assert.equal(p.summary(), '');
});

test('the rolling window evicts stale spikes and computes nearest-rank p95', () => {
  const p = frameProfile();
  for (let i = 1; i <= 400; i++) p.record(i * 10, i <= 40 ? 50 : i > 382 ? 9 : 1, 0, 0);
  assert.match(p.summary(), /360 draws · 100 FPS .*Rigid 1.4\/1.0/);
});
