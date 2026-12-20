import test from 'node:test';
import assert from 'node:assert/strict';
import { choiceIndex } from '../src/game/choice.js';
import { presets } from '../src/game/quality.js';

test('custom pickers navigate and clamp at the ends without changing the saved selection', () => {
  const labels = ['Auto', ...presets.map(p => p.label)];
  assert.equal(choiceIndex(labels, 0, 'ArrowUp'), 0);
  assert.equal(choiceIndex(labels, 0, 'ArrowDown'), 1);
  assert.equal(choiceIndex(labels, 4, 'Home'), 0);
  assert.equal(choiceIndex(labels, 0, 'End'), 5);
  assert.equal(choiceIndex(labels, 5, 'ArrowDown'), 5);
  assert.equal(choiceIndex(labels, 4, 'm'), 3);
  assert.equal(choiceIndex(labels, 5, 'A'), 0);
  assert.equal(choiceIndex(['Apartment', 'Poligon · Shooting range'], 0, 'p'), 1);
  assert.equal(choiceIndex(labels, 2, 'Escape'), -1);
  assert.equal(choiceIndex(labels, 2, 'Tab'), -1);
});
