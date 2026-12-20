// Escape can arrive as both a key press and loss of fullscreen or pointer lock.
// Count these as a single request to pause, not an immediate resume.
const ECHO = 450;
const fine = matchMedia('(pointer: fine)');
const root = document.documentElement;
const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
const exit = document.exitFullscreen ?? document.webkitExitFullscreen;
const supported = (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) && request && exit;
if (supported) for (const el of document.querySelectorAll('[data-fullscreen]')) el.hidden = false;

const fullscreenElement = () => document.fullscreenElement ?? document.webkitFullscreenElement ?? null;

export function lockPointer(canvas) {
  if (!fine.matches || !canvas.requestPointerLock || document.pointerLockElement === canvas) return;
  try {
    canvas.requestPointerLock()?.catch?.(() => {});
  } catch {
    /* The next click in the room will try again. */
  }
}

export function createPause(game, { pauseOnBlur = true } = {}) {
  const q = (s) => game.querySelector(s);
  const dialog = q('#pause-menu'),
    canvas = q('canvas'),
    title = q('#pause-title'),
    message = q('#pause-msg'),
    fullscreen = q('#pause-fullscreen');
  const listeners = new Set();
  let loaded = false,
    failed = false,
    recovering = false,
    paused = false,
    since = 0;
  let locked = document.pointerLockElement === canvas,
    full = Boolean(fullscreenElement());
  const current = () => (failed ? 'failed' : paused ? 'paused' : loaded ? 'running' : 'loading');
  let shown = current();
  game.dataset.state = shown;

  function labelFullscreen() {
    fullscreen.textContent = full ? 'Exit fullscreen' : 'Enter fullscreen';
  }
  async function toggleFullscreen() {
    try {
      // Two F presses can finish before the browser delivers either change event.
      if (fullscreenElement()) {
        full = true;
        await exit.call(document);
      } else await request.call(root);
      syncFullscreen();
    } catch {
      if (paused && !failed) {
        message.textContent = 'Fullscreen is unavailable in this window.';
        message.hidden = false;
      }
    }
  }
  labelFullscreen();
  if (supported) fullscreen.onclick = toggleFullscreen;

  function emit() {
    const next = current();
    if (next === shown) return;
    shown = game.dataset.state = next;
    for (const fn of listeners) fn(next);
  }
  function open() {
    if (document.pointerLockElement) document.exitPointerLock();
    if (!dialog.open) dialog.showModal();
    q(failed || recovering ? '#menu' : '#resume').focus();
  }
  function pause() {
    if (paused || failed) return;
    paused = true;
    since = performance.now();
    open();
    emit();
  }
  // Only a direct gesture can restore pointer lock.
  function resume(gesture) {
    if (!paused || failed || recovering) return;
    paused = false;
    message.hidden = true;
    dialog.close();
    if (gesture) lockPointer(canvas);
    canvas.focus({ preventScroll: true });
    emit();
  }
  const echo = () => performance.now() - since < ECHO;

  addEventListener(
    'keydown',
    (e) => {
      if (e.code === 'KeyF') {
        if (
          !supported ||
          !loaded ||
          paused ||
          e.repeat ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          e.shiftKey ||
          e.defaultPrevented ||
          e.isComposing ||
          game.querySelector('.choosing-tool')
        )
          return;
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (e.key !== 'Escape') return;
      // Do not dismiss a new menu on a repeated Escape.
      if (paused) {
        if (e.repeat || echo() || failed || recovering) e.preventDefault();
        return;
      }
      e.preventDefault();
      pause();
    },
    true,
  );
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (!echo()) resume(true);
  });
  // Some browsers close a modal after repeated Escape without a cancellable event.
  dialog.addEventListener('close', () => {
    if (!paused) return;
    if (failed || recovering || echo()) open();
    else resume(true);
  });
  // Escape can be consumed by the browser. Treat losing capture as Escape
  // only while the multiplayer frame still has focus.
  const pauseOnExit = () => pauseOnBlur || (!document.hidden && document.hasFocus());
  document.addEventListener('pointerlockchange', () => {
    const now = document.pointerLockElement === canvas;
    if (locked && !now && pauseOnExit()) pause();
    if (now && paused) document.exitPointerLock();
    locked = now;
  });
  function syncFullscreen() {
    const now = Boolean(fullscreenElement());
    if (full === now) return;
    // The Esc that only left fullscreen during the pause must not also resume the game.
    if (!now) {
      if (paused) since = performance.now();
      else if (pauseOnExit()) pause();
    }
    full = now;
    labelFullscreen();
    if (!failed && !recovering) message.hidden = true;
  }
  for (const type of ['fullscreenchange', 'webkitfullscreenchange'])
    document.addEventListener(type, syncFullscreen);
  if (pauseOnBlur) {
    addEventListener('blur', () => {
      if (loaded) pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) pause();
    });
  }
  q('#pause').onclick = pause;
  q('#resume').onclick = () => resume(true);

  return {
    get state() {
      return current();
    },
    listen(fn) {
      listeners.add(fn);
    },
    pause,
    resume,
    get recovering() {
      return recovering;
    },
    recover(active) {
      if (failed || recovering === active) return;
      recovering = active;
      for (const button of dialog.querySelectorAll('#resume, #undo, #clear, #pause-fullscreen'))
        button.inert = active;
      message.hidden = !active;
      if (active) {
        message.textContent = 'Restoring graphics…';
        pause();
      } else q('#resume').focus();
    },
    start() {
      loaded = true;
      game.dataset.loaded = '';
      if (pauseOnBlur && document.hidden) pause();
      if (!paused) canvas.focus({ preventScroll: true });
      emit();
    },
    fail(text) {
      if (failed) return;
      failed = paused = true;
      since = performance.now();
      title.textContent = 'Room unavailable';
      message.textContent = text;
      message.hidden = false;
      open();
      emit();
    },
  };
}
