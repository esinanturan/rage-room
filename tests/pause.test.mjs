import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.matchMedia = () => ({ matches: false });
globalThis.document = Object.assign(new EventTarget(), { documentElement: {} });
const { createPause } = await import('../src/game/pause.js');

function room(options) {
  const win = new EventTarget();
  globalThis.addEventListener = win.addEventListener.bind(win);
  globalThis.document = Object.assign(new EventTarget(), {
    hidden: false,
    focused: true,
    hasFocus() { return this.focused; },
    exitPointerLock() { this.pointerLockElement = null; },
  });
  const elements = new Map();
  function querySelector(id) {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), {
      focus() {},
      showModal() { this.open = true; },
      close() { this.open = false; },
    }));
    return elements.get(id);
  }
  const pause = createPause({ dataset: {}, querySelector }, options);
  return { win, pause, canvas: querySelector('canvas'), dialog: querySelector('#pause-menu'), querySelector };
}

test('switching windows in multiplayer releases capture without opening the pause menu', () => {
  const { win, pause, canvas, dialog, querySelector } = room({ pauseOnBlur: false });
  pause.start();
  document.pointerLockElement = canvas;
  document.dispatchEvent(new Event('pointerlockchange'));
  document.fullscreenElement = document.documentElement;
  document.dispatchEvent(new Event('fullscreenchange'));
  document.focused = false;
  win.dispatchEvent(new Event('blur'));
  document.pointerLockElement = null;
  document.dispatchEvent(new Event('pointerlockchange'));
  document.fullscreenElement = null;
  document.dispatchEvent(new Event('fullscreenchange'));
  assert.equal(pause.state, 'running');
  assert.ok(!dialog.open);
  document.focused = true;
  win.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.ok(dialog.open);
  querySelector('#resume').onclick();
  assert.equal(pause.state, 'running');
  querySelector('#pause').onclick();
  assert.equal(pause.state, 'paused');
});

test('a hidden multiplayer tab can finish loading and return to live play', () => {
  const { pause, canvas } = room({ pauseOnBlur: false });
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  pause.start();
  assert.equal(pause.state, 'running');
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  // Chrome can deliver Escape only as a pointer unlock in a focused game.
  document.pointerLockElement = canvas;
  document.dispatchEvent(new Event('pointerlockchange'));
  document.pointerLockElement = null;
  document.dispatchEvent(new Event('pointerlockchange'));
  assert.equal(pause.state, 'paused');
});

test('standalone play still pauses on focus loss', () => {
  const { pause, win } = room();
  pause.start();
  win.dispatchEvent(new Event('blur'));
  assert.equal(pause.state, 'paused');
});
