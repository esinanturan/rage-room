import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createMenuMusic } from '../src/game/menu-music.js';
import { createVolume } from '../src/game/volume.js';

function menu(t, { app, volume, enabled = true, policy = 'allow', render = async () => ({}) } = {}) {
  const events = new AbortController();
  const closed = Promise.withResolvers();
  const playback = { policy, attempts: 0, starts: 0, closed: closed.promise };
  class Context extends EventTarget {
    currentTime = 1;
    state = 'suspended';
    async resume() {
      playback.attempts++;
      if (playback.policy === 'pending') return new Promise(() => {});
      if (playback.policy === 'deny') throw new Error('Gesture required');
      this.state = 'running';
    }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; closed.resolve(); }
    createGain() {
      const gain = { setTargetAtTime(value) { playback.fade = value; } };
      playback.gain = gain;
      return { gain, connect() {}, disconnect() {} };
    }
    createBufferSource() {
      return {
        connect() {}, disconnect() {},
        start() { playback.starts++; playback.loop = this.loop; },
        stop(time) { playback.end = time; },
      };
    }
  }
  class Button extends EventTarget {
    setAttribute(name, value) { this[name] = value; }
    click() { this.dispatchEvent(new Event('click')); }
  }
  globalThis.window = { AudioContext: policy === 'unsupported' ? undefined : Context };
  globalThis.document = new EventTarget();
  globalThis.history = { state: { sound: enabled }, replaceState(state) { this.state = state; } };
  const button = new Button(), game = new Button();
  const play = () => events.abort();
  t.after(() => {
    play();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.history;
  });
  createMenuMusic(button, game, render, events.signal, app, volume);
  return { button, game, playback, play };
}

function visibility(hidden) {
  document.hidden = hidden;
  document.dispatchEvent(new Event('visibilitychange'));
}

test('lobby follows music only and restores the selected level after muting or hiding', async t => {
  const volume = createVolume(true);
  const { button, playback } = menu(t, { volume });
  await flush();
  assert.equal(playback.gain.value, 0.2);
  volume.set('effects', 0);
  assert.equal(playback.gain.value, 0.2);
  volume.set('music', 0);
  assert.equal(playback.gain.value, 0);
  button.click();
  volume.set('music', 42);
  assert.equal(playback.gain.value, 0);
  button.click();
  assert.equal(playback.gain.value, 0.42);
  visibility(true);
  volume.set('music', 13);
  assert.equal(playback.gain.value, 0);
  visibility(false);
  assert.equal(playback.gain.value, 0.13);
});

test('blocked autoplay offers Enable without silencing Play; one click unlocks one loop', async t => {
  const { button, game, playback, play } = menu(t, { policy: 'pending' });
  assert.equal(button['aria-pressed'], 'false');
  assert.equal(button.title, 'Enable sound');
  assert.equal(game['aria-pressed'], 'true');
  playback.policy = 'allow';
  document.closest = () => button;
  document.dispatchEvent(new Event('pointerdown'));
  button.click();
  await flush();
  assert.equal(button['aria-pressed'], 'true');
  assert.equal(playback.loop, true);
  button.click();
  assert.equal(history.state.sound, false);
  assert.equal(game['aria-pressed'], 'false');
  assert.equal(playback.gain.value, 0);
  button.click();
  visibility(true);
  assert.equal(playback.gain.value, 0);
  visibility(false);
  await flush();
  assert.equal(playback.gain.value, 1);
  assert.equal(playback.starts, 1);
  play();
  assert.equal(playback.fade, 0);
  assert.ok(playback.end > 1 && playback.end < 1.15);
  await playback.closed;
});

for (const type of ['click', 'touchend', 'keydown']) {
  test(`${type} outside the sound control can retry rejected autoplay`, async t => {
    const { button, playback } = menu(t, { policy: 'deny' });
    await flush();
    assert.equal(button['aria-pressed'], 'false');
    playback.policy = 'allow';
    document.dispatchEvent(new Event(type));
    await flush();
    assert.equal(playback.starts, 1);
    assert.equal(button['aria-pressed'], 'true');
  });
}

test('saved mute survives gestures and visibility changes until explicitly enabled', async t => {
  const { button, game, playback } = menu(t, { enabled: false });
  visibility(true);
  visibility(false);
  document.dispatchEvent(new Event('keydown'));
  assert.equal(playback.attempts, 0);
  assert.equal(game['aria-pressed'], 'false');
  button.click();
  await flush();
  assert.equal(playback.starts, 1);
  assert.equal(history.state.sound, true);
});

test('a score delivered in the background waits for the visible menu', async t => {
  const score = Promise.withResolvers();
  const { playback } = menu(t, { render: () => score.promise });
  visibility(true);
  score.resolve({});
  await flush();
  assert.equal(playback.starts, 0);
  visibility(false);
  await flush();
  assert.equal(playback.starts, 1);
});

test('Play releases the context immediately even if generation ignores cancellation', async t => {
  const score = Promise.withResolvers();
  const { playback, button, play } = menu(t, { render: () => score.promise });
  play();
  await playback.closed;
  const attempts = playback.attempts;
  score.resolve({});
  visibility(false);
  document.dispatchEvent(new Event('keydown'));
  button.click();
  await flush();
  assert.equal(playback.starts, 0);
  assert.equal(playback.attempts, attempts);
});

test('without Web Audio the control explains why sound cannot start', t => {
  const { button } = menu(t, { policy: 'unsupported' });
  assert.equal(button.disabled, true);
  assert.equal(button.title, 'Sound unavailable');
});

test('Free4Talk minimization silences menu playback without changing the preference', async t => {
  const app = {
    minimized: true,
    watch(callback) {
      this.changed = callback;
      callback();
    },
  };
  const { game, playback } = menu(t, { app });
  assert.equal(playback.attempts, 0);
  app.minimized = false;
  app.changed();
  await flush();
  assert.equal(playback.starts, 1);
  app.minimized = true;
  app.changed();
  assert.equal(playback.gain.value, 0);
  assert.equal(game['aria-pressed'], 'true');
  app.minimized = false;
  app.changed();
  assert.equal(playback.gain.value, 1);
  assert.equal(playback.starts, 1);
});
